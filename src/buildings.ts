// Extruded 3D buildings from OpenStreetMap footprints, loaded in tiles around the camera.
// Each tile becomes one batched Primitive (one draw call, geometry built in Cesium's workers).
import * as Cesium from 'cesium';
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
  university: 16, parking: 12, stadium: 25,
};
// Muted facade colours; the per-building pick is stable so tiles don't flicker between loads.
const PALETTE = ['#c9c3b8', '#b9b4aa', '#d6d0c4', '#a8a59e', '#c2b6a3', '#b3aea6', '#d9d5cc', '#9fa3a6'].map((c) => Cesium.Color.fromCssColorString(c));

function heightOf(tags: Record<string, string>) {
  const num = (v?: string) => { const n = parseFloat(v ?? ''); return isFinite(n) ? n : NaN; };
  let h = num(tags.height);
  if (isNaN(h)) { const lv = num(tags['building:levels']); if (!isNaN(lv)) h = lv * LEVEL_M + (tags['roof:levels'] ? num(tags['roof:levels']) * 2 : 1); }
  if (isNaN(h)) h = DEFAULT_HEIGHT[tags.building] ?? 8;
  const minH = num(tags.min_height);
  return { h: Math.min(Math.max(h, 2.5), 550), minH: isNaN(minH) ? 0 : minH };
}

interface Tile { key: string; lat: number; lon: number; prim?: Cesium.Primitive; loading: boolean; failedAt?: number }

export class Buildings {
  enabled = true;
  private tiles = new Map<string, Tile>();
  private busy = false;
  count = 0;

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
      if (t.prim || t.loading || (t.failedAt && performance.now() - t.failedAt < 60000)) continue;
      const d = dist(t);
      if (d < LOAD_RADIUS && d < bestD) { best = t; bestD = d; }
    }
    if (best) this.load(best, best.key.split(',').map(Number) as [number, number]);
  }

  private async load(t: Tile, [i, j]: [number, number]) {
    this.tiles.set(t.key, t);
    t.loading = true; this.busy = true;
    try {
      const s = i * TILE_DEG, w = j * TILE_DEG, n = s + TILE_DEG, e = w + TILE_DEG;
      const q = `[out:json][timeout:60];way["building"](${s.toFixed(4)},${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)});out geom qt;`;
      const data = await overpass(q, 90);
      const ways = data.elements.filter((el) => el.type === 'way' && el.geometry?.length >= 4 && el.tags?.building && el.tags.building !== 'no');
      if (!this.tiles.has(t.key)) return; // unloaded while fetching
      // Ground height under each footprint, from terrain at a fixed detail level so it costs a few tiles.
      const centroids = ways.map((wy) => {
        let a = 0, o = 0; for (const g of wy.geometry) { a += g.lat; o += g.lon; }
        return Cesium.Cartographic.fromDegrees(o / wy.geometry.length, a / wy.geometry.length);
      });
      await Cesium.sampleTerrain(this.scene.terrainProvider, 13, centroids).catch(() => {});
      const instances: Cesium.GeometryInstance[] = [];
      ways.forEach((wy, k) => {
        const pts = wy.geometry.map((g: any) => Cesium.Cartesian3.fromDegrees(g.lon, g.lat));
        if (pts.length > 1 && Cesium.Cartesian3.equalsEpsilon(pts[0], pts[pts.length - 1], 0, 0.01)) pts.pop();
        if (pts.length < 3) return;
        const base = centroids[k].height ?? 0;
        const { h, minH } = heightOf(wy.tags);
        // Sink the base a few metres so sloped ground never shows a gap under the walls.
        instances.push(new Cesium.GeometryInstance({
          geometry: new Cesium.PolygonGeometry({
            polygonHierarchy: new Cesium.PolygonHierarchy(pts), height: base + (minH || -3), extrudedHeight: base + h,
            vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
          attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(PALETTE[wy.id % PALETTE.length]) },
        }));
      });
      if (!instances.length || !this.tiles.has(t.key)) return;
      const prim = new Cesium.Primitive({
        geometryInstances: instances,
        appearance: new Cesium.PerInstanceColorAppearance({ flat: false, translucent: false, closed: true }),
        asynchronous: true, releaseGeometryInstances: true, allowPicking: false, compressVertices: true,
        shadows: Cesium.ShadowMode.DISABLED,
      });
      (prim as any)._gpCount = instances.length;
      t.prim = this.scene.primitives.add(prim);
      this.count += instances.length;
    } catch (e) {
      t.failedAt = performance.now();
      console.warn('[buildings] tile failed', t.key, e);
    } finally {
      t.loading = false; this.busy = false;
    }
  }
}
