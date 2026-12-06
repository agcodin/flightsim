// Runway lookup from the OurAirports-derived table in public/data/runways.json.

// [leIdent, leLat, leLon, leElevFt, leDispFt, heIdent, heLat, heLon, heElevFt, heDispFt, lengthFt, widthFt]
type RunwayRow = [string, number, number, number, number, string, number, number, number, number, number, number];
type Db = Record<string, { name: string; rwy: RunwayRow[] }>;

let db: Db | null = null;
export async function loadRunways() {
  db ??= await fetch('/data/runways.json').then((r) => r.json());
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
  const out: { ident: string; lat: number; lon: number; heading: number; lengthM: number; widthM: number }[] = [];
  for (const r of a.rwy) {
    const ends = [[r[0], r[1], r[2], r[4], r[6], r[7]], [r[5], r[6], r[7], r[9], r[1], r[2]]] as [string, number, number, number, number, number][];
    for (const [ident, lat, lon, disp, olat, olon] of ends) {
      const hdg = bearing(lat, lon, olat, olon);
      // Threshold past any displaced section; length is what remains for landing.
      const [tl, to] = offset(lat, lon, hdg, disp * 0.3048);
      out.push({ ident, lat: tl, lon: to, heading: hdg, lengthM: r[10] * 0.3048 - disp * 0.3048, widthM: r[11] * 0.3048 });
    }
  }
  return out;
}
