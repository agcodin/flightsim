// Sun-driven model shading plus the aircraft's own exterior lights (nav, beacons, strobes, landing/taxi).
import * as Cesium from 'cesium';

// Positions in the model frame (x forward, y left, z up, metres), measured from the 777 model.
type Kind = 'navRed' | 'navGreen' | 'tail' | 'beacon' | 'strobe' | 'landing' | 'taxi';
const LIGHTS: [Kind, number, number, number][] = [
  ['navRed', -15.4, 31.3, 1.64], ['navGreen', -15.4, -31.3, 1.64], ['tail', -42.9, 0, 1.28],
  ['beacon', 0, 0, 3.6], ['beacon', 4, 0, -3.5],
  ['strobe', -15.7, 31.5, 1.64], ['strobe', -15.7, -31.5, 1.64], ['strobe', -43.0, 0, 1.2],
  ['landing', 3.6, 3.9, -1.5], ['landing', 3.6, -3.9, -1.5], ['taxi', 25.0, 0, -3.2],
];
const COLOR: Record<Kind, string> = {
  navRed: '#ff2a1a', navGreen: '#2bff5a', tail: '#ffffff', beacon: '#ff1a10', strobe: '#ffffff', landing: '#fff6e0', taxi: '#fff6e0',
};
const SIZE: Record<Kind, number> = { navRed: 22, navGreen: 22, tail: 20, beacon: 30, strobe: 46, landing: 60, taxi: 44 };

function glow(color: string) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, '#fff'); grad.addColorStop(0.18, color); grad.addColorStop(0.45, color + '55'); grad.addColorStop(1, color + '00');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  return c;
}

export interface Spot { pos: Cesium.Cartesian3; dir: Cesium.Cartesian3; range: number; cosHalf: number; color: [number, number, number] }

// Beams in the model frame: landing lights aim 2 deg down along the nose, the taxi light wider and lower.
const BEAMS = [
  { kind: 'landing' as Kind, at: [3.6, 3.9, -1.5], dir: [1, 0.02, -0.035], range: 700, half: 11, color: [2.6, 2.5, 2.2] as [number, number, number] },
  { kind: 'landing' as Kind, at: [3.6, -3.9, -1.5], dir: [1, -0.02, -0.035], range: 700, half: 11, color: [2.6, 2.5, 2.2] as [number, number, number] },
  { kind: 'taxi' as Kind, at: [25.0, 0, -3.2], dir: [1, 0, -0.09], range: 160, half: 24, color: [1.8, 1.75, 1.6] as [number, number, number] },
];

export class AircraftLights {
  private spotList: Spot[] = BEAMS.map((b) => ({ pos: new Cesium.Cartesian3(), dir: new Cesium.Cartesian3(), range: b.range, cosHalf: Math.cos(b.half * Math.PI / 180), color: b.color }));
  private beamOn: Record<string, boolean> = {};
  /** Landing and taxi light beams in world space, for the ground-lighting shader. */
  spots(): Spot[] {
    const out: Spot[] = [];
    BEAMS.forEach((b, i) => {
      if (!this.beamOn[b.kind]) return;
      const s = this.spotList[i];
      Cesium.Matrix4.multiplyByPoint(this.model.modelMatrix, Cesium.Cartesian3.fromArray(b.at, 0, s.pos), s.pos);
      Cesium.Matrix4.multiplyByPointAsVector(this.model.modelMatrix, Cesium.Cartesian3.fromArray(b.dir, 0, s.dir), s.dir);
      out.push(s);
    });
    return out;
  }

  private bb: Cesium.BillboardCollection;
  private items: { kind: Kind; b: Cesium.Billboard }[] = [];
  private sunTimer = 0;
  day = 1; // 1 = full daylight .. 0 = night
  private lightColor = new Cesium.Cartesian3();
  private ibl = new Cesium.Cartesian2(1, 1);

  constructor(private scene: Cesium.Scene, private model: Cesium.Model, private clock: Cesium.Clock) {
    this.bb = scene.primitives.add(new Cesium.BillboardCollection({ scene }));
    for (const [kind, x, y, z] of LIGHTS) {
      const b = this.bb.add({
        position: new Cesium.Cartesian3(x, y, z), image: glow(COLOR[kind]), width: SIZE[kind], height: SIZE[kind],
        scaleByDistance: new Cesium.NearFarScalar(50, 1, 8000, 0.25),
        // Slightly in front of the fuselage so the airframe doesn't hide its own lights.
        eyeOffset: new Cesium.Cartesian3(0, 0, -1.5),
      });
      this.items.push({ kind, b });
    }
  }

  /** Daylight factor from the sun's elevation at a point: 1 above +4 deg, 0 below -8 deg. */
  static daylight(time: Cesium.JulianDate, pos: Cesium.Cartesian3) {
    const toFixed = Cesium.Transforms.computeIcrfToFixedMatrix(time) ?? Cesium.Transforms.computeTemeToPseudoFixedMatrix(time);
    const sun = Cesium.Matrix3.multiplyByVector(toFixed, Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(time), new Cesium.Cartesian3());
    const up = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(pos, new Cesium.Cartesian3());
    const toSun = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(sun, pos, sun), sun);
    const elev = Math.asin(Cesium.Cartesian3.dot(up, toSun)) * 180 / Math.PI;
    const x = Math.min(1, Math.max(0, (elev + 8) / 12));
    return x * x * (3 - 2 * x);
  }

  update(dt: number, pos: Cesium.Cartesian3, s: { ias: number; onGround: boolean; gearDown: boolean; enginesOn: boolean }) {
    if ((this.sunTimer -= dt) <= 0) {
      this.sunTimer = 1;
      this.day = AircraftLights.daylight(this.clock.currentTime, pos);
      // Sun light fades to nothing at night; image-based (sky) light keeps a faint ambient so the shape still reads.
      const k = 2 * this.day;
      this.model.lightColor = Cesium.Cartesian3.fromElements(k, k, k, this.lightColor);
      const amb = 0.06 + 0.94 * this.day;
      this.ibl.x = this.ibl.y = amb;
      this.model.imageBasedLighting.imageBasedLightingFactor = this.ibl;
    }
    this.bb.modelMatrix = this.model.modelMatrix;
    const t = performance.now();
    const beaconOn = s.enginesOn && t % 1200 < 120;
    const strobeOn = (!s.onGround || s.ias > 40) && t % 1300 < 60;
    const landingOn = !s.onGround || s.ias > 40;
    const taxiOn = s.gearDown && s.onGround && s.ias > 2;
    this.beamOn.landing = landingOn; this.beamOn.taxi = taxiOn;
    // Steady lights are hard to see in daylight; flashes stay visible.
    const steady = 0.15 + 0.85 * (1 - this.day);
    for (const { kind, b } of this.items) {
      let on = true, a = steady;
      if (kind === 'beacon') { on = beaconOn; a = 1; }
      else if (kind === 'strobe') { on = strobeOn; a = 1; }
      else if (kind === 'landing') on = landingOn;
      else if (kind === 'taxi') on = taxiOn;
      b.show = on;
      if (on && b.color.alpha !== a) b.color = Cesium.Color.WHITE.withAlpha(a);
    }
  }
}
