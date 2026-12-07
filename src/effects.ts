// Particle effects on the player's aircraft: tyre smoke when the main wheels spin up at touchdown,
// and contrails behind the engines in cold air at cruise altitudes.
//
// Emitters sit at the gear and engine positions JSBSim reports (structural frame, inches: x aft,
// y right, z up), placed relative to the visual reference point, which is the origin of the
// heading-pitch-roll frame main.ts builds each frame (x forward, y left, z up, metres).
// Cesium leaves emitted particles where they were born in world space, so they trail behind.
import * as Cesium from 'cesium';
import type { FDM } from './fdm';

const IN = 0.0254;

function puff(soft: number) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, `rgba(255,255,255,${soft})`); grad.addColorStop(0.5, `rgba(255,255,255,${soft * 0.5})`); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  return c;
}

interface Emitter { sys: Cesium.ParticleSystem; at: Cesium.Cartesian3 }

export class Effects {
  private tyres: Emitter[] = [];
  private trails: Emitter[] = [];
  private smokeT = 0;
  private wasDown = true;
  private tmp = new Cesium.Matrix4();
  private loadedFor = '';
  /** Contrails need cold, fairly humid air; this is the threshold used (deg C). */
  static CONTRAIL_C = -40;

  constructor(private scene: Cesium.Scene) {}

  private clear() {
    for (const e of [...this.tyres, ...this.trails]) this.scene.primitives.remove(e.sys);
    this.tyres = []; this.trails = [];
  }

  /** Reads the gear and engine positions for the loaded aircraft and builds its emitters. */
  private build(fdm: FDM, id: string, jet: boolean, engines: number) {
    this.clear();
    this.loadedFor = id;
    const vrp = ['x', 'y', 'z'].map((a) => fdm.get(`metrics/visualrefpoint-${a}-in`));
    const local = (x: number, y: number, z: number, aftM = 0) =>
      new Cesium.Cartesian3((vrp[0] - x) * IN - aftM, -(y - vrp[1]) * IN, (z - vrp[2]) * IN);
    const smoke = puff(0.55), trail = puff(0.8);
    // The two main gear units are the ones with the largest |y|.
    const units = [0, 1, 2].map((i) => ({ i, y: fdm.get(`gear/unit[${i}]/y-position`) })).filter((u) => Number.isFinite(u.y));
    for (const u of units.sort((a, b) => Math.abs(b.y) - Math.abs(a.y)).slice(0, 2)) {
      const p = (a: string) => fdm.get(`gear/unit[${u.i}]/${a}-position`);
      this.tyres.push({
        at: local(p('x'), p('y'), p('z')),
        sys: this.scene.primitives.add(new Cesium.ParticleSystem({
          image: smoke, emissionRate: 0, lifetime: 1e9, sizeInMeters: true,
          minimumParticleLife: 2.5, maximumParticleLife: 4,
          minimumSpeed: 0.5, maximumSpeed: 2.5,
          startScale: 1, endScale: 6, imageSize: new Cesium.Cartesian2(1.6, 1.6),
          startColor: Cesium.Color.fromCssColorString('#d8d8d8').withAlpha(0.75), endColor: Cesium.Color.fromCssColorString('#c8c8c8').withAlpha(0),
          emitter: new Cesium.SphereEmitter(0.6),
        })),
      });
    }
    if (!jet) return;
    for (let e = 0; e < engines; e++) {
      const p = (a: string) => fdm.get(`propulsion/engine[${e}]/${a}-reference-position`);
      if (!Number.isFinite(p('x'))) continue;
      this.trails.push({
        at: local(p('x'), p('y'), p('z'), 4),
        sys: this.scene.primitives.add(new Cesium.ParticleSystem({
          image: trail, emissionRate: 0, lifetime: 1e9, sizeInMeters: true,
          minimumParticleLife: 14, maximumParticleLife: 18,
          minimumSpeed: 0, maximumSpeed: 0.3,
          startScale: 1, endScale: 7, imageSize: new Cesium.Cartesian2(4, 4),
          startColor: Cesium.Color.WHITE.withAlpha(0.7), endColor: Cesium.Color.WHITE.withAlpha(0),
          emitter: new Cesium.CircleEmitter(0.5),
        })),
      });
    }
  }

  /**
   * @param frame the aircraft's heading-pitch-roll frame at the visual reference point
   * @param dt 0 while paused (particles freeze with the sim)
   */
  update(dt: number, fdm: FDM, frame: Cesium.Matrix4, ac: { id: string; kind: 'jet' | 'piston'; engines: number }, enabled: boolean) {
    if (this.loadedFor !== ac.id) this.build(fdm, ac.id, ac.kind === 'jet', ac.engines);
    const place = (e: Emitter) => {
      // The setter copies the value and marks the system dirty only if it differs from its own
      // matrix, so it must get a separate object (cloning into its matrix would never update it).
      e.sys.modelMatrix = Cesium.Matrix4.multiplyByTranslation(frame, e.at, this.tmp);
    };

    // Tyre smoke: the main wheels touch down above 50 kt, skidding until they spin up.
    const down = [1, 2].some((i) => fdm.get(`gear/unit[${i}]/WOW`) > 0);
    const gs = fdm.get('velocities/vg-fps') * 0.5925;
    if (down && !this.wasDown && gs > 50 && -fdm.get('velocities/h-dot-fps') > 0.3) this.smokeT = 0.6;
    this.wasDown = down;
    if (dt > 0) this.smokeT = Math.max(0, this.smokeT - dt);
    for (const e of this.tyres) { place(e); e.sys.emissionRate = enabled && this.smokeT > 0 && dt > 0 ? 70 : 0; }

    // Contrails: running engines above about 26,000 ft in air colder than -40 C.
    const cold = fdm.get('atmosphere/T-R') / 1.8 - 273.15 < Effects.CONTRAIL_C && fdm.get('position/h-sl-ft') > 26000;
    this.trails.forEach((e, i) => {
      place(e);
      const n1 = fdm.get(`propulsion/engine[${i}]/n1`);
      e.sys.emissionRate = enabled && cold && n1 > 40 && dt > 0 ? 90 : 0;
    });
  }
}
