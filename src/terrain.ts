// Ground heights from the open Terrain Tiles data set (Terrarium PNGs on AWS), as a Cesium terrain provider.
//
// Three things in the raw data would spoil an airport, so they are corrected while a tile is decoded:
// the sea floor is included, runways fall into the road tunnels below them, and outside the US and
// parts of Europe the heights are radar measurements that put bumps of several metres on a runway.
import * as Cesium from 'cesium';
import { loadRunways } from './airports';

const URL_ROOT = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';
const MAX_LEVEL = 14;   // about 10 m a pixel, as fine as most of the sources
const POSTS = 129;      // heights along a tile side, one for every two pixels
const RUNWAY_LEVEL = 12; // coarser posts are too far apart to show a runway
const MAX_REQUESTS = 12;
const FT = 0.3048, D2R = Math.PI / 180, R = 6378137;

/** Lowest ground outside the sea: [west, south, east, north, metres]. Everywhere else stops at sea level. */
const BELOW_SEA: [number, number, number, number, number][] = [
  [-117.4, 35.6, -116.3, 37.0, -86],  // Death Valley
  [-116.5, 32.5, -115.2, 33.8, -72],  // Salton Sea and Imperial Valley
  [35.2, 30.5, 35.8, 33.0, -430],     // Dead Sea and Jordan valley
  [46.0, 36.4, 55.0, 47.6, -28],      // Caspian Sea
];

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
const mercY = (lat: number) => (1 - Math.asinh(Math.tan(lat * D2R)) / Math.PI) / 2;

/** Keeps the most recent `max` promises, and forgets one that fails so it can be asked for again. */
class Recent<T> {
  private map = new Map<string, Promise<T>>();
  constructor(private max: number) {}
  get(key: string, make: () => Promise<T>) {
    let p = this.map.get(key);
    if (p) this.map.delete(key);
    else (p = make()).catch(() => this.map.delete(key));
    this.map.set(key, p);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
    return p;
  }
  has(key: string) { return this.map.has(key); }
}

// ---------------------------------------------------------------- raw tiles

const canvas = document.createElement('canvas');
canvas.width = canvas.height = 256;
const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
let requests = 0;

async function fetchHeights(x: number, y: number, z: number) {
  requests++;
  try {
    const r = await fetch(`${URL_ROOT}${z}/${x}/${y}.png`);
    if (!r.ok) throw new Error(`terrain tile ${z}/${x}/${y}: ${r.status}`);
    // The colours are numbers, so the browser must not adjust them for the screen.
    const img = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    ctx.drawImage(img, 0, 0);
    img.close();
    const { data } = ctx.getImageData(0, 0, 256, 256);
    const n = 2 ** z, lon = (x + 0.5) / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / n))) / D2R;
    const floor = BELOW_SEA.find(([w, s, e, nn]) => lon > w && lon < e && lat > s && lat < nn)?.[4] ?? 0;
    const h = new Float32Array(65536);
    for (let i = 0, o = 0; i < 65536; i++, o += 4) h[i] = Math.max(floor, data[o] * 256 + data[o + 1] + data[o + 2] / 256 - 32768);
    return h;
  } finally { requests--; }
}
const rawTiles = new Recent<Float32Array>(32);
const rawTile = (x: number, y: number, z: number) => rawTiles.get(`${z}/${x}/${y}`, () => fetchHeights(x, y, z));

async function rawHeight(lat: number, lon: number) {
  const n = 256 * 2 ** MAX_LEVEL, px = (lon + 180) / 360 * n - 0.5, py = mercY(lat) * n - 0.5;
  const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  let h = 0;
  for (const [x, y, w] of [[x0, y0, (1 - fx) * (1 - fy)], [x0 + 1, y0, fx * (1 - fy)], [x0, y0 + 1, (1 - fx) * fy], [x0 + 1, y0 + 1, fx * fy]])
    h += w * (await rawTile(x >> 8, y >> 8, MAX_LEVEL))[(y & 255) * 256 + (x & 255)];
  return h;
}

// ---------------------------------------------------------------- runways

interface Runway {
  lat: number; lon: number;       // first end
  mx: number; my: number;         // metres per degree here
  ux: number; uy: number; len: number; half: number;
  elev: [number, number] | null;  // published, metres
  profile?: Promise<Profile>;
}
interface Profile { h: number[]; noisy: boolean }
const STEP = 60; // metres between profile points

const cells = new Map<string, Runway[]>();
let table: Promise<void> | null = null;
/** Runways by whole degree of latitude and longitude. */
const loadTable = () => table ??= loadRunways().then((db) => {
  for (const a of Object.values(db)) for (const [, la1, lo1, e1, , , la2, lo2, e2, , lengthFt, widthFt] of a.rwy) {
    if (lengthFt < 2000) continue;
    const mx = R * D2R * Math.cos(la1 * D2R), my = R * D2R, dx = (lo2 - lo1) * mx, dy = (la2 - la1) * my, len = Math.hypot(dx, dy);
    if (len < 300) continue;
    const r: Runway = { lat: la1, lon: lo1, mx, my, ux: dx / len, uy: dy / len, len, half: (widthFt || 100) * FT / 2, elev: e1 && e2 ? [e1 * FT, e2 * FT] : null };
    const k = `${Math.floor(la1)},${Math.floor(lo1)}`;
    cells.set(k, [...(cells.get(k) ?? []), r]);
  }
}).catch((e) => { table = null; throw e; });

/** Heights along a runway's centreline, every STEP metres. */
async function measure(r: Runway): Promise<Profile> {
  const n = Math.round(r.len / STEP), raw: number[] = [];
  for (let i = 0; i <= n; i++) {
    const d = i / n * r.len;
    raw.push(await rawHeight(r.lat + d * r.uy / r.my, r.lon + d * r.ux / r.mx));
  }
  const bumps = raw.slice(1, -1).map((h, i) => Math.abs(raw[i] - 2 * h + raw[i + 2]));
  if (median(bumps) < 0.35) {
    // Good survey data: the median drops the tunnels, the mean takes out the steps it leaves.
    const pick = (v: number[], i: number, k: number) => { k = Math.min(k, i, n - i); return v.slice(i - k, i + k + 1); };
    const med = raw.map((_, i) => {
      const h = median(pick(raw, i, 5));
      // Runways on piers over water, such as LaGuardia's, are missing from the survey.
      return h < 1.5 && r.elev ? Math.max(h, r.elev[0] + (r.elev[1] - r.elev[0]) * i / n) : h;
    });
    return { noisy: false, h: med.map((_, i) => { const v = pick(med, i, 3); return v.reduce((a, b) => a + b) / v.length; }) };
  }
  // Radar data: a straight line between the published elevations, or through the measurements without them.
  let [a, b] = r.elev ?? [0, 0];
  if (!r.elev) {
    const m = raw.reduce((s, h) => s + h) / raw.length;
    let sxy = 0, sxx = 0;
    raw.forEach((h, i) => { const t = i / n - 0.5; sxy += t * (h - m); sxx += t * t; });
    a = m - sxy / sxx / 2; b = m + sxy / sxx / 2;
  }
  return { noisy: true, h: raw.map((_, i) => Math.max(0.5, a + (b - a) * i / n)) };
}

const REACH = 1200; // metres from a runway that its height can affect

/** Lays the ground of one tile onto the runways that cross it. */
async function level(h: Float32Array, lats: Float64Array, west: number, dLon: number) {
  await loadTable();
  const north = lats[0], south = lats[POSTS - 1], east = west + dLon * (POSTS - 1);
  const near: { r: Runway; p: Profile }[] = [];
  const pad = REACH / 111000 / Math.max(0.2, Math.cos(north * D2R));
  for (let i = Math.floor(south) - 1; i <= Math.floor(north) + 1; i++) for (let j = Math.floor(west) - 1; j <= Math.floor(east) + 1; j++)
    for (const r of cells.get(`${i},${j}`) ?? []) {
      const la2 = r.lat + r.len * r.uy / r.my, lo2 = r.lon + r.len * r.ux / r.mx;
      if (Math.max(r.lat, la2) < south - pad || Math.min(r.lat, la2) > north + pad || Math.max(r.lon, lo2) < west - pad || Math.min(r.lon, lo2) > east + pad) continue;
      r.profile ??= measure(r);
      // Without its profile the runway keeps the raw ground, and the next tile tries again.
      const p = await r.profile.catch(() => { r.profile = undefined; return null; });
      if (p) near.push({ r, p });
    }
  if (!near.length) return;
  for (let j = 0; j < POSTS; j++) for (let i = 0; i < POSTS; i++) {
    const k = j * POSTS + i, raw = h[k];
    let sum = 0, total = 0, most = 0;
    for (const { r, p } of near) {
      const x = (west + i * dLon - r.lon) * r.mx, y = (lats[j] - r.lat) * r.my;
      const along = x * r.ux + y * r.uy, t = Math.min(r.len, Math.max(0, along));
      const d = Math.hypot(along - t, x * r.uy - y * r.ux);
      if (d > REACH) continue;
      const f = t / r.len * (p.h.length - 1), n = Math.min(p.h.length - 2, Math.floor(f));
      const target = p.h[n] + (p.h[n + 1] - p.h[n]) * (f - n);
      let w = 1 - smooth(r.half + 30, r.half + 110, d);
      // Noisy data also buckles the taxiways and aprons, so bring those to the runway but leave hills and water.
      if (p.noisy) w = Math.max(w, smooth(1, 4, raw) * (1 - smooth(500, REACH, d)) * (1 - smooth(8, 25, Math.abs(raw - target))));
      const near2 = w / (d * d + 100);
      sum += near2 * target; total += near2; most = Math.max(most, w);
    }
    if (total > 0) h[k] = raw + (sum / total - raw) * most;
  }
}

// ---------------------------------------------------------------- provider

async function buildTile(x: number, y: number, z: number) {
  const raw = await rawTile(x, y, z), h = new Float32Array(POSTS * POSTS);
  // Post i lies on the edge between pixels 2i - 1 and 2i, so average the pixels around it.
  const lo = (i: number) => Math.max(0, 2 * i - 1), hi = (i: number) => Math.min(255, 2 * i);
  for (let j = 0; j < POSTS; j++) {
    const a = lo(j) * 256, b = hi(j) * 256;
    for (let i = 0; i < POSTS; i++) h[j * POSTS + i] = (raw[a + lo(i)] + raw[a + hi(i)] + raw[b + lo(i)] + raw[b + hi(i)]) / 4;
  }
  if (z >= RUNWAY_LEVEL) {
    const n = 2 ** z, lats = new Float64Array(POSTS);
    for (let j = 0; j < POSTS; j++) lats[j] = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + j / (POSTS - 1)) / n))) / D2R;
    await level(h, lats, x / n * 360 - 180, 360 / n / (POSTS - 1));
  }
  return h;
}
const tiles = new Recent<Float32Array>(160);

export class OpenTerrain extends Cesium.CustomHeightmapTerrainProvider {
  constructor() {
    super({
      width: POSTS, height: POSTS, tilingScheme: new Cesium.WebMercatorTilingScheme(),
      callback: (x, y, z) => {
        const key = `${z}/${x}/${y}`;
        // Undefined tells Cesium to ask again later.
        if (requests >= MAX_REQUESTS && !tiles.has(key)) return undefined as any;
        return tiles.get(key, () => buildTile(x, y, z));
      },
    });
    // Cesium needs to know where the tiles end to sample the most detailed one.
    const levels = new Cesium.TileAvailability(this.tilingScheme, MAX_LEVEL);
    for (let z = 0; z <= MAX_LEVEL; z++) levels.addAvailableTileRange(z, 0, 0, 2 ** z - 1, 2 ** z - 1);
    Object.defineProperty(this, 'availability', { value: levels });
  }
  override getTileDataAvailable(_x: number, _y: number, z: number) { return z <= MAX_LEVEL; }
}
