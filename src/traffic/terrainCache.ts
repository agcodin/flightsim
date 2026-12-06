// Ground heights for traffic, sampled at full detail in small batches and cached on a ~50 m grid.
import * as Cesium from 'cesium';

const CELL = 0.0005;
export class TerrainCache {
  private map = new Map<string, number>();
  private pending = new Set<string>();
  private queue: [string, number, number][] = [];
  private running = false;
  constructor(private provider: Cesium.TerrainProvider) {}

  get(lat: number, lon: number): number | undefined {
    const i = Math.round(lat / CELL), j = Math.round(lon / CELL), k = i + ',' + j;
    const h = this.map.get(k);
    if (h === undefined && !this.pending.has(k)) { this.pending.add(k); this.queue.push([k, i * CELL, j * CELL]); this.flush(); }
    return h;
  }

  private async flush() {
    if (this.running || !this.queue.length) return;
    this.running = true;
    const batch = this.queue.splice(0, 64);
    const cartos = batch.map(([, a, o]) => Cesium.Cartographic.fromDegrees(o, a));
    try { await Cesium.sampleTerrainMostDetailed(this.provider, cartos); } catch { /* leave undefined, retried later */ }
    batch.forEach(([k], n) => { this.pending.delete(k); if (cartos[n].height !== undefined) this.map.set(k, cartos[n].height); });
    if (this.map.size > 20000) this.map.clear();
    this.running = false;
    this.flush();
  }
}
