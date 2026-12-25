// Runway lookup from the OurAirports-derived table in public/data/runways.json.

import { asset } from './asset';

// [leIdent, leLat, leLon, leElevFt, leDispFt, heIdent, heLat, heLon, heElevFt, heDispFt, lengthFt, widthFt]
type RunwayRow = [string, number, number, number, number, string, number, number, number, number, number, number];
type Db = Record<string, { name: string; iata?: string; city?: string; rwy: RunwayRow[] }>;

let db: Db | null = null;
export async function loadRunways() {
  db ??= await fetch(asset('data/runways.json')).then((r) => r.json());
  return db!;
}

export interface RunwayStart { airport: string; name: string; runway: string; lat: number; lon: number; heading: number; lengthM: number }

const R = 6378137;
function bearing(lat1: number, lon1: number, lat2: number, lon2: number) {
  const p1 = lat1 * Math.PI / 180, p2 = lat2 * Math.PI / 180, dl = (lon2 - lon1) * Math.PI / 180;
  const y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
function offset(lat: number, lon: number, brgDeg: number, m: number): [number, number] {
  const b = brgDeg * Math.PI / 180;
  return [lat + (m * Math.cos(b)) / R * 180 / Math.PI, lon + (m * Math.sin(b)) / (R * Math.cos(lat * Math.PI / 180)) * 180 / Math.PI];
}

/** Lined-up position on a runway end, past the displaced threshold plus a little room for the nose. */
export async function runwayStart(icao: string, runway: string): Promise<RunwayStart> {
  const a = (await loadRunways())[icao];
  if (!a) throw new Error('Unknown airport ' + icao);
  // No runway given: the first end of the longest runway.
  if (!runway) runway = [...a.rwy].sort((x, y) => y[10] - x[10])[0][0];
  for (const r of a.rwy) {
    for (const end of [0, 1]) {
      const [id, lat, lon, , disp] = end ? r.slice(5) as any : r;
      const [, olat, olon] = end ? r : r.slice(5) as any;
      if (id !== runway) continue;
      const hdg = bearing(lat, lon, olat, olon);
      const [sl, so] = offset(lat, lon, hdg, disp * 0.3048 + 45);
      return { airport: icao, name: a.name, runway, lat: sl, lon: so, heading: hdg, lengthM: r[10] * 0.3048 };
    }
  }
  throw new Error(`No runway ${runway} at ${icao}`);
}

/** Both ends of every runway at an airport, for AI traffic. */
export async function runwayEnds(icao: string) {
  const a = (await loadRunways())[icao];
  if (!a) return [];
  const out: { ident: string; lat: number; lon: number; heading: number; lengthM: number; widthM: number; elevFt: number }[] = [];
  for (const r of a.rwy) {
    const ends = [[r[0], r[1], r[2], r[4], r[6], r[7], r[3]], [r[5], r[6], r[7], r[9], r[1], r[2], r[8]]] as [string, number, number, number, number, number, number][];
    for (const [ident, lat, lon, disp, olat, olon, elevFt] of ends) {
      const hdg = bearing(lat, lon, olat, olon);
      // Threshold past any displaced section; length is what remains for landing.
      const [tl, to] = offset(lat, lon, hdg, disp * 0.3048);
      out.push({ ident, lat: tl, lon: to, heading: hdg, lengthM: r[10] * 0.3048 - disp * 0.3048, widthM: r[11] * 0.3048, elevFt: elevFt ?? 0 });
    }
  }
  return out;
}

export interface AirportInfo { icao: string; iata: string; city: string; name: string; lat: number; lon: number; longestFt: number; runways: string[] }
let index: AirportInfo[] | null = null;
/** Every airport in the runway table with a centre point, for search and the map. */
export async function airportIndex() {
  if (index) return index;
  const d = await loadRunways();
  index = Object.entries(d).map(([icao, a]) => {
    let lat = 0, lon = 0;
    for (const r of a.rwy) { lat += r[1] + r[6]; lon += r[2] + r[7]; }
    const n = a.rwy.length * 2;
    return { icao, iata: a.iata ?? '', city: a.city ?? '', name: a.name, lat: lat / n, lon: lon / n, longestFt: Math.max(...a.rwy.map((r) => r[10])), runways: a.rwy.flatMap((r) => [r[0], r[5]]) };
  });
  return index;
}
