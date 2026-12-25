// Real flights from ADS-B (adsb.lol, adsb.fi fallback), dead-reckoned between reports and
// blended toward each new report so positions never jump.
import { API } from '../asset';
import { Traffic, KT, FT, move, toEN, angleDiff, scaleFor, rad, deg } from './types';
import type { TerrainCache } from './terrainCache';

const POLL_MS = 6000;
const RADIUS_NM = 40;
const BLEND_S = 2.0;      // time constant for absorbing the error after a new report
const GEAR_M = 5.74;      // 777 model origin height above its wheels

interface Report { t: number; lat: number; lon: number; alt: number | null; track: number; gs: number; vr: number; onGround: boolean }
interface Live extends Traffic { rep: Report; offE: number; offN: number; offU: number; turnRate: number; lastRepAt: number }

export class LiveTraffic {
  aircraft = new Map<string, Live>();
  status = 'starting';
  private nextPoll = 0;
  private polling = false;
  /** Feet to add to pressure altitude so it reads as height above sea level (from the METAR altimeter). */
  qnhFt = 0;

  constructor(private terrain: TerrainCache) {}

  async poll(lat: number, lon: number) {
    if (!API) { this.status = 'no ADS-B proxy'; return; }
    if (this.polling || performance.now() < this.nextPoll) return;
    this.polling = true;
    this.nextPoll = performance.now() + POLL_MS;
    try {
      let list: any[] | null = null;
      for (const url of [`${API}/adsb/v2/point/${lat.toFixed(3)}/${lon.toFixed(3)}/${RADIUS_NM}`,
                         `${API}/adsbfi/api/v2/lat/${lat.toFixed(3)}/lon/${lon.toFixed(3)}/dist/${RADIUS_NM}`]) {
        try {
          const r = await fetch(url);
          if (!r.ok) continue;
          const j = await r.json();
          list = j.ac ?? j.aircraft;
          if (list) break;
        } catch { /* try fallback */ }
      }
      if (!list) { this.status = 'ADS-B unavailable'; return; }
      this.ingest(list);
      this.status = `${this.aircraft.size} live`;
    } finally { this.polling = false; }
  }

  private ingest(list: any[]) {
    const now = performance.now() / 1000;
    for (const a of list) {
      if (a.lat === undefined || a.lon === undefined || a.seen_pos > 30) continue;
      const scale = scaleFor(a.t, a.category);
      if (scale === null) continue;
      const onGround = a.alt_baro === 'ground';
      const rep: Report = {
        t: now - (a.seen_pos ?? 0), lat: a.lat, lon: a.lon,
        alt: onGround || typeof a.alt_baro !== 'number' ? null : (a.alt_baro + this.qnhFt) * FT,
        track: a.track ?? a.true_heading ?? 0, gs: a.gs ?? 0, vr: (a.baro_rate ?? a.geom_rate ?? 0) * FT / 60, onGround,
      };
      const id = 'L' + a.hex;
      let ac = this.aircraft.get(id);
      if (!ac) {
        ac = {
          id, source: 'live', callsign: (a.flight || a.r || a.hex).trim(), type: a.t || a.category || '', scale,
          lat: rep.lat, lon: rep.lon, alt: rep.alt ?? 0, heading: rep.track, pitch: 0, roll: 0, gs: rep.gs, onGround,
          gearDown: true, opacity: 0, rep, offE: 0, offN: 0, offU: 0, turnRate: 0, lastRepAt: now,
        };
        this.aircraft.set(id, ac);
      } else {
        if (rep.t <= ac.rep.t) continue;
        // Turn rate from successive tracks gives the bank angle.
        const dt = rep.t - ac.rep.t;
        if (!onGround && dt > 0.5) ac.turnRate = angleDiff(rep.track, ac.rep.track) / dt;
        // Keep the displayed position: store its error against the new prediction and decay it.
        const [pLat, pLon, pAlt] = this.predict(rep, now);
        const [e, n] = toEN(pLat, pLon, ac.lat, ac.lon);
        ac.offE = e; ac.offN = n; ac.offU = rep.alt === null || ac.onGround !== onGround ? 0 : ac.alt - (pAlt ?? ac.alt);
        if (Math.hypot(e, n) > 3000) { ac.offE = ac.offN = 0; } // a big jump is a bad report or reacquisition
        ac.rep = rep; ac.lastRepAt = now;
        ac.callsign = (a.flight || ac.callsign).trim();
      }
    }
  }

  private predict(r: Report, now: number): [number, number, number | null] {
    const dt = Math.min(20, Math.max(0, now - r.t));
    const [la, lo] = move(r.lat, r.lon, r.track, r.gs * KT * dt);
    return [la, lo, r.alt === null ? null : r.alt + r.vr * dt];
  }

  update(dt: number) {
    const now = performance.now() / 1000;
    const decay = Math.exp(-dt / BLEND_S);
    for (const [id, ac] of this.aircraft) {
      const stale = now - ac.lastRepAt;
      if (stale > 45) { this.aircraft.delete(id); continue; }
      ac.opacity = Math.min(1, Math.max(0, stale > 30 ? ac.opacity - dt : ac.opacity + dt));
      ac.offE *= decay; ac.offN *= decay; ac.offU *= decay;
      const r = ac.rep;
      const [pLat, pLon, pAlt] = this.predict(r, now);
      const [la, lo] = move(pLat, pLon, 90, ac.offE);
      [ac.lat, ac.lon] = move(la, lo, 0, ac.offN);
      ac.gs = r.gs; ac.onGround = r.onGround;
      const ground = this.terrain.get(ac.lat, ac.lon);
      const groundAlt = (ground ?? 0) + GEAR_M * ac.scale;
      if (r.onGround || pAlt === null) ac.alt = ground === undefined ? ac.alt : groundAlt;
      else ac.alt = Math.max(groundAlt, pAlt + ac.offU);
      // Heading eases toward the track; parked aircraft keep their last heading.
      if (r.gs > 3 || !r.onGround) ac.heading += angleDiff(r.track, ac.heading) * Math.min(1, dt * 2);
      ac.heading = (ac.heading + 360) % 360;
      const v = r.gs * KT;
      const targetRoll = r.onGround ? 0 : Math.max(-30, Math.min(30, deg(Math.atan(v * rad(ac.turnRate) / 9.81))));
      ac.roll += (targetRoll - ac.roll) * Math.min(1, dt * 1.5);
      const targetPitch = r.onGround ? 0 : deg(Math.atan2(r.vr, Math.max(30, v))) + 2.5;
      ac.pitch += (targetPitch - ac.pitch) * Math.min(1, dt * 1.5);
      ac.gearDown = r.onGround || (ac.alt - (ground ?? 0)) < 900 && (r.vr < 2 || ac.alt - (ground ?? 0) < 150);
    }
  }
}
