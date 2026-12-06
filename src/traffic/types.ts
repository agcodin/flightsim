export type Source = 'live' | 'ai';

/** One aircraft to draw. Altitude is metres in the sim's height datum (terrain heights). */
export interface Traffic {
  id: string;
  source: Source;
  callsign: string;
  type: string;
  scale: number;        // relative to the 777 model
  lat: number; lon: number; alt: number;
  heading: number; pitch: number; roll: number; // degrees
  gs: number;           // knots
  onGround: boolean;
  gearDown: boolean;
  opacity: number;      // 0..1 for fade in/out
}

export const KT = 0.514444;
export const FT = 0.3048;
const R = 6378137;
export const rad = (d: number) => d * Math.PI / 180;
export const deg = (r: number) => r * 180 / Math.PI;

/** Flat-earth offsets, accurate enough within a few tens of km. */
export function move(lat: number, lon: number, brgDeg: number, m: number): [number, number] {
  const b = rad(brgDeg);
  return [lat + deg((m * Math.cos(b)) / R), lon + deg((m * Math.sin(b)) / (R * Math.cos(rad(lat))))];
}
export function toEN(lat0: number, lon0: number, lat: number, lon: number): [number, number] {
  return [rad(lon - lon0) * R * Math.cos(rad(lat0)), rad(lat - lat0) * R];
}
export function dist(lat1: number, lon1: number, lat2: number, lon2: number) {
  const [e, n] = toEN(lat1, lon1, lat2, lon2);
  return Math.hypot(e, n);
}
export function bearing(lat1: number, lon1: number, lat2: number, lon2: number) {
  const [e, n] = toEN(lat1, lon1, lat2, lon2);
  return (deg(Math.atan2(e, n)) + 360) % 360;
}
export const angleDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180;

/** Model size from the ADS-B ICAO type code, falling back to the emitter category. */
export function scaleFor(type: string | undefined, category: string | undefined): number | null {
  const t = (type || '').toUpperCase();
  if (/^(B77|B74|A35|A38|B78|A33|A34|IL96|B76)/.test(t)) return t.startsWith('B76') ? 0.74 : t.startsWith('B78') || t.startsWith('A33') ? 0.88 : 1.0;
  if (/^(B75)/.test(t)) return 0.65;
  if (/^(B73|B3|A31|A32|A2|A20|A21|MD8|MD9|B71|BCS|A22)/.test(t)) return 0.52;
  if (/^(E1|E7|E9|E2|CRJ|CL6|DH8|AT7|AT4|SF34|E5|GLF|GL|FA|LJ|C68|C56|C25|C5|C7)/.test(t)) return 0.36;
  if (/^(R44|R22|EC|AS3|H\d|B06|B407|S76|A109|A139)/.test(t)) return null; // helicopters: not modelled
  if (/^(C1|P28|PA|SR2|BE|DA|M20|PC12|C2|TBM)/.test(t)) return 0.11;    // light GA, drawn with the C172
  switch (category) {
    case 'A5': return 1.0; case 'A4': return 0.65; case 'A3': return 0.52; case 'A2': return 0.36; case 'A1': return 0.11;
    default: return null;
  }
}
