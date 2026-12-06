// Jet bridges that swing out and extend to the forward left door of parked aircraft (the player's
// and AI), and retract when the doors close. Bridges come from OSM aeroway=jet_bridge where mapped,
// otherwise one is generated from the terminal wall nearest each stand.
import * as Cesium from 'cesium';
import type { AirportDecor, Stand } from './airportData';

const D2R = Math.PI / 180, R = 6378137;
const FLOOR = 4.2;        // terminal-side floor height (m)
const W = 2.7, H = 2.9;   // tunnel cross-section
const SHOW_RANGE = 2500;  // m from the camera

/** A parked aircraft's door: position, the aircraft heading, and the door sill height above ground. */
export interface Dock { id: string; lat: number; lon: number; heading: number; sill: number }

interface Bridge {
  pivot: [number, number]; ground: number; enu: Cesium.Matrix4;
  rest: { hdg: number; len: number }; cur: { hdg: number; len: number; floor: number };
  target: { hdg: number; len: number; floor: number } | null;
  parts: Cesium.Primitive[]; dirty: boolean; dockId: string | null;
}

const en = (lat0: number, lon0: number, lat: number, lon: number) => [(lon - lon0) * D2R * Math.cos(lat0 * D2R) * R, (lat - lat0) * D2R * R];
const brg = (a: number, b: number, c: number, d: number) => { const [x, y] = en(a, b, c, d); return (Math.atan2(x, y) / D2R + 360) % 360; };
const dist = (a: number, b: number, c: number, d: number) => Math.hypot(...en(a, b, c, d) as [number, number]);
const move = (lat: number, lon: number, b: number, m: number): [number, number] =>
  [lat + (m * Math.cos(b * D2R)) / R / D2R, lon + (m * Math.sin(b * D2R)) / (R * Math.cos(lat * D2R)) / D2R];
const wrap180 = (d: number) => ((d % 360) + 540) % 360 - 180;

const box = Cesium.BoxGeometry.fromDimensions({ dimensions: new Cesium.Cartesian3(1, 1, 1), vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT });
const cyl = new Cesium.CylinderGeometry({ length: 1, topRadius: 0.5, bottomRadius: 0.5, slices: 16, vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT });
const part = (geometry: Cesium.Geometry | Cesium.BoxGeometry | Cesium.CylinderGeometry, color: string) => new Cesium.Primitive({
  geometryInstances: new Cesium.GeometryInstance({ geometry: geometry as any, attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.fromCssColorString(color)) } }),
  appearance: new Cesium.PerInstanceColorAppearance({ closed: true, translucent: false }),
  asynchronous: false, allowPicking: false, shadows: Cesium.ShadowMode.DISABLED,
});

export class JetBridges {
  private bridges: Bridge[] = [];
  private icao = '';
  enabled = true;

  constructor(private scene: Cesium.Scene) {}

  /** Builds the bridges for an airport. Bridges without OSM data are generated next to terminals. */
  async setAirport(icao: string, decor: AirportDecor, stands: Stand[]) {
    if (icao === this.icao) return;
    this.clear(); this.icao = icao;
    const specs: { pivot: [number, number]; hdg: number; len: number }[] = [];
    const nearTerminal = (lat: number, lon: number) => {
      let best: [number, number] | null = null, bd = Infinity;
      for (const t of decor.terminals) for (let i = 0; i + 1 < t.length; i++) {
        // Closest point on each outline edge.
        const [ax, ay] = en(lat, lon, t[i][0], t[i][1]), [bx, by] = en(lat, lon, t[i + 1][0], t[i + 1][1]);
        const dx = bx - ax, dy = by - ay, k = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
        const px = ax + dx * k, py = ay + dy * k, d = Math.hypot(px, py);
        if (d < bd) { bd = d; best = [lat + py / R / D2R, lon + px / (R * Math.cos(lat * D2R)) / D2R]; }
      }
      return best ? { p: best, d: bd } : null;
    };
    for (const b of decor.bridges) {
      if (b.length < 2) continue;
      const a = b[0], z = b[b.length - 1];
      // The end touching a terminal is the pivot; without terminals, the end further from any stand.
      const ta = nearTerminal(a[0], a[1])?.d ?? Infinity, tz = nearTerminal(z[0], z[1])?.d ?? Infinity;
      const [p, q] = ta <= tz ? [a, z] : [z, a];
      specs.push({ pivot: p, hdg: brg(p[0], p[1], q[0], q[1]), len: Math.max(8, dist(p[0], p[1], q[0], q[1])) });
    }
    // Stands with no mapped bridge nearby but a terminal wall within reach get one.
    for (const s of stands) {
      const t = nearTerminal(s.lat, s.lon);
      if (!t || t.d > 60 || t.d < 12) continue;
      if (specs.some((b) => dist(b.pivot[0], b.pivot[1], s.lat, s.lon) < 45)) continue;
      // Rotunda a few metres out from the wall, parked angled toward the left side of the stand.
      const out = brg(t.p[0], t.p[1], s.lat, s.lon);
      const pivot = move(t.p[0], t.p[1], out, 5);
      specs.push({ pivot, hdg: (out - 35 + 360) % 360, len: Math.max(9, Math.min(18, t.d * 0.45)) });
    }
    const grounds = await Cesium.sampleTerrain(this.scene.terrainProvider, 13, specs.map((s) => Cesium.Cartographic.fromDegrees(s.pivot[1], s.pivot[0]))).catch(() => null);
    if (this.icao !== icao) return;
    specs.forEach((s, i) => {
      const ground = grounds?.[i]?.height ?? 0;
      const enu = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(s.pivot[1], s.pivot[0], ground));
      const b: Bridge = {
        pivot: s.pivot, ground, enu, rest: { hdg: s.hdg, len: s.len }, cur: { hdg: s.hdg, len: s.len, floor: FLOOR - 0.4 },
        target: null, dirty: true, dockId: null,
        parts: [part(box, '#d9dde2'), part(cyl, '#b7bcc3'), part(box, '#5b6068'), part(box, '#3d4147'), part(box, '#2e3237')],
      };
      for (const p of b.parts) this.scene.primitives.add(p);
      this.bridges.push(b);
    });
  }

  clear() {
    for (const b of this.bridges) for (const p of b.parts) this.scene.primitives.remove(p);
    this.bridges = []; this.icao = '';
  }

  get count() { return this.bridges.length; }

  update(dt: number, camera: Cesium.Cartographic, docks: Dock[]) {
    const clat = camera.latitude / D2R, clon = camera.longitude / D2R;
    // Each parked aircraft gets the nearest free bridge that can reach its door.
    const taken = new Set<string>();
    for (const b of this.bridges) {
      const d = b.dockId ? docks.find((x) => x.id === b.dockId) : undefined;
      if (d) { b.target = this.reach(b, d); taken.add(d.id); }
      if (!d || !b.target) { b.dockId = null; b.target = null; }
    }
    for (const d of docks) {
      if (taken.has(d.id)) continue;
      let best: Bridge | null = null, bt: Bridge['target'] = null, bd = Infinity;
      for (const b of this.bridges) {
        if (b.dockId) continue;
        const t = this.reach(b, d);
        const far = move(b.pivot[0], b.pivot[1], b.rest.hdg, b.rest.len);
        const dd = dist(far[0], far[1], d.lat, d.lon);
        if (t && dd < bd) { best = b; bt = t; bd = dd; }
      }
      if (best) { best.dockId = d.id; best.target = bt; }
    }
    for (const b of this.bridges) {
      const vis = this.enabled && dist(b.pivot[0], b.pivot[1], clat, clon) < SHOW_RANGE;
      for (const p of b.parts) p.show = vis;
      // Swing first, then extend; retract in the opposite order.
      const goal = b.target ?? { hdg: b.rest.hdg, len: b.rest.len, floor: FLOOR - 0.4 };
      const c = b.cur, dh = wrap180(goal.hdg - c.hdg);
      const step = (v: number, to: number, rate: number) => v + Math.max(-rate * dt, Math.min(rate * dt, to - v));
      const swingFirst = b.target ? Math.abs(dh) > 2 : Math.abs(goal.len - c.len) < 0.2;
      if (Math.abs(dh) > 0.01 && (swingFirst || Math.abs(goal.len - c.len) < 0.2)) { c.hdg = (c.hdg + Math.max(-4 * dt, Math.min(4 * dt, dh)) + 360) % 360; b.dirty = true; }
      if (!b.target || Math.abs(dh) < 2) { const l = step(c.len, goal.len, 0.8); if (l !== c.len) { c.len = l; b.dirty = true; } }
      const f = step(c.floor, goal.floor, 0.3); if (f !== c.floor) { c.floor = f; b.dirty = true; }
      if (b.dirty && vis) { this.pose(b); b.dirty = false; }
    }
  }

  /** Heading, length and cab floor height that put the bridge end against the door, if it can reach. */
  private reach(b: Bridge, d: Dock) {
    // Stop just outside the fuselage, on the left of the aircraft.
    const [la, lo] = move(d.lat, d.lon, d.heading - 90, 1.3);
    const len = dist(b.pivot[0], b.pivot[1], la, lo) - 1.2;
    if (len < 6 || len > Math.max(40, b.rest.len * 2.4)) return null;
    const hdg = brg(b.pivot[0], b.pivot[1], la, lo);
    // The bridge must approach from the aircraft's left side.
    if (Math.abs(wrap180(hdg - (d.heading + 90))) > 75) return null;
    return { hdg, len, floor: d.sill };
  }

  private pose(b: Bridge) {
    const c = b.cur, M = Cesium.Matrix4, C3 = Cesium.Cartesian3;
    const yaw = (90 - c.hdg) * D2R;
    const pitch = Math.atan2(c.floor - FLOOR, c.len);
    const rot = M.fromRotation(Cesium.Matrix3.multiply(Cesium.Matrix3.fromRotationZ(yaw), Cesium.Matrix3.fromRotationY(-pitch), new Cesium.Matrix3()));
    const at = (local: Cesium.Matrix4, out: Cesium.Matrix4) => M.multiply(b.enu, local, out);
    const trs = (t: Cesium.Cartesian3, r: Cesium.Matrix4 | null, s: Cesium.Cartesian3) => {
      let m = M.fromTranslation(t);
      if (r) m = M.multiply(m, r, new M());
      return M.multiply(m, M.fromScale(s), new M());
    };
    const [tunnel, rotunda, column, leg, cab] = b.parts;
    // Tunnel: from the rotunda out along the heading, sloping to the cab floor.
    at(M.multiply(M.multiply(M.fromTranslation(new C3(0, 0, FLOOR)), rot, new M()), trs(new C3(c.len / 2, 0, H / 2), null, new C3(c.len, W, H)), new M()), tunnel.modelMatrix);
    at(trs(new C3(0, 0, FLOOR + H / 2), null, new C3(4.6, 4.6, H + 0.4)), rotunda.modelMatrix);
    at(trs(new C3(0, 0, FLOOR / 2), null, new C3(1.4, 1.4, FLOOR)), column.modelMatrix);
    // Wheeled leg two thirds of the way out, from the ground to the tunnel floor.
    const k = 0.7, lx = Math.cos(yaw) * c.len * k, ly = Math.sin(yaw) * c.len * k, lz = FLOOR + Math.sin(pitch) * c.len * k;
    at(M.multiply(trs(new C3(lx, ly, lz / 2), null, new C3(1, 1, 1)), M.multiply(M.fromRotation(Cesium.Matrix3.fromRotationZ(yaw)), M.fromScale(new C3(0.8, 3.2, lz)), new M()), new M()), leg.modelMatrix);
    // Cab: a slightly wider box at the end of the tunnel.
    at(M.multiply(M.multiply(M.fromTranslation(new C3(0, 0, FLOOR)), rot, new M()), trs(new C3(c.len + 1.0, 0, H / 2), null, new C3(2.2, W + 0.8, H + 0.3)), new M()), cab.modelMatrix);
  }
}
