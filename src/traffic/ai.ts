// AI arrivals and departures at the player's airport. They follow the active runway direction,
// keep spacing with every other aircraft (live, AI and the player), and refuse a runway that is
// occupied: departures hold, arrivals go around.
import { Traffic, KT, FT, move, dist, bearing, toEN, angleDiff, rad } from './types';
import type { TerrainCache } from './terrainCache';

const GEAR_M = 5.74;
const AIRLINES = ['UAL', 'DAL', 'AAL', 'JBU', 'SWA', 'BAW', 'DLH', 'AFR', 'ACA', 'ASA', 'NKS', 'UPS', 'FDX', 'EIN', 'VIR'];
const TYPES: [string, number][] = [['B738', 0.52], ['A320', 0.52], ['A321', 0.55], ['B739', 0.54], ['E175', 0.36], ['B77W', 1.0], ['B789', 0.88], ['A333', 0.88], ['B752', 0.65]];

export interface RunwayEnd {
  ident: string; lat: number; lon: number; heading: number; lengthM: number; widthM: number;
  elev?: number; // terrain height at the threshold, filled in after sampling
}

type Phase = 'final' | 'flare' | 'rollout' | 'exit' | 'lineup' | 'takeoff' | 'climb' | 'goaround';
interface AI extends Traffic { phase: Phase; rwy: RunwayEnd; t: number; vs: number; exitDir: number; outHeading: number; along: number }

export interface OtherAircraft { lat: number; lon: number; alt: number; onGround: boolean; id: string }

export class AITraffic {
  aircraft = new Map<string, AI>();
  arrivalRwy: RunwayEnd | null = null;
  departureRwy: RunwayEnd | null = null;
  private lastArrival = -1e9;
  private lastDeparture = -1e9;
  private seq = 0;
  enabled = true;

  constructor(private terrain: TerrainCache) {}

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
  private runwayBusy(r: RunwayEnd, others: OtherAircraft[], selfId: string, finalNm = 0) {
    const e0 = this.elev(r) ?? 0;
    for (const o of others) {
      if (o.id === selfId) continue;
      const [e, n] = toEN(r.lat, r.lon, o.lat, o.lon);
      const h = rad(r.heading);
      const along = e * Math.sin(h) + n * Math.cos(h), across = -e * Math.cos(h) + n * Math.sin(h);
      const agl = o.alt - e0;
      if (Math.abs(across) < r.widthM / 2 + 35 && along > -120 && along < r.lengthM + 200 && agl < 60) return true;
      if (finalNm && Math.abs(across) < 400 && along < 0 && along > -finalNm * 1852 && agl < 1200) return true;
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

  update(dt: number, now: number, others: OtherAircraft[]) {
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
      // Departure: line up only on an empty runway with nobody inside 3 nm on its final.
      if (now - this.lastDeparture > 130 && !active.some((a) => a.phase === 'lineup' || a.phase === 'takeoff')) {
        if (!this.runwayBusy(dep, [...others, ...active], '', 3)) {
          const [la, lo] = move(dep.lat, dep.lon, dep.heading, 90);
          this.spawn('lineup', dep, la, lo, this.elev(dep)! + GEAR_M * 0.52, 0);
          this.lastDeparture = now;
        } else this.lastDeparture = now - 110;
      }
    }
    for (const ai of this.aircraft.values()) this.step(ai, dt, others);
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
        if (d < 1852 && this.runwayBusy(r, [...others, ...this.aircraft.values()], ai.id)) { ai.phase = 'goaround'; break; }
        if (ai.alt - e0 - gear < 12) ai.phase = 'flare';
        break;
      }
      case 'flare':
        ai.gs = toward(ai.gs, 135, 1.5); fwd(r.heading); ai.heading = r.heading;
        ai.alt = toward(ai.alt, e0 + gear, 1.2); ai.pitch = toward(ai.pitch, 5, 2); ai.roll = 0;
        if (ai.alt - e0 - gear < 0.2) { ai.phase = 'rollout'; ai.onGround = true; }
        break;
      case 'rollout':
        ai.gs = toward(ai.gs, 18, 4.5); fwd(r.heading); ai.alt = e0 + gear; ai.pitch = toward(ai.pitch, 0, 2);
        if (ai.gs <= 20) { ai.phase = 'exit'; ai.t = 0; ai.exitDir = Math.random() < 0.5 ? 1 : -1; }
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
          if (!this.runwayBusy(r, [...others, ...this.aircraft.values()], ai.id, 2)) { ai.phase = 'takeoff'; ai.t = 0; }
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
