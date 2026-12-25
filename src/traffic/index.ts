// Combines live ADS-B and AI traffic and hands both to the renderer.
import * as Cesium from 'cesium';
import { API } from '../asset';
import { LiveTraffic } from './live';
import { AITraffic, type RunwayEnd, type OtherAircraft } from './ai';
import { TrafficRenderer } from './renderer';
import { TerrainCache } from './terrainCache';
import { airportLayout } from '../airportData';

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

  get activeAirport() { return this.airport; }

  /** Moves AI operations to another airport. Live traffic follows the player by itself. */
  setAirport(icao: string, ends: RunwayEnd[], playerRunway: string, player: { lat: number; lon: number }) {
    const changed = icao !== this.airport || !this.layoutFor;
    if (icao !== this.airport) { this.ai.aircraft.clear(); this.metarAt = 0; this.airport = icao; }
    this.ai.setRunways(ends, playerRunway);
    if (changed) {
      this.layoutFor = icao;
      airportLayout(icao).then((L) => { if (this.airport === icao) this.ai.setLayout(L, player); });
    }
  }
  private layoutFor = '';

  /** Everything currently tracked, for the map. */
  list() { return [...this.live.aircraft.values(), ...this.ai.aircraft.values()]; }

  /** Altimeter from the METAR turns ADS-B pressure altitude into height above sea level. */
  private async refreshMetar() {
    if (!API || performance.now() < this.metarAt) return;
    this.metarAt = performance.now() + 10 * 60000;
    try {
      const [m] = await fetch(`${API}/awc/api/data/metar?ids=${this.airport}&format=json`).then((r) => r.json());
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
    let parked = 0, taxi = 0;
    for (const a of this.ai.aircraft.values()) { if (a.phase === 'parked') parked++; else if (a.onGround) taxi++; }
    return `${this.live.status}, ${this.ai.aircraft.size} AI (${parked} parked, ${taxi} on ground), ${this.renderer.drawnCount} drawn`;
  }
}
