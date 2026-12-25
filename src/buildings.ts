// Extruded 3D buildings, loaded in tiles around the camera. Near the airports in
// tools/overture_regions.json the tiles are prebuilt from Overture Maps (tools/overture_buildings.py),
// which adds Microsoft's and Google's footprints and real heights for most of them. Elsewhere they
// come from OpenStreetMap through Overpass. Each tile becomes one mesh and one draw call, with
// windows drawn by the shader.
import * as Cesium from 'cesium';
import { asset } from './asset';
import { overpass } from './osm';

const TILE_DEG = 0.025;          // ~2.8 km north-south
const LOAD_RADIUS = 4500;        // m from the camera to a tile centre
const UNLOAD_RADIUS = 8000;
const MAX_CAMERA_AGL = 4500;     // m; above this the buildings are too small to matter
const LEVEL_M = 3.2;

const DEFAULT_HEIGHT: Record<string, number> = {
  house: 7, detached: 7, residential: 9, semidetached_house: 7, terrace: 8, bungalow: 4, garage: 3, garages: 3, shed: 3,
  roof: 5, carport: 3, apartments: 16, dormitory: 14, hotel: 30, commercial: 10, retail: 7, supermarket: 8, office: 22,
  industrial: 10, warehouse: 11, hangar: 20, terminal: 22, train_station: 14, church: 18, school: 10, hospital: 24,
  university: 16, parking: 12, stadium: 25, transportation: 18,
};
// Muted facade colours; the per-building pick is stable so tiles don't flicker between loads.
const PALETTE = ['#c9c3b8', '#b9b4aa', '#d6d0c4', '#a8a59e', '#c2b6a3', '#b3aea6', '#d9d5cc', '#9fa3a6'].map((c) => Cesium.Color.fromCssColorString(c));
// Window style per building: 0 none (sheds, warehouses), 1 houses, 2 offices and towers.
const NO_WINDOWS = /^(garage|garages|shed|roof|carport|warehouse|industrial|hangar|parking|silo|storage_tank|service|transformer_tower|hut|cabin|barn|greenhouse|bunker|ruins|construction)$/;
const HOUSE = /^(house|detached|semidetached_house|terrace|bungalow|residential|farm|static_caravan)$/;
function styleOf(tags: Record<string, string>, h: number) {
  if (NO_WINDOWS.test(tags.building)) return 0;
  if (HOUSE.test(tags.building) || h < 10) return 1;
  return 2;
}

function heightOf(tags: Record<string, string>) {
  const num = (v?: string) => { const n = parseFloat(v ?? ''); return isFinite(n) ? n : NaN; };
  let h = num(tags.height);
  if (isNaN(h)) { const lv = num(tags['building:levels']); if (!isNaN(lv)) h = lv * LEVEL_M + (tags['roof:levels'] ? num(tags['roof:levels']) * 2 : 1); }
  if (isNaN(h)) h = DEFAULT_HEIGHT[tags.building] ?? 8;
  const minH = num(tags.min_height);
  return { h: Math.min(Math.max(h, 2.5), 550), minH: isNaN(minH) ? 0 : minH };
}

type Way = { id: number; tags: Record<string, string>; geometry: { lat: number; lon: number }[] };

// Prebuilt Overture tiles: index.json lists them, each <i>_<j>.bin is decoded as in the tool's notes.
// data/demo is the part in git (tools/demo_data.ts), data/buildings the full set each clone builds.
type TileIndex = { classes: string[]; tiles: Record<string, number> };
const indexes = new Map<string, Promise<TileIndex | null>>();
async function findPrebuilt(key: string) {
  for (const dir of ['data/demo/buildings', 'data/buildings']) {
    if (!indexes.has(dir)) indexes.set(dir, fetch(asset(`${dir}/index.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null));
    const index = await indexes.get(dir)!;
    if (index?.tiles[key] !== undefined) return { dir, classes: index.classes, empty: !index.tiles[key] };
  }
  return null;
}

async function loadPrebuilt(dir: string, i: number, j: number, classes: string[], tlat: number, tlon: number): Promise<Way[]> {
  const r = await fetch(asset(`${dir}/${i}_${j}.bin`));
  if (!r.ok) throw new Error(`tile ${i}_${j}: HTTP ${r.status}`);
  const v = new DataView(await r.arrayBuffer());
  const mLon = 111320 * Math.cos(tlat * Math.PI / 180);
  const out: Way[] = [];
  for (let o = 0; o < v.byteLength;) {
    const cls = v.getUint8(o), floors = v.getUint8(o + 1), h = v.getUint16(o + 2, true), minH = v.getUint16(o + 4, true);
    const seed = v.getUint16(o + 6, true), n = v.getUint16(o + 8, true);
    o += 10;
    const geometry = new Array(n);
    for (let k = 0; k < n; k++, o += 4) geometry[k] = { lon: tlon + v.getInt16(o, true) / 4 / mLon, lat: tlat + v.getInt16(o + 2, true) / 4 / 110540 };
    // Same tag names as OSM, so heightOf and styleOf treat both sources alike.
    const tags: Record<string, string> = { building: classes[cls] ?? 'yes' };
    if (h) tags.height = String(h / 10);
    if (floors) tags['building:levels'] = String(floors);
    if (minH) tags.min_height = String(minH / 10);
    out.push({ id: seed, tags, geometry });
  }
  return out;
}

interface Tile { key: string; lat: number; lon: number; prim?: Cesium.Primitive; loading: boolean; failedAt?: number;
  /** Nothing to draw here. Without this the tile would stay the nearest unloaded one and block the rest. */
  empty?: boolean }

export class Buildings {
  enabled = true;
  private tiles = new Map<string, Tile>();
  private busy = false;
  count = 0;
  /** Control tower positions: footprints there are left out, since towers.ts draws its own model. */
  private avoid: { lat: number; lon: number }[] = [];

  /** Sets the tower positions and reloads any tile already drawn with a tower in it. */
  setAvoid(points: { lat: number; lon: number }[]) {
    this.avoid = points;
    for (const p of points) {
      const t = this.tiles.get(Math.floor(p.lat / TILE_DEG) + ',' + Math.floor(p.lon / TILE_DEG));
      if (t?.prim) { this.scene.primitives.remove(t.prim); this.count -= (t.prim as any)._gpCount || 0; this.tiles.delete(t.key); }
    }
  }

  constructor(private scene: Cesium.Scene) {}

  update(cameraCarto: Cesium.Cartographic, cameraAgl: number) {
    const lat = Cesium.Math.toDegrees(cameraCarto.latitude), lon = Cesium.Math.toDegrees(cameraCarto.longitude);
    const mPerDegLon = 111320 * Math.cos(cameraCarto.latitude);
    const dist = (t: Tile) => Math.hypot((t.lat - lat) * 110540, (t.lon - lon) * mPerDegLon);
    for (const t of this.tiles.values()) {
      if (t.prim) t.prim.show = this.enabled;
      if (dist(t) > UNLOAD_RADIUS) { if (t.prim) { this.scene.primitives.remove(t.prim); this.count -= (t.prim as any)._gpCount || 0; } this.tiles.delete(t.key); }
    }
    if (!this.enabled || this.busy || cameraAgl > MAX_CAMERA_AGL) return;
    // Nearest unloaded tile within range.
    const i0 = Math.floor(lat / TILE_DEG), j0 = Math.floor(lon / TILE_DEG), span = 3;
    let best: Tile | null = null, bestD = Infinity;
    for (let i = i0 - span; i <= i0 + span; i++) for (let j = j0 - span; j <= j0 + span; j++) {
      const key = i + ',' + j;
      const t = this.tiles.get(key) ?? { key, lat: (i + 0.5) * TILE_DEG, lon: (j + 0.5) * TILE_DEG, loading: false };
      if (t.prim || t.loading || t.empty || (t.failedAt && performance.now() - t.failedAt < 60000)) continue;
      const d = dist(t);
      if (d < LOAD_RADIUS && d < bestD) { best = t; bestD = d; }
    }
    if (best) this.load(best, best.key.split(',').map(Number) as [number, number]);
  }

  private async load(t: Tile, [i, j]: [number, number]) {
    this.tiles.set(t.key, t);
    t.loading = true; this.busy = true;
    try {
      const src = await findPrebuilt(t.key);
      if (src?.empty) { t.empty = true; return; }
      const ways = src
        ? this.withoutTowers(await loadPrebuilt(src.dir, i, j, src.classes, t.lat, t.lon))
        : await this.fromOverpass(i, j);
      if (!this.tiles.has(t.key)) return; // unloaded while fetching
      // Ground height under each footprint, from terrain at a fixed detail level so it costs a few tiles.
      const centroids = ways.map((wy) => {
        let a = 0, o = 0; for (const g of wy.geometry) { a += g.lat; o += g.lon; }
        return Cesium.Cartographic.fromDegrees(o / wy.geometry.length, a / wy.geometry.length);
      });
      await Cesium.sampleTerrain(this.scene.terrainProvider, 13, centroids).catch(() => {});
      // One mesh per tile in a local east-north-up frame at the tile centre, so float positions stay precise.
      const center = Cesium.Cartesian3.fromDegrees(t.lon, t.lat);
      const frame = Cesium.Transforms.eastNorthUpToFixedFrame(center);
      const mesh = new MeshBuilder();
      const mLat = 110540, mLon = 111320 * Math.cos(Cesium.Math.toRadians(t.lat));
      let built = 0;
      ways.forEach((wy, k) => {
        const pts = wy.geometry.map((g: any) => new Cesium.Cartesian2((g.lon - t.lon) * mLon, (g.lat - t.lat) * mLat));
        const base = centroids[k].height ?? 0;
        const { h, minH } = heightOf(wy.tags);
        if (mesh.building(pts, base, minH, h, PALETTE[wy.id % PALETTE.length], styleOf(wy.tags, h), (wy.id % 997) * 7.31)) built++;
      });
      if (!built) { t.empty = true; return; }
      if (!this.tiles.has(t.key)) return;
      const prim = new Cesium.Primitive({
        geometryInstances: new Cesium.GeometryInstance({ geometry: mesh.geometry() }),
        appearance: buildingAppearance(), modelMatrix: frame,
        asynchronous: false, allowPicking: false, compressVertices: false, shadows: Cesium.ShadowMode.DISABLED,
      });
      (prim as any)._gpCount = built;
      t.prim = this.scene.primitives.add(prim);
      this.count += built;
    } catch (e) {
      t.failedAt = performance.now();
      console.warn('[buildings] tile failed', t.key, e);
    } finally {
      t.loading = false; this.busy = false;
    }
  }

  private async fromOverpass(i: number, j: number): Promise<Way[]> {
    const s = i * TILE_DEG, w = j * TILE_DEG, n = s + TILE_DEG, e = w + TILE_DEG;
    const bb = `${s.toFixed(4)},${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)}`;
    // Big terminals are often multipolygon relations, or tagged aeroway=terminal without building=*.
    const q = `[out:json][timeout:60];(way["building"](${bb});way["aeroway"="terminal"](${bb});` +
      `relation["building"]["type"="multipolygon"](${bb});relation["aeroway"="terminal"](${bb}););out geom qt;`;
    const data = await overpass(q, 90);
    const inTile = (g: { lat: number; lon: number }[]) => {
      let a = 0, o = 0; for (const p of g) { a += p.lat; o += p.lon; }
      a /= g.length; o /= g.length;
      return a >= s && a < n && o >= w && o < e; // each footprint belongs to one tile, so none is drawn twice
    };
    const ways: Way[] = [];
    for (const el of data.elements) {
      const tags = { ...el.tags };
      // Terminals are often building=yes or building=transportation: give them a terminal's height.
      if (tags.aeroway === 'terminal' && !(tags.building in DEFAULT_HEIGHT)) tags.building = 'terminal';
      if (!tags.building || tags.building === 'no') continue;
      // Control towers get their own model (src/towers.ts).
      if (/^(control_tower|tower)$/.test(tags.aeroway) || tags['tower:type'] === 'airport_control' || tags.service === 'aircraft_control') continue;
      if (el.type === 'way' && el.geometry?.length >= 4) { if (inTile(el.geometry)) ways.push({ id: el.id, tags, geometry: el.geometry }); }
      else if (el.type === 'relation') {
        for (const ring of outerRings(el.members ?? [])) if (ring.length >= 4 && inTile(ring)) ways.push({ id: el.id + ring.length, tags, geometry: ring });
      }
    }
    return ways;
  }

  private withoutTowers(ways: Way[]) {
    if (!this.avoid.length) return ways;
    return ways.filter((w) => {
      let a = 0, o = 0; for (const g of w.geometry) { a += g.lat; o += g.lon; }
      a /= w.geometry.length; o /= w.geometry.length;
      const mLon = 111320 * Math.cos(a * Math.PI / 180);
      // Only small footprints: a tower often stands on a terminal, which must stay.
      const near = this.avoid.some((p) => Math.hypot((p.lat - a) * 110540, (p.lon - o) * mLon) < 40);
      return !near || w.geometry.length > 40 || footprintM2(w.geometry, mLon) > 2500;
    });
  }
}

function footprintM2(g: { lat: number; lon: number }[], mLon: number) {
  let s = 0;
  for (let k = 0, m = g.length - 1; k < g.length; m = k++) s += (g[m].lon * mLon) * (g[k].lat * 110540) - (g[k].lon * mLon) * (g[m].lat * 110540);
  return Math.abs(s) / 2;
}

/** Joins a multipolygon's outer member ways end to end into closed rings. */
function outerRings(members: any[]) {
  const parts: { lat: number; lon: number }[][] = members.filter((m) => m.type === 'way' && m.role === 'outer' && m.geometry?.length >= 2).map((m) => m.geometry.filter(Boolean));
  const same = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lon - b.lon) < 1e-7;
  const rings: { lat: number; lon: number }[][] = [];
  while (parts.length) {
    const ring = parts.shift()!.slice();
    for (let guard = 0; !same(ring[0], ring[ring.length - 1]) && guard < 500; guard++) {
      const end = ring[ring.length - 1];
      const i = parts.findIndex((p) => same(p[0], end) || same(p[p.length - 1], end));
      if (i < 0) break;
      const p = parts.splice(i, 1)[0];
      ring.push(...(same(p[0], end) ? p : p.slice().reverse()).slice(1));
    }
    if (same(ring[0], ring[ring.length - 1])) rings.push(ring);
  }
  return rings;
}

/** Smallest rectangle around a footprint (edge-aligned search), if the footprint fills most of it. */
function boxOf(p: Cesium.Cartesian2[], area: number): Cesium.Cartesian2[] | null {
  let best: Cesium.Cartesian2[] | null = null, bestA = Infinity;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    const len = Cesium.Cartesian2.distance(a, b);
    if (len < 0.5) continue;
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const q of p) {
      const u = q.x * ux + q.y * uy, v = -q.x * uy + q.y * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const A = (u1 - u0) * (v1 - v0);
    if (A < bestA) {
      bestA = A;
      const at = (u: number, v: number) => new Cesium.Cartesian2(u * ux - v * uy, u * uy + v * ux);
      best = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
    }
  }
  return best && area / bestA > 0.82 ? best : null;
}

const ROOFS = ['#8a4b3c', '#6e6a66', '#5b4a42', '#7d5a45', '#4f5359', '#94634c'].map((c) => {
  const x = Cesium.Color.fromCssColorString(c); return [x.red, x.green, x.blue];
});

/** Builds walls and flat roofs for many footprints into one geometry. Walls carry (metres along the
 * wall, metres above ground) texture coordinates so the shader can draw windows. */
class MeshBuilder {
  private pos: number[] = []; private nrm: number[] = []; private st: number[] = [];
  private col: number[] = []; private info: number[] = []; private idx: number[] = [];

  building(ring: Cesium.Cartesian2[], base: number, minH: number, h: number, color: Cesium.Color, style: number, seed: number) {
    const pts = ring.slice();
    if (pts.length > 1 && Cesium.Cartesian2.distance(pts[0], pts[pts.length - 1]) < 0.05) pts.pop();
    if (pts.length < 3) return false;
    let area = 0;
    for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; area += a.x * b.y - b.x * a.y; }
    if (Math.abs(area) < 4) return false;
    if (area < 0) pts.reverse(); // counter-clockwise, so the outward side of each wall is on its right
    // Sink the base a few metres so sloped ground never shows a gap under the walls.
    const z0 = base + (minH || -3), z1 = base + h;
    const c = [color.red, color.green, color.blue];
    const roof = c.map((x) => x * 0.72);
    let u = seed;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const len = Cesium.Cartesian2.distance(a, b);
      if (len < 0.05) continue;
      const nx = (b.y - a.y) / len, ny = -(b.x - a.x) / len;
      const v = this.pos.length / 3;
      for (const [p, z, su] of [[a, z0, u], [b, z0, u + len], [b, z1, u + len], [a, z1, u]] as [Cesium.Cartesian2, number, number][]) {
        this.pos.push(p.x, p.y, z); this.nrm.push(nx, ny, 0); this.st.push(su, z - base);
        this.col.push(...c); this.info.push(h, style, seed);
      }
      this.idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
      u += len;
    }
    if (style === 1 && pts.length <= 12) {
      const box = pts.length === 4 ? pts : boxOf(pts, Math.abs(area) / 2);
      if (box && this.gable(box, z1, h, seed, c)) return true;
    }
    const tri = Cesium.PolygonPipeline.triangulate(pts);
    const v = this.pos.length / 3;
    for (const p of pts) {
      this.pos.push(p.x, p.y, z1); this.nrm.push(0, 0, 1); this.st.push(p.x, -1);
      this.col.push(...roof); this.info.push(h, 0, seed);
    }
    for (const i of tri) this.idx.push(v + i);
    return true;
  }

  /** Gabled roof over a near-rectangular house, ridge along the long side. */
  private gable(p: Cesium.Cartesian2[], z1: number, h: number, seed: number, wall: number[]) {
    const e = (i: number) => Cesium.Cartesian2.subtract(p[(i + 1) % 4], p[i % 4], new Cesium.Cartesian2());
    for (let i = 0; i < 4; i++) {
      const a = e(i), b = e(i + 1);
      if (Math.abs(Cesium.Cartesian2.dot(a, b)) > 0.2 * Cesium.Cartesian2.magnitude(a) * Cesium.Cartesian2.magnitude(b)) return false;
    }
    // Rotate so p0->p1 is a short side.
    if (Cesium.Cartesian2.magnitude(e(0)) > Cesium.Cartesian2.magnitude(e(1))) p = [p[1], p[2], p[3], p[0]];
    const [a, b, c, d] = p;
    const short = Cesium.Cartesian2.distance(a, b);
    if (short > 16) return false;
    const rise = Math.min(short * 0.38, 4);
    const mid = (x: Cesium.Cartesian2, y: Cesium.Cartesian2) => new Cesium.Cartesian2((x.x + y.x) / 2, (x.y + y.y) / 2);
    const m1 = mid(a, b), m2 = mid(c, d), zr = z1 + rise;
    const roof = ROOFS[Math.floor(seed) % ROOFS.length];
    const face = (q: [number, number, number][], col: number[], style: number) => {
      const [p0, p1, p2] = q.map((x) => new Cesium.Cartesian3(...x));
      const n = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(Cesium.Cartesian3.subtract(p1, p0, new Cesium.Cartesian3()),
        Cesium.Cartesian3.subtract(p2, p0, new Cesium.Cartesian3()), new Cesium.Cartesian3()), new Cesium.Cartesian3());
      const v = this.pos.length / 3;
      for (const x of q) { this.pos.push(...x); this.nrm.push(n.x, n.y, n.z); this.st.push(0, -1); this.col.push(...col); this.info.push(h, style, seed); }
      this.idx.push(v, v + 1, v + 2);
      if (q.length === 4) this.idx.push(v, v + 2, v + 3);
    };
    // Counter-clockwise footprint: b->c and d->a are the long sides.
    face([[b.x, b.y, z1], [c.x, c.y, z1], [m2.x, m2.y, zr], [m1.x, m1.y, zr]], roof, 0);
    face([[d.x, d.y, z1], [a.x, a.y, z1], [m1.x, m1.y, zr], [m2.x, m2.y, zr]], roof, 0);
    face([[a.x, a.y, z1], [b.x, b.y, z1], [m1.x, m1.y, zr]], wall, 0);
    face([[c.x, c.y, z1], [d.x, d.y, z1], [m2.x, m2.y, zr]], wall, 0);
    return true;
  }

  geometry() {
    const n = this.pos.length / 3;
    const attr = (values: ArrayLike<number> & ArrayBufferView, size: number, type = Cesium.ComponentDatatype.FLOAT) =>
      new Cesium.GeometryAttribute({ componentDatatype: type, componentsPerAttribute: size, values: values as any });
    return new Cesium.Geometry({
      attributes: {
        position: attr(new Float64Array(this.pos), 3, Cesium.ComponentDatatype.DOUBLE),
        normal: attr(new Float32Array(this.nrm), 3),
        st: attr(new Float32Array(this.st), 2),
        color: attr(new Float32Array(this.col), 3),
        info: attr(new Float32Array(this.info), 3),
      } as any,
      indices: n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx),
      primitiveType: Cesium.PrimitiveType.TRIANGLES,
      boundingSphere: Cesium.BoundingSphere.fromVertices(this.pos),
    });
  }
}

const VS = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 normal;
in vec2 st;
in vec3 color;
in vec3 info;
in float batchId;
out vec3 v_normalEC;
out vec2 v_st;
out vec3 v_color;
out vec3 v_info;
out float v_wall;
void main() {
  vec4 p = czm_computePosition();
  v_normalEC = czm_normal * normal;
  v_st = st; v_color = color; v_info = info; v_wall = 1.0 - normal.z;
  gl_Position = czm_modelViewProjectionRelativeToEye * p;
}`;

// Windows: a grid of panes on every wall, dark glass by day and a random share lit warm at night.
// Far away the grid fades to its average so it doesn't shimmer.
const FS = `
in vec3 v_normalEC;
in vec2 v_st;
in vec3 v_color;
in vec3 v_info;
in float v_wall;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec3 n = normalize(v_normalEC);
  vec3 upWC = normalize((czm_model * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
  float day = smoothstep(-0.1, 0.12, dot(normalize(czm_sunDirectionWC), upWC));
  float sun = max(dot(n, czm_lightDirectionEC), 0.0) * day;
  vec3 col = v_color * (0.16 + 0.22 * day + 0.62 * sun);
  float style = v_info.y;
  if (v_wall > 0.5 && style > 0.5) {
    bool office = style > 1.5;
    float levelH = office ? 3.5 : 2.9, bayW = office ? 2.2 : 3.4;
    vec2 cell = vec2(v_st.x / bayW, (v_st.y - (office ? 0.6 : 0.9)) / levelH);
    vec2 f = fract(cell), id = floor(cell);
    vec2 lo = office ? vec2(0.08, 0.18) : vec2(0.25, 0.3), hi = office ? vec2(0.92, 0.92) : vec2(0.75, 0.78);
    float pane = step(lo.x, f.x) * step(f.x, hi.x) * step(lo.y, f.y) * step(f.y, hi.y);
    float inside = step(0.0, cell.y) * step(v_st.y, v_info.x - 1.2);
    float fill = (hi.x - lo.x) * (hi.y - lo.y);
    float fw = max(fwidth(cell.x), fwidth(cell.y));
    float w = mix(pane, fill, clamp(fw * 1.6 - 0.4, 0.0, 1.0)) * inside;
    float lit = step(office ? 0.62 : 0.5, hash(id + v_info.z));
    vec3 glass = mix(vec3(0.05, 0.06, 0.08), vec3(0.22, 0.28, 0.34), day) + vec3(0.1) * sun;
    vec3 light = vec3(1.0, 0.78, 0.45) * (0.75 + 0.5 * hash(id.yx + v_info.z)) * (1.0 - day);
    float far = clamp(fw * 1.6 - 0.4, 0.0, 1.0);
    vec3 pcol = glass + light * mix(lit, 0.4, far);
    col = mix(col, pcol, w);
  }
  out_FragColor = vec4(col, 1.0);
}`;

let appearance: Cesium.Appearance | null = null;
function buildingAppearance() {
  appearance ??= new Cesium.Appearance({
    vertexShaderSource: VS, fragmentShaderSource: FS, translucent: false, closed: false,
    renderState: { depthTest: { enabled: true }, depthMask: true, cull: { enabled: false } },
  } as any);
  return appearance;
}
