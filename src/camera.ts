// Chase and cockpit cameras with mouse look, driven directly instead of through Cesium's camera controller.
import * as Cesium from 'cesium';

type Mode = 'chase' | 'cockpit';

export class ChaseCamera {
  mode: Mode = 'chase';
  private yaw = 0; private pitch = -0.12; private range = 95;
  /** Pilot eye in the model's frame (x forward, y left, z up, metres). */
  eye = new Cesium.Cartesian3(26.6, 0.55, 0.9);
  setAircraft(eye: [number, number, number], range: number) {
    Cesium.Cartesian3.fromArray(eye, 0, this.eye);
    this.range = range; this.minRange = range * 0.3;
  }
  private minRange = 30;
  private lookYaw = 0; private lookPitch = -0.08;
  private smoothHeading: number | null = null;
  private dragging = false; private lx = 0; private ly = 0;
  private tmpM = new Cesium.Matrix4();
  private carto = new Cesium.Cartographic(); private tmp = new Cesium.Cartesian3();
  private dir = new Cesium.Cartesian3(); private up = new Cesium.Cartesian3(); private dest = new Cesium.Cartesian3();

  constructor(private scene: Cesium.Scene) {
    const c = scene.canvas;
    c.addEventListener('pointerdown', (e) => { this.dragging = true; this.lx = e.clientX; this.ly = e.clientY; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointerup', () => (this.dragging = false));
    c.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = (e.clientX - this.lx) * 0.005, dy = (e.clientY - this.ly) * 0.005;
      this.lx = e.clientX; this.ly = e.clientY;
      if (this.mode === 'chase') { this.yaw -= dx; this.pitch = Math.max(-1.4, Math.min(0.6, this.pitch - dy)); }
      else { this.lookYaw += dx; this.lookPitch = Math.max(-1.2, Math.min(1.2, this.lookPitch - dy)); }
    });
    c.addEventListener('wheel', (e) => { this.range = Math.max(this.minRange, Math.min(2000, this.range * Math.exp(e.deltaY * 0.001))); e.preventDefault(); }, { passive: false });
    c.addEventListener('dblclick', () => { this.yaw = 0; this.pitch = -0.12; this.lookYaw = 0; this.lookPitch = -0.08; });
  }

  cycle() { this.mode = this.mode === 'chase' ? 'cockpit' : 'chase'; }

  update(dt: number, pos: Cesium.Cartesian3, modelMatrix: Cesium.Matrix4, headingRad: number, groundM: number) {
    const cam = this.scene.camera;
    if (this.mode === 'cockpit') {
      // Eye fixed to the airframe, looking along the nose with mouse look offsets.
      Cesium.Matrix4.multiplyByPoint(modelMatrix, this.eye, this.dest);
      const cy = Math.cos(this.lookYaw), sy = Math.sin(this.lookYaw), cp = Math.cos(this.lookPitch), sp = Math.sin(this.lookPitch);
      Cesium.Matrix4.multiplyByPointAsVector(modelMatrix, Cesium.Cartesian3.fromElements(cp * cy, -cp * sy, sp, this.tmp), this.dir);
      Cesium.Matrix4.multiplyByPointAsVector(modelMatrix, Cesium.Cartesian3.fromElements(-sp * cy, sp * sy, cp, this.tmp), this.up);
      cam.setView({ destination: this.dest, orientation: { direction: Cesium.Cartesian3.normalize(this.dir, this.dir), up: Cesium.Cartesian3.normalize(this.up, this.up) } });
      cam.frustum instanceof Cesium.PerspectiveFrustum && (cam.frustum.near = 0.2);
      return;
    }
    // Chase: follow a smoothed heading so turns don't whip the camera, ignore pitch and roll.
    if (this.smoothHeading === null) this.smoothHeading = headingRad;
    let d = headingRad - this.smoothHeading;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.smoothHeading += d * Math.min(1, dt * 2.5);
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(pos, Cesium.Ellipsoid.WGS84, this.tmpM);
    const h = this.smoothHeading + this.yaw;
    const back = Cesium.Cartesian3.fromElements(
      -Math.sin(h) * Math.cos(this.pitch) * this.range, -Math.cos(h) * Math.cos(this.pitch) * this.range,
      -Math.sin(this.pitch) * this.range + this.range * 0.085, this.tmp);
    Cesium.Matrix4.multiplyByPoint(enu, back, this.dest);
    // Never let the orbit camera dip below the ground.
    const c = Cesium.Cartographic.fromCartesian(this.dest, Cesium.Ellipsoid.WGS84, this.carto);
    const floor = Math.min(3, this.range * 0.05);
    if (c && c.height < groundM + floor) { c.height = groundM + floor; Cesium.Cartographic.toCartesian(c, Cesium.Ellipsoid.WGS84, this.dest); }
    Cesium.Cartesian3.subtract(pos, this.dest, this.dir);
    Cesium.Cartesian3.normalize(this.dir, this.dir);
    Cesium.Matrix4.multiplyByPointAsVector(enu, Cesium.Cartesian3.UNIT_Z, this.up);
    // Make up orthogonal to the view direction.
    const right = Cesium.Cartesian3.cross(this.dir, this.up, new Cesium.Cartesian3());
    Cesium.Cartesian3.normalize(right, right);
    Cesium.Cartesian3.cross(right, this.dir, this.up);
    cam.setView({ destination: this.dest, orientation: { direction: this.dir, up: this.up } });
    cam.frustum instanceof Cesium.PerspectiveFrustum && (cam.frustum.near = 1);
  }
}
