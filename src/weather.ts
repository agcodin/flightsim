// Live weather from the nearest METAR: wind (with gusts and a height profile), temperature and
// pressure go into JSBSim; visibility becomes distance fog and cloud layers are drawn around the aircraft.
import * as Cesium from 'cesium';
import { API } from './asset';
import type { FDM } from './fdm';

export interface CloudLayer { cover: 'FEW' | 'SCT' | 'BKN' | 'OVC' | 'OVX'; baseFt: number }
export interface Metar {
  station: string; raw: string; lat: number; lon: number; elevM: number;
  wdir: number | null; wspd: number; wgst: number; visM: number; temp: number; dewp: number; altimHpa: number;
  clouds: CloudLayer[]; wx: string;
}

const KT = 1.68781; // ft/s per knot
const SM = 1609.34;
const OKTAS: Record<string, number> = { FEW: 2, SCT: 4, BKN: 6, OVC: 8, OVX: 8 };

function parse(m: any): Metar | null {
  if (!m || m.lat === undefined) return null;
  const vis = typeof m.visib === 'string' ? parseFloat(m.visib) : m.visib;
  return {
    station: m.icaoId, raw: m.rawOb ?? '', lat: m.lat, lon: m.lon, elevM: m.elev ?? 0,
    wdir: typeof m.wdir === 'number' ? m.wdir : null, wspd: m.wspd ?? 0, wgst: m.wgst ?? 0,
    // "10+" statute miles means at least 10, which is about as clear as it gets.
    visM: Number.isFinite(vis) ? (String(m.visib).includes('+') ? 30000 : vis * SM) : 30000,
    temp: m.temp ?? 15, dewp: m.dewp ?? 5, altimHpa: m.altim ?? 1013.25,
    clouds: (m.clouds ?? []).filter((c: any) => OKTAS[c.cover] && c.base != null).map((c: any) => ({ cover: c.cover, baseFt: c.base })),
    wx: m.wxString ?? '',
  };
}

export class Weather {
  mode: 'live' | 'clear' = 'live';
  /** Turbulence from the METAR wind and weather (live mode only). */
  turbulence = true;
  /** Severity index in use: 0 none, 1 light to 4 moderate-severe. */
  severity = 0;
  metar: Metar | null = null;
  status = API ? 'weather: waiting' : 'weather: no proxy';
  private fetchedAt = -1e9; private fetchedLat = 0; private fetchedLon = 0; private fetching = false;
  private gust = 0; private gustTarget = 0; private gustT = 0;
  private clouds: Cesium.CloudCollection;
  private decks: Cesium.Primitive[] = [];
  private cloudCenter: Cesium.Cartographic | null = null;
  private fog: Cesium.PostProcessStage;
  private defaultFog: number;
  private day = 1;
  private camAgl = 0;

  constructor(private scene: Cesium.Scene, private fdm: FDM) {
    this.clouds = scene.primitives.add(new Cesium.CloudCollection({ noiseDetail: 16 }));
    this.defaultFog = scene.fog.density;
    // Distance fog over everything (terrain, models, clouds, sky) for low visibility.
    this.fog = scene.postProcessStages.add(new Cesium.PostProcessStage({ name: "metar_fog",
      fragmentShader: `
        uniform sampler2D colorTexture; uniform sampler2D depthTexture;
        uniform float visibility; uniform vec3 fogColor; uniform float hazeAbove;
        in vec2 v_textureCoordinates;
        void main() {
          vec4 c = texture(colorTexture, v_textureCoordinates);
          float depth = czm_readDepth(depthTexture, v_textureCoordinates);
          // Same reconstruction as Cesium's depth-of-field stage.
          vec2 uv = v_textureCoordinates;
          vec4 eye = czm_inverseProjection * vec4(uv.x * 2.0 - 1.0, (1.0 - uv.y) * 2.0 - 1.0, depth < 1.0 ? depth : 0.5, 1.0);
          vec3 ray = eye.xyz / eye.w;
          float dist = length(ray);
          if (depth >= 1.0) {
            // Sky: the haze is a layer near the ground, so looking up crosses only its remaining depth.
            vec3 upEC = normalize((czm_view * vec4(normalize(czm_viewerPositionWC), 0.0)).xyz);
            float sinE = dot(normalize(ray), upEC);
            dist = hazeAbove > 0.0 ? hazeAbove / max(sinE, 0.03) : 0.0;
          }
          // 1 - exp(-(1.73 d / V)^2) reaches 95% at the reported visibility.
          float s = 1.73 * dist / visibility;
          float f = 1.0 - exp(-s * s);
          out_FragColor = vec4(mix(c.rgb, fogColor, f), c.a);
        }`,
      uniforms: { visibility: () => this.visM(), fogColor: () => this.fogColor(), hazeAbove: () => Math.max(0, 1500 - this.camAgl) },
    })) as Cesium.PostProcessStage;
    this.fog.enabled = false;
  }

  private visM() { return this.isLive && this.metar ? this.metar.visM : 30000; }
  /** Fog is lit like the sky: light grey by day, near black at night. */
  private fogColor() {
    const b = 0.06 + 0.68 * this.day;
    return new Cesium.Cartesian3(b, b * 1.01, b * 1.04);
  }

  /** Wind the aircraft feels at a height above ground, in knots and direction it blows from. */
  windAt(aglFt: number) {
    const m = this.metar;
    if (!this.isLive || !m || m.wspd <= 0) return { dir: 0, kt: 0 };
    // Log profile near the ground (METAR wind is measured at 10 m), then a gentle increase and a
    // clockwise veer up to 3000 ft, where it reaches about 1.8x the surface wind.
    const h = Math.max(1, aglFt * 0.3048);
    const low = Math.min(1, Math.log(h / 0.05) / Math.log(10 / 0.05));
    const up = Math.min(1, Math.max(0, (aglFt - 33) / 3000));
    const kt = (m.wspd + this.gust) * Math.max(0.35, low) * (1 + 0.8 * up);
    return { dir: ((m.wdir ?? 0) + 30 * up + 360) % 360, kt };
  }

  /** day: 0 at night to 1 in daylight. */
  update(dt: number, lat: number, lon: number, aglFt: number, day: number) {
    this.day = day;
    const cc = this.scene.camera.positionCartographic;
    this.camAgl = cc.height - (this.metar?.elevM ?? 0);
    const now = performance.now();
    const moved = Math.hypot(lat - this.fetchedLat, (lon - this.fetchedLon) * Math.cos(lat * Math.PI / 180)) > 0.5;
    if (API && !this.forced && !this.fetching && (now - this.fetchedAt > 10 * 60e3 || moved)) this.fetch(lat, lon);

    const m = this.metar, live = this.isLive && m;
    // Gusts: wander toward a new random target between the mean and the gust speed every few seconds.
    if ((this.gustT -= dt) <= 0) { this.gustT = 2 + Math.random() * 4; this.gustTarget = m && m.wgst > m.wspd ? Math.random() * (m.wgst - m.wspd) : 0; }
    this.gust += (this.gustTarget - this.gust) * Math.min(1, dt * 0.8);
    const w = this.windAt(aglFt);
    // JSBSim wants the direction the air moves toward.
    const to = (w.dir + 180) * Math.PI / 180;
    this.fdm.set('atmosphere/wind-north-fps', live ? w.kt * KT * Math.cos(to) : 0);
    this.fdm.set('atmosphere/wind-east-fps', live ? w.kt * KT * Math.sin(to) : 0);
    // JSBSim's MIL-F-8785C turbulence (Tustin form). Below 1000 ft its strength follows the wind at
    // 20 ft, which the METAR wind stands in for; above 2000 ft it follows the severity index, which
    // is picked here from the wind, the gust spread and thunderstorms.
    // Its gust strength grows as sqrt(L/V), so at taxi speeds and below it blows up (a parked aircraft
    // went to NaN): only run it above 50 kt true airspeed. While off, its filter state is left as is.
    const flying = this.fdm.get('velocities/vt-fps') > 50 * KT;
    const sev = !live || !this.turbulence || !flying ? 0
      : /TS/.test(m!.wx) ? 4
      : m!.wspd >= 25 || m!.wgst - m!.wspd >= 10 ? 3
      : m!.wspd >= 10 ? 2 : 1;
    this.fdm.set('atmosphere/turb-type', 4);
    this.fdm.set('atmosphere/turbulence/milspec/severity', sev);
    this.fdm.set('atmosphere/turbulence/milspec/windspeed_at_20ft_AGL-fps', sev ? Math.max(3, m!.wspd + this.gust) * KT : 0);
    this.severity = sev;
    this.fdm.set('atmosphere/P-sl-psf', (live ? m!.altimHpa : 1013.25) * 2.08854);
    const isa = 15 - 0.0065 * (m?.elevM ?? 0);
    this.fdm.set('atmosphere/delta-T', live ? (m!.temp - isa) * 1.8 : 0);

    const vis = this.visM();
    this.fog.enabled = vis < 20000;
    this.scene.fog.density = Math.max(this.defaultFog, 1.73 / vis);
    this.updateClouds(lat, lon);
  }

  private async fetch(lat: number, lon: number) {
    this.fetching = true;
    this.fetchedLat = lat; this.fetchedLon = lon;
    try {
      const d = 1.2;
      const list: any[] = await fetch(`${API}/awc/api/data/metar?bbox=${(lat - d).toFixed(2)},${(lon - d).toFixed(2)},${(lat + d).toFixed(2)},${(lon + d).toFixed(2)}&format=json`).then((r) => r.json());
      const near = list.map(parse).filter((x): x is Metar => !!x && !!x.raw)
        .sort((a, b) => Math.hypot(a.lat - lat, a.lon - lon) - Math.hypot(b.lat - lat, b.lon - lon))[0];
      if (near) { this.metar = near; this.cloudCenter = null; }
      this.status = near ? `${near.station} ${near.wdir ?? 'VRB'}°/${near.wspd}${near.wgst ? 'G' + near.wgst : ''} kt` : 'no METAR nearby';
      this.fetchedAt = performance.now();
    } catch {
      this.status = 'weather: offline';
      this.fetchedAt = performance.now() - 9 * 60e3; // retry in a minute
    }
    this.fetching = false;
  }

  /** Rebuilds the cloud field around the aircraft when the weather changes or it moves 15 km. */
  private updateClouds(lat: number, lon: number) {
    const here = Cesium.Cartographic.fromDegrees(lon, lat);
    if (this.cloudCenter && Cesium.Cartographic.equalsEpsilon(here, this.cloudCenter, 15000 / 6.371e6)) return;
    this.cloudCenter = here;
    this.clouds.removeAll();
    for (const p of this.decks) this.scene.primitives.remove(p);
    this.decks = [];
    const m = this.metar;
    if (!this.isLive || !m) return;
    const ground = m.elevM;
    // Seeded by position so the same place shows the same clouds; must stay positive for the generator.
    let seed = (Math.abs(Math.floor(lat * 100) * 7919 + Math.floor(lon * 100) * 104729) % 2147483646) + 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const layer of m.clouds) {
      const okta = OKTAS[layer.cover];
      const baseM = ground + layer.baseFt * 0.3048;
      // Puffy clouds: more and bigger as coverage rises, scattered over a 40 km square.
      const n = okta * 18;
      for (let i = 0; i < n; i++) {
        const dx = (rnd() - 0.5) * 40000, dy = (rnd() - 0.5) * 40000;
        const w = 900 + rnd() * 1600 * (okta / 4), hgt = w * (0.35 + rnd() * 0.25);
        const pos = Cesium.Cartesian3.fromDegrees(lon + dx / (111320 * Math.cos(lat * Math.PI / 180)), lat + dy / 110540, baseM + hgt * 0.5);
        this.clouds.add({ position: pos, scale: new Cesium.Cartesian2(w, hgt), maximumSize: new Cesium.Cartesian3(w, hgt, w * 0.7),
          slice: 0.36 + rnd() * 0.1, brightness: okta >= 6 ? 0.82 : 1 });
      }
      // Broken and overcast layers also get a solid deck, since separate puffs leave too many gaps.
      if (okta >= 6) {
        const r = Cesium.Rectangle.fromDegrees(lon - 2.5, lat - 2, lon + 2.5, lat + 2); // edge far enough to sit in the horizon haze
        this.decks.push(this.scene.primitives.add(new Cesium.Primitive({
          geometryInstances: new Cesium.GeometryInstance({ geometry: new Cesium.RectangleGeometry({ rectangle: r, height: baseM + 150, vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT }),
            attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(new Cesium.Color(0.78, 0.79, 0.82, okta >= 8 ? 0.94 : 0.7)) } }),
          appearance: new Cesium.PerInstanceColorAppearance({ translucent: true, closed: false, flat: true, faceForward: true }),
        })));
      }
    }
  }

  setMode(mode: 'live' | 'clear') { this.mode = mode; this.cloudCenter = null; }

  /** Weather set by a landing challenge, applied whatever the mode; null goes back to live METARs. */
  private forced: Metar | null = null;
  private get isLive() { return this.mode === 'live' || !!this.forced; }
  force(m: Metar | null) {
    this.forced = m;
    this.cloudCenter = null;
    if (m) { this.metar = m; this.status = `challenge ${m.wdir ?? 'VRB'}°/${m.wspd}${m.wgst ? 'G' + m.wgst : ''} kt`; }
    else this.fetchedAt = -1e9; // fetch the real METAR again
  }
}
