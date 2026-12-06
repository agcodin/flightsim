// Combines live ADS-B and AI traffic and hands both to the renderer.
import * as Cesium from 'cesium';
import { LiveTraffic } from './live';
import { AITraffic, type RunwayEnd, type OtherAircraft } from './ai';
import { TrafficRenderer } from './renderer';
import { TerrainCache } from './terrainCache';

export class TrafficManager {
  live: LiveTraffic;
  ai: AITraffic;
  renderer: TrafficRenderer;
  enabled = true;
  private metarAt = 0;
  metar = '';

  constructor(scene: Cesium.Scene, private airport: string) {
    const terrain = new TerrainCache(scene.terrainProvider);
    this.live = new LiveTraffic(terrain);
    this.ai = new AITraffic(terrain);
    this.renderer = new TrafficRenderer(scene);
  }

  setRunways(ends: RunwayEnd[], playerRunway: string) { this.ai.setRunways(ends, playerRunway); }

  /** Altimeter from the METAR turns ADS-B pressure altitude into height above sea level. */
  private async refreshMetar() {
    if (performance.now() < this.metarAt) return;
    this.metarAt = performance.now() + 10 * 60000;
    try {
      const [m] = await fetch(`/api/awc/api/data/metar?ids=${this.airport}&format=json`).then((r) => r.json());
      if (m?.altim) this.live.qnhFt = (m.altim - 1013.25) * 27.3;
      this.metar = m?.rawOb ?? '';
    } catch { this.metarAt = performance.now() + 60000; }
  }

  update(dt: number, player: OtherAircraft, camera: Cesium.Cartesian3, day: number) {
    if (!this.enabled) { this.renderer.update([], camera, day); return; }
    this.refreshMetar();
    this.live.poll(player.lat, player.lon);
    this.live.update(dt);
    const liveList = [...this.live.aircraft.values()];
    const others: OtherAircraft[] = [player, ...liveList.map((a) => ({ id: a.id, lat: a.lat, lon: a.lon, alt: a.alt, onGround: a.onGround }))];
    this.ai.update(dt, performance.now() / 1000, others);
    this.renderer.update([...liveList, ...this.ai.aircraft.values()], camera, day);
  }

  get status() {
    return `${this.live.status}, ${this.ai.aircraft.size} AI, ${this.renderer.drawnCount} drawn`;
  }
}
