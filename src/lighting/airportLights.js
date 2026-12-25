// Airport lighting, taxiway signs and street lights built from OpenStreetMap.
// Ported from the GeoFS Plus Safari extension; GeoFS hooks replaced by the options below.
// @ts-nocheck
import { overpass } from '../osm';

const FETCH_RADIUS = 8000;     // m around the aircraft

/** Overpass queries for an airport's lights and the lit roads around a position. */
export function lightQueries(lat, lon) {
  // Snap the query centre to a ~1 km grid so nearby starts reuse the same cached response.
  const qlat = Math.round(lat * 100) / 100, qlon = Math.round(lon * 100) / 100;
  const around = `(around:${FETCH_RADIUS},${qlat.toFixed(2)},${qlon.toFixed(2)})`;
  return {
    airport: `[out:json][timeout:30];way["aeroway"~"^(taxiway|runway|apron)$"]${around};out geom;`,
    // Street lights: lit through roads only (no tunnels, nothing tagged lit=no).
    roads: `[out:json][timeout:30];way["highway"~"^(motorway|trunk|primary|secondary|tertiary)(_link)?$"]["tunnel"!="yes"]["lit"!="no"]${around};out geom;`,
  };
}

export function startAirportLights({ viewer: v, Cesium, getLLA, getGroundElevation, settings = {} }) {
  const S = { signs: true, lights: 'auto', groundLight: true, roads: true, ...settings };
  const REFETCH_DISTANCE = 5000; // m moved before pulling a new area
  const MAX_FETCH_ALT = 6000;    // m, no point loading airports from cruise
  const R = 6378137;
  const log = (...a) => console.log('[lights]', ...a);

  const C = Cesium, viewer = v;

  function initScratch() {
    lastDirPos = new C.Cartesian3(NaN, NaN, NaN);
    vTmp = new C.Cartesian3(); hTmp = new C.Cartesian3(); colTmp = new C.Color(1, 1, 1, 1);
    eyeTmp = new C.Cartesian3();
    for (let i = 0; i < POOL_MAX; i++) { poolPos.push(new C.Cartesian4()); poolCol.push(new C.Cartesian4()); }
  }

  function start() {
    initScratch();
    viewer.scene.preRender.addEventListener(onPreRender);
    setInterval(tick, 2000);
    tick();
  }

  function tick() {
    try { maybeFetchAirports(); } catch (e) { log('fetch', e); }
    updateVisibility();
  }

  // ---------------------------------------------------------------- per-frame
  const strobeGroups = []; // arrays of billboards, outermost first (own collection: they change every frame)
  let night = 0;           // 0 = daylight .. 1 = full night, from the sun's elevation
  let frameNo = 0;
  function onPreRender() {
    // An exception escaping a preRender listener stops Cesium's renderer for good, so contain it.
    try { frame(); } catch (e) { if (!onPreRender.reported) { onPreRender.reported = true; log('frame error', e); } }
  }
  function frame() {
    frameNo++;
    if (frameNo % 20 === 1) night = nightFactor();
    // Dim the satellite imagery and painted runways with the sun so night looks like night.
    const mix = (day, dark) => day + (dark - day) * night;
    for (let i = 0; i < viewer.imageryLayers.length; i++) {
      const base = viewer.imageryLayers.get(i);
      base.brightness = mix(1, 0.2);
      base.contrast = mix(1, 1.05);
      base.saturation = mix(1, 0.4);
    }
    cull();
    directional();
    if (lightsOn && strobeGroups.length) {
      const t = (performance.now() % 500) / 500;
      for (const g of strobeGroups) {
        const idx = Math.floor(t * g.length);
        for (let i = 0; i < g.length; i++) g[i].show = i === idx;
      }
    }
    // Runway guard lights alternate about 48 times a minute.
    if (S.lights !== 'off' && guardGroups.length) {
      const first = (performance.now() % 1250) < 625;
      for (const [a, b] of guardGroups) {
        for (const bb of a) bb.show = first;
        for (const bb of b) bb.show = !first;
      }
    }
    updateGroundLights();
  }

  // Sun elevation at the camera, mapped to 0 (sun above 4°) .. 1 (below -8°, past civil dusk).
  function nightFactor() {
    const t = viewer.clock.currentTime;
    const toFixed = C.Transforms.computeIcrfToFixedMatrix(t) || C.Transforms.computeTemeToPseudoFixedMatrix(t);
    const sun = C.Matrix3.multiplyByVector(toFixed, C.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(t), new C.Cartesian3());
    const pos = viewer.camera.positionWC;
    const up = C.Ellipsoid.WGS84.geodeticSurfaceNormal(pos, new C.Cartesian3());
    const toSun = C.Cartesian3.normalize(C.Cartesian3.subtract(sun, pos, new C.Cartesian3()), new C.Cartesian3());
    const elev = Math.asin(C.Cartesian3.dot(up, toSun)) * 180 / Math.PI;
    const x = Math.min(1, Math.max(0, (4 - elev) / 12));
    return x * x * (3 - 2 * x);
  }

  // ---------------------------------------------------------------- data fetch
  let lastCenter = null, fetching = false, failUntil = 0, buildId = 0;
  function maybeFetchAirports() {
    if (!S.signs && S.lights === 'off') return;
    if (fetching || performance.now() < failUntil) return;
    const [lat, lon, alt] = getLLA();
    if (alt > MAX_FETCH_ALT) return;
    if (lastCenter && distM(lat, lon, lastCenter[0], lastCenter[1]) < REFETCH_DISTANCE) return;
    fetching = true;
    // The roads are fetched in parallel; if they fail the airport still builds without them.
    const { airport: q, roads: rq } = lightQueries(lat, lon);
    // Airport first: Overpass requests are queued, and the runway lights matter more than streets.
    const airportReq = overpass(q);
    const roadsReq = S.roads ? overpass(rq).catch((e) => { log('road data failed', e); return null; }) : Promise.resolve(null);
    // Build the airport as soon as its data is in, then rebuild once with street lights if they
    // arrive, so a slow road query never holds up the runway lights.
    airportReq
      .then(async (data) => {
        lastCenter = [lat, lon];
        const tb = performance.now();
        await build(data, null, lat, lon);
        log('airport build took', Math.round(performance.now() - tb), 'ms');
        const roads = await roadsReq;
        if (roads && lastCenter && lastCenter[0] === lat && lastCenter[1] === lon) await build(data, roads, lat, lon);
      })
      .catch((e) => { log('airport data failed, retrying in 20s', e); failUntil = performance.now() + 20000; })
      .finally(() => { fetching = false; });
  }

  // ---------------------------------------------------------------- geometry helpers
  const rad = (d) => d * Math.PI / 180;
  function distM(a1, o1, a2, o2) {
    const x = rad(o2 - o1) * Math.cos(rad((a1 + a2) / 2)), y = rad(a2 - a1);
    return Math.hypot(x, y) * R;
  }
  function toXY(lat0, lon0, lat, lon) { return [rad(lon - lon0) * R * Math.cos(rad(lat0)), rad(lat - lat0) * R]; }
  function toLL(lat0, lon0, x, y) { return [lat0 + (y / R) * 180 / Math.PI, lon0 + (x / (R * Math.cos(rad(lat0)))) * 180 / Math.PI]; }

  function cumulative(pts) {
    const s = [0];
    for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return s;
  }
  // Point at arc length d, with the unit tangent of its segment.
  function pointAt(pts, cum, d) {
    let i = 1;
    while (i < pts.length - 1 && cum[i] < d) i++;
    const [x1, y1] = pts[i - 1], [x2, y2] = pts[i];
    const L = cum[i] - cum[i - 1] || 1e-6;
    const t = (d - cum[i - 1]) / L;
    return { x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, ux: (x2 - x1) / L, uy: (y2 - y1) / L };
  }
  function sample(pts, step, start) {
    const cum = cumulative(pts), total = cum[cum.length - 1], out = [];
    for (let d = start; d <= total; d += step) out.push(Object.assign(pointAt(pts, cum, d), { s: d, total }));
    return out;
  }
  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }
  function lineDist(px, py, pts) {
    let m = Infinity;
    for (let i = 0; i < pts.length - 1; i++) m = Math.min(m, segDist(px, py, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]));
    return m;
  }
  const num = (v, def, lo, hi) => { const n = parseFloat(v); return Math.min(hi, Math.max(lo, isFinite(n) ? n : def)); };

  // ---------------------------------------------------------------- light definitions
  // size: px at close range. fade: [start, end] m over which the lamp fades with distance.
  // beam: how the lamp is aimed —
  //   omni  visible from everywhere (edge lights, floodlights)
  //   bi    along its axis both ways (centerlines); pow narrows the beam
  //   uni   along its axis one way only (approach, threshold, end bars)
  // pool: ground lighting it casts [r, g, b, intensity, radius m]; null for none.
  const LIGHT = {
    taxiCenter: { color: '#26ff6e', size: 9,  fade: [900, 2800],   cls: 'near', beam: 'bi',   pow: 2.5, pool: [0.3, 1, 0.5, 0.7, 6] },
    taxiEdge:   { color: '#3d74ff', size: 9,  fade: [900, 2800],   cls: 'near', beam: 'omni',           pool: [0.35, 0.5, 1, 0.7, 6] },
    rwyEdge:    { color: '#fff1d0', size: 11, fade: [3500, 9000],  cls: 'far',  beam: 'omni',           pool: [1, 0.92, 0.8, 0.6, 9] },
    rwyCenterW: { color: '#ffffff', size: 9,  fade: [1800, 5000],  cls: 'far',  beam: 'bi',   pow: 8,   pool: [1, 1, 1, 0.4, 5] },
    rwyCenterR: { color: '#ff2b2b', size: 9,  fade: [1800, 5000],  cls: 'far',  beam: 'bi',   pow: 8,   pool: [1, 0.25, 0.2, 0.4, 5] },
    tdz:        { color: '#ffffff', size: 8,  fade: [1500, 4000],  cls: 'far',  beam: 'uni',  pow: 6,   pool: [1, 1, 1, 0.35, 4] },
    threshold:  { color: '#2bff5c', size: 12, fade: [5000, 12000], cls: 'far',  beam: 'uni',  pow: 3,   pool: [0.3, 1, 0.4, 0.5, 6] },
    rwyEnd:     { color: '#ff2020', size: 11, fade: [4000, 10000], cls: 'far',  beam: 'uni',  pow: 3,   pool: [1, 0.2, 0.15, 0.5, 6] },
    approach:   { color: '#fff0c8', size: 12, fade: [6000, 14000], cls: 'far',  beam: 'uni',  pow: 3,   pool: [1, 0.92, 0.75, 0.3, 6] },
    papi:       { color: '#ffffff', size: 14, fade: [7000, 13000], cls: 'papi', beam: 'papi',           pool: null },
    guard:      { color: '#ffc400', size: 13, fade: [2500, 6000],  cls: 'guard', beam: 'uni', pow: 3, flash: true, pool: null },
    guardInset: { color: '#ffc400', size: 8,  fade: [1200, 3500],  cls: 'guard', beam: 'uni', pow: 3, flash: true, pool: null },
    road:       { color: '#ffa940', size: 8,  fade: [9000, 16000], cls: 'far',  beam: 'omni',           pool: [1, 0.68, 0.34, 0.6, 15] },
    strobe:     { color: '#ffffff', size: 26, fade: [8000, 16000], cls: 'strobe', beam: 'uni', pow: 3,  flash: true, pool: null },
    flood:      { color: '#ffb54d', size: 19, fade: [5000, 12000], cls: 'far',  beam: 'omni',           pool: [1, 0.72, 0.42, 1.2, 75] },
  };
  // Beyond these, a whole cell is skipped (slightly past the longest fade in its class).
  const RANGE = { near: 3200, far: 16000, sign: 2500 };
  const CELL_SIZE = 700; // m
  const scaleNear = () => new C.NearFarScalar(40, 1.0, 3000, 0.3);
  const scaleFar = () => new C.NearFarScalar(100, 1.0, 9000, 0.35);

  const spriteCache = {};
  function sprite(color) {
    if (spriteCache[color]) return spriteCache[color];
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.14, 'rgba(255,255,255,1)');
    grad.addColorStop(0.26, color);
    grad.addColorStop(0.45, hexA(color, 0.35));
    grad.addColorStop(1, hexA(color, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    // A data URL (not the canvas) so the billboard atlas dedupes one texture per color.
    return (spriteCache[color] = c.toDataURL());
  }
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // ---------------------------------------------------------------- sign textures
  function signCanvas(cells) {
    const H = 128, cw = cells.map((c) => 70 + 62 * c.text.length);
    const W = cw.reduce((a, b) => a + b, 0);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    let x = 0;
    cells.forEach((cell, i) => {
      const w = cw[i];
      g.fillStyle = cell.bg; g.fillRect(x, 0, w, H);
      if (cell.border) { g.strokeStyle = cell.border; g.lineWidth = 7; g.strokeRect(x + 9, 9, w - 18, H - 18); }
      g.fillStyle = cell.fg;
      g.font = 'bold 86px "Helvetica Neue", Helvetica, Arial, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(cell.text, x + w / 2, H / 2 + 4);
      x += w;
    });
    return c;
  }
  const locationCell = (t) => ({ text: t, bg: '#111', fg: '#ffd21f', border: '#ffd21f' });
  const holdCell = (t) => ({ text: t, bg: '#c8102e', fg: '#fff', border: '#fff' });

  // ---------------------------------------------------------------- scene state
  // cells: { sphere, near, far, lamps: [lamp], signs: [sign] }
  // lamp:  { bb, kind, pos, axis, up, alpha }  (pos/axis/up in world coordinates)
  let cells = [], strobeLamps = [], strobeCollection = null, lightsOn = false;
  let papiLamps = [], papiCollection = null;
  let guardLamps = [], guardGroups = [], guardCollection = null; // groups: [[lamps A], [lamps B]] flashing in turn

  function clearScene() {
    const prims = viewer.scene.primitives;
    for (const c of cells) {
      if (c.near) prims.remove(c.near);
      if (c.far) prims.remove(c.far);
      for (const s of c.signs) { prims.remove(s.face); prims.remove(s.frame); }
    }
    cells = [];
    strobeLamps = [];
    if (strobeCollection) { prims.remove(strobeCollection); strobeCollection = null; }
    if (papiCollection) { prims.remove(papiCollection); papiCollection = null; }
    papiLamps = [];
    if (guardCollection) { prims.remove(guardCollection); guardCollection = null; }
    guardLamps = []; guardGroups = [];
    strobeGroups.length = 0;
  }

  function updateVisibility() {
    const on = S.lights === 'on' || (S.lights === 'auto' && night > 0.5);
    if (on !== lightsOn && lastDirPos) lastDirPos.x = NaN; // re-aim beams on the next frame
    lightsOn = on;
  }

  // Per frame: hide every cell that is outside the view frustum or out of range, so its
  // billboards and sign draw calls are skipped entirely.
  function cull() {
    if (!cells.length && !strobeCollection) return;
    const cam = viewer.camera, pos = cam.positionWC;
    const volume = cam.frustum.computeCullingVolume(pos, cam.directionWC, cam.upWC);
    for (const c of cells) {
      const dist = Math.max(0, C.Cartesian3.distance(pos, c.sphere.center) - c.sphere.radius);
      const inView = volume.computeVisibility(c.sphere) !== C.Intersect.OUTSIDE;
      if (c.near) c.near.show = lightsOn && inView && dist < RANGE.near;
      if (c.far) c.far.show = lightsOn && inView && dist < RANGE.far;
      const signsOn = S.signs && inView && dist < RANGE.sign;
      for (const s of c.signs) { s.face.show = signsOn; s.frame.show = signsOn; }
    }
    if (strobeCollection) strobeCollection.show = lightsOn;
    if (guardCollection) guardCollection.show = S.lights !== 'off'; // guard lights run day and night
    // Real PAPIs run day and night, so ours follow the Off setting only.
    if (papiCollection) papiCollection.show = S.lights !== 'off';
  }

  // ---------------------------------------------------------------- directional beams
  // A lamp's brightness depends only on where the camera is relative to its beam, so this
  // reruns only after the camera has moved, and only for lamps in cells being drawn.
  // Scratch objects are made in initScratch(): Cesium isn't loaded yet when this file runs.
  let lastDirPos, vTmp, hTmp, colTmp;
  function beamFactor(lamp, camPos) {
    const k = LIGHT[lamp.kind];
    if (k.beam === 'omni') return 1;
    const toCam = C.Cartesian3.subtract(camPos, lamp.pos, vTmp);
    const vert = C.Cartesian3.dot(toCam, lamp.up);
    const horiz = C.Cartesian3.subtract(toCam, C.Cartesian3.multiplyByScalar(lamp.up, vert, hTmp), hTmp);
    const hl = C.Cartesian3.magnitude(horiz);
    if (hl < 1) return 1;
    let c = C.Cartesian3.dot(horiz, lamp.axis) / hl;
    if (k.beam === 'bi') c = Math.abs(c);
    else if (c <= 0) return 0;
    let f = Math.pow(c, k.pow);
    // Real fixtures have a vertical spread, so from well above (steep angles) the beam widens.
    const steep = Math.min(1, Math.max(0, (Math.atan2(vert, hl) - 0.25) / 0.6));
    return f + (1 - f) * steep;
  }
  function applyBeam(lamp, f) {
    if (Math.abs(f - lamp.alpha) < 0.02) return;
    lamp.alpha = f;
    if (LIGHT[lamp.kind].flash) { colTmp.alpha = f; lamp.bb.color = colTmp; return; }
    if (f < 0.02) { lamp.bb.show = false; return; }
    lamp.bb.show = true;
    colTmp.alpha = f;
    lamp.bb.color = colTmp;
  }
  function directional() {
    if (!cells.length) return;
    const cam = viewer.camera.positionWC;
    if (C.Cartesian3.distanceSquared(cam, lastDirPos) < 0.25) return; // moved < 0.5 m
    C.Cartesian3.clone(cam, lastDirPos);
    if (lightsOn) {
      for (const c of cells) {
        if (!((c.near && c.near.show) || (c.far && c.far.show))) continue;
        for (const lamp of c.lamps) applyBeam(lamp, beamFactor(lamp, cam));
      }
      for (const lamp of strobeLamps) applyBeam(lamp, beamFactor(lamp, cam));
    }
    if (S.lights !== 'off') {
      for (const lamp of papiLamps) applyPapi(lamp, cam);
      for (const lamp of guardLamps) applyBeam(lamp, beamFactor(lamp, cam));
    }
  }

  // A PAPI box shows white above its set angle and red below it. Its beam is narrow
  // (about +/-15 degrees either side of the approach path, under 12 degrees up), so it can
  // only be seen from the approach.
  const PAPI_RED = [1, 0.13, 0.1], PAPI_WHITE = [1, 1, 1];
  function applyPapi(lamp, camPos) {
    const toCam = C.Cartesian3.subtract(camPos, lamp.pos, vTmp);
    const vert = C.Cartesian3.dot(toCam, lamp.up);
    const horiz = C.Cartesian3.subtract(toCam, C.Cartesian3.multiplyByScalar(lamp.up, vert, hTmp), hTmp);
    const hl = Math.max(1e-3, C.Cartesian3.magnitude(horiz));
    const c = C.Cartesian3.dot(horiz, lamp.axis) / hl;
    const elev = Math.atan2(vert, hl) * 180 / Math.PI;
    const f = c <= 0 || elev > 12 || elev < -1 ? 0 : Math.pow(c, 30);
    const white = elev > lamp.angle;
    if (Math.abs(f - lamp.alpha) < 0.02 && white === lamp.white) return;
    lamp.alpha = f; lamp.white = white;
    lamp.bb.show = f >= 0.02;
    if (!lamp.bb.show) return;
    const rgb = white ? PAPI_WHITE : PAPI_RED;
    colTmp.red = rgb[0]; colTmp.green = rgb[1]; colTmp.blue = rgb[2]; colTmp.alpha = f;
    lamp.bb.color = colTmp;
    colTmp.red = colTmp.green = colTmp.blue = 1;
  }

  // ---------------------------------------------------------------- ground lighting
  // Screen-space pass: for each pixel, reconstruct its eye-space position from the depth buffer
  // and add light from the most significant nearby lamps, so pavement is dark except where
  // lamps actually light it. GeoFS uses a logarithmic depth buffer over a 1 m .. 1e10 m frustum,
  // where Cesium's perspective-depth reconstruction is pure float noise, so the log depth is
  // decoded straight to a distance and projected along the pixel's ray instead.
  const POOL_MAX = 48;
  const poolPos = [], poolCol = [];
  let poolCount = 0, poolStage = null;
  // GLSL 300 (WebGL 2): Cesium declares out_FragColor for post-process stages.
  const POOL_SHADER = `
    uniform sampler2D colorTexture;
    uniform sampler2D depthTexture;
    uniform vec4 u_pos[${POOL_MAX}];
    uniform vec4 u_col[${POOL_MAX}];
    uniform float u_count;
    uniform vec4 u_spotPos[4];   // eye-space position, w = range (m)
    uniform vec4 u_spotDir[4];   // eye-space unit direction, w = cos of the cone half-angle
    uniform vec4 u_spotCol[4];   // rgb intensity
    uniform float u_spotCount;
    uniform float u_mul;
    uniform float u_add;
    in vec2 v_textureCoordinates;
    void main() {
      vec4 color = texture(colorTexture, v_textureCoordinates);
      float raw = texture(depthTexture, v_textureCoordinates).r;
      if (raw >= 1.0 || (u_count < 0.5 && u_spotCount < 0.5)) { out_FragColor = color; return; }
      float dist = exp2(raw * czm_log2FarDepthFromNearPlusOne) - 1.0 + czm_currentFrustum.x;
      vec4 q = czm_inverseProjection * vec4(v_textureCoordinates * 2.0 - 1.0, -1.0, 1.0);
      q /= q.w;
      vec3 p = q.xyz * (dist / -q.z);
      vec3 acc = vec3(0.0);
      for (int i = 0; i < ${POOL_MAX}; i++) {
        if (float(i) >= u_count) break;
        vec3 d = u_pos[i].xyz - p;
        float r2 = u_pos[i].w * u_pos[i].w;
        float d2 = dot(d, d);
        if (d2 < r2) { float a = 1.0 - d2 / r2; acc += u_col[i].rgb * a * a; }
      }
      // Aircraft landing/taxi lights: cones with a soft edge and distance falloff.
      for (int i = 0; i < 4; i++) {
        if (float(i) >= u_spotCount) break;
        vec3 v = p - u_spotPos[i].xyz;
        float dist = length(v);
        float range = u_spotPos[i].w;
        if (dist > range || dist < 0.5) continue;
        float c = dot(v / dist, u_spotDir[i].xyz);
        float cone = smoothstep(u_spotDir[i].w, mix(u_spotDir[i].w, 1.0, 0.35), c);
        float fall = (1.0 - dist / range);
        acc += u_spotCol[i].rgb * cone * fall * fall / (1.0 + dist * dist / 2500.0);
      }
      // Multiply brings back the (night-dimmed) surface texture under the light; the small
      // additive term tints it with the lamp color.
      // The night ground is close to 0 in an 8-bit buffer, so multiplying alone can't light it.
      // The additive term gives the pool its glow and the multiply brings out what texture is left.
      acc = acc / (1.0 + acc);
      out_FragColor = vec4(color.rgb * (1.0 + acc * u_mul) + acc * u_add, color.a);
    }`;
  // Spotlights owned by other code (the aircraft's landing and taxi lights), in world space.
  let spots = [];
  const spotPos = [], spotDir = [], spotCol = [];
  let spotCount = 0;
  function updateSpots() {
    const view = viewer.camera.viewMatrix;
    spotCount = 0;
    for (const s of spots) {
      if (spotCount === 4) break;
      if (!spotPos.length) for (let i = 0; i < 4; i++) { spotPos.push(new C.Cartesian4()); spotDir.push(new C.Cartesian4()); spotCol.push(new C.Cartesian4()); }
      const i = spotCount++;
      C.Matrix4.multiplyByPoint(view, s.pos, eyeTmp);
      spotPos[i].x = eyeTmp.x; spotPos[i].y = eyeTmp.y; spotPos[i].z = eyeTmp.z; spotPos[i].w = s.range;
      C.Matrix4.multiplyByPointAsVector(view, s.dir, eyeTmp);
      C.Cartesian3.normalize(eyeTmp, eyeTmp);
      spotDir[i].x = eyeTmp.x; spotDir[i].y = eyeTmp.y; spotDir[i].z = eyeTmp.z; spotDir[i].w = s.cosHalf;
      spotCol[i].x = s.color[0]; spotCol[i].y = s.color[1]; spotCol[i].z = s.color[2];
    }
  }

  function ensurePoolStage() {
    if (poolStage) return poolStage;
    poolStage = viewer.scene.postProcessStages.add(new C.PostProcessStage({
      fragmentShader: POOL_SHADER,
      uniforms: { u_pos: () => poolPos, u_col: () => poolCol, u_count: () => poolCount,
        u_spotPos: () => spotPos, u_spotDir: () => spotDir, u_spotCol: () => spotCol, u_spotCount: () => spotCount, u_mul: () => 6 * night, u_add: () => 0.35 * night },
    }));
    return poolStage;
  }
  const poolWeight = (lamp) => 0.1 + 0.9 * lamp.alpha;
  const best = [];         // [{score, lamp}] sorted descending, at most POOL_MAX
  let eyeTmp;
  function updateGroundLights() {
    const wantPools = S.groundLight && lightsOn && cells.length > 0;
    updateSpots();
    if (night <= 0.05 || (!wantPools && !spotCount)) { if (poolStage) poolStage.enabled = false; poolCount = 0; return; }
    ensurePoolStage().enabled = true;
    if (!wantPools) { poolCount = 0; return; }
    // Choosing the brightest nearby lamps is the expensive part, so it runs every third frame;
    // their eye-space positions are refreshed every frame so pools never lag the camera.
    if (frameNo % 3 === 0 || !best.length) selectPools();
    const view = viewer.camera.viewMatrix;
    for (let i = 0; i < best.length; i++) {
      const lamp = best[i].lamp, pool = LIGHT[lamp.kind].pool;
      C.Matrix4.multiplyByPoint(view, lamp.pos, eyeTmp);
      poolPos[i].x = eyeTmp.x; poolPos[i].y = eyeTmp.y; poolPos[i].z = eyeTmp.z; poolPos[i].w = pool[4];
      const k = pool[3] * poolWeight(lamp);
      poolCol[i].x = pool[0] * k; poolCol[i].y = pool[1] * k; poolCol[i].z = pool[2] * k;
    }
    poolCount = best.length;
  }

  function selectPools() {
    const cam = viewer.camera.positionWC;
    best.length = 0;
    for (const c of cells) {
      if (!((c.near && c.near.show) || (c.far && c.far.show))) continue;
      if (C.Cartesian3.distance(cam, c.sphere.center) - c.sphere.radius > 3000) continue;
      for (const lamp of c.lamps) {
        const pool = LIGHT[lamp.kind].pool;
        if (!pool) continue;
        const d = Math.max(1, C.Cartesian3.distance(cam, lamp.pos) - pool[4]);
        // A lamp aimed away still lights the ground, but a bright pool with no visible lamp
        // looks wrong, so pools are weighted by how much of the lamp the camera sees.
        // Scoring by radius/distance (not area) keeps big distant floods from taking every
        // slot from the small taxiway lamps right around the aircraft.
        const score = poolWeight(lamp) * pool[3] * pool[4] / d;
        if (best.length === POOL_MAX && score <= best[POOL_MAX - 1].score) continue;
        let i = best.length < POOL_MAX ? best.length : POOL_MAX - 1;
        while (i > 0 && best[i - 1].score < score) { best[i] = best[i - 1]; i--; }
        best[i] = { score, lamp };
        if (best.length > POOL_MAX) best.length = POOL_MAX;
      }
    }
  }

  // ---------------------------------------------------------------- build
  async function build(data, roadData, lat0, lon0) {
    const myId = ++buildId;
    const ways = data.elements.filter((e) => e.type === 'way' && e.geometry && e.geometry.length >= 2 && e.tags);
    ways.forEach((w) => {
      w.pts = w.geometry.map((g) => toXY(lat0, lon0, g.lat, g.lon));
      w.closed = w.nodes && w.nodes[0] === w.nodes[w.nodes.length - 1];
    });
    const runways = ways.filter((w) => w.tags.aeroway === 'runway' && !w.closed && w.tags.area !== 'yes');
    const taxiways = ways.filter((w) => w.tags.aeroway === 'taxiway' && w.tags.area !== 'yes');
    const aprons = ways.filter((w) => w.tags.aeroway === 'apron' && w.closed);
    runways.forEach((w) => { w.width = num(w.tags.width, 45, 18, 80); });
    taxiways.forEach((w) => { w.width = num(w.tags.width, 18, 8, 40); });

    // node id -> ways touching it, used to find intersections and runway crossings
    const nodeWays = new Map();
    for (const w of [...runways, ...taxiways]) {
      for (const n of new Set(w.nodes)) {
        if (!nodeWays.has(n)) nodeWays.set(n, []);
        nodeWays.get(n).push(w);
      }
    }
    // spatial hash of intersection points so edge lights can leave gaps at junctions
    const JCELL = 40, junctions = new Map();
    for (const w of taxiways) {
      w.nodes.forEach((n, i) => {
        if (nodeWays.get(n).length < 2) return;
        const [x, y] = w.pts[i];
        const k = Math.floor(x / JCELL) + ',' + Math.floor(y / JCELL);
        if (!junctions.has(k)) junctions.set(k, []);
        junctions.get(k).push([x, y]);
      });
    }
    const nearJunction = (x, y, r) => {
      const cx = Math.floor(x / JCELL), cy = Math.floor(y / JCELL);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const list = junctions.get((cx + dx) + ',' + (cy + dy));
        if (list && list.some(([jx, jy]) => Math.hypot(jx - x, jy - y) < r)) return true;
      }
      return false;
    };
    const onRunway = (x, y, margin) => runways.some((r) => lineDist(x, y, r.pts) < r.width / 2 + margin);

    const lights = [];   // {x, y, kind, elev, ax, ay}  (ax, ay: beam axis, local east/north)
    const strobes = [];  // [[{x, y, ax, ay}], ...] per approach, outermost first
    const papis = [];
    const guards = [];   // [{a: [items], b: [items]}] per hold position
    const add = (x, y, kind, elev, ax, ay) => lights.push({ x, y, kind, elev: elev || 0.3, ax: ax || 0, ay: ay || 0 });

    // Runways: edge, centerline, touchdown zone, threshold/end bars, approach lighting.
    for (const r of runways) {
      const w = r.width, cum = cumulative(r.pts), Lr = cum[cum.length - 1];
      if (Lr < 300) continue;
      for (const p of sample(r.pts, 60, 0)) {
        for (const side of [1, -1]) add(p.x - p.uy * side * (w / 2 + 1.5), p.y + p.ux * side * (w / 2 + 1.5), 'rwyEdge');
      }
      if (w >= 30) {
        sample(r.pts, 30, 15).forEach((p, i) => {
          const fromEnd = Math.min(p.s, Lr - p.s);
          const red = fromEnd < 300 || (fromEnd < 900 && i % 2 === 0);
          add(p.x, p.y, red ? 'rwyCenterR' : 'rwyCenterW', 0, p.ux, p.uy);
        });
      }
      const ends = [
        { p: pointAt(r.pts, cum, 0), dir: 1 },   // dir: +1 means the runway runs along +tangent from here
        { p: pointAt(r.pts, cum, Lr), dir: -1 },
      ];
      for (const { p, dir } of ends) {
        const ux = p.ux * dir, uy = p.uy * dir;  // inbound direction (onto the runway)
        const nx = -uy, ny = ux;                 // lateral
        // Threshold, TDZ and approach lights face arriving traffic (outbound axis);
        // end bars face traffic rolling toward this end (inbound axis).
        for (let o = -w / 2 - 3; o <= w / 2 + 3; o += 3) {
          add(p.x + nx * o - ux * 3, p.y + ny * o - uy * 3, 'threshold', 0, -ux, -uy);
          add(p.x + nx * o + ux * 1, p.y + ny * o + uy * 1, 'rwyEnd', 0, ux, uy);
        }
        if (Lr >= 2400 && w >= 45) {
          for (let d = 60; d <= 900; d += 30) for (const side of [1, -1]) for (const o of [9, 10.5, 12]) {
            add(p.x + ux * d + nx * o * side, p.y + uy * d + ny * o * side, 'tdz', 0, -ux, -uy);
          }
        }
        // PAPI on the pilot's left at the aiming point: 4 boxes, inner box set highest.
        if (Lr >= 800) {
          const aim = Math.min(300, Lr * 0.18);
          [3.5, 3.17, 2.83, 2.5].forEach((angle, i) => {
            const o = w / 2 + 15 + i * 9;
            papis.push({ x: p.x + ux * aim + nx * o, y: p.y + uy * aim + ny * o, ax: -ux, ay: -uy, angle, elev: 1 });
          });
        }
        if (Lr >= 1000) {
          const len = Lr >= 1800 ? 720 : 420;
          for (let d = 30; d <= len; d += 30) {
            for (let o = -2; o <= 2; o++) add(p.x - ux * d + nx * o, p.y - uy * d + ny * o, 'approach', 0.8, -ux, -uy);
          }
          for (let o = -15; o <= 15; o += 1.5) if (Math.abs(o) > 2.5) add(p.x - ux * 300 + nx * o, p.y - uy * 300 + ny * o, 'approach', 0.8, -ux, -uy);
          const group = [];
          for (let d = len; d >= 330; d -= 30) group.push({ x: p.x - ux * d, y: p.y - uy * d, ax: -ux, ay: -uy });
          if (group.length > 1) strobes.push(group);
        }
      }
    }

    // Every taxiway gets blue edge lights with gaps at junctions and runways. Named (main)
    // taxiways also get a green centerline.
    for (const t of taxiways) {
      if ((t.tags.ref || '').trim()) {
        for (const p of sample(t.pts, 30, 7)) if (!onRunway(p.x, p.y, 4)) add(p.x, p.y, 'taxiCenter', 0, p.ux, p.uy);
      }
      for (const p of sample(t.pts, 60, 20)) {
        if (nearJunction(p.x, p.y, t.width + 15) || onRunway(p.x, p.y, 10)) continue;
        for (const side of [1, -1]) add(p.x - p.uy * side * (t.width / 2 + 1), p.y + p.ux * side * (t.width / 2 + 1), 'taxiEdge');
      }
    }

    // Aprons: high-mast floodlights around the perimeter.
    for (const a of aprons) for (const p of sample(a.pts, 160, 30)) add(p.x, p.y, 'flood', 22);

    // Runway guard lights at each hold-short position (same spot as the hold-short signs):
    // a wig-wag pair on both sides of the taxiway plus an in-pavement row across it, the two
    // halves flashing in turn, all aimed at traffic taxiing toward the runway.
    const holds = [];
    for (const t of taxiways) {
      const cum = cumulative(t.pts), total = cum[cum.length - 1];
      t.nodes.forEach((n, i) => {
        const rwy = nodeWays.get(n).find((w) => w.tags.aeroway === 'runway');
        if (!rwy) return;
        for (const dir of [-1, 1]) {
          const d = cum[i] + dir * (rwy.width / 2 + 45);
          if (d < 0 || d > total) continue;
          const p = pointAt(t.pts, cum, d);
          if (onRunway(p.x, p.y, 5) || holds.some((h) => Math.hypot(h[0] - p.x, h[1] - p.y) < 25)) continue;
          holds.push([p.x, p.y]);
          const tx = -dir * p.ux, ty = -dir * p.uy;   // direction of travel toward the runway
          const nx = -ty, ny = tx;                    // pilot's left
          const g = { a: [], b: [] };
          const put = (list, x, y, kind, elev) => list.push({ x, y, kind, elev, ax: -tx, ay: -ty });
          for (const side of [1, -1]) {
            const o = side * (t.width / 2 + 4);
            put(g.a, p.x + nx * o, p.y + ny * o, 'guard', 0.9);
            put(g.b, p.x + nx * (o + side * 0.8), p.y + ny * (o + side * 0.8), 'guard', 0.9);
          }
          let k = 0;
          for (let o = -t.width / 2 + 1.5; o <= t.width / 2 - 1.5; o += 3, k++) {
            put(k % 2 ? g.b : g.a, p.x + nx * o, p.y + ny * o, 'guardInset', 0.1);
          }
          guards.push(g);
        }
      });
    }

    // Street lights along lit roads. The spacing grows on very dense road networks so a big
    // city stays under ROAD_MAX lamps.
    const ROAD_MAX = 25000;
    const roads = roadData ? roadData.elements.filter((e) => e.type === 'way' && e.geometry && e.geometry.length >= 2) : [];
    roads.forEach((w) => { w.pts = w.geometry.map((g) => toXY(lat0, lon0, g.lat, g.lon)); });
    const roadLen = roads.reduce((a, w) => { const c = cumulative(w.pts); return a + c[c.length - 1]; }, 0);
    const roadStep = Math.max(45, roadLen / ROAD_MAX);
    for (const w of roads) {
      const off = /^(motorway|trunk)/.test(w.tags.highway) ? 7 : 5;   // poles on the right-hand verge
      for (const p of sample(w.pts, roadStep, roadStep / 2)) {
        const x = p.x + p.uy * off, y = p.y - p.ux * off;
        if (!onRunway(x, y, 30)) add(x, y, 'road', 9);
      }
    }

    // Signs: location signs before every junction, location + hold-short signs before runways.
    const signs = [];
    const placed = [];
    const clash = (text, x, y, r) => placed.some((s) => s.text === text && Math.hypot(s.x - x, s.y - y) < r);
    for (const t of taxiways) {
      const ref = (t.tags.ref || '').trim();
      if (!ref || ref.length > 5) continue;
      const cum = cumulative(t.pts), total = cum[cum.length - 1];
      t.nodes.forEach((n, i) => {
        const others = nodeWays.get(n).filter((w) => w !== t);
        if (!others.length) return;
        const rwy = others.find((w) => w.tags.aeroway === 'runway');
        if (!rwy && others.every((w) => (w.tags.ref || '') === ref)) return;
        const back = rwy ? rwy.width / 2 + 45 : 35;
        for (const dir of [-1, 1]) {
          const d = cum[i] + dir * back;
          if (d < 0 || d > total) continue;
          const p = pointAt(t.pts, cum, d);
          const tx = -dir * p.ux, ty = -dir * p.uy;      // travel direction, toward the junction
          const off = t.width / 2 + 9;
          const x = p.x - ty * off, y = p.y + tx * off;   // pilot's left
          if (onRunway(x, y, 15)) continue;
          const text = rwy ? ref + '|' + (rwy.tags.ref || '').replace('/', '-') : ref;
          if (clash(text, x, y, rwy ? 40 : 90)) continue;
          placed.push({ text, x, y });
          const cellsTxt = rwy && rwy.tags.ref ? [locationCell(ref), holdCell(rwy.tags.ref.replace('/', '-'))] : [locationCell(ref)];
          signs.push({ x, y, heading: Math.atan2(tx, ty), cells: cellsTxt });
        }
      });
    }

    // Ground heights for every lamp and sign, sampled once. Terrain-clamped billboards
    // (HeightReference) re-query the terrain for each lamp whenever a tile loads, which froze the
    // page for tens of seconds with thousands of lamps, so positions are absolute instead.
    const all = [...lights, ...signs, ...strobes.flat(), ...papis, ...guards.flatMap((g) => [...g.a, ...g.b])];
    all.forEach((it) => { const [la, lo] = toLL(lat0, lon0, it.x, it.y); it.lat = la; it.lon = lo; });
    // Airport items get full-detail terrain; street lamps are spread over 16 km, so a coarser level is enough.
    const fine = all.filter((it) => it.kind !== 'road'), coarse = all.filter((it) => it.kind === 'road');
    const fineC = fine.map((it) => C.Cartographic.fromDegrees(it.lon, it.lat));
    const coarseC = coarse.map((it) => C.Cartographic.fromDegrees(it.lon, it.lat));
    const fallback = getGroundElevation() || 0;
    try {
      await Promise.all([
        C.sampleTerrainMostDetailed(viewer.terrainProvider, fineC),
        coarseC.length ? C.sampleTerrain(viewer.terrainProvider, 12, coarseC) : null,
      ]);
    } catch (e) {
      [...fineC, ...coarseC].forEach((c) => { const h = viewer.scene.globe.getHeight(c); c.height = h === undefined ? fallback : h; });
    }
    fine.forEach((it, i) => { it.h = fineC[i].height ?? fallback; });
    coarse.forEach((it, i) => { it.h = coarseC[i].height ?? fallback; });
    if (myId !== buildId) return; // a newer area load superseded this one

    clearScene();

    // Bucket everything into square cells so whole cells can be culled.
    const groundH = getGroundElevation() || 0;
    const cellMap = new Map();
    const cellOf = (it) => {
      const cx = Math.floor(it.x / CELL_SIZE), cy = Math.floor(it.y / CELL_SIZE), k = cx + ',' + cy;
      if (!cellMap.has(k)) {
        const [la, lo] = toLL(lat0, lon0, (cx + 0.5) * CELL_SIZE, (cy + 0.5) * CELL_SIZE);
        cellMap.set(k, {
          sphere: new C.BoundingSphere(C.Cartesian3.fromDegrees(lo, la, groundH), CELL_SIZE * 0.75 + 40),
          near: null, far: null, lamps: [], signs: [],
        });
      }
      return cellMap.get(k);
    };
    const scene = viewer.scene;
    const nearScale = scaleNear(), farScale = scaleFar(), fades = {};
    const fadeFor = (k) => fades[k] || (fades[k] = new C.NearFarScalar(LIGHT[k].fade[0], 1, LIGHT[k].fade[1], 0));
    // Small pull toward the camera so lamps sitting on the pavement never sink into it.
    const eye = new C.Cartesian3(0, 0, -3);
    const makeLamp = (collection, it, kind, extra) => {
      const bb = collection.add(Object.assign({
        position: C.Cartesian3.fromDegrees(it.lon, it.lat, (it.h || 0) + (it.elev || 0.3)),
        image: sprite(LIGHT[kind].color), width: LIGHT[kind].size, height: LIGHT[kind].size,
        scaleByDistance: LIGHT[kind].cls === 'near' ? nearScale : farScale,
        translucencyByDistance: fadeFor(kind), eyeOffset: eye,
      }, extra));
      // World-space frame for beam math (east/north/up at the lamp).
      const lat = rad(it.lat), lon = rad(it.lon);
      const east = new C.Cartesian3(-Math.sin(lon), Math.cos(lon), 0);
      const north = new C.Cartesian3(-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat));
      const up = new C.Cartesian3(Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat));
      const axis = C.Cartesian3.add(C.Cartesian3.multiplyByScalar(east, it.ax || 0, east), C.Cartesian3.multiplyByScalar(north, it.ay || 0, north), new C.Cartesian3());
      return { bb, kind, pos: C.Cartesian3.fromDegrees(it.lon, it.lat, (it.h || 0) + (it.elev || 0.3)), axis, up, alpha: 1 };
    };

    for (const l of lights) {
      const cell = cellOf(l), cls = LIGHT[l.kind].cls;
      if (!cell[cls]) cell[cls] = scene.primitives.add(new C.BillboardCollection({ scene }));
      cell.lamps.push(makeLamp(cell[cls], l, l.kind));
    }
    strobeCollection = scene.primitives.add(new C.BillboardCollection({ scene }));
    for (const group of strobes) {
      const lamps = group.map((g) => makeLamp(strobeCollection, Object.assign(g, { elev: 1.2 }), 'strobe', { show: false }));
      strobeLamps.push(...lamps);
      strobeGroups.push(lamps.map((l) => l.bb));
    }
    papiCollection = scene.primitives.add(new C.BillboardCollection({ scene }));
    for (const it of papis) {
      const lamp = makeLamp(papiCollection, it, 'papi', { show: false });
      lamp.angle = it.angle; lamp.alpha = 0; lamp.white = null;
      papiLamps.push(lamp);
    }
    guardCollection = scene.primitives.add(new C.BillboardCollection({ scene }));
    for (const g of guards) {
      const mk = (it) => { const lamp = makeLamp(guardCollection, it, it.kind); guardLamps.push(lamp); return lamp.bb; };
      guardGroups.push([g.a.map(mk), g.b.map(mk)]);
    }
    for (const s of signs) cellOf(s).signs.push(buildSign(s));

    cells = [...cellMap.values()];
    lastDirPos.x = NaN; // force a beam update for the new lamps
    updateVisibility();
    cull();
    log(`built ${lights.length} lights (${roads.length} roads), ${guards.length} guard lights, ${signs.length} signs in ${cells.length} cells, ${runways.length} runways, ${taxiways.length} taxiways`);
  }

  // ---------------------------------------------------------------- signs
  const SIGN = { H: 0.95, THICK: 0.3, CENTER: 1.15 };
  // World frame at the sign's center, local +x along the travel direction so the faces are
  // perpendicular to the taxiway (Cesium heading turns local +x clockwise from east).
  function signFrame(s) {
    const origin = C.Cartesian3.fromDegrees(s.lon, s.lat, s.h + SIGN.CENTER);
    return C.Transforms.headingPitchRollToFixedFrame(origin, new C.HeadingPitchRoll(s.heading - Math.PI / 2, 0, 0));
  }
  // Geometry is built in the sign's local frame and placed with primitive.modelMatrix,
  // so re-seating a sign on new terrain is just a matrix update.
  function buildSign(s) {
    const { H, THICK, CENTER } = SIGN;
    const canvas = signCanvas(s.cells);
    const W = H * canvas.width / canvas.height;
    const fmt = C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT;
    const color = (css) => ({ color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(css)) });
    const box = (dims, t, css) => new C.GeometryInstance({
      geometry: C.BoxGeometry.fromDimensions({ dimensions: dims, vertexFormat: fmt }),
      modelMatrix: C.Matrix4.fromTranslation(t), attributes: color(css),
    });
    const m = signFrame(s);
    const frame = viewer.scene.primitives.add(new C.Primitive({
      geometryInstances: [
        box(new C.Cartesian3(THICK, W + 0.16, H + 0.16), C.Cartesian3.ZERO, '#1d1d1d'),
        box(new C.Cartesian3(0.08, 0.08, CENTER), new C.Cartesian3(0, -W / 3, -CENTER / 2), '#8a8a8a'),
        box(new C.Cartesian3(0.08, 0.08, CENTER), new C.Cartesian3(0, W / 3, -CENTER / 2), '#8a8a8a'),
      ],
      appearance: new C.PerInstanceColorAppearance({ flat: true, translucent: false }),
      modelMatrix: m, asynchronous: false, show: false,
    }));
    // Two textured faces, each rotated (not mirrored) so the text reads left-to-right from its side.
    // Matrix3 args are row-major: columns are (plane x -> width), (plane y -> up), (plane normal -> ±x).
    const faces = [new C.Matrix3(0, 0, 1, W, 0, 0, 0, H, 0), new C.Matrix3(0, 0, -1, -W, 0, 0, 0, H, 0)];
    const face = viewer.scene.primitives.add(new C.Primitive({
      geometryInstances: faces.map((rot, i) => new C.GeometryInstance({
        geometry: new C.PlaneGeometry({ vertexFormat: C.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat }),
        modelMatrix: C.Matrix4.fromRotationTranslation(rot, new C.Cartesian3(i ? -(THICK / 2 + 0.01) : THICK / 2 + 0.01, 0, 0)),
      })),
      // flat: signs are internally lit, so they should not go dark at night
      appearance: new C.MaterialAppearance({ flat: true, faceForward: false, material: C.Material.fromType('Image', { image: canvas }) }),
      modelMatrix: m, asynchronous: false, show: false,
    }));
    return { face, frame, lon: s.lon, lat: s.lat, h: s.h, heading: s.heading };
  }
  start();
  return { settings: S, refresh: tick, setSpots: (list) => { spots = list; }, get night() { return night; } };
}
