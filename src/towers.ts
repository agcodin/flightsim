// Airport control towers from OSM, drawn with the Blender tower model (tools/blender/gse_models.py)
// scaled to the mapped height. Airports without a mapped tower get none.
import * as Cesium from 'cesium';
import { asset } from './asset';
import type { Tower } from './airportData';

const MODEL_H = 44; // height of the model, mast included (m)

export class Towers {
  private models: Cesium.Model[] = [];
  private icao = '';
  constructor(private scene: Cesium.Scene) {}

  async setAirport(icao: string, towers: Tower[]) {
    if (icao === this.icao) return;
    this.clear(); this.icao = icao;
    if (!towers.length) return;
    const grounds = await Cesium.sampleTerrain(this.scene.terrainProvider, 13, towers.map((t) => Cesium.Cartographic.fromDegrees(t.lon, t.lat))).catch(() => null);
    for (const [i, t] of towers.entries()) {
      if (this.icao !== icao) return;
      // Mapped heights are to the cab roof; unmapped towers get a typical 40 m.
      const h = Math.max(18, Math.min(110, t.height || 40));
      const m = Cesium.Matrix4.multiplyByUniformScale(
        Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(t.lon, t.lat, grounds?.[i]?.height ?? 0)), h / (MODEL_H - 5), new Cesium.Matrix4());
      const model = await Cesium.Model.fromGltfAsync({ url: asset('models/gse/tower.glb'), modelMatrix: m, scene: this.scene, shadows: Cesium.ShadowMode.DISABLED }).catch(() => null);
      if (!model || this.icao !== icao) { model?.destroy(); return; }
      this.models.push(this.scene.primitives.add(model));
    }
  }

  clear() {
    for (const m of this.models) this.scene.primitives.remove(m);
    this.models = []; this.icao = '';
  }
}
