// Pushback: a tug pushes the aircraft tail-first from its stand onto the taxilane, steering the
// nosewheel, using the FDM's external pushback force. No Cesium, so the headless test can run it.
import { distM, bearingDeg, nearestNode, type AirportLayout } from './airportData';

interface SimIO { get(p: string): number; set(p: string, v: number): void }

const D2R = Math.PI / 180, R = 6378137;
const wrap180 = (d: number) => ((d % 360) + 540) % 360 - 180;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const move = (lat: number, lon: number, brg: number, m: number): [number, number] =>
  [lat + (m * Math.cos(brg * D2R)) / R / D2R, lon + (m * Math.sin(brg * D2R)) / (R * Math.cos(lat * D2R)) / D2R];
const WB: Record<string, number> = { '777-300ER': 31.2, '737-800': 15.8, A320: 12.5, c172p: 1.65 };
const STEER: Record<string, number> = { '777-300ER': 70, '737-800': 70, A320: 70, c172p: 30 };

export class Pushback {
  active = false;
  /** Path the main gear follows, tail first. */
  path: [number, number][] = [];
  private cum: number[] = [];
  along = 0;
  private fI = 0;
  /** Compass direction the tail ends up pointing along the taxilane. */
  tailBearing = 0;

  get remaining() { return Math.max(0, (this.cum[this.cum.length - 1] ?? 0) - this.along); }

  /**
   * Plans a push straight back to the taxilane, then a turn so the tail points toward
   * `tailToward` (a bearing; the aircraft then taxis off the other way). Returns false if there is
   * no taxilane behind the aircraft.
   */
  plan(L: AirportLayout, lat: number, lon: number, hdg: number, tailToward: number, acLen: number) {
    const back = (hdg + 180) % 360;
    const node = nearestNode(L, lat, lon, (n) => { const d = distM(lat, lon, n.lat, n.lon); return d > 15 && d < 180 && Math.abs(wrap180(bearingDeg(lat, lon, n.lat, n.lon) - back)) < 50; });
    if (!node) return false;
    // The edge leaving that node closest to the requested tail direction, off to one side.
    let best: { b: number; score: number } | null = null;
    for (const e of node.edges) {
      const m = L.nodes.get(e.to)!;
      const b = bearingDeg(node.lat, node.lon, m.lat, m.lon);
      if (Math.abs(wrap180(b - back)) > 150 || Math.abs(wrap180(b - back)) < 30) continue;
      const score = Math.abs(wrap180(b - tailToward));
      if (!best || score < best.score) best = { b, score };
    }
    const turnTo = best?.b ?? back;
    // Straight back until a turn radius short of the node, a curve, then along the taxilane.
    const r = Math.min(acLen * 0.45, distM(lat, lon, node.lat, node.lon) * 0.8);
    const dIn = distM(lat, lon, node.lat, node.lon);
    const pts: [number, number][] = [[lat, lon]];
    const [sl, so] = move(lat, lon, back, Math.max(0, dIn - r));
    pts.push([sl, so]);
    // Quadratic curve through the node corner.
    const [el, eo] = move(node.lat, node.lon, turnTo, r);
    for (let k = 1; k <= 8; k++) {
      const t = k / 8, a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t;
      pts.push([a * sl + b * node.lat + c * el, a * so + b * node.lon + c * eo]);
    }
    const [fl, fo] = move(el, eo, turnTo, acLen * 0.8);
    pts.push([fl, fo]);
    this.path = pts; this.cum = [0];
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + distM(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
    this.along = 0; this.fI = 0; this.active = true; this.tailBearing = turnTo;
    return true;
  }

  private pointAt(s: number): [number, number] {
    const c = this.cum, p = this.path;
    s = clamp(s, 0, c[c.length - 1]);
    let i = 0; while (i < c.length - 2 && c[i + 1] < s) i++;
    const t = (s - c[i]) / ((c[i + 1] - c[i]) || 1);
    return [p[i][0] + (p[i + 1][0] - p[i][0]) * t, p[i][1] + (p[i + 1][1] - p[i][1]) * t];
  }

  /** Pushes for one tick. Returns false once the push is over (brakes set, force off). */
  drive(dt: number, s: SimIO, acId: string) {
    if (!this.active) return false;
    const lat = s.get('position/lat-geod-deg'), lon = s.get('position/long-gc-deg'), hdg = s.get('attitude/psi-deg');
    // Progress: nearest point on the path near the last one.
    let bestD = Infinity;
    for (let k = -3; k <= 12; k++) {
      const a = this.along + k;
      if (a < 0 || a > this.cum[this.cum.length - 1]) continue;
      const [pl, po] = this.pointAt(a), d = distM(lat, lon, pl, po);
      if (d < bestD) { bestD = d; this.along = a; }
    }
    const v = s.get('velocities/vg-fps') * 0.3048;
    // Past the end of the path counts as there: along-track distance to the last point.
    const n = this.path.length, [al, ao] = this.path[n - 2], [zl, zo] = this.path[n - 1];
    const toEnd = distM(lat, lon, zl, zo) * Math.cos((bearingDeg(lat, lon, zl, zo) - bearingDeg(al, ao, zl, zo)) * D2R);
    if (this.remaining < 0.8 || toEnd < 0.8) {
      s.set('external_reactions/pushback/magnitude', 0);
      s.set('fcs/steer-cmd-norm', 0);
      s.set('fcs/left-brake-cmd-norm', 1); s.set('fcs/right-brake-cmd-norm', 1);
      if (v < 0.15) { this.active = false; return false; }
      return true;
    }
    // Reverse pure pursuit: the main gear leads, the nosewheel trails and steers.
    const wb = WB[acId] ?? 15, ld = clamp(wb * 0.8, 6, 25);
    const [tl, to] = this.pointAt(this.along + ld);
    const alpha = wrap180(bearingDeg(lat, lon, tl, to) - (hdg + 180)) * D2R;
    const delta = -Math.atan(2 * wb * Math.sin(alpha) / ld) / D2R;
    s.set('fcs/steer-cmd-norm', clamp(delta / (STEER[acId] ?? 60), -1, 1));
    // Walking pace, slowing for the end.
    const vt = Math.min(1.4, Math.sqrt(2 * 0.15 * Math.max(0, Math.min(this.remaining, toEnd))) + 0.1), err = vt - v;
    const W = s.get('inertia/weight-lbs');
    this.fI = clamp(this.fI + err * 0.02 * dt, 0, 0.04);
    s.set('external_reactions/pushback/magnitude', -W * clamp(0.022 + this.fI + err * 0.03, 0, 0.08));
    s.set('fcs/left-brake-cmd-norm', 0); s.set('fcs/right-brake-cmd-norm', 0);
    return true;
  }

  stop(s: SimIO) {
    this.active = false;
    s.set('external_reactions/pushback/magnitude', 0);
  }
}
