// 3D cockpit: the flight deck model with moving controls, plus our glass displays on its screens.
// Only loaded and drawn in the cockpit camera.
import * as Cesium from 'cesium';
import { drawPFD, drawND, drawEICAS, drawMFD, type FlightData } from './displays';

interface Anim {
  type: 'rotate' | 'translate'; nodes: string[]; property: string; factor: number; offset: number;
  center: number[]; axis: number[]; min?: number; max?: number; table?: [number, number][];
}
interface Screen { name: string; kind: 'pfd' | 'nd' | 'eicas' | 'mfd'; center: number[]; right: number[]; up: number[]; width: number; height: number }

const TILE = 512, COLS = 4;

/** glTF axes (x left, y up, z forward) to the model frame used by modelMatrix (forward, left, up). */
const toFrame = (v: number[]) => [v[2], v[0], v[1]];

export class Cockpit {
  model: Cesium.Model | null = null;
  private anims: Anim[] = [];
  private nodeAnims = new Map<string, number[]>();
  private screens: Screen[] = [];
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private texture: any = null; // Cesium.Texture is internal (not in the public typings)
  private primitive: Cesium.Primitive | null = null;
  private drawT = 0;
  private m = new Cesium.Matrix4(); private tmp = new Cesium.Matrix4(); private tmp2 = new Cesium.Matrix4();
  private loading: Promise<void> | null = null;
  visible = false;

  constructor(private scene: Cesium.Scene, private id: string) {
    this.canvas.width = TILE * COLS; this.canvas.height = TILE * 2;
    this.ctx = this.canvas.getContext('2d')!;
  }

  /** Loads on first use. Aircraft without a converted cockpit just keep the exterior view. */
  ensure() {
    this.loading ??= (async () => {
      const r = await fetch(`/models/${this.id}/cockpit.json`);
      if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return;
      const j = await r.json();
      this.anims = j.animations; this.screens = j.screens;
      this.anims.forEach((a, i) => a.nodes.forEach((n) => { const l = this.nodeAnims.get(n) ?? []; l.push(i); this.nodeAnims.set(n, l); }));
      const model = await Cesium.Model.fromGltfAsync({ url: `/models/${this.id}/cockpit.gltf`, scene: this.scene, backFaceCulling: false });
      model.show = this.visible;
      this.model = this.scene.primitives.add(model);
      this.buildScreens();
    })().catch((e) => console.warn('cockpit', e));
    return this.loading;
  }

  private buildScreens() {
    if (!this.screens.length) return;
    const context = (this.scene as any).context;
    this.texture = new (Cesium as any).Texture({ context, source: this.canvas, flipY: true });
    const instances = this.screens.map((s, i) => {
      const c = toFrame(s.center), r = toFrame(s.right), u = toFrame(s.up);
      const hw = s.width / 2, hh = s.height / 2;
      const corner = (sx: number, sy: number) => [0, 1, 2].map((k) => c[k] + r[k] * hw * sx + u[k] * hh * sy);
      const pos = [...corner(-1, -1), ...corner(1, -1), ...corner(1, 1), ...corner(-1, 1)];
      const n = [r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]];
      // Each screen samples its own tile of the atlas.
      const col = i % COLS, row = Math.floor(i / COLS);
      const u0 = col / COLS, u1 = (col + 1) / COLS, v0 = 1 - (row + 1) / 2, v1 = 1 - row / 2;
      const geometry = new Cesium.Geometry({
        attributes: {
          position: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: new Float64Array(pos) }),
          normal: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: new Float32Array([...n, ...n, ...n, ...n]) }),
          st: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.FLOAT, componentsPerAttribute: 2, values: new Float32Array([u0, v0, u1, v0, u1, v1, u0, v1]) }),
        } as any,
        indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
        primitiveType: Cesium.PrimitiveType.TRIANGLES,
        boundingSphere: Cesium.BoundingSphere.fromVertices(pos),
      });
      return new Cesium.GeometryInstance({ geometry });
    });
    // Displays are self-lit: show the texture as is, without scene lighting. Material only accepts a
    // Texture uniform after construction, so it starts with the default image.
    const material = new Cesium.Material({ fabric: { uniforms: { image: Cesium.Material.DefaultImageId },
      source: `czm_material czm_getMaterial(czm_materialInput m) { czm_material o = czm_getDefaultMaterial(m);
      vec4 c = texture(image, m.st); o.diffuse = vec3(0.0); o.emission = c.rgb * 0.95; o.alpha = 1.0; return o; }` } });
    material.uniforms.image = this.texture;
    this.primitive = this.scene.primitives.add(new Cesium.Primitive({
      geometryInstances: instances, asynchronous: false, compressVertices: false,
      appearance: new Cesium.MaterialAppearance({ material, flat: true, faceForward: false, translucent: false, closed: false,
        materialSupport: Cesium.MaterialAppearance.MaterialSupport.TEXTURED }),
    }));
    this.primitive!.show = this.visible;
  }

  setVisible(v: boolean) {
    this.visible = v;
    if (v) this.ensure();
    if (this.model) this.model.show = v;
    if (this.primitive) this.primitive.show = v;
  }

  destroy() {
    if (this.model) this.scene.primitives.remove(this.model);
    if (this.primitive) this.scene.primitives.remove(this.primitive);
    this.texture?.destroy();
  }

  private value(a: Anim, prop: (p: string) => number | undefined) {
    const raw = prop(a.property);
    if (raw === undefined) return 0;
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

  update(dt: number, modelMatrix: Cesium.Matrix4, prop: (p: string) => number | undefined, data: () => FlightData) {
    if (!this.visible || !this.model) return;
    Cesium.Matrix4.clone(modelMatrix, this.model.modelMatrix);
    if (this.primitive) this.primitive.modelMatrix = Cesium.Matrix4.clone(modelMatrix, this.primitive.modelMatrix);
    if (this.model.ready) {
      for (const [name, list] of this.nodeAnims) {
        const node = this.model.getNode(name);
        if (!node) continue;
        // Animations listed first act first (innermost), as in FlightGear.
        Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY, this.m);
        for (const i of list) {
          const a = this.anims[i], v = this.value(a, prop);
          const ax = Cesium.Cartesian3.fromArray(a.axis);
          if (a.type === 'translate') {
            Cesium.Matrix4.fromTranslation(Cesium.Cartesian3.multiplyByScalar(ax, v, ax), this.tmp);
          } else {
            const c = Cesium.Cartesian3.fromArray(a.center);
            // Checked against the yoke: positive angles follow the right-hand rule in glTF axes.
            const R = Cesium.Matrix3.fromQuaternion(Cesium.Quaternion.fromAxisAngle(ax, v * Math.PI / 180));
            Cesium.Matrix4.fromRotationTranslation(R, c, this.tmp);
            Cesium.Matrix4.multiplyByTranslation(this.tmp, Cesium.Cartesian3.negate(c, c), this.tmp);
          }
          Cesium.Matrix4.multiply(this.tmp, this.m, this.tmp2);
          Cesium.Matrix4.clone(this.tmp2, this.m);
        }
        node.matrix = Cesium.Matrix4.clone(this.m, node.matrix ?? new Cesium.Matrix4());
      }
    }
    // Redraw the displays at 15 Hz.
    if ((this.drawT -= dt) > 0 || !this.texture) return;
    this.drawT = 1 / 15;
    const d = data();
    this.screens.forEach((s, i) => {
      const g = this.ctx;
      g.save();
      g.translate((i % COLS) * TILE, Math.floor(i / COLS) * TILE);
      g.beginPath(); g.rect(0, 0, TILE, TILE); g.clip();
      if (s.kind === 'pfd') drawPFD(g, d);
      else if (s.kind === 'nd') drawND(g, d);
      else if (s.kind === 'eicas') drawEICAS(g, d);
      else drawMFD(g, d);
      g.restore();
    });
    this.texture.copyFrom({ source: this.canvas });
  }
}
