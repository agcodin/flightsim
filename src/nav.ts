// ILS for every runway end, built from the runway table: a localizer on the extended centreline
// (antenna 300 m past the far end) and a 3° glideslope (antenna 300 m past the threshold).
export interface IlsTarget { airport: string; ident: string; lat: number; lon: number; course: number; lengthM: number; elevFt: number }
export interface IlsDev {
  valid: boolean; gsValid: boolean;
  locDeg: number;   // + aircraft right of the centreline (needle shows the course to the left)
  gsDeg: number;    // + aircraft above the glidepath
  crossM: number; alongM: number; distNm: number;
  gsHeightErrFt: number; // height above the 3° path
  heightAboveThrFt: number;
}

export const GS_DEG = 3;
const R = 6371000;

export function ilsDeviation(t: IlsTarget, lat: number, lon: number, altFt: number): IlsDev {
  const dy = (lat - t.lat) * Math.PI / 180 * R;
  const dx = (lon - t.lon) * Math.PI / 180 * R * Math.cos(t.lat * Math.PI / 180);
  const c = t.course * Math.PI / 180;
  const ux = Math.sin(c), uy = Math.cos(c); // unit vector along the landing direction (east, north)
  const along = dx * ux + dy * uy;           // negative before the threshold
  const cross = dx * uy - dy * ux;           // positive right of the centreline
  const locAnt = t.lengthM + 300;
  const locDeg = Math.atan2(cross, locAnt - along) * 180 / Math.PI;
  const hThr = (altFt - t.elevFt) * 0.3048;
  const gsDist = Math.max(1, 300 - along);
  const gsDeg = Math.atan2(hThr, gsDist) * 180 / Math.PI - GS_DEG;
  const distNm = Math.hypot(locAnt - along, cross) / 1852;
  const valid = distNm < 25 && Math.abs(locDeg) < 35 && along < t.lengthM;
  return {
    valid, gsValid: valid && along < 250 && Math.abs(gsDeg) < 8 && distNm < 20,
    locDeg, gsDeg, crossM: cross, alongM: along, distNm,
    gsHeightErrFt: (hThr - gsDist * Math.tan(GS_DEG * Math.PI / 180)) / 0.3048,
    heightAboveThrFt: hThr / 0.3048,
  };
}

/** Needle deflection in dots: localizer full scale (2 dots) is 2.5°, glideslope 0.7°. */
export const locDots = (d: IlsDev) => Math.max(-2.5, Math.min(2.5, d.locDeg / 1.25));
export const gsDots = (d: IlsDev) => Math.max(-2.5, Math.min(2.5, d.gsDeg / 0.35));

/**
 * Picks the ILS to tune. A runway chosen by the pilot stays tuned; otherwise the closest runway
 * end within 30 nm whose approach course is within 45° of the aircraft's heading and that the
 * aircraft is inside the localizer's coverage of.
 */
export class IlsTuner {
  manual: IlsTarget | null = null;
  auto: IlsTarget | null = null;
  private t = 0;
  private cache = new Map<string, IlsTarget[]>();
  private loading = new Set<string>();

  constructor(private ends: (icao: string) => Promise<{ ident: string; lat: number; lon: number; heading: number; lengthM: number; elevFt: number }[]>,
              private nearby: (lat: number, lon: number) => string[]) {}

  get current() { return this.manual ?? this.auto; }

  runwaysAt(icao: string) {
    if (!this.cache.has(icao) && !this.loading.has(icao)) {
      this.loading.add(icao);
      this.ends(icao).then((list) => this.cache.set(icao, list.map((e) => ({ airport: icao, ident: e.ident, lat: e.lat, lon: e.lon, course: e.heading, lengthM: e.lengthM, elevFt: e.elevFt }))))
        .finally(() => this.loading.delete(icao));
    }
    return this.cache.get(icao) ?? [];
  }

  update(dt: number, lat: number, lon: number, altFt: number, hdg: number) {
    if ((this.t -= dt) > 0) return;
    this.t = 2;
    let best: IlsTarget | null = null, bestD = 1e9;
    for (const icao of this.nearby(lat, lon)) {
      for (const r of this.runwaysAt(icao)) {
        if (Math.abs(((hdg - r.course + 540) % 360) - 180) > 45) continue;
        const d = ilsDeviation(r, lat, lon, altFt);
        if (!d.valid || d.alongM > 0) continue;
        // Prefer the beam we are closest to laterally, then the nearest.
        const score = d.distNm + Math.abs(d.locDeg) * 0.5;
        if (score < bestD) { bestD = score; best = r; }
      }
    }
    // Keep the current auto choice while it stays usable, so the needles don't jump between parallels.
    if (this.auto) {
      const d = ilsDeviation(this.auto, lat, lon, altFt);
      if (d.valid && d.alongM < this.auto.lengthM && Math.abs(d.locDeg) < 10) return;
    }
    this.auto = best;
  }
}
