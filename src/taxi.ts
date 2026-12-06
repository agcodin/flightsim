// Taxi routes on the airport's taxiway graph: planning to a stand or a runway, turn-by-turn
// guidance and an auto-taxi that steers, drives and brakes the aircraft along the route.
// No Cesium here, so the headless test can run it against JSBSim.
import { runwayJoins, distM, bearingDeg, type AirportLayout, type Stand, type RunwayRef } from './airportData';

/** What the user picks; the stand stop distance is filled in for the aircraft type. */
export type TaxiTarget = { kind: 'stand'; stand: Stand } | { kind: 'runway'; rwy: RunwayRef };
export type TaxiDest = { kind: 'stand'; stand: Stand; stopBackM: number } | { kind: 'runway'; rwy: RunwayRef };
/** A route point. name is the taxiway of the leg that ends at this point. */
export interface TaxiPt { lat: number; lon: number; name: string }
export interface TaxiPlan { pts: TaxiPt[]; dest: TaxiDest; label: string; via: string[] }
interface SimIO { get(p: string): number; set(p: string, v: number): void }

const R = 6378137, D2R = Math.PI / 180;
const wrap180 = (d: number) => ((d % 360) + 540) % 360 - 180;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const move = (lat: number, lon: number, brg: number, m: number): [number, number] =>
  [lat + (m * Math.cos(brg * D2R)) / R / D2R, lon + (m * Math.sin(brg * D2R)) / (R * Math.cos(lat * D2R)) / D2R];
const named = (n: string) => !!n && n !== '?';

/** Wheelbase (m) and nosewheel limit (deg) for the steering geometry. */
const GEOMETRY: Record<string, { wb: number; steer: number }> = {
  '777-300ER': { wb: 31.2, steer: 70 }, '737-800': { wb: 15.8, steer: 70 }, A320: { wb: 12.5, steer: 70 }, c172p: { wb: 1.65, steer: 30 },
};

/** Shortest route from the aircraft to a stand or to the holding point of a runway's full-length entry. */
export function planTaxi(L: AirportLayout, lat: number, lon: number, hdg: number, dest: TaxiDest): TaxiPlan | null {
  let goal: number;
  if (dest.kind === 'stand') goal = dest.stand.node;
  else {
    const joins = runwayJoins(L, dest.rwy);
    if (!joins.length) return null;
    goal = joins[0].id;
  }
  // Enter the graph at any of the nearest few nodes; each entry costs its distance plus the turn
  // the aircraft would need to head for it.
  const starts = [...L.nodes.values()].map((n) => ({ n, d: distM(lat, lon, n.lat, n.lon) })).sort((a, b) => a.d - b.d).slice(0, 6)
    .map(({ n, d }) => { const b = d < 5 ? hdg : bearingDeg(lat, lon, n.lat, n.lon); return { id: n.id, cost: d + turnCost(wrap180(b - hdg)), brg: b }; });
  // Some stands in OSM can only be reached through a hairpin; allow one at a high cost if needed.
  const r = turnRoute(L, starts, goal, true) ?? turnRoute(L, starts, goal, false);
  if (!r) return null;
  const best = { pts: [{ lat, lon, name: '' }, ...r].filter((p, i, a) => i === 0 || distM(p.lat, p.lon, a[i - 1].lat, a[i - 1].lon) > 0.5) };
  let pts = best.pts;
  if (dest.kind === 'stand') {
    // Straight in along the lead-in line, stopping with the nose at the stand mark.
    const s = dest.stand;
    const [sl, so] = move(s.lat, s.lon, s.heading + 180, dest.stopBackM);
    pts.push({ lat: sl, lon: so, name: '' });
  } else {
    pts = trimEnd(pts, dest.rwy.widthM / 2 + 45); // hold short, clear of the runway
  }
  // Taxiway names in order, leaving out ones only crossed or used for a few metres.
  const runs: { name: string; m: number }[] = [];
  for (let i = 1; i < pts.length; i++) {
    const n = pts[i].name, d = distM(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
    if (!named(n)) continue;
    if (runs.length && runs[runs.length - 1].name === n) runs[runs.length - 1].m += d; else runs.push({ name: n, m: d });
  }
  const via: string[] = [];
  runs.forEach((r, i) => { if ((r.m >= 80 || i === runs.length - 1) && via[via.length - 1] !== r.name) via.push(r.name); });
  const label = dest.kind === 'stand' ? `gate ${dest.stand.ref}` : `runway ${dest.rwy.ident}`;
  return { pts, dest, label, via };
}

/** Extra cost (metres) for a change of heading at a junction. Airliners cannot turn back on themselves. */
function turnCost(deg: number, strict = true) {
  const a = Math.abs(deg);
  return a > 150 ? (strict ? 1e6 : 3000) : a > 110 ? 400 : a > 70 ? 40 : 0;
}

/**
 * A* over (node, arrival bearing) so the cost of each turn is known: the plain shortest path
 * happily reverses through a junction, which no aircraft can follow.
 */
function turnRoute(L: AirportLayout, starts: { id: number; cost: number; brg: number }[], goal: number, strict: boolean): TaxiPt[] | null {
  const G = L.nodes.get(goal)!;
  const h = (id: number) => { const n = L.nodes.get(id)!; return distM(n.lat, n.lon, G.lat, G.lon); };
  interface St { key: string; id: number; brg: number; g: number; f: number; prev: St | null; name: string }
  const heap: St[] = [];
  const push = (x: St) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p].f <= x.f) break; heap[i] = heap[p]; i = p; } heap[i] = x; };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1].f < heap[c].f) c++; if (heap[c].f >= last.f) break; heap[i] = heap[c]; i = c; } heap[i] = last; }
    return top;
  };
  const best = new Map<string, number>();
  for (const s of starts) push({ key: `${s.id}|start`, id: s.id, brg: s.brg, g: s.cost, f: s.cost + h(s.id), prev: null, name: '' });
  let found: St | null = null, n = 0;
  while (heap.length && n++ < 200000) {
    const cur = pop();
    if (cur.id === goal) { found = cur; break; }
    if ((best.get(cur.key) ?? Infinity) < cur.g) continue;
    const A = L.nodes.get(cur.id)!;
    for (const e of A.edges) {
      const B = L.nodes.get(e.to)!;
      const b = bearingDeg(A.lat, A.lon, B.lat, B.lon);
      const g = cur.g + e.w + turnCost(wrap180(b - cur.brg), strict);
      if (g >= 1e6) continue;
      const key = `${e.to}|${cur.id}`;
      if (g >= (best.get(key) ?? Infinity)) continue;
      best.set(key, g);
      push({ key, id: e.to, brg: b, g, f: g + h(e.to), prev: cur, name: e.name });
    }
  }
  if (!found) return null;
  const out: TaxiPt[] = [];
  for (let s: St | null = found; s; s = s.prev) { const nd = L.nodes.get(s.id)!; out.push({ lat: nd.lat, lon: nd.lon, name: s.name }); }
  return out.reverse();
}

/** Cuts m metres off the end of a path. */
function trimEnd(pts: TaxiPt[], m: number) {
  const out = pts.slice();
  while (out.length > 2) {
    const a = out[out.length - 2], b = out[out.length - 1];
    const d = distM(a.lat, a.lon, b.lat, b.lon);
    if (d > m) { const [la, lo] = move(b.lat, b.lon, bearingDeg(b.lat, b.lon, a.lat, a.lon), m); out[out.length - 1] = { ...b, lat: la, lon: lo }; break; }
    m -= d; out.pop();
  }
  return out;
}

export class TaxiRoute {
  plan: TaxiPlan | null = null;
  /** Segment the aircraft is on (pts[idx] to pts[idx + 1]) and distance along the whole route. */
  idx = 0; along = 0; crossM = 0;
  private cum: number[] = [];
  auto = false;
  guidance = '';
  /** Bumped whenever the drawn line should change. */
  version = 0;
  private thrI = 0;

  get total() { return this.cum[this.cum.length - 1] ?? 0; }
  get remaining() { return Math.max(0, this.total - this.along); }

  set(plan: TaxiPlan | null) {
    this.plan = plan; this.idx = 0; this.along = 0; this.auto = false; this.thrI = 0; this.version++;
    this.cum = [0];
    if (plan) for (let i = 1; i < plan.pts.length; i++) {
      const a = plan.pts[i - 1], b = plan.pts[i];
      this.cum.push(this.cum[i - 1] + distM(a.lat, a.lon, b.lat, b.lon));
    }
    this.guidance = plan ? `Taxi to ${plan.label}${plan.via.length ? ' via ' + plan.via.join(', ') : ''}` : '';
  }

  /** Point at distance s along the route. */
  pointAt(s: number): [number, number] {
    const p = this.plan!.pts, c = this.cum;
    s = clamp(s, 0, this.total);
    let i = this.idx;
    while (i < c.length - 2 && c[i + 1] < s) i++;
    while (i > 0 && c[i] > s) i--;
    const seg = c[i + 1] - c[i] || 1, t = (s - c[i]) / seg;
    return [p[i].lat + (p[i + 1].lat - p[i].lat) * t, p[i].lon + (p[i + 1].lon - p[i].lon) * t];
  }

  /** Projects the aircraft onto the route and updates the guidance text. */
  update(lat: number, lon: number) {
    const P = this.plan;
    if (!P || P.pts.length < 2) return;
    const p = P.pts, cosL = Math.cos(lat * D2R);
    const en = (q: TaxiPt) => [(q.lon - lon) * D2R * cosL * R, (q.lat - lat) * D2R * R];
    let best = { d: Infinity, i: this.idx, t: 0, cross: 0 };
    // Search a window ahead so a route that passes close to itself does not jump.
    for (let i = this.idx; i < Math.min(p.length - 1, this.idx + 12); i++) {
      const [ax, ay] = en(p[i]), [bx, by] = en(p[i + 1]);
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
      const t = clamp(-(ax * dx + ay * dy) / len2, 0, 1);
      const cx = ax + dx * t, cy = ay + dy * t, d = Math.hypot(cx, cy);
      if (d < best.d - 0.5) best = { d, i, t, cross: (dx * cy - dy * cx) / Math.sqrt(len2) };
    }
    if (best.i !== this.idx) this.version++;
    this.idx = best.i; this.crossM = best.cross;
    this.along = this.cum[best.i] + (this.cum[best.i + 1] - this.cum[best.i]) * best.t;
    this.guidance = this.nextInstruction();
  }

  /** Heading change at route point j, in degrees (positive is a right turn). */
  private turnAt(j: number) {
    const p = this.plan!.pts;
    return wrap180(bearingDeg(p[j].lat, p[j].lon, p[j + 1].lat, p[j + 1].lon) - bearingDeg(p[j - 1].lat, p[j - 1].lon, p[j].lat, p[j].lon));
  }

  private nextInstruction() {
    const P = this.plan!, p = P.pts;
    const rem = Math.round(this.remaining);
    if (rem < 3) return P.dest.kind === 'stand' ? `Parked at gate ${P.dest.stand.ref}` : `Holding short of runway ${P.dest.rwy.ident}`;
    let cur = p[this.idx + 1].name;
    for (let j = this.idx + 1; j < p.length - 1; j++) {
      const d = this.cum[j] - this.along, turn = this.turnAt(j), next = p[j + 1].name;
      if (d > 600) break;
      const rename = named(next) && next !== cur;
      // Sharp turns, or joining a differently named taxiway, get an instruction.
      if (Math.abs(turn) > 35 || rename) {
        const dir = Math.abs(turn) < 25 ? 'Continue' : turn < 0 ? 'Turn left' : 'Turn right';
        return `${dir} onto ${named(next) ? next : 'taxilane'} in ${Math.max(10, Math.round(d / 10) * 10)} m`;
      }
      if (named(next)) cur = next;
    }
    const end = P.dest.kind === 'stand' ? `gate ${P.dest.stand.ref}` : `hold short of ${P.dest.rwy.ident}`;
    return `${named(cur) ? cur + ', ' : ''}${end} in ${rem > 1000 ? (rem / 1000).toFixed(1) + ' km' : Math.round(rem / 10) * 10 + ' m'}`;
  }

  /** Target speed (m/s) from upcoming turns and the end of the route. */
  private targetSpeed(piston: boolean) {
    const p = this.plan!.pts, a = 0.45;
    const vmax = piston ? 6 : 9, vSharp = piston ? 2.5 : 3.5, vTurn = piston ? 3.5 : 5.5;
    let v = vmax;
    for (let j = this.idx + 1; j < p.length - 1; j++) {
      const d = this.cum[j] - this.along;
      if (d > 250) break;
      const th = Math.abs(this.turnAt(j));
      const vt = th > 70 ? vSharp : th > 35 ? vTurn : vmax;
      v = Math.min(v, Math.sqrt(vt * vt + 2 * a * Math.max(0, d - 5)));
    }
    const rem = this.remaining;
    v = Math.min(v, Math.sqrt(2 * a * Math.max(0, rem - 0.5)), rem < 40 ? 2.5 : Infinity);
    return v;
  }

  /**
   * Auto-taxi: steers toward a point ahead on the route (pure pursuit on the main gear) and holds
   * a speed for the upcoming turns. Writes steering, throttle and brakes; returns the throttle,
   * or null when it has stopped at the end.
   */
  drive(dt: number, s: SimIO, acId: string, piston: boolean, engines: number): number | null {
    if (!this.auto || !this.plan) return null;
    const lat = s.get('position/lat-geod-deg'), lon = s.get('position/long-gc-deg'), hdg = s.get('attitude/psi-deg');
    const v = s.get('velocities/vg-fps') * 0.3048;
    const geo = GEOMETRY[acId] ?? { wb: 15, steer: 60 };
    const setBrake = (b: number) => { s.set('fcs/left-brake-cmd-norm', b); s.set('fcs/right-brake-cmd-norm', b); };
    const setThr = (t: number) => { for (let e = 0; e < engines; e++) s.set(`fcs/throttle-cmd-norm[${e}]`, t); };
    if (this.remaining < 1.5) {
      setThr(0); setBrake(1); s.set('fcs/steer-cmd-norm', 0);
      if (v < 0.3) { this.auto = false; return null; }
      return 0;
    }
    // Look further ahead at speed; a longer wheelbase needs more room to turn.
    const ld = clamp(geo.wb * 0.6 + v * 1.8, piston ? 4 : 10, piston ? 14 : 40);
    const [tl, to] = this.pointAt(this.along + ld);
    const alpha = wrap180(bearingDeg(lat, lon, tl, to) - hdg) * D2R;
    // Pure pursuit uses the lookahead distance, so steering stays firm if the aircraft runs wide of the line.
    // Past 90° off the nose sin() falls again, so hold full lock toward the target instead.
    const delta = Math.abs(alpha) > Math.PI / 2 ? Math.sign(alpha) * geo.steer : Math.atan(geo.wb * 2 * Math.sin(alpha) / ld) / D2R;
    const steer = clamp(delta / geo.steer, -1, 1);
    s.set('fcs/steer-cmd-norm', steer);
    s.set('fcs/rudder-cmd-norm', 0);
    // Speed: proportional-integral throttle, brakes when well over the target. Hard over on the
    // nosewheel means a tight turn is under way, whatever the route ahead says.
    const vt = Math.min(this.targetSpeed(piston), Math.abs(steer) > 0.5 ? (piston ? 2.5 : 3.5) : Infinity), err = vt - v;
    const thrMax = piston ? 0.75 : 0.5;
    if (err < -0.8) {
      this.thrI = Math.max(0, this.thrI - dt * 0.2);
      setThr(0); setBrake(clamp(-err * 0.15, 0.05, 0.8));
      return 0;
    }
    this.thrI = clamp(this.thrI + err * (piston ? 0.04 : 0.03) * dt, 0, thrMax);
    const thr = clamp(this.thrI + err * (piston ? 0.1 : 0.06), 0, thrMax);
    setThr(thr); setBrake(0);
    return thr;
  }
}
