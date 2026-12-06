// AI arrivals and departures at the player's airport. They follow the active runway direction,
// keep spacing with every other aircraft (live, AI and the player), and refuse a runway that is
// occupied: departures hold, arrivals go around.
import { Traffic, KT, FT, move, dist, bearing, toEN, angleDiff, rad } from './types';
import type { TerrainCache } from './terrainCache';
import { route, type AirportLayout, type Stand } from '../airportData';

const GEAR_M = 5.74;
const AIRLINES = ['UAL', 'DAL', 'AAL', 'JBU', 'SWA', 'BAW', 'DLH', 'AFR', 'ACA', 'ASA', 'NKS', 'UPS', 'FDX', 'EIN', 'VIR'];
const TYPES: [string, number][] = [['B738', 0.52], ['A320', 0.52], ['A321', 0.55], ['B739', 0.54], ['E175', 0.36], ['B77W', 1.0], ['B789', 0.88], ['A333', 0.88], ['B752', 0.65]];

export interface RunwayEnd {
  ident: string; lat: number; lon: number; heading: number; lengthM: number; widthM: number;
  elev?: number; // terrain height at the threshold, filled in after sampling
}

type Phase = 'final' | 'flare' | 'rollout' | 'exit' | 'taxiIn' | 'parked' | 'pushback' | 'taxiOut' | 'enter' | 'lineup' | 'takeoff' | 'climb' | 'goaround';
type Pt = { lat: number; lon: number };
interface AI extends Traffic {
  phase: Phase; rwy: RunwayEnd; t: number; vs: number; exitDir: number; outHeading: number; along: number;
  path?: Pt[]; pi?: number; stand?: Stand; stuck?: number; departAt?: number; remain?: number;
}
const TAXI_KT = 16, TURN_KT = 7;

export interface OtherAircraft { lat: number; lon: number; alt: number; onGround: boolean; id: string }

export class AITraffic {
  aircraft = new Map<string, AI>();
  arrivalRwy: RunwayEnd | null = null;
  departureRwy: RunwayEnd | null = null;
  private lastArrival = -1e9;
  private lastDeparture = -1e9;
  private seq = 0;
  enabled = true;

  layout: AirportLayout | null = null;
  private standUse = new Map<string, string>(); // stand id -> aircraft id
  private now = 0;

  constructor(private terrain: TerrainCache) {}

  /** Airport ground layout: fills some stands with parked aircraft that later push back and depart. */
  setLayout(L: AirportLayout | null, playerNear: Pt) {
    this.layout = L;
    for (const [id, a] of this.aircraft) if (a.onGround) this.aircraft.delete(id);
    this.standUse.clear();
    if (!L) return;
    const free = L.stands.filter((st) => dist(st.lat, st.lon, playerNear.lat, playerNear.lon) > 90);
    for (let i = free.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [free[i], free[j]] = [free[j], free[i]]; }
    for (const st of free.slice(0, Math.min(26, Math.round(free.length * 0.35)))) {
      const ai = this.spawn('parked', this.departureRwy!, st.lat, st.lon, 0, 0);
      this.park(ai, st);
      ai.opacity = 1;
      ai.departAt = this.now + 30 + Math.random() * 900;
    }
  }

  private park(ai: AI, st: Stand) {
    // The stand point is the nose wheel; the model origin sits behind it.
    const back = 22 * ai.scale;
    [ai.lat, ai.lon] = move(st.lat, st.lon, st.heading + 180, back);
    ai.heading = st.heading; ai.gs = 0; ai.pitch = 0; ai.roll = 0; ai.onGround = true; ai.gearDown = true;
    ai.alt = (this.terrain.get(ai.lat, ai.lon) ?? this.elev(ai.rwy) ?? 0) + GEAR_M * ai.scale;
    ai.phase = 'parked'; ai.stand = st; ai.path = undefined;
    this.standUse.set(st.id, ai.id);
  }

  private freeStand(near: Pt, scale: number) {
    const L = this.layout; if (!L) return null;
    // Big aircraft skip stands that are tightly packed with others (likely GA or regional stands).
    const cands = L.stands.filter((st) => !this.standUse.has(st.id) && (scale < 0.7 || !/^[A-Z]?\d+[a-z]$/.test(st.ref)));
    if (!cands.length) return null;
    cands.sort((a, b) => dist(a.lat, a.lon, near.lat, near.lon) - dist(b.lat, b.lon, near.lat, near.lon));
    return cands[Math.floor(Math.random() * Math.min(12, cands.length))];
  }

  /** Taxi graph nodes lying on a runway's centreline (where taxiways join it), with distance along it. */
  private runwayNodes(r: RunwayEnd) {
    const out: { id: number; along: number }[] = [];
    if (!this.layout) return out;
    const h = rad(r.heading);
    for (const n of this.layout.nodes.values()) {
      const [e, nn] = toEN(r.lat, r.lon, n.lat, n.lon);
      const along = e * Math.sin(h) + nn * Math.cos(h), across = -e * Math.cos(h) + nn * Math.sin(h);
      if (Math.abs(across) < r.widthM / 2 + 8 && along > -60 && along < r.lengthM + 60 && n.edges.some((ed) => {
        const m = this.layout!.nodes.get(ed.to)!; const [e2, n2] = toEN(r.lat, r.lon, m.lat, m.lon);
        return Math.abs(-e2 * Math.cos(h) + n2 * Math.sin(h)) > Math.abs(across) + 15;
      })) out.push({ id: n.id, along });
    }
    return out.sort((a, b) => a.along - b.along);
  }

  private pathTo(fromNode: number, toNode: number): Pt[] | null {
    const r = this.layout && route(this.layout, fromNode, toNode);
    return r && r.length ? r : null;
  }

  /** Picks arrival and departure runways in the same direction as the player's runway. Parallels split the flows. */
  setRunways(all: RunwayEnd[], playerRunway: string) {
    const mine = all.find((r) => r.ident === playerRunway);
    if (!mine) return;
    const same = all.filter((r) => Math.abs(angleDiff(r.heading, mine.heading)) < 20);
    this.departureRwy = mine;
    this.arrivalRwy = same.find((r) => r !== mine && r.lengthM > 1800) ?? mine;
  }

  private elev(r: RunwayEnd) {
    return r.elev ?? (r.elev = this.terrain.get(r.lat, r.lon));
  }

  /** Is anything on the runway strip, or about to land on it? */
  /** AI that can occupy a runway: not parked, pushing back, or holding short in the departure queue. */
  private movers() {
    return [...this.aircraft.values()].filter((a) => a.phase !== 'parked' && a.phase !== 'pushback' && a.phase !== 'taxiOut');
  }

  private runwayBusy(r: RunwayEnd, others: OtherAircraft[], selfId: string, finalNm = 0) {
    const e0 = this.elev(r) ?? 0;
    for (const o of others) {
      if (o.id === selfId) continue;
      const ph = (o as AI).phase;
      if (ph === 'taxiOut' || ph === 'parked' || ph === 'pushback') continue; // holding short or at a gate
      const [e, n] = toEN(r.lat, r.lon, o.lat, o.lon);
      const h = rad(r.heading);
      const along = e * Math.sin(h) + n * Math.cos(h), across = -e * Math.cos(h) + n * Math.sin(h);
      const agl = o.alt - e0;
      if (Math.abs(across) < r.widthM / 2 + 35 && along > -120 && along < r.lengthM + 200 && agl < 60) return true;
      if (finalNm && Math.abs(across) < r.widthM / 2 + 120 && along < 0 && along > -finalNm * 1852 && agl < 1200) return true;
    }
    return false;
  }

  private spawn(phase: Phase, rwy: RunwayEnd, lat: number, lon: number, alt: number, gs: number): AI {
    const [type, scale] = TYPES[Math.floor(Math.random() * TYPES.length)];
    const id = 'A' + (++this.seq);
    const ai: AI = {
      id, source: 'ai', callsign: AIRLINES[Math.floor(Math.random() * AIRLINES.length)] + (100 + Math.floor(Math.random() * 3800)),
      type, scale, lat, lon, alt, heading: rwy.heading, pitch: 0, roll: 0, gs, onGround: phase === 'lineup', gearDown: true,
      opacity: 0, phase, rwy, t: 0, vs: 0, exitDir: 1, outHeading: rwy.heading, along: 0,
    };
    this.aircraft.set(id, ai);
    return ai;
  }

  private startDeparture(ai: AI, dep: RunwayEnd) {
    ai.departAt = Infinity;
    const st = ai.stand!;
    const entries = this.runwayNodes(dep);
    if (!entries.length) { ai.departAt = this.now + 600; return; }
    // Enter near the threshold so the whole runway is available.
    const entry = entries.reduce((a, b) => (Math.abs(b.along - 150) < Math.abs(a.along - 150) ? b : a));
    const path = this.pathTo(st.node, entry.id);
    if (!path) { ai.departAt = this.now + 600; return; }
    ai.path = path; ai.pi = 0; ai.rwy = dep; ai.phase = 'pushback'; ai.t = 0;
    ai.along = entry.along;
  }

  /** Steers along ai.path. Returns true at the end. Stops behind anything in the way. */
  private follow(ai: AI, dt: number, others: OtherAircraft[], maxKt = TAXI_KT, stopShortM = 0) {
    const path = ai.path!;
    let i = ai.pi ?? 0;
    // Advance past points that are close, or that ended up behind us after a wide turn.
    while (i < path.length - 1) {
      const d = dist(ai.lat, ai.lon, path[i].lat, path[i].lon);
      const behind = Math.abs(angleDiff(bearing(ai.lat, ai.lon, path[i].lat, path[i].lon), ai.heading)) > 95;
      if (d < 10 * Math.max(0.6, ai.scale) || (behind && d < 60 && ai.gs > 8)) i++; else break;
    }
    ai.pi = i;
    const tgt = path[i];
    let remain = dist(ai.lat, ai.lon, tgt.lat, tgt.lon);
    for (let k = i; k + 1 < path.length; k++) remain += dist(path[k].lat, path[k].lon, path[k + 1].lat, path[k + 1].lon);
    ai.remain = remain;
    const dEnd = dist(ai.lat, ai.lon, tgt.lat, tgt.lon) + (i < path.length - 1 ? 50 : 0);
    if (i === path.length - 1 && dEnd < 4 + stopShortM) { ai.gs = 0; return true; }
    const want = bearing(ai.lat, ai.lon, tgt.lat, tgt.lon);
    const turn = angleDiff(want, ai.heading);
    // Slow for the next corner.
    let nextTurn = 0;
    if (i + 1 < path.length) nextTurn = Math.abs(angleDiff(bearing(tgt.lat, tgt.lon, path[i + 1].lat, path[i + 1].lon), want));
    let target = Math.abs(turn) > 25 || (nextTurn > 35 && dEnd < 60) ? TURN_KT : maxKt;
    if (i === path.length - 1) target = Math.min(target, Math.max(3, (dEnd - stopShortM) / 6));
    // Keep a gap to anything ahead within a 35 degree cone.
    const gap = 55 * Math.max(0.6, ai.scale) + 15;
    let queued = false;
    for (const o of others) {
      if (o.id === ai.id || !o.onGround) continue;
      const d = dist(ai.lat, ai.lon, o.lat, o.lon);
      // Taxiing AI yield in order of remaining route length, which can never form a waiting cycle.
      const oRemain = (o as any).remain as number | undefined;
      const ahead = oRemain === undefined || oRemain < ai.remain! || (oRemain === ai.remain && o.id < ai.id);
      if (d < gap && ahead && Math.abs(angleDiff(bearing(ai.lat, ai.lon, o.lat, o.lon), ai.heading)) < 35) {
        target = 0;
        // Waiting behind someone going the same way is a queue, not a deadlock.
        const oh = (o as any).heading;
        queued = oh !== undefined && Math.abs(angleDiff(oh, ai.heading)) < 60;
        break;
      }
    }
    ai.stuck = target === 0 && !queued ? (ai.stuck ?? 0) + dt : 0;
    if ((ai.stuck ?? 0) > 45) target = 4; // break a head-on deadlock by creeping through
    ai.gs = Math.max(0, ai.gs + Math.max(-4 * dt, Math.min(1.5 * dt, target - ai.gs)));
    const rate = ai.gs > 0.5 ? Math.min(25, 300 / Math.max(5, ai.gs)) : 0;
    ai.heading = (ai.heading + Math.max(-rate * dt, Math.min(rate * dt, turn)) + 360) % 360;
    [ai.lat, ai.lon] = move(ai.lat, ai.lon, ai.heading, ai.gs * KT * dt);
    const h = this.terrain.get(ai.lat, ai.lon);
    if (h !== undefined) ai.alt = h + GEAR_M * ai.scale;
    ai.roll = 0; ai.pitch = 0;
    return false;
  }

  update(dt: number, now: number, others: OtherAircraft[]) {
    this.now = now;
    const arr = this.arrivalRwy, dep = this.departureRwy;
    if (this.enabled && arr && dep && this.elev(arr) !== undefined && this.elev(dep) !== undefined) {
      const active = [...this.aircraft.values()];
      // Arrival: spawn 9 nm out when the final is clear of everything for 4 nm around that point.
      if (now - this.lastArrival > 100 && active.filter((a) => a.phase === 'final').length < 2) {
        const [la, lo] = move(arr.lat, arr.lon, arr.heading + 180, 9 * 1852);
        const alt = this.elev(arr)! + 9 * 1852 * Math.tan(rad(3)) + 15;
        const clear = [...others, ...active].every((o) => dist(o.lat, o.lon, la, lo) > 4 * 1852 || Math.abs(o.alt - alt) > 450);
        if (clear) { this.spawn('final', arr, la, lo, alt, 170); this.lastArrival = now; }
        else this.lastArrival = now - 80; // look again in 20 s
      }
      // Departures from the gates: push back the next scheduled parked aircraft.
      if (this.layout) {
        const due = active.filter((a) => a.phase === 'parked' && (a.departAt ?? Infinity) < now);
        const taxiing = active.filter((a) => a.phase === 'pushback' || a.phase === 'taxiOut' || a.phase === 'enter').length;
        if (due.length && taxiing < 4) this.startDeparture(due[0], dep);
      }
      // Departure: line up only on an empty runway with nobody inside 3 nm on its final.
      else if (now - this.lastDeparture > 130 && !active.some((a) => a.phase === 'lineup' || a.phase === 'takeoff')) {
        if (!this.runwayBusy(dep, [...others, ...active], '', 3)) {
          const [la, lo] = move(dep.lat, dep.lon, dep.heading, 90);
          this.spawn('lineup', dep, la, lo, this.elev(dep)! + GEAR_M * 0.52, 0);
          this.lastDeparture = now;
        } else this.lastDeparture = now - 110;
      }
    }
    const ground: OtherAircraft[] = [...others, ...[...this.aircraft.values()].filter((a) => a.onGround && a.phase !== 'parked')];
    for (const ai of this.aircraft.values()) this.step(ai, dt, ai.onGround ? ground : others);
  }

  private step(ai: AI, dt: number, others: OtherAircraft[]) {
    const r = ai.rwy, e0 = this.elev(r) ?? 0, gear = GEAR_M * ai.scale;
    ai.t += dt;
    ai.opacity = Math.min(1, ai.opacity + dt * 0.5);
    const fwd = (hdg: number) => { [ai.lat, ai.lon] = move(ai.lat, ai.lon, hdg, ai.gs * KT * dt); };
    const toward = (v: number, target: number, rate: number) => v + Math.max(-rate * dt, Math.min(rate * dt, target - v));
    const tdz = move(r.lat, r.lon, r.heading, 300); // aiming point
    switch (ai.phase) {
      case 'final': {
        const d = dist(ai.lat, ai.lon, tdz[0], tdz[1]);
        ai.gs = toward(ai.gs, d > 5 * 1852 ? 170 : 142, 1.2);
        // Track the extended centerline; aim at a point ahead on it to correct drift.
        const [la, lo] = move(tdz[0], tdz[1], r.heading + 180, Math.max(0, d - 1500));
        ai.heading = toward(ai.heading, bearing(ai.lat, ai.lon, la, lo), 3);
        fwd(ai.heading);
        const target = e0 + gear + Math.max(0, d) * Math.tan(rad(3));
        ai.alt = toward(ai.alt, target, 8);
        ai.pitch = 2; ai.roll = toward(ai.roll, angleDiff(ai.heading, r.heading) * -2, 3);
        if (d < 1852 && this.runwayBusy(r, [...others, ...this.movers()], ai.id)) { ai.phase = 'goaround'; break; }
        if (ai.alt - e0 - gear < 12) ai.phase = 'flare';
        break;
      }
      case 'flare':
        ai.gs = toward(ai.gs, 135, 1.5); fwd(r.heading); ai.heading = r.heading;
        ai.alt = toward(ai.alt, e0 + gear, 1.2); ai.pitch = toward(ai.pitch, 5, 2); ai.roll = 0;
        if (ai.alt - e0 - gear < 0.2) { ai.phase = 'rollout'; ai.onGround = true; }
        break;
      case 'rollout': {
        ai.gs = toward(ai.gs, 18, 4.5); fwd(r.heading); ai.alt = e0 + gear; ai.pitch = toward(ai.pitch, 0, 2);
        if (this.layout && ai.gs < 60 && !ai.path) {
          // Pick the next taxiway joining the runway ahead, and a free gate to go to.
          const [e, n] = toEN(r.lat, r.lon, ai.lat, ai.lon);
          const along = e * Math.sin(rad(r.heading)) + n * Math.cos(rad(r.heading));
          const st = this.freeStand(ai, ai.scale);
          const all = this.runwayNodes(r);
          let exits = all.filter((x) => x.along > along + (ai.gs * KT) ** 2 / (2 * 1.6));
          // Past the last exit: backtrack to the farthest one.
          if (!exits.length && all.length) exits = [all[all.length - 1]];
          for (const x of exits) {
            const p = st && this.pathTo(x.id, st.node);
            if (p) { ai.path = p; ai.pi = 0; ai.stand = st; this.standUse.set(st.id, ai.id); break; }
          }
          if (!ai.path) ai.path = [];
        }
        if (ai.path?.length && ai.gs <= 22) {
          const p0 = ai.path[0];
          const [e, n] = toEN(ai.lat, ai.lon, p0.lat, p0.lon);
          if (e * Math.sin(rad(r.heading)) + n * Math.cos(rad(r.heading)) < 30) { ai.phase = 'taxiIn'; ai.t = 0; }
        } else if (ai.gs <= 20 && !ai.path?.length) { ai.phase = 'exit'; ai.t = 0; ai.exitDir = Math.random() < 0.5 ? 1 : -1; }
        break;
      }
      case 'taxiIn':
        if (this.follow(ai, dt, others)) {
          // Last leg: from the taxilane node straight into the stand.
          const st = ai.stand!;
          const [la, lo] = move(st.lat, st.lon, st.heading + 180, 22 * ai.scale);
          ai.path = [{ lat: la, lon: lo }]; ai.pi = 0;
          if (dist(ai.lat, ai.lon, la, lo) < 6) { this.park(ai, st); ai.departAt = this.now + 600 + Math.random() * 900; }
        }
        break;
      case 'parked':
        break;
      case 'pushback': {
        // Tug pushes the aircraft tail-first back to the taxilane, then it turns toward its route.
        const st = ai.stand!, n = this.layout!.nodes.get(st.node)!;
        const d = dist(ai.lat, ai.lon, n.lat, n.lon);
        if (ai.t < 20) break; // doors closing, engine start
        ai.gs = 2.5;
        // Nose points away from the taxilane node while the tail is pushed toward it.
        const away = bearing(n.lat, n.lon, ai.lat, ai.lon);
        ai.heading = (ai.heading + Math.max(-6 * dt, Math.min(6 * dt, angleDiff(away, ai.heading))) + 360) % 360;
        [ai.lat, ai.lon] = move(ai.lat, ai.lon, ai.heading + 180, ai.gs * KT * dt);
        const hh = this.terrain.get(ai.lat, ai.lon); if (hh !== undefined) ai.alt = hh + gear;
        if (d < 8 || ai.t > 120) {
          this.standUse.delete(st.id); ai.stand = undefined;
          ai.phase = 'taxiOut'; ai.gs = 0; ai.t = 0;
        }
        break;
      }
      case 'taxiOut': {
        // Hold short of the runway until it is clear, then enter.
        const last = ai.path![ai.path!.length - 1];
        const near = dist(ai.lat, ai.lon, last.lat, last.lon) < 120;
        const busy = near && this.runwayBusy(r, [...others, ...this.movers()], ai.id, 3);
        if (this.follow(ai, dt, others, TAXI_KT, near && busy ? 70 : 0) && !busy) {
          // On the centreline: aim down the runway.
          const [la, lo] = move(r.lat, r.lon, r.heading, ai.along + 400);
          ai.path = [{ lat: la, lon: lo }]; ai.pi = 0; ai.phase = 'enter'; ai.t = 0;
        }
        break;
      }
      case 'enter':
        if (this.follow(ai, dt, [], 8) || Math.abs(angleDiff(ai.heading, r.heading)) < 4) { ai.phase = 'lineup'; ai.t = 14; ai.gs = 0; ai.heading = r.heading; }
        break;
      case 'exit':
        // High-speed turnoff, then the aircraft fades out once clear of the runway.
        ai.heading = toward(ai.heading, r.heading + 50 * ai.exitDir, 10); fwd(ai.heading);
        ai.alt = (this.terrain.get(ai.lat, ai.lon) ?? e0) + gear;
        if (ai.t > 10) ai.opacity = Math.max(0, 1 - (ai.t - 10) / 4);
        if (ai.t > 14) this.aircraft.delete(ai.id);
        break;
      case 'lineup':
        ai.alt = e0 + gear;
        if (ai.t > 20) {
          if (!this.runwayBusy(r, [...others, ...this.movers()], ai.id, 2)) { ai.phase = 'takeoff'; ai.t = 0; }
          else ai.t = 12; // hold position, check again shortly
        }
        break;
      case 'takeoff':
        ai.gs = toward(ai.gs, 175, 3.8); fwd(r.heading);
        if (ai.gs > 150) ai.pitch = toward(ai.pitch, 9, 3);
        if (ai.gs > 160) { ai.alt += ai.gs * KT * Math.sin(rad(ai.pitch * 0.6)) * dt; ai.onGround = false; }
        else ai.alt = e0 + gear;
        if (ai.alt - e0 > 30) { ai.phase = 'climb'; ai.t = 0; ai.outHeading = r.heading + (Math.random() * 120 - 60); }
        break;
      case 'climb':
      case 'goaround': {
        ai.onGround = false;
        ai.gs = toward(ai.gs, 230, 2);
        const agl = ai.alt - e0;
        ai.vs = toward(ai.vs, agl < 7000 * FT ? 2400 * FT / 60 : 0, 3);
        ai.alt += ai.vs * dt;
        ai.pitch = toward(ai.pitch, ai.phase === 'goaround' ? 8 : 10, 2);
        if (agl > 1200 * FT) ai.gearDown = false;
        const want = agl > 1500 * FT ? ai.outHeading : r.heading;
        const d = angleDiff(want, ai.heading);
        ai.roll = toward(ai.roll, Math.max(-22, Math.min(22, d * 1.2)), 6);
        ai.heading = (ai.heading + Math.tan(rad(ai.roll)) * 9.81 / Math.max(60, ai.gs * KT) * 57.3 * dt + 360) % 360;
        fwd(ai.heading);
        if (dist(ai.lat, ai.lon, r.lat, r.lon) > 25000) this.aircraft.delete(ai.id);
        break;
      }
    }
  }
}
