// Runways, taxiways and aprons painted onto the ground. The open imagery is 2 to 10 m a pixel, too
// coarse for runway markings, so they are drawn as map tiles from the runway table and OpenStreetMap.
import * as Cesium from 'cesium';
import { loadRunways } from './airports';
import { airportDecor, airportLayout, distM } from './airportData';

const FT = 0.3048, D2R = Math.PI / 180, R = 6378137;
const SIZE = 256, MAX_LEVEL = 19;
const RANGE = 25000, KEEP = 3; // airports within this many metres get pavement, the nearest few only
const MIN_LENGTH_FT = 4000;    // the table has no surface type, and shorter runways are often grass

interface Strip { lat: number; lon: number; lat2: number; lon2: number; len: number; width: number; ends: [string, number][] }
interface Line { pts: [number, number][]; width: number; lane: boolean }
interface Ground { strips: Strip[]; lines: Line[]; aprons: [number, number][][] }

const worldX = (lon: number, z: number) => (lon + 180) / 360 * SIZE * 2 ** z;
const worldY = (lat: number, z: number) => (1 - Math.asinh(Math.tan(lat * D2R)) / Math.PI) / 2 * SIZE * 2 ** z;

/** Paint in metres: x across the runway, y from this end toward the other, with the approach side at the bottom. */
function paintEnd(c: CanvasRenderingContext2D, ident: string, disp: number, width: number, len: number) {
  const w = width / 2, bar = (x: number, y: number, bw: number, bh: number) => c.fillRect(x, y, bw, bh);
  if (disp > 30) {
    // Arrows lead to a displaced threshold, which has a bar across it.
    bar(-w, disp - 3, width, 3);
    for (let y = disp - 45; y > 5; y -= 60) {
      bar(-0.45, y, 0.9, 24);
      c.beginPath(); c.moveTo(0, y + 36); c.lineTo(-2.4, y + 22); c.lineTo(2.4, y + 22); c.fill();
    }
  }
  // Threshold stripes: 1.75 m wide, as many as the runway's width calls for.
  const each = width >= 55 ? 8 : width >= 40 ? 6 : width >= 28 ? 4 : 3;
  for (let i = 0; i < each; i++) for (const side of [-1, 1]) bar(side * (2.6 + i * 3.4) - 0.9, disp + 6, 1.8, 45);
  // The number reads right way up from the approach.
  const num = parseInt(ident, 10), letter = ident.replace(/[^LCR]/g, '');
  const text = (t: string, y: number) => {
    c.save(); c.translate(0, y); c.scale(0.62, -1);
    c.font = 'bold 25px Arial, Helvetica, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    c.fillText(t, 0, 0); c.restore();
  };
  if (letter) text(letter, disp + 63);
  if (num) text(`${num}`, disp + (letter ? 93 : 63));
  if (len - disp < 1200) return;
  // Touchdown zone and aiming point marks, each distance from the threshold.
  const inner = Math.min(9, w * 0.4), groups: [number, number][] = len - disp > 2400 ? [[150, 3], [450, 2], [600, 2], [750, 1], [900, 1]] : [[150, 1]];
  for (const [d, n] of groups) for (let i = 0; i < n; i++) for (const side of [-1, 1]) bar(side * (inner + 0.9 + i * 3.3) - 0.9, disp + d, 1.8, 22.5);
  for (const side of [-1, 1]) bar(side * (inner + Math.min(5, w * 0.2)) - Math.min(5, w * 0.2), disp + 300, 2 * Math.min(5, w * 0.2), 45);
}

function drawTile(g: Ground, x: number, y: number, z: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const c = canvas.getContext('2d')!;
  const px = (lon: number) => worldX(lon, z) - x * SIZE, py = (lat: number) => worldY(lat, z) - y * SIZE;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / 2 ** z)));
  const m = SIZE * 2 ** z / (2 * Math.PI * R * Math.cos(lat)); // pixels per metre
  const path = (pts: [number, number][]) => { c.beginPath(); pts.forEach(([la, lo], i) => (i ? c.lineTo(px(lo), py(la)) : c.moveTo(px(lo), py(la)))); };
  c.lineJoin = c.lineCap = 'round';

  c.fillStyle = 'rgba(150,148,142,0.55)';
  for (const a of g.aprons) { path(a); c.fill(); }
  c.strokeStyle = 'rgb(104,104,103)';
  for (const l of g.lines) if (!l.lane) { path(l.pts); c.lineWidth = l.width * m; c.stroke(); }
  if (z >= 16) {
    c.strokeStyle = 'rgba(214,172,44,0.9)';
    for (const l of g.lines) { path(l.pts); c.lineWidth = Math.max(0.5, (l.lane ? 0.25 : 0.4) * m); c.stroke(); }
  }

  for (const s of g.strips) {
    const x1 = px(s.lon), y1 = py(s.lat), x2 = px(s.lon2), y2 = py(s.lat2);
    const reach = s.width * m + 40;
    if (Math.max(x1, x2) < -reach || Math.min(x1, x2) > SIZE + reach || Math.max(y1, y2) < -reach || Math.min(y1, y2) > SIZE + reach) continue;
    c.save();
    // From here on: metres, y along the runway from its first end, x to the right of it.
    c.translate(x1, y1);
    c.rotate(Math.atan2(y2 - y1, x2 - x1) - Math.PI / 2);
    c.scale(-Math.hypot(x2 - x1, y2 - y1) / s.len, Math.hypot(x2 - x1, y2 - y1) / s.len);
    const w = s.width / 2;
    c.fillStyle = 'rgb(88,88,87)'; c.fillRect(-w - 7, -20, s.width + 14, s.len + 40);     // shoulders
    c.fillStyle = 'rgb(70,71,72)'; c.fillRect(-w, 0, s.width, s.len);
    // Rubber darkens both touchdown zones.
    for (const flip of [false, true]) {
      c.save();
      if (flip) { c.translate(0, s.len); c.scale(-1, -1); }
      const d = s.ends[flip ? 1 : 0][1];
      const rubber = c.createLinearGradient(0, d + 60, 0, d + 1000);
      rubber.addColorStop(0, 'rgba(28,28,30,0)'); rubber.addColorStop(0.3, 'rgba(28,28,30,0.55)'); rubber.addColorStop(1, 'rgba(28,28,30,0)');
      c.fillStyle = rubber; c.fillRect(-w * 0.42, d + 60, w * 0.84, 940);
      c.restore();
    }
    if (z >= 14) {
      c.fillStyle = 'rgba(232,232,226,0.92)';
      if (s.width >= 28) for (const side of [-1, 1]) c.fillRect(side * (w - 0.6) - 0.45, 0, 0.9, s.len);
      const [d1, d2] = [s.ends[0][1], s.ends[1][1]];
      for (let a = d1 + 115; a < s.len - d2 - 115; a += 61) c.fillRect(-0.45, a, 0.9, Math.min(36.6, s.len - d2 - 105 - a));
      paintEnd(c, s.ends[0][0], d1, s.width, s.len);
      c.translate(0, s.len); c.scale(-1, -1);
      paintEnd(c, s.ends[1][0], d2, s.width, s.len);
    }
    c.restore();
  }
  return canvas;
}

class PavementTiles extends Cesium.UrlTemplateImageryProvider {
  constructor(private ground: Ground, rectangle: Cesium.Rectangle) {
    super({ url: 'data:,', rectangle, maximumLevel: MAX_LEVEL, hasAlphaChannel: true });
  }
  override requestImage(x: number, y: number, level: number) { return Promise.resolve(drawTile(this.ground, x, y, level)); }
}

/** Keeps a painted layer over each airport near the aircraft. */
export class Pavement {
  private layers = new Map<string, { layer: Cesium.ImageryLayer; detailed: boolean }>();
  private airports: { icao: string; lat: number; lon: number }[] = [];
  private wait = 0;
  constructor(private images: Cesium.ImageryLayerCollection) {
    loadRunways().then((db) => {
      for (const [icao, a] of Object.entries(db)) if (a.rwy.some((r) => r[10] >= MIN_LENGTH_FT)) this.airports.push({ icao, lat: a.rwy[0][1], lon: a.rwy[0][2] });
    }).catch(() => {});
  }

  /** `current` is the airport in use, the only one whose taxiways are asked for. */
  update(dt: number, lat: number, lon: number, current: string) {
    if ((this.wait -= dt) > 0) return;
    this.wait = 2;
    const near = this.airports.filter((a) => Math.abs(a.lat - lat) < 0.3).map((a) => ({ ...a, d: distM(lat, lon, a.lat, a.lon) }))
      .filter((a) => a.d < RANGE).sort((a, b) => a.d - b.d).slice(0, KEEP);
    for (const [icao, { layer }] of this.layers) if (!near.some((a) => a.icao === icao)) { this.images.remove(layer); this.layers.delete(icao); }
    for (const { icao } of near) {
      if (!this.layers.has(icao)) this.add(icao, null);
      if (icao === current && !this.layers.get(icao)?.detailed) this.detail(icao);
    }
  }

  private asked = new Set<string>();
  private async detail(icao: string) {
    if (this.asked.has(icao)) return;
    this.asked.add(icao);
    const [layout, decor] = await Promise.all([airportLayout(icao), airportDecor(icao)]);
    // Overpass is often busy, so an empty answer is asked for again later.
    if (!layout) { setTimeout(() => this.asked.delete(icao), 30000); return; }
    this.asked.delete(icao);
    if (this.layers.has(icao)) this.add(icao, { strips: [], aprons: decor.aprons, lines: layout.ways.map((w) => ({ pts: w.pts, lane: w.lane, width: 23 })) });
  }

  private async add(icao: string, ground: Ground | null) {
    const a = (await loadRunways())[icao];
    const strips = a.rwy.filter((r) => r[10] >= MIN_LENGTH_FT).map((r): Strip => ({
      lat: r[1], lon: r[2], lat2: r[6], lon2: r[7], len: distM(r[1], r[2], r[6], r[7]), width: (r[11] || 100) * FT, ends: [[r[0], r[4] * FT], [r[5], r[9] * FT]],
    }));
    const lats = strips.flatMap((s) => [s.lat, s.lat2]), lons = strips.flatMap((s) => [s.lon, s.lon2]), pad = 0.015;
    const box = Cesium.Rectangle.fromDegrees(Math.min(...lons) - pad, Math.min(...lats) - pad, Math.max(...lons) + pad, Math.max(...lats) + pad);
    const old = this.layers.get(icao);
    if (old?.detailed && !ground) return;
    const layer = new Cesium.ImageryLayer(new PavementTiles({ lines: [], aprons: [], ...ground, strips }, box));
    this.images.add(layer);
    this.layers.set(icao, { layer, detailed: !!ground });
    if (old) this.images.remove(old.layer);
  }
}
