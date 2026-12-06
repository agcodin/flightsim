// Air traffic control: ground, tower, departure and approach for the player, with readbacks and
// speech. Clearances drive the rest of the sim: taxi clearances plan the taxi route, approach
// clearances tune the ILS, and the autopilot can follow assigned headings and altitudes.
import type { Metar } from './weather';
import type { Traffic } from './traffic/types';
import type { AirportLayout, Stand } from './airportData';
import type { TaxiRoute, TaxiTarget } from './taxi';
import type { Autopilot } from './autopilot';
import type { IlsTarget } from './nav';

export interface RunwayEnd { ident: string; lat: number; lon: number; heading: number; lengthM: number; widthM: number; elevFt: number }
export interface AtcCtx {
  get(p: string): number;
  /** Airport the aircraft is at, or the nearest one. */
  airport(): string;
  /** Airports within range for an approach, nearest first. */
  nearbyAirports(lat: number, lon: number): { icao: string; name: string; city: string }[];
  ends(icao: string): Promise<RunwayEnd[]>;
  layout(icao: string): AirportLayout | undefined;
  metar(): Metar | null;
  traffic(): Traffic[];
  /** Runway the AI traffic is using at this airport, if any. */
  activeRunway(icao: string): string | null;
  taxi: TaxiRoute;
  taxiTo(t: TaxiTarget | null): string | null;
  tuneIls(t: IlsTarget | null): void;
  ap: Autopilot;
  piston(): boolean;
  /** Feet the gear sits above the ground (so AGL can be measured from the wheels). */
  gearAglFt(): number;
  atStand(): boolean;
  pushing(): boolean;
  pushback(tailToward: number): { err?: string; tail?: number };
}

type Phase = 'ground' | 'taxiOut' | 'ready' | 'takeoff' | 'departure' | 'enroute' | 'approach' | 'landing' | 'landed' | 'taxiIn';
export interface AtcLine { from: 'atc' | 'pilot'; station: string; text: string }
export interface AtcOption { id: string; label: string }

const D2R = Math.PI / 180, R = 6378137;
const DIG = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
const PHON: Record<string, string> = { A: 'Alpha', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf', H: 'Hotel', I: 'India', J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike', N: 'November', O: 'Oscar', P: 'Papa', Q: 'Quebec', R: 'Romeo', S: 'Sierra', T: 'Tango', U: 'Uniform', V: 'Victor', W: 'Whiskey', X: 'X-ray', Y: 'Yankee', Z: 'Zulu' };
const wrap180 = (d: number) => ((d % 360) + 540) % 360 - 180;
const dist = (a: number, b: number, c: number, d: number) => Math.hypot((d - b) * D2R * Math.cos(((a + c) / 2) * D2R), (c - a) * D2R) * R;
const brg = (a: number, b: number, c: number, d: number) => (Math.atan2((d - b) * Math.cos(((a + c) / 2) * D2R), c - a) / D2R + 360) % 360;
const move = (lat: number, lon: number, b: number, m: number): [number, number] =>
  [lat + (m * Math.cos(b * D2R)) / R / D2R, lon + (m * Math.sin(b * D2R)) / (R * Math.cos(lat * D2R)) / D2R];

// ---- phraseology: each piece has a written form and a spoken form ----
type Piece = string | { t: string; s: string };
const digits = (n: number | string, pad = 0) => String(n).padStart(pad, '0').split('').map((c) => DIG[+c] ?? c).join(' ');
const rwy = (id: string): Piece => ({ t: id, s: digits(id.replace(/\D/g, ''), 2) + ({ L: ' left', R: ' right', C: ' center' }[id.slice(-1)] ?? '') });
const twy = (n: string): Piece => ({ t: n, s: /^[A-Z]{1,2}\d*$/.test(n) ? n.replace(/[A-Z]/g, (c) => PHON[c] + ' ').replace(/(\d+)/, (d) => digits(d)).trim() : n });
const hdg = (h: number): Piece => { const v = (Math.round(h / 5) * 5 + 359) % 360 + 1; return { t: String(v).padStart(3, '0'), s: digits(v, 3) }; };
const alt = (ft: number): { t: string; s: string } => {
  const th = Math.floor(ft / 1000), hu = Math.round((ft % 1000) / 100);
  return { t: String(ft), s: [th && `${digits(th)} thousand`, hu && `${DIG[hu]} hundred`].filter(Boolean).join(' ') };
};
const wind = (m: Metar | null): Piece => {
  if (!m || m.wspd < 3) return { t: 'wind calm', s: 'wind calm' };
  const d = m.wdir === null ? 'variable' : String(Math.round(m.wdir / 10) * 10).padStart(3, '0');
  return { t: `wind ${d} at ${m.wspd}${m.wgst ? ' gusting ' + m.wgst : ''}`, s: `wind ${m.wdir === null ? 'variable' : digits(d)} at ${digits(m.wspd)}${m.wgst ? ' gusting ' + digits(m.wgst) : ''}` };
};
function say(...parts: Piece[]) {
  return { text: parts.map((p) => (typeof p === 'string' ? p : p.t)).join(''), speech: parts.map((p) => (typeof p === 'string' ? p : p.s)).join('') };
}
const list = (names: string[]) => names.flatMap((n, i) => (i ? [' ', twy(n)] : [twy(n)]));

/** Radio voices: one for controllers, a different one for the pilot. */
class Voices {
  enabled = true;
  private atc: SpeechSynthesisVoice | null = null;
  private pilot: SpeechSynthesisVoice | null = null;
  private pick() {
    const v = typeof speechSynthesis === 'undefined' ? [] : speechSynthesis.getVoices().filter((x) => x.lang.startsWith('en'));
    if (!v.length) return;
    const by = (names: string[]) => names.map((n) => v.find((x) => x.name.includes(n))).find(Boolean) ?? null;
    this.atc = by(['Samantha', 'Google US English', 'Allison', 'Ava']) ?? v.find((x) => x.lang === 'en-US') ?? v[0];
    this.pilot = by(['Daniel', 'Google UK English Male', 'Alex', 'Fred', 'Tom']) ?? v.find((x) => x !== this.atc) ?? v[0];
  }
  /** Speaks and resolves when done (or right away when muted). */
  speak(text: string, who: 'atc' | 'pilot'): Promise<void> {
    if (!this.enabled || typeof speechSynthesis === 'undefined') return Promise.resolve();
    if (!this.atc) this.pick();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = who === 'atc' ? this.atc : this.pilot;
    u.rate = who === 'atc' ? 1.12 : 1.05; u.pitch = who === 'atc' ? 1 : 0.9;
    return new Promise((res) => {
      // Some engines never fire onend; give up after a generous estimate.
      const t = setTimeout(res, 2000 + text.length * 120);
      u.onend = u.onerror = () => { clearTimeout(t); res(); };
      speechSynthesis.speak(u);
    });
  }
}

export class Atc {
  log: AtcLine[] = [];
  callsign = 'Skyline 214';
  /** Copy assigned headings and altitudes into the autopilot when it is engaged. */
  apFollows = true;
  voices = new Voices();
  phase: Phase = 'ground';
  onChange: () => void = () => {};
  private runway: RunwayEnd | null = null;
  private apt = '';
  private ends = new Map<string, RunwayEnd[]>();
  private busy = false;
  private t = 0;
  private waitT = 0;
  private vectorHdg = 0;
  private assignedAlt = 0;
  private pending: ReturnType<typeof setTimeout>[] = [];
  private gen = 0;

  constructor(private c: AtcCtx) {}

  /** Resets for a new placement. */
  reset(kind: 'gate' | 'runway' | 'air', airport: string, runwayIdent = '') {
    for (const p of this.pending) clearTimeout(p);
    this.pending = []; this.busy = false; this.gen++;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    this.apt = airport; this.waitT = 0;
    this.phase = kind === 'air' ? 'enroute' : kind === 'runway' ? 'ready' : 'ground';
    this.runway = null;
    this.loadEnds(airport).then((e) => { if (kind === 'runway') this.runway = e.find((r) => r.ident === runwayIdent) ?? null; });
    this.onChange();
  }

  private loadEnds(icao: string) {
    return this.c.ends(icao).then((e) => { this.ends.set(icao, e); return e; });
  }

  private facility(kind: 'Ground' | 'Tower' | 'Departure' | 'Approach' | 'Weather') {
    const a = this.c.nearbyAirports(this.c.get('position/lat-geod-deg'), this.c.get('position/long-gc-deg')).find((x) => x.icao === this.apt);
    const name = (a?.city || a?.name || this.apt).replace(/\b(International|Intl|Regional|Municipal|Airport|Field)\b.*$/i, '').trim() || this.apt;
    return `${name} ${kind}`;
  }

  private csPiece(): Piece {
    const cs = this.callsign.trim();
    // "N172SP" style registrations are read phonetically, airline callsigns as words and digits.
    const s = /^[A-Z]{1,2}\d/.test(cs) && !cs.includes(' ')
      ? cs.split('').map((ch) => PHON[ch] ?? DIG[+ch] ?? ch).join(' ')
      : cs.replace(/\d+/g, (d) => digits(d));
    return { t: cs, s };
  }

  /** Pilot transmission, then the controller's reply after a pause, then an optional readback. */
  private async exchange(station: string, pilot: Piece[] | null, reply: Piece[], readback?: Piece[], after?: () => void) {
    const gen = ++this.gen;
    this.busy = true; this.onChange();
    const live = () => gen === this.gen;
    const wait = (ms: number) => new Promise<void>((res) => { this.pending.push(setTimeout(res, ms)); });
    const emit = async (from: 'atc' | 'pilot', parts: Piece[]) => {
      const m = say(...parts);
      this.log.push({ from, station, text: m.text });
      if (this.log.length > 60) this.log.shift();
      this.onChange();
      await this.voices.speak(m.speech, from);
    };
    if (pilot) { await emit('pilot', [...pilot, ', ', this.csPiece()]); await wait(700); if (!live()) return; }
    const reply$ = emit('atc', [this.csPiece(), ', ', ...reply]);
    after?.();
    await reply$; if (!live()) return;
    if (readback) { await wait(500); if (!live()) return; await emit('pilot', [...readback, ', ', this.csPiece()]); if (!live()) return; }
    this.busy = false; this.onChange();
  }

  /** Requests the pilot can make right now. */
  options(): AtcOption[] {
    if (this.busy) return [];
    const s = this.state();
    const o: AtcOption[] = [];
    // Airborne is judged by height, so a bounce on placement does not offer an approach.
    if (s.onGround || s.agl < 30) {
      if (this.phase === 'ground' && this.c.pushing()) return o;
      if (this.phase === 'ground' && this.c.atStand()) o.push({ id: 'pushback', label: 'Request pushback' });
      if (this.phase === 'ground') o.push({ id: 'taxiOut', label: 'Request taxi for departure' });
      // The route can start on the runway: it leaves by the nearest exit ahead.
      if (this.phase === 'landed' && s.gs < 35) o.push({ id: 'taxiIn', label: 'Request taxi to gate' });
      if (this.phase === 'taxiOut' && s.gs < 5) o.push({ id: 'ready', label: `Ready for departure${this.runway ? ', runway ' + this.runway.ident : ''}` });
      if ((this.phase === 'ready' || this.phase === 'ground') && s.onRunway && s.gs < 5) o.push({ id: 'takeoff', label: 'Request takeoff clearance' });
    } else {
      if (this.phase !== 'approach' && this.phase !== 'landing') {
        for (const a of this.c.nearbyAirports(s.lat, s.lon).slice(0, 3)) o.push({ id: 'approach:' + a.icao, label: `Request ILS approach, ${a.city || a.name} (${a.icao})` });
      }
      if (this.phase === 'approach' || this.phase === 'landing') o.push({ id: 'cancel', label: 'Cancel approach' });
    }
    o.push({ id: 'weather', label: 'Request weather' });
    return o;
  }

  private state() {
    const g = this.c.get;
    const lat = g('position/lat-geod-deg'), lon = g('position/long-gc-deg');
    const onGround = g('gear/unit[1]/WOW') > 0 || g('gear/unit[2]/WOW') > 0;
    const gs = g('velocities/vg-fps') * 0.5925;
    const agl = g('position/h-agl-ft') - this.c.gearAglFt();
    const ends = this.ends.get(this.apt) ?? [];
    const on = ends.find((e) => this.inRunway(e, lat, lon, 0));
    return { lat, lon, onGround, gs, agl, onRunway: !!on, runwayHere: on, hdg: (g('attitude/psi-deg') + 360) % 360, altFt: g('position/h-sl-ft') };
  }

  private inRunway(e: RunwayEnd, lat: number, lon: number, pad: number) {
    const b = brg(e.lat, e.lon, lat, lon), d = dist(e.lat, e.lon, lat, lon);
    const along = d * Math.cos((b - e.heading) * D2R), across = d * Math.sin((b - e.heading) * D2R);
    return along > -60 - pad && along < e.lengthM + 60 && Math.abs(across) < e.widthM / 2 + 10 + pad;
  }

  /** The runway end most into the wind (or the one in use by traffic when calm). */
  private pickRunway(icao: string): RunwayEnd | null {
    const ends = (this.ends.get(icao) ?? []).filter((e) => e.lengthM > (this.c.piston() ? 500 : 1700));
    if (!ends.length) return null;
    const m = this.c.metar();
    const active = this.c.activeRunway(icao);
    const score = (e: RunwayEnd) => {
      const head = m && m.wdir !== null && m.wspd >= 4 ? m.wspd * Math.cos((m.wdir - e.heading) * D2R) : 0;
      return head * 100 + (e.ident === active ? 50 : 0) + e.lengthM / 100;
    };
    return [...ends].sort((a, b) => score(b) - score(a))[0];
  }

  /** Is someone on the runway, rolling, or on short final for it? */
  private runwayBusy(e: RunwayEnd) {
    const fieldM = e.elevFt * 0.3048;
    return this.c.traffic().some((t) => {
      if (t.opacity < 0.5) return false;
      if (t.onGround) return this.inRunway(e, t.lat, t.lon, 0) && t.gs > 5;
      const d = dist(e.lat, e.lon, t.lat, t.lon), b = brg(e.lat, e.lon, t.lat, t.lon);
      return d < 4 * 1852 && Math.abs(wrap180(b - (e.heading + 180))) < 12 && t.alt - fieldM < 500 && Math.abs(wrap180(t.heading - e.heading)) < 30;
    });
  }

  request(id: string) {
    if (this.busy) return;
    const s = this.state();
    switch (id) {
      case 'weather': {
        const m = this.c.metar();
        if (!m) { this.exchange(this.facility('Weather'), ['Request current weather'], ['no weather available']); return; }
        const us = /^[KP]/.test(m.station);
        const cl = m.clouds.length ? m.clouds.map((c) => `${({ FEW: 'few', SCT: 'scattered', BKN: 'broken', OVC: 'overcast' } as any)[c.cover] ?? c.cover} ${alt(c.baseFt).t}`).join(', ') : 'sky clear';
        const vis = m.visM >= 9999 ? (us ? '10 miles' : '10 kilometres or more') : us ? `${(m.visM / 1609).toFixed(m.visM < 4800 ? 1 : 0)} miles` : `${Math.round(m.visM)} metres`;
        const press: Piece = us ? { t: `altimeter ${(m.altimHpa * 0.02953).toFixed(2)}`, s: `altimeter ${digits((m.altimHpa * 0.02953).toFixed(2).replace('.', ''))}` } : { t: `QNH ${Math.round(m.altimHpa)}`, s: `Q N H ${digits(Math.round(m.altimHpa))}` };
        this.exchange(this.facility('Weather'), ['Request current weather'],
          [`${m.station} weather, `, wind(m), `, visibility ${vis}, ${cl}, temperature ${Math.round(m.temp)}, dewpoint ${Math.round(m.dewp)}, `, press]);
        return;
      }
      case 'pushback': {
        this.apt = this.c.airport();
        this.loadEnds(this.apt).then(() => {
          const r = this.pickRunway(this.apt);
          // Tail away from the departure runway, so the aircraft taxis off toward it.
          const tail = r ? brg(r.lat, r.lon, s.lat, s.lon) : (s.hdg + 90) % 360;
          const res = this.c.pushback(tail);
          if (res.err) { this.exchange(this.facility('Ground'), ['Request pushback'], [`unable, ${res.err.toLowerCase()}`]); return; }
          const card = ['north', 'east', 'south', 'west'][Math.round(res.tail! / 90) % 4];
          this.exchange(this.facility('Ground'), ['Request pushback'], [`push back approved, tail ${card}`], [`Push back, tail ${card}`]);
        });
        return;
      }
      case 'taxiOut': {
        this.apt = this.c.airport();
        this.loadEnds(this.apt).then(() => {
          const r = this.pickRunway(this.apt);
          if (!r) { this.exchange(this.facility('Ground'), ['Request taxi'], ['unable, no suitable runway']); return; }
          const err = this.c.taxiTo({ kind: 'runway', rwy: r });
          if (err) { this.exchange(this.facility('Ground'), ['Request taxi'], [`unable, ${err.toLowerCase()}`]); return; }
          this.runway = r; this.phase = 'taxiOut';
          const via = this.c.taxi.plan!.via;
          this.exchange(this.facility('Ground'), ['Ready to taxi'],
            ['runway ', rwy(r.ident), ...(via.length ? [', taxi via ', ...list(via)] : []), ', hold short runway ', rwy(r.ident)],
            ['Runway ', rwy(r.ident), ...(via.length ? [', via ', ...list(via)] : []), ', hold short ', rwy(r.ident)]);
        });
        return;
      }
      case 'ready':
      case 'takeoff': {
        const r = this.runway ?? s.runwayHere ?? this.pickRunway(this.apt);
        if (!r) return;
        this.runway = r;
        if (this.runwayBusy(r)) {
          this.phase = 'ready'; this.waitT = 15;
          this.exchange(this.facility('Tower'), [id === 'ready' ? 'Holding short runway ' : 'Ready on runway ', rwy(r.ident)],
            [s.onRunway ? 'hold position, traffic on the runway' : 'hold short runway ', ...(s.onRunway ? [] : [rwy(r.ident), ', traffic on final'])],
            [s.onRunway ? 'Holding position' : 'Holding short']);
          return;
        }
        this.clearTakeoff(r, id === 'ready' ? ['Holding short runway ', rwy(r.ident), ', ready for departure'] : ['Ready for departure, runway ', rwy(r.ident)]);
        return;
      }
      default:
        if (id.startsWith('approach:')) this.clearApproach(id.slice(9));
        return;
      case 'cancel':
        this.phase = 'enroute'; this.c.tuneIls(null);
        this.exchange(this.facility('Approach'), ['Cancelling approach'], ['approach cancelled, maintain ', alt(Math.max(3000, Math.round(s.altFt / 1000) * 1000))], ['Roger']);
        return;
      case 'taxiIn': {
        this.apt = this.c.airport();
        const st = this.freeStand();
        if (!st) { this.exchange(this.facility('Ground'), ['Clear of the runway, request taxi to the gate'], ['no gates available, hold position']); return; }
        const err = this.c.taxiTo({ kind: 'stand', stand: st });
        if (err) { this.exchange(this.facility('Ground'), ['Request taxi to the gate'], [`unable, ${err.toLowerCase()}`]); return; }
        this.phase = 'taxiIn';
        const via = this.c.taxi.plan!.via;
        this.exchange(this.facility('Ground'), [s.onRunway ? 'Request taxi to the gate' : 'Clear of the runway, request taxi to the gate'],
          ['taxi to gate ', twy(st.ref), ...(via.length ? [' via ', ...list(via)] : [])],
          ['Gate ', twy(st.ref), ...(via.length ? [' via ', ...list(via)] : [])]);
        return;
      }
    }
  }

  private clearTakeoff(r: RunwayEnd, pilot: Piece[] | null) {
    this.phase = 'takeoff';
    this.c.taxi.auto = false;
    this.c.taxiTo(null);
    this.assignedAlt = Math.round((r.elevFt + (this.c.piston() ? 3000 : 5000)) / 1000) * 1000;
    this.exchange(this.facility('Tower'), pilot, [wind(this.c.metar()), ', runway ', rwy(r.ident), ', cleared for takeoff'],
      ['Cleared for takeoff runway ', rwy(r.ident)]);
  }

  private freeStand(): Stand | null {
    const L = this.c.layout(this.apt);
    if (!L) return null;
    const s = this.state();
    const occupied = (st: Stand) => this.c.traffic().some((t) => t.onGround && dist(t.lat, t.lon, st.lat, st.lon) < 40);
    // Jets avoid the small lettered GA stands; take one of the nearest free gates.
    const cands = L.stands.filter((st) => !occupied(st) && (this.c.piston() || !/^[A-Z]?\d+[a-z]$/.test(st.ref)))
      .sort((a, b) => dist(a.lat, a.lon, s.lat, s.lon) - dist(b.lat, b.lon, s.lat, s.lon)).slice(0, 8);
    return cands.length ? cands[Math.floor(Math.random() * cands.length)] : null;
  }

  /** Approach clearance to the nearest suitable airport, with a vector to join the localizer. */
  private clearApproach(icao: string) {
    const s = this.state();
    const near = this.c.nearbyAirports(s.lat, s.lon);
    const apts = [near.find((a) => a.icao === icao) ?? { icao, name: icao, city: '' }];
    const tryNext = async (i: number): Promise<void> => {
      if (i >= apts.length) { this.exchange('Approach', ['Request ILS approach'], ['unable, no suitable runway there']); return; }
      const icao = apts[i].icao;
      await this.loadEnds(icao);
      const r = this.pickRunway(icao);
      if (!r) return tryNext(i + 1);
      this.apt = icao; this.runway = r; this.phase = 'approach';
      this.c.tuneIls({ airport: icao, ident: r.ident, lat: r.lat, lon: r.lon, course: r.heading, lengthM: r.lengthM, elevFt: r.elevFt });
      const v = this.vector(s.lat, s.lon, r);
      this.vectorHdg = v;
      this.assignedAlt = Math.max(Math.round((r.elevFt + (this.c.piston() ? 2000 : 3000)) / 100) * 100, 1500);
      const turn = wrap180(v - s.hdg);
      const descend = s.altFt > this.assignedAlt + 300;
      this.exchange(this.facility('Approach'), ['Request ILS approach'],
        [Math.abs(turn) < 10 ? 'fly heading ' : turn < 0 ? 'turn left heading ' : 'turn right heading ', hdg(v), descend ? ', descend and maintain ' : ', maintain ', alt(this.assignedAlt),
          ', cleared ILS runway ', rwy(r.ident), ' approach at ', apts[i].city || icao],
        ['Heading ', hdg(v), ', ', alt(this.assignedAlt), ', cleared ILS ', rwy(r.ident)], () => this.followAp(true));
    };
    tryNext(0);
  }

  /** Heading to fly: toward a point 10 nm out on the extended centreline, then a 30° intercept. */
  private vector(lat: number, lon: number, r: RunwayEnd) {
    // Controllers give headings in fives.
    return (Math.round(this.rawVector(lat, lon, r) / 5) * 5 + 359) % 360 + 1;
  }

  private rawVector(lat: number, lon: number, r: RunwayEnd) {
    const [fl, fo] = move(r.lat, r.lon, r.heading + 180, 10 * 1852);
    const b = brg(r.lat, r.lon, lat, lon), d = dist(r.lat, r.lon, lat, lon);
    const along = -d * Math.cos((b - r.heading) * D2R); // distance out along the approach
    const across = d * Math.sin((b - r.heading) * D2R); // + is right of the inbound course
    if (along > 6 * 1852 && Math.abs(across) < 6 * 1852) return (r.heading + (across > 0 ? -30 : 30) * Math.min(1, Math.abs(across) / 1500) + 360) % 360;
    return brg(lat, lon, fl, fo);
  }

  private followAp(arm = false) {
    const ap = this.c.ap;
    if (!this.apFollows || !ap.engaged) return;
    if (ap.lat === 'HDG') ap.hdg = Math.round(this.vectorHdg);
    if (ap.vert === 'ALT' || ap.vert === 'VS') {
      ap.alt = this.assignedAlt;
      const cur = this.c.get('position/h-sl-ft');
      if (Math.abs(cur - ap.alt) > 300) { ap.vert = 'VS'; ap.vs = cur > ap.alt ? -1500 : 1800; }
    }
    if (arm) ap.armApproach();
  }

  /** Controller-initiated calls: handoffs, landing clearance, vectors, departure release. */
  update(dt: number) {
    if ((this.t -= dt) > 0) return;
    this.t = 1;
    if (this.busy) return;
    const s = this.state(), r = this.runway;
    // Parked at the end of the taxi-in: ready for the next departure.
    if (this.phase === 'taxiIn' && s.onGround && s.gs < 1 && (!this.c.taxi.plan || this.c.taxi.remaining < 3)) { this.phase = 'ground'; this.onChange(); }
    if (this.waitT > 0 && (this.waitT -= 1) <= 0 && this.phase === 'ready' && r && s.onGround) {
      if (this.runwayBusy(r)) this.waitT = 10;
      else this.clearTakeoff(r, null);
      return;
    }
    if (this.phase === 'takeoff' && !s.onGround && s.agl > 800) {
      this.phase = 'departure';
      this.vectorHdg = s.hdg;
      this.exchange(this.facility('Departure'), null, ['radar contact, climb and maintain ', alt(this.assignedAlt)], ['Climb and maintain ', alt(this.assignedAlt)], () => this.followAp());
      return;
    }
    if (this.phase === 'departure' && s.altFt > this.assignedAlt - 200) { this.phase = 'enroute'; this.onChange(); return; }
    if (this.phase === 'approach' && r) {
      const d = dist(r.lat, r.lon, s.lat, s.lon);
      const established = this.c.ap.lat === 'LOC' || (Math.abs(wrap180(brg(s.lat, s.lon, r.lat, r.lon) - r.heading)) < 3 && Math.abs(wrap180(s.hdg - r.heading)) < 30);
      if (established && d < 9 * 1852) {
        this.phase = 'landing'; this.waitT = 0;
        this.exchange(this.facility('Tower'), ['Established ILS runway ', rwy(r.ident)], ...this.landingReply(r));
        return;
      }
      // New vector when the one given no longer fits.
      const v = this.vector(s.lat, s.lon, r);
      if (!established && Math.abs(wrap180(v - this.vectorHdg)) > 25) {
        this.vectorHdg = v;
        const turn = wrap180(v - s.hdg);
        this.exchange(this.facility('Approach'), null, [turn < 0 ? 'turn left heading ' : 'turn right heading ', hdg(v)], ['Heading ', hdg(v)], () => this.followAp());
      }
      return;
    }
    if (this.phase === 'landing' && r) {
      // Waiting for the runway to clear: go around if it is still blocked close in.
      if (this.waitT > 0) {
        const d = dist(r.lat, r.lon, s.lat, s.lon);
        if (!this.runwayBusy(r)) { this.waitT = 0; this.exchange(this.facility('Tower'), null, [wind(this.c.metar()), ', runway ', rwy(r.ident), ', cleared to land'], ['Cleared to land ', rwy(r.ident)]); }
        else if (d < 1.5 * 1852 && !s.onGround) {
          this.waitT = 0; this.phase = 'departure'; this.assignedAlt = Math.round((r.elevFt + 3000) / 100) * 100; this.vectorHdg = r.heading;
          this.exchange(this.facility('Tower'), null, ['go around, traffic on the runway, fly runway heading, climb and maintain ', alt(this.assignedAlt)], ['Going around'], () => this.followAp());
        }
        return;
      }
      if (s.onGround && s.gs < 60) {
        this.phase = 'landed';
        this.exchange(this.facility('Tower'), null, ['turn off at the next available taxiway, contact ground when clear'], ['Wilco']);
      }
      return;
    }
  }

  private landingReply(r: RunwayEnd): [Piece[], Piece[]] {
    if (this.runwayBusy(r)) { this.waitT = 1; return [['continue approach runway ', rwy(r.ident), ', traffic on the runway'], ['Continuing']]; }
    return [[wind(this.c.metar()), ', runway ', rwy(r.ident), ', cleared to land'], ['Cleared to land ', rwy(r.ident)]];
  }

  get lastLine() { return this.log[this.log.length - 1] ?? null; }
}
