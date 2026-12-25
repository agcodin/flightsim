// Builds public/data/demo: the prebuilt building tiles and OpenStreetMap answers around the start
// airports. They are small enough for git, so a static deploy shows both places without Overpass.
// usage: npx tsx tools/demo_data.ts   (needs public/data/buildings, see tools/overture_buildings.py)
import fs from 'node:fs';
import { createHash } from 'node:crypto';

const SITES: [icao: string, runway: string][] = [['KEWR', '22R'], ['KSFO', '28R']];
const TILE_DEG = 0.025, RADIUS_M = 9000;
const OUT = 'public/data/demo';

// Browser globals the app modules expect. Every Overpass query they send is recorded and saved.
(globalThis as any).self = globalThis;
const realFetch = globalThis.fetch;
const files: Record<string, string> = {};
globalThis.fetch = (async (u: any, o?: any) => {
  u = String(u);
  if (u === '/data/demo/osm/index.json') return new Response('{}');
  if (u.startsWith('/data/')) return new Response(fs.readFileSync('public' + u));
  const r = await realFetch(u, { ...o, headers: { 'user-agent': 'flightsim-tools/1.0' } });
  if (!r.ok) { console.log(new URL(u).host, r.status); return r; }
  const text = await r.text();
  const q = new URL(u).searchParams.get('data')!;
  const elements = JSON.parse(text).elements;
  if (!elements?.length) return new Response(text);
  const file = createHash('md5').update(q).digest('hex').slice(0, 12) + '.json';
  // Bounds are never read, and roads only need their class and line.
  for (const e of elements) { delete e.bounds; if (e.tags?.highway) { delete e.nodes; e.tags = { highway: e.tags.highway }; } }
  fs.writeFileSync(`${OUT}/osm/${file}`, JSON.stringify({ elements }));
  files[q] = file;
  return new Response(text);
}) as any;
fs.mkdirSync(`${OUT}/osm`, { recursive: true });
fs.mkdirSync(`${OUT}/buildings`, { recursive: true });

const { runwayEnds, runwayStart } = await import('../src/airports');
const { airportLayout, airportDecor, airportTowers } = await import('../src/airportData');
const { lightQueries } = await import('../src/lighting/airportLights.js');
const { AUTOLAND } = await import('../src/challenges');
const { overpass } = await import('../src/osm');

const full = JSON.parse(fs.readFileSync('public/data/buildings/index.json', 'utf8'));
const tiles: Record<string, number> = {};
for (const [icao, runway] of SITES) {
  const ends = await runwayEnds(icao), start = await runwayStart(icao, runway);
  const lat = ends.reduce((a, r) => a + r.lat, 0) / ends.length, lon = ends.reduce((a, r) => a + r.lon, 0) / ends.length;
  for (const key of Object.keys(full.tiles)) {
    const [i, j] = key.split(',').map(Number);
    const n = ((i + 0.5) * TILE_DEG - lat) * 110540, e = ((j + 0.5) * TILE_DEG - lon) * 111320 * Math.cos(lat * Math.PI / 180);
    if (Math.hypot(n, e) > RADIUS_M) continue;
    fs.copyFileSync(`public/data/buildings/${i}_${j}.bin`, `${OUT}/buildings/${i}_${j}.bin`);
    tiles[key] = full.tiles[key];
  }
  // Tiles around the runways with nothing in them (open water), so the sim need not ask Overpass.
  const [ci, cj] = [Math.floor(lat / TILE_DEG), Math.floor(lon / TILE_DEG)];
  for (let i = ci - 4; i <= ci + 4; i++) for (let j = cj - 5; j <= cj + 5; j++) {
    const n = ((i + 0.5) * TILE_DEG - lat) * 110540, e = ((j + 0.5) * TILE_DEG - lon) * 111320 * Math.cos(lat * Math.PI / 180);
    if (Math.hypot(n, e) <= RADIUS_M) tiles[`${i},${j}`] ??= 0;
  }
  await airportLayout(icao); await airportDecor(icao); await airportTowers(icao).catch(() => {});
  // The lights are asked for around the aircraft: on the runway, and at the start screen's 2 nm final.
  const end = ends.find((r) => r.ident === runway)!, back = (end.heading + 180) * Math.PI / 180, d = AUTOLAND.startNm * 1852;
  const final = { lat: end.lat + d * Math.cos(back) / 111195, lon: end.lon + d * Math.sin(back) / (111195 * Math.cos(end.lat * Math.PI / 180)) };
  for (const at of icao === AUTOLAND.airport ? [start, final] : [start]) {
    const { airport, roads } = lightQueries(at.lat, at.lon);
    console.log(icao, 'lights around', at.lat.toFixed(3), at.lon.toFixed(3));
    await overpass(airport).catch(() => {}); await overpass(roads).catch(() => {});
  }
}
fs.writeFileSync(`${OUT}/buildings/index.json`, JSON.stringify({ release: full.release, classes: full.classes, tiles }));
fs.writeFileSync(`${OUT}/osm/index.json`, JSON.stringify(files));
console.log(`${Object.keys(tiles).length} building tiles, ${Object.keys(files).length} OSM answers`);
