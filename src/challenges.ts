// Landing challenges, after the MSFS ones: a short final at a known approach, a set aircraft and a
// set wind, then a score for the touchdown. Best scores are kept in localStorage.
import type { Metar } from './weather';

export interface Challenge {
  id: string;
  name: string;
  blurb: string;
  aircraft: string;
  airport: string;
  runway: string;
  /** Wind direction (from, degrees true), speed and gust in knots. */
  wind: [number, number, number];
  /** Start distance from the threshold, nm. */
  startNm: number;
}

export const CHALLENGES: Challenge[] = [
  { id: 'ksfo-28r', name: 'San Francisco 28R', blurb: 'A calm evening over the bay. A good first landing.', aircraft: 'c172p', airport: 'KSFO', runway: '28R', wind: [290, 6, 0], startNm: 2 },
  { id: 'tncm-10', name: 'St. Maarten 10', blurb: 'Low over Maho Beach onto a short runway that ends at the hills.', aircraft: 'A320', airport: 'TNCM', runway: '10', wind: [80, 12, 18], startNm: 3 },
  { id: 'lxgb-09', name: 'Gibraltar 09', blurb: 'A short strip with the Rock alongside and gusts curling off it.', aircraft: '737-800', airport: 'LXGB', runway: '09', wind: [140, 16, 26], startNm: 3 },
  { id: 'kewr-22l', name: 'Newark 22L crosswind', blurb: 'A strong northwest wind straight across the runway in a heavy jet.', aircraft: '777-300ER', airport: 'KEWR', runway: '22L', wind: [310, 22, 32], startNm: 3 },
  { id: 'lowi-26', name: 'Innsbruck 26', blurb: 'Down the Inn valley with mountains on both sides.', aircraft: 'A320', airport: 'LOWI', runway: '26', wind: [250, 10, 16], startNm: 3 },
  { id: 'kase-15', name: 'Aspen 15', blurb: 'A high, hot mountain runway at 7,800 ft. The aircraft floats and the ground comes up fast.', aircraft: 'c172p', airport: 'KASE', runway: '15', wind: [170, 8, 14], startNm: 2 },
  { id: 'eglc-27', name: 'London City 27', blurb: 'A short runway between the docks of East London.', aircraft: 'c172p', airport: 'EGLC', runway: '27', wind: [230, 14, 22], startNm: 2 },
];

/** The start screen's demo: the same approach set-up, but the autopilot keeps flying and lands. */
export const AUTOLAND: Challenge = { id: 'autoland', name: 'Autoland, San Francisco 28R', blurb: '', aircraft: '737-800', airport: 'KSFO', runway: '28R', wind: [290, 6, 0], startNm: 2 };

/** A METAR-shaped weather override for a challenge's wind. */
export function challengeMetar(c: Challenge, lat: number, lon: number, elevM: number): Metar {
  const [dir, spd, gst] = c.wind;
  const w = `${String(dir).padStart(3, '0')}${String(spd).padStart(2, '0')}${gst > spd ? 'G' + gst : ''}KT`;
  return {
    station: c.airport, raw: `${c.airport} CHALLENGE ${w} 9999 FEW030 15/08 Q1013`, lat, lon, elevM,
    wdir: dir, wspd: spd, wgst: gst, visM: 30000, // 9999 is "10 km or more", drawn as clear like a METAR's 10+
    temp: 15, dewp: 8, altimHpa: 1013.25,
    clouds: [{ cover: 'FEW', baseFt: 3000 }], wx: '',
  };
}

export interface Touchdown {
  fpm: number;
  /** Distance past the threshold and from the centreline (+ right), metres. */
  alongM: number; crossM: number;
  kts: number; vref: number;
  runwayLengthM: number; runwayWidthM: number;
}

export interface Score {
  total: number;
  parts: { label: string; value: string; points: number; max: number }[];
  verdict: string;
}

const lerp = (x: number, full: number, zero: number) => Math.max(0, Math.min(1, (zero - x) / (zero - full)));

/**
 * Out of 1000: sink rate 400, touchdown zone 250, centreline 200, speed 150. A crash (1000 fpm or
 * more) or a touchdown off the runway scores nothing.
 */
export function scoreTouchdown(t: Touchdown): Score {
  const off = t.alongM < 0 || t.alongM > t.runwayLengthM || Math.abs(t.crossM) > t.runwayWidthM / 2;
  const sink = Math.round(400 * lerp(t.fpm, 120, 600));
  // The aim point is 300 m in; anywhere from 150 to 600 m earns the full points.
  const zone = Math.round(250 * (t.alongM < 150 ? lerp(150 - t.alongM, 0, 150) : lerp(t.alongM - 600, 0, 700)));
  const line = Math.round(200 * lerp(Math.abs(t.crossM), 2, 20));
  const speed = Math.round(150 * lerp(Math.abs(t.kts - t.vref), 5, 25));
  const crash = t.fpm >= 1000;
  const total = crash || off ? 0 : sink + zone + line + speed;
  const verdict = crash ? 'Crashed' : off ? 'Landed off the runway' : total >= 900 ? 'Perfect' : total >= 750 ? 'Great landing' : total >= 550 ? 'Good landing' : total >= 350 ? 'Rough landing' : 'Hard landing';
  return {
    total, verdict,
    parts: [
      { label: 'Sink rate', value: `${Math.round(t.fpm)} fpm`, points: sink, max: 400 },
      { label: 'Touchdown point', value: `${Math.round(t.alongM)} m past the threshold`, points: zone, max: 250 },
      { label: 'Centreline', value: `${Math.abs(t.crossM).toFixed(1)} m ${t.crossM >= 0 ? 'right' : 'left'}`, points: line, max: 200 },
      { label: 'Speed', value: `${Math.round(t.kts)} kt (Vref ${t.vref})`, points: speed, max: 150 },
    ],
  };
}

const STORE = 'flightsim.challenges';

export function bestScores(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(STORE) ?? '{}'); } catch { return {}; }
}

/** Saves a score; returns true if it beat the previous best. */
export function saveScore(id: string, total: number) {
  const all = bestScores();
  const better = total > (all[id] ?? -1);
  if (better) { all[id] = total; localStorage.setItem(STORE, JSON.stringify(all)); }
  return better;
}

/** Watches the active challenge for its first touchdown. */
export class ChallengeRun {
  private lastSinkFpm = 0;
  private wasDown = false;
  done = false;

  constructor(public c: Challenge, public runwayLengthM: number, public runwayWidthM: number, public vref: number) {}

  /** Returns the touchdown once, the frame the main wheels first touch. */
  update(onGround: boolean, sinkFpm: number, alongM: number, crossM: number, kts: number): Touchdown | null {
    if (this.done) return null;
    if (onGround && !this.wasDown) {
      this.done = true;
      return { fpm: this.lastSinkFpm, alongM, crossM, kts, vref: this.vref, runwayLengthM: this.runwayLengthM, runwayWidthM: this.runwayWidthM };
    }
    this.wasDown = onGround;
    this.lastSinkFpm = sinkFpm;
    return null;
  }
}
