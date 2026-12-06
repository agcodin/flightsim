// Draws traffic: one low-poly model per aircraft (nearest MAX_DRAWN only), nav/beacon/strobe
// lights from a shared billboard collection, and optional callsign labels.
import * as Cesium from 'cesium';
import type { Traffic } from './types';

const MAX_DRAWN = 60;
const MAX_RANGE = 45000;
const LABEL_RANGE = 12000;
// Light positions on the 777 model (x forward, y left, z up), scaled with the aircraft.
const LIGHTS: [string, number, number, number][] = [
  ['#ff2a1a', -15.4, 31.3, 1.64], ['#2bff5a', -15.4, -31.3, 1.64], ['#ff1a10', 0, 0, 3.6], ['#ffffff', -42.9, 0, 1.3],
];

function glow(color: string) {
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const g = c.getContext('2d')!, grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, '#fff'); grad.addColorStop(0.2, color); grad.addColorStop(0.5, color + '44'); grad.addColorStop(1, color + '00');
  g.fillStyle = grad; g.fillRect(0, 0, 32, 32);
  return c;
}

interface Drawn { model?: Cesium.Model; loading: boolean; lights: Cesium.Billboard[]; label: Cesium.Label; seen: number }

export class TrafficRenderer {
  private drawn = new Map<string, Drawn>();
  private bb: Cesium.BillboardCollection;
  private labels: Cesium.LabelCollection;
  private images = LIGHTS.map(([c]) => glow(c));
  private hpr = new Cesium.HeadingPitchRoll();
  private pos = new Cesium.Cartesian3();
  private tmp = new Cesium.Cartesian3();
  private lp = new Cesium.Cartesian3();
  private m = new Cesium.Matrix4();
  showLabels = true;
  drawnCount = 0;

  constructor(private scene: Cesium.Scene) {
    this.bb = scene.primitives.add(new Cesium.BillboardCollection());
    this.labels = scene.primitives.add(new Cesium.LabelCollection());
  }

  update(list: Traffic[], camera: Cesium.Cartesian3, day: number) {
    const now = performance.now();
    // Nearest first, so the model budget goes to what is visible.
    const ranked = list.map((t) => {
      Cesium.Cartesian3.fromDegrees(t.lon, t.lat, t.alt, Cesium.Ellipsoid.WGS84, this.tmp);
      return { t, d: Cesium.Cartesian3.distance(this.tmp, camera) };
    }).filter((x) => x.d < MAX_RANGE).sort((a, b) => a.d - b.d).slice(0, MAX_DRAWN);
    const flash = now % 1200 < 110;
    const steady = 0.2 + 0.8 * (1 - day);
    for (const { t, d } of ranked) {
      let dr = this.drawn.get(t.id);
      if (!dr) {
        dr = {
          loading: false, seen: now,
          lights: this.images.map((image) => this.bb.add({ position: new Cesium.Cartesian3(), image, width: 18, height: 18, scaleByDistance: new Cesium.NearFarScalar(200, 1.2, 30000, 0.45) })),
          label: this.labels.add({ position: new Cesium.Cartesian3(), text: '', font: '12px ui-monospace, Menlo, monospace', fillColor: Cesium.Color.WHITE,
            outlineColor: Cesium.Color.BLACK, outlineWidth: 3, style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -26), showBackground: false, disableDepthTestDistance: 2e4 }),
        };
        this.drawn.set(t.id, dr);
      }
      dr.seen = now;
      Cesium.Cartesian3.fromDegrees(t.lon, t.lat, t.alt, Cesium.Ellipsoid.WGS84, this.pos);
      this.hpr.heading = Cesium.Math.toRadians(t.heading - 90);
      this.hpr.pitch = Cesium.Math.toRadians(t.pitch);
      this.hpr.roll = Cesium.Math.toRadians(t.roll);
      Cesium.Transforms.headingPitchRollToFixedFrame(this.pos, this.hpr, Cesium.Ellipsoid.WGS84, Cesium.Transforms.eastNorthUpToFixedFrame, this.m);
      Cesium.Matrix4.multiplyByUniformScale(this.m, t.scale, this.m);
      if (!dr.model && !dr.loading) {
        dr.loading = true;
        Cesium.Model.fromGltfAsync({ url: '/models/traffic/airliner.glb', modelMatrix: this.m, scene: this.scene, shadows: Cesium.ShadowMode.DISABLED })
          .then((m) => { if (this.drawn.get(t.id) === dr) { dr!.model = this.scene.primitives.add(m); } else m.destroy(); });
      }
      if (dr.model) {
        Cesium.Matrix4.clone(this.m, dr.model.modelMatrix);
        dr.model.show = t.opacity > 0.02;
        const lc = 2 * day; dr.model.lightColor = Cesium.Cartesian3.fromElements(lc, lc, lc, dr.model.lightColor ?? new Cesium.Cartesian3());
        dr.model.imageBasedLighting.imageBasedLightingFactor = new Cesium.Cartesian2(0.08 + 0.92 * day, 0.08 + 0.92 * day);
        if (t.opacity < 1) dr.model.color = Cesium.Color.WHITE.withAlpha(t.opacity);
        else if (dr.model.color) dr.model.color = undefined as any;
      }
      LIGHTS.forEach(([, x, y, z], i) => {
        const b = dr!.lights[i];
        // The setter copies, and ignores a value equal to the current one, so compute into scratch.
        b.position = Cesium.Matrix4.multiplyByPoint(this.m, Cesium.Cartesian3.fromElements(x, y, z, this.tmp), this.lp);
        const isBeacon = i === 2, isStrobe = i === 3 && !t.onGround;
        b.show = t.opacity > 0.3 && (isBeacon ? flash : i === 3 ? (isStrobe ? now % 1300 < 60 : true) : true);
        b.color = Cesium.Color.WHITE.withAlpha(isBeacon || (i === 3 && isStrobe) ? 1 : steady);
      });
      dr.label.show = this.showLabels && d < LABEL_RANGE && t.opacity > 0.5;
      if (dr.label.show) {
        dr.label.position = this.pos;
        const agl = t.onGround ? '' : ` ${Math.round(t.alt / 0.3048 / 100) * 100}ft`;
        dr.label.text = `${t.callsign} ${t.type}${t.source === 'ai' ? ' (AI)' : ''}${agl}`;
      }
    }
    // Drop aircraft that left the list or the budget.
    for (const [id, dr] of this.drawn) {
      if (dr.seen === now) continue;
      if (dr.model) this.scene.primitives.remove(dr.model);
      dr.lights.forEach((b) => this.bb.remove(b));
      this.labels.remove(dr.label);
      this.drawn.delete(id);
    }
    this.drawnCount = this.drawn.size;
  }
}
