// Moves glTF nodes the way FlightGear's model animations do: rotate, translate and spin,
// driven by named properties. Used by the 3D cockpits and the exterior models.
import * as Cesium from 'cesium';

export interface Anim {
  type: 'rotate' | 'translate' | 'spin'; nodes: string[]; property: string; factor: number; offset: number;
  center: number[]; axis: number[]; min?: number; max?: number; table?: [number, number][];
}
const MAX_RPM = 400;
export type PropFn = (p: string) => number | undefined;

export class NodeAnimator {
  private nodeAnims = new Map<string, number[]>();
  private spin: number[];
  private axes: Cesium.Cartesian3[]; private centers: Cesium.Cartesian3[];
  private m = new Cesium.Matrix4(); private tmp = new Cesium.Matrix4(); private tmp2 = new Cesium.Matrix4();
  private v = new Cesium.Cartesian3(); private q = new Cesium.Quaternion(); private r = new Cesium.Matrix3();

  /** order: per node, animation indices innermost first. Without it, file order is used. */
  constructor(private anims: Anim[], order?: Record<string, number[]>) {
    if (order) for (const [n, l] of Object.entries(order)) this.nodeAnims.set(n, l);
    else anims.forEach((a, i) => a.nodes.forEach((n) => { const l = this.nodeAnims.get(n) ?? []; l.push(i); this.nodeAnims.set(n, l); }));
    // A spin turns a part about its own axle, so it has to act before the part is moved. The models
    // list wheel spin after the gear retraction, which swung the retracted wheels around the axle's
    // gear-down position, out through the belly.
    for (const [n, l] of this.nodeAnims) {
      this.nodeAnims.set(n, [...l.filter((i) => anims[i].type === 'spin'), ...l.filter((i) => anims[i].type !== 'spin')]);
    }
    this.spin = anims.map(() => 0);
    this.axes = anims.map((a) => Cesium.Cartesian3.fromArray(a.axis));
    this.centers = anims.map((a) => Cesium.Cartesian3.fromArray(a.center));
  }

  private value(a: Anim, prop: PropFn) {
    const raw = prop(a.property);
    if (raw === undefined) return 0; // unmapped properties leave the part at rest
    let v: number;
    if (a.table?.length) {
      const t = a.table;
      if (raw <= t[0][0]) v = t[0][1];
      else if (raw >= t[t.length - 1][0]) v = t[t.length - 1][1];
      else {
        let i = 0; while (raw > t[i + 1][0]) i++;
        const f = (raw - t[i][0]) / (t[i + 1][0] - t[i][0]);
        v = t[i][1] + f * (t[i + 1][1] - t[i][1]);
      }
    } else v = raw * a.factor + a.offset;
    if (a.min !== undefined) v = Math.max(a.min, v);
    if (a.max !== undefined) v = Math.min(a.max, v);
    return v;
  }

  apply(model: Cesium.Model, prop: PropFn, dt: number) {
    if (!model.ready) return;
    // Spin animations integrate their rate (rpm) into an angle once per frame. Faster than ~400 rpm
    // only strobes at display frame rates, so the visible rate is capped there.
    this.anims.forEach((a, i) => {
      if (a.type !== 'spin') return;
      const rpm = Math.max(-MAX_RPM, Math.min(MAX_RPM, this.value(a, prop)));
      this.spin[i] = (this.spin[i] + rpm * 6 * dt) % 360;
    });
    for (const [name, list] of this.nodeAnims) {
      const node = model.getNode(name);
      if (!node) continue;
      // Animations listed first act first (innermost), as in FlightGear.
      Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY, this.m);
      for (const i of list) {
        const a = this.anims[i];
        const v = a.type === 'spin' ? this.spin[i] : this.value(a, prop);
        if (v === 0) continue;
        if (a.type === 'translate') {
          Cesium.Matrix4.fromTranslation(Cesium.Cartesian3.multiplyByScalar(this.axes[i], v, this.v), this.tmp);
        } else {
          // Checked against the 777 yoke: positive angles follow the right-hand rule in glTF axes.
          Cesium.Matrix3.fromQuaternion(Cesium.Quaternion.fromAxisAngle(this.axes[i], v * Math.PI / 180, this.q), this.r);
          Cesium.Matrix4.fromRotationTranslation(this.r, this.centers[i], this.tmp);
          Cesium.Matrix4.multiplyByTranslation(this.tmp, Cesium.Cartesian3.negate(this.centers[i], this.v), this.tmp);
        }
        Cesium.Matrix4.multiply(this.tmp, this.m, this.tmp2);
        Cesium.Matrix4.clone(this.tmp2, this.m);
      }
      node.matrix = Cesium.Matrix4.clone(this.m, node.matrix ?? new Cesium.Matrix4());
    }
  }
}
