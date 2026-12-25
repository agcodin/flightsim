// Ground service vehicles around the player's aircraft: a pushback tug, a fuel truck with its
// hose to the wing, a belt loader at the forward hold and a baggage tractor with carts. Simple
// models built in Blender that drive in when the doors open and drive away when they close.
import * as Cesium from 'cesium';
import { asset } from './asset';

const D2R = Math.PI / 180, R = 6378137;
type V3 = [number, number, number];
interface PartDef { shape: 'box' | 'cyl'; size: V3; at: V3; color: string; pitch?: number; axis?: 'x' }

const box = Cesium.BoxGeometry.fromDimensions({ dimensions: new Cesium.Cartesian3(1, 1, 1), vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT });
const cyl = new Cesium.CylinderGeometry({ length: 1, topRadius: 0.5, bottomRadius: 0.5, slices: 14, vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT });

/** Vehicle models (tools/blender/gse_models.py) in a local frame: x forward, y left, z up, metres. */
interface ModelPart { url: string; at: V3; pitch?: number }
const M = (name: string, at: V3 = [0, 0, 0]): ModelPart => ({ url: asset(`models/gse/${name}.glb`), at });
const TUG = [M('tug')], FUEL = [M('fuel_truck')], BELT = [M('belt_loader'), M('belt', [1, 0, 1.6])], TRACTOR = [M('tractor')], CART = [M('cart')];

/** Per aircraft: nose gear ahead of the reference point, fuselage half-width, wing fuel point (fwd, right), forward hold (fwd), hold sill height. */
const LAYOUT: Record<string, { nose: number; half: number; fuel: [number, number]; hold: number; sill: number; aft: number }> = {
  '777-300ER': { nose: 29, half: 3.1, fuel: [-3, 14], hold: 20, sill: 3.0, aft: -22 },
  '737-800': { nose: 14.5, half: 1.9, fuel: [-2, 8], hold: 10.5, sill: 1.4, aft: -10 },
  A320: { nose: 11.5, half: 2.0, fuel: [-2, 8.5], hold: 9.5, sill: 1.9, aft: -10 },
};

/** A vehicle drawn from glTF models, one per part. */
class ModelVehicle {
  private parts: { m: Cesium.Model | null; def: ModelPart }[];
  lat = 0; lon = 0; hdg = 0;
  visible = false;
  private base = new Cesium.Matrix4();
  constructor(scene: Cesium.Scene, defs: ModelPart[]) {
    this.parts = defs.map((def) => ({ def: { ...def }, m: null }));
    for (const p of this.parts) {
      Cesium.Model.fromGltfAsync({ url: p.def.url, scene, shadows: Cesium.ShadowMode.DISABLED, show: false }).then((m) => {
        p.m = scene.primitives.add(m) as Cesium.Model;
        m.show = this.visible;
        this.place(p);
      }).catch((e) => console.warn('vehicle model', p.def.url, e));
    }
  }
  pose(lat: number, lon: number, hdg: number, ground: number) {
    this.lat = lat; this.lon = lon; this.hdg = hdg;
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(lon, lat, ground));
    Cesium.Matrix4.multiply(enu, Cesium.Matrix4.fromRotation(Cesium.Matrix3.fromRotationZ((90 - hdg) * D2R)), this.base);
    for (const p of this.parts) this.place(p);
  }
  private place(p: { m: Cesium.Model | null; def: ModelPart }) {
    if (!p.m) return;
    let m = Cesium.Matrix4.fromTranslation(new Cesium.Cartesian3(...p.def.at));
    if (p.def.pitch) m = Cesium.Matrix4.multiply(m, Cesium.Matrix4.fromRotation(Cesium.Matrix3.fromRotationY(-p.def.pitch)), new Cesium.Matrix4());
    Cesium.Matrix4.multiply(this.base, m, p.m.modelMatrix);
  }
  show(v: boolean) { if (v !== this.visible) { this.visible = v; for (const { m } of this.parts) if (m) m.show = v; } }
  setPart(i: number, def: Partial<ModelPart>) { Object.assign(this.parts[i].def, def); }
}

class Vehicle {
  private parts: { p: Cesium.Primitive; def: PartDef }[];
  lat = 0; lon = 0; hdg = 0;
  visible = false;
  extra: ((m: Cesium.Matrix4) => void) | null = null;
  constructor(scene: Cesium.Scene, defs: PartDef[]) {
    this.parts = defs.map((def) => ({ def, p: scene.primitives.add(new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry: (def.shape === 'box' ? box : cyl) as any, attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.fromCssColorString(def.color)) } }),
      appearance: new Cesium.PerInstanceColorAppearance({ closed: true, translucent: false }),
      asynchronous: false, allowPicking: false, shadows: Cesium.ShadowMode.DISABLED, show: false,
    })) }));
  }
  pose(lat: number, lon: number, hdg: number, ground: number) {
    this.lat = lat; this.lon = lon; this.hdg = hdg;
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(lon, lat, ground));
    const yaw = Cesium.Matrix4.fromRotation(Cesium.Matrix3.fromRotationZ((90 - hdg) * D2R));
    const base = Cesium.Matrix4.multiply(enu, yaw, new Cesium.Matrix4());
    for (const { p, def } of this.parts) {
      let m = Cesium.Matrix4.fromTranslation(new Cesium.Cartesian3(...def.at));
      if (def.pitch) m = Cesium.Matrix4.multiply(m, Cesium.Matrix4.fromRotation(Cesium.Matrix3.fromRotationY(-def.pitch)), new Cesium.Matrix4());
      if (def.axis === 'x') m = Cesium.Matrix4.multiply(m, Cesium.Matrix4.fromRotation(Cesium.Matrix3.fromRotationY(Math.PI / 2)), new Cesium.Matrix4());
      const size = def.axis === 'x' ? [def.size[2], def.size[1], def.size[0]] as V3 : def.size;
      m = Cesium.Matrix4.multiply(m, Cesium.Matrix4.fromScale(new Cesium.Cartesian3(...size)), new Cesium.Matrix4());
      Cesium.Matrix4.multiply(base, m, p.modelMatrix);
    }
  }
  show(v: boolean) { if (v !== this.visible) { this.visible = v; for (const { p } of this.parts) p.show = v; } }
  setPart(i: number, def: Partial<PartDef>) { Object.assign(this.parts[i].def, def); }
  destroy(scene: Cesium.Scene) { for (const { p } of this.parts) scene.primitives.remove(p); }
}

/** A vehicle that drives between a staging point and its spot beside the aircraft. */
interface Trip { v: ModelVehicle; from: [number, number]; to: [number, number]; hdg: number; t: number; state: 'away' | 'in' | 'here' | 'out' }

const move = (lat: number, lon: number, b: number, m: number): [number, number] =>
  [lat + (m * Math.cos(b * D2R)) / R / D2R, lon + (m * Math.sin(b * D2R)) / (R * Math.cos(lat * D2R)) / D2R];
const dist = (a: number, b: number, c: number, d: number) => Math.hypot((d - b) * D2R * Math.cos(a * D2R) * R, (c - a) * D2R * R);
const brg = (a: number, b: number, c: number, d: number) => (Math.atan2((d - b) * Math.cos(a * D2R), c - a) / D2R + 360) % 360;

export class GroundServices {
  private tug: ModelVehicle; private fuel: ModelVehicle; private belt: ModelVehicle; private tractor: ModelVehicle; private carts: ModelVehicle[];
  private hose: Vehicle;
  private trips: Trip[] = [];
  /** 'gone' (no tug), 'arriving', 'attached' (pushing), 'leaving'. */
  tugState: 'gone' | 'arriving' | 'attached' | 'leaving' = 'gone';
  private tugT = 0;
  private tugFrom: [number, number] = [0, 0];

  constructor(private scene: Cesium.Scene) {
    this.tug = new ModelVehicle(scene, TUG);
    this.fuel = new ModelVehicle(scene, FUEL);
    this.belt = new ModelVehicle(scene, BELT);
    this.tractor = new ModelVehicle(scene, TRACTOR);
    this.carts = [0, 1, 2].map(() => new ModelVehicle(scene, CART));
    this.hose = new Vehicle(scene, [{ shape: 'box', size: [1, 0.12, 0.12], at: [0.5, 0, 0], color: '#111' }]);
  }

  /** Brings the tug to the nose; it attaches after driving in. */
  callTug() { if (this.tugState === 'gone' || this.tugState === 'leaving') { this.tugState = 'arriving'; this.tugT = 0; this.tugFrom = [0, 0]; } }
  releaseTug() { if (this.tugState !== 'gone') { this.tugState = 'leaving'; this.tugT = 0; } }
  get tugReady() { return this.tugState === 'attached'; }

  /**
   * acId: aircraft type; pose: reference point, heading and ground height; doors / cargo: open
   * states; parked: stopped at a stand (services come only then).
   */
  update(dt: number, acId: string, lat: number, lon: number, hdg: number, ground: number, doors: boolean, cargo: boolean, parked: boolean) {
    const L = LAYOUT[acId];
    if (!L) { this.hideAll(); return; }
    const at = (fwd: number, right: number): [number, number] => {
      const [a, b] = move(lat, lon, hdg, fwd);
      return move(a, b, hdg + 90, right);
    };
    // ---- tug ----
    const nose = at(L.nose + 4.2, 0);
    if (this.tugState === 'arriving') {
      if (!this.tugFrom[0]) this.tugFrom = at(L.nose + 40, -25);
      this.tugT += dt / 10;
      const k = Math.min(1, this.tugT), e = k * k * (3 - 2 * k);
      const p: [number, number] = [this.tugFrom[0] + (nose[0] - this.tugFrom[0]) * e, this.tugFrom[1] + (nose[1] - this.tugFrom[1]) * e];
      const h = k < 0.85 ? brg(this.tugFrom[0], this.tugFrom[1], nose[0], nose[1]) : hdg + 180;
      this.tug.pose(p[0], p[1], k < 0.85 ? h : hdg + 180, ground); this.tug.show(true);
      if (k >= 1) this.tugState = 'attached';
    } else if (this.tugState === 'attached') {
      this.tug.pose(nose[0], nose[1], hdg + 180, ground); this.tug.show(true);
    } else if (this.tugState === 'leaving') {
      this.tugT += dt / 8;
      const away = move(this.tug.lat, this.tug.lon, this.tug.hdg + 180 + 40, dt * 4);
      this.tug.pose(away[0], away[1], this.tug.hdg, ground);
      if (this.tugT >= 1) { this.tugState = 'gone'; this.tug.show(false); }
    } else this.tug.show(false);

    // ---- services while parked with doors open ----
    const want = (on: boolean, v: ModelVehicle, spot: [number, number], h: number, stage: [number, number]) => {
      let t = this.trips.find((x) => x.v === v);
      if (!t) { t = { v, from: stage, to: spot, hdg: h, t: 0, state: 'away' }; this.trips.push(t); }
      if (on && (t.state === 'away' || t.state === 'out')) { t.state = 'in'; t.from = stage; t.to = spot; t.hdg = h; t.t = 0; }
      if (!on && (t.state === 'in' || t.state === 'here')) { t.state = 'out'; t.t = 0; }
    };
    const fuelSpot = at(L.fuel[0] - 1, L.fuel[1] + 4);
    want(parked && doors, this.fuel, fuelSpot, hdg, at(L.fuel[0] - 50, L.fuel[1] + 40));
    // The belt slopes from the loader up to the hold sill (the loader faces the fuselage).
    const beltRise = L.sill - 1;
    this.belt.setPart(1, { at: [1, 0, 1 + beltRise / 2], pitch: Math.atan2(beltRise, 8) });
    const beltSpot = at(L.hold - 1.5, L.half + 4.2);
    want(parked && cargo, this.belt, beltSpot, (hdg - 90 + 360) % 360 + 0, at(L.hold - 30, L.half + 45));
    const tr = at(L.aft, L.half + 9);
    want(parked && cargo, this.tractor, tr, hdg, at(L.aft - 40, L.half + 40));
    this.carts.forEach((c, i) => want(parked && cargo, c, at(L.aft - 4 - i * 4, L.half + 9), hdg, at(L.aft - 44 - i * 4, L.half + 40)));
    for (const t of this.trips) {
      if (t.state === 'away') { t.v.show(false); continue; }
      // Parked beside the aircraft: follow it (it can be repositioned) and stay put.
      if (t.state === 'here') { t.v.pose(t.to[0], t.to[1], t.hdg, ground); t.v.show(true); continue; }
      t.t += dt / 14;
      const k = Math.min(1, t.t), e = k * k * (3 - 2 * k);
      const [a, b] = t.state === 'in' ? [t.from, t.to] : [t.to, t.from];
      const p: [number, number] = [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e];
      const drive = brg(a[0], a[1], b[0], b[1]);
      const h = t.state === 'in' ? (k < 0.8 ? drive : t.hdg) : (k < 0.15 ? t.hdg : drive);
      t.v.pose(p[0], p[1], h, ground); t.v.show(true);
      if (k >= 1) { if (t.state === 'in') t.state = 'here'; else { t.state = 'away'; t.v.show(false); } }
    }
    // Fuel hose from the truck's side to the wing fuel point while the truck is parked.
    const ft = this.trips.find((x) => x.v === this.fuel);
    if (ft?.state === 'here') {
      const wing = at(L.fuel[0], L.fuel[1]);
      const from = move(this.fuel.lat, this.fuel.lon, hdg - 90, 1.3);
      const len = dist(from[0], from[1], wing[0], wing[1]);
      // The box rotates about its centre, so place the centre halfway along the sloping hose.
      const rise = 3.2 - 1.2, p = Math.atan2(rise, len), hl = Math.hypot(len, rise);
      this.hose.setPart(0, { size: [hl, 0.12, 0.12], at: [len / 2, 0, 1.2 + rise / 2], pitch: p });
      this.hose.pose(from[0], from[1], brg(from[0], from[1], wing[0], wing[1]), ground);
      this.hose.show(true);
    } else this.hose.show(false);
  }

  private hideAll() {
    for (const v of [this.tug, this.fuel, this.belt, this.tractor, this.hose, ...this.carts]) v.show(false);
    this.trips = []; this.tugState = 'gone';
  }
}

/** Tugs pushing the AI aircraft back from their stands. */
export class AiTugs {
  private pool: ModelVehicle[] = [];
  /** Ground height under each push, sampled once: the AI's own estimate can be metres off. */
  private ground = new Map<string, number>();
  constructor(private scene: Cesium.Scene) {}
  update(pushes: { id: string; lat: number; lon: number; heading: number; scale: number; ground: number }[]) {
    while (this.pool.length < pushes.length) this.pool.push(new ModelVehicle(this.scene, TUG));
    for (const p of pushes) if (!this.ground.has(p.id)) {
      this.ground.set(p.id, p.ground);
      Cesium.sampleTerrainMostDetailed(this.scene.terrainProvider, [Cesium.Cartographic.fromDegrees(p.lon, p.lat)])
        .then(([c]) => { if (this.ground.has(p.id) && c.height != null) this.ground.set(p.id, c.height); }).catch(() => {});
    }
    for (const id of this.ground.keys()) if (!pushes.some((p) => p.id === id)) this.ground.delete(id);
    this.pool.forEach((v, i) => {
      const p = pushes[i];
      if (!p) { v.show(false); return; }
      // Nose gear of the shared traffic model sits about 16 m ahead of its reference point at scale 1.
      const [la, lo] = move(p.lat, p.lon, p.heading, 16 * p.scale + 4.2);
      v.pose(la, lo, p.heading + 180, this.ground.get(p.id) ?? p.ground);
      v.show(true);
    });
  }
}
