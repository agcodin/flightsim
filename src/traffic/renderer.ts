// Draws traffic: one low-poly model per aircraft (nearest MAX_DRAWN only), nav/beacon/strobe
// lights from a shared billboard collection, and optional callsign labels.
import * as Cesium from 'cesium';
import { asset } from '../asset';
import type { Traffic } from './types';
import { liveryShader } from './livery';

const MAX_DRAWN = 80;
const MAX_RANGE = 45000;
const LABEL_RANGE = 12000;
const GROUND_LABEL_RANGE = 600; // parked aircraft stand so close that their labels overlap from further away
// Traffic models, all normalized to one frame (74.667 m long, nose at x 30.863, wheels 5.74 m down),
// so placement and scale work the same for every type. The airliners come from tools/blender/airliner.py,
// the GA model from tools/decimate.py.
type Shape = 'wide' | 'b737' | 'a320' | 'ga';
const MODEL_URL: Record<Shape, string> = {
  wide: asset('models/traffic/airliner.glb'), b737: asset('models/traffic/b737.glb'), a320: asset('models/traffic/a320.glb'), ga: asset('models/traffic/ga.glb'),
};
export function shapeFor(type: string, scale: number): Shape {
  const t = type.toUpperCase();
  if (scale < 0.2) return 'ga';
  if (/^(B73|B3|B71|MD8|MD9|B75|B72)/.test(t)) return 'b737';
  if (/^(A31|A32|A2|A20|A21|A22|BCS|E1|E7|E9|E2|CRJ|CL6|DH8|AT7|AT4|E5|SF34)/.test(t) || scale < 0.6) return 'a320';
  return 'wide';
}
// Light positions per model (x forward, y left, z up), in the shared frame, scaled with the aircraft:
// left nav, right nav, beacon, tail strobe.
const LIGHT_COLORS = ['#ff2a1a', '#2bff5a', '#ff1a10', '#ffffff'];
const LIGHT_POS: Record<Shape, [number, number, number][]> = {
  // Airliners from tools/blender/airliner.py (wingtips as printed by the script).
  wide: [[-14.5, 32.7, 1.8], [-14.5, -32.7, 1.8], [-5, 0, 3.8], [-43.8, 0, 2.1]],
  b737: [[-10.7, 32.9, 4.4], [-10.7, -32.9, 4.4], [-5, 0, 4.5], [-43.8, 0, 3.0]],
  a320: [[-12.3, 34.4, 5.3], [-12.3, -34.4, 5.3], [-5, 0, 6.4], [-43.8, 0, 4.6]],
  ga: [[10, 50.5, 13], [10, -50.5, 13], [-38, 0, 16], [-43.5, 0, 6]],
};

function glow(color: string) {
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const g = c.getContext('2d')!, grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, '#fff'); grad.addColorStop(0.2, color); grad.addColorStop(0.5, color + '44'); grad.addColorStop(1, color + '00');
  g.fillStyle = grad; g.fillRect(0, 0, 32, 32);
  return c;
}

interface Drawn { model?: Cesium.Model; shader?: Cesium.CustomShader; night?: number; shape: Shape; loading: boolean; lights: Cesium.Billboard[]; label: Cesium.Label; seen: number }

export class TrafficRenderer {
  private drawn = new Map<string, Drawn>();
  private bb: Cesium.BillboardCollection;
  private labels: Cesium.LabelCollection;
  private images = LIGHT_COLORS.map(glow);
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
          loading: false, seen: now, shape: shapeFor(t.type, t.scale),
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
        // Airliners get their airline's colours (see livery.ts); the GA model has none.
        if (dr.shape !== 'ga') dr.shader = liveryShader(t.callsign, dr.shape);
        Cesium.Model.fromGltfAsync({ url: MODEL_URL[dr.shape], modelMatrix: this.m, scene: this.scene, shadows: Cesium.ShadowMode.DISABLED, customShader: dr.shader })
          .then((m) => { if (this.drawn.get(t.id) === dr) { dr!.model = this.scene.primitives.add(m); } else m.destroy(); });
      }
      if (dr.model) {
        Cesium.Matrix4.clone(this.m, dr.model.modelMatrix);
        dr.model.show = t.opacity > 0.02;
        const lc = 2 * day; dr.model.lightColor = Cesium.Cartesian3.fromElements(lc, lc, lc, dr.model.lightColor ?? new Cesium.Cartesian3());
        dr.model.imageBasedLighting.imageBasedLightingFactor = new Cesium.Cartesian2(0.08 + 0.92 * day, 0.08 + 0.92 * day);
        if (dr.shader && Math.abs((dr.night ?? -1) - (1 - day)) > 0.03) { dr.night = 1 - day; dr.shader.setUniform('u_night', dr.night); }
        if (t.opacity < 1) dr.model.color = Cesium.Color.WHITE.withAlpha(t.opacity);
        else if (dr.model.color) dr.model.color = undefined as any;
      }
      LIGHT_POS[dr.shape].forEach(([x, y, z], i) => {
        const b = dr!.lights[i];
        // The setter copies, and ignores a value equal to the current one, so compute into scratch.
        b.position = Cesium.Matrix4.multiplyByPoint(this.m, Cesium.Cartesian3.fromElements(x, y, z, this.tmp), this.lp);
        const isBeacon = i === 2, isStrobe = i === 3 && !t.onGround;
        b.show = t.opacity > 0.3 && (isBeacon ? flash : i === 3 ? (isStrobe ? now % 1300 < 60 : true) : true);
        b.color = Cesium.Color.WHITE.withAlpha(isBeacon || (i === 3 && isStrobe) ? 1 : steady);
      });
      dr.label.show = this.showLabels && d < (t.onGround ? GROUND_LABEL_RANGE : LABEL_RANGE) && t.opacity > 0.5;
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
