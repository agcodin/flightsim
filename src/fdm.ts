// Runs JSBSim (compiled to WebAssembly) at a fixed rate, decoupled from the render loop.

import type { AircraftDef } from './aircraft';

export interface JSBSim {
  delete(): void;
  load(model: string): boolean;
  get(name: string): number;
  set(name: string, v: number): boolean;
  runIC(): boolean;
  setDt(dt: number): void;
  step(n: number): boolean;
}

const TICK_STEPS = 4;
export const PHYSICS_HZ = 120;
const MAX_STEPS_PER_FRAME = PHYSICS_HZ / 4; // never try to catch up more than 250 ms

export class FDM {
  sim!: JSBSim;
  ac!: AircraftDef;
  private M: any;
  private written = new Set<string>();
  private acc = 0;
  lastStepMs = 0;

  /** Loads an aircraft, replacing the current one. The WASM module is created once and reused. */
  async load(ac: AircraftDef) {
    if (!this.M) {
      const { default: create } = await import('./wasm/jsbsim.mjs');
      this.M = await create({ locateFile: (f: string) => '/wasm/' + f, print: () => {}, printErr: console.warn });
    }
    const M = this.M;
    const todo = ac.files.filter((f) => !this.written.has(f));
    const texts = await Promise.all(todo.map((f) => fetch('/fdm/' + f).then((r) => r.text())));
    todo.forEach((f, i) => {
      M.FS.mkdirTree('/jsb/' + f.slice(0, f.lastIndexOf('/')));
      M.FS.writeFile('/jsb/' + f, texts[i]);
      this.written.add(f);
    });
    const sim: JSBSim = new M.Sim();
    if (!sim.load(ac.id)) { sim.delete(); throw new Error('JSBSim could not load ' + ac.id); }
    sim.setDt(1 / PHYSICS_HZ);
    this.sim?.delete();
    this.sim = sim;
    this.ac = ac;
  }

  get(p: string) { return this.sim.get(p); }
  set(p: string, v: number) { this.sim.set(p, v); }

  /** Starts the aircraft on the ground at a position, heading and terrain height (metres, ellipsoid). */
  placeOnGround(lat: number, lon: number, headingDeg: number, terrainM: number) {
    const s = this.sim;
    s.set('ic/lat-geod-deg', lat);
    s.set('ic/long-gc-deg', lon);
    s.set('ic/terrain-elevation-ft', terrainM * 3.28084);
    // Start with the wheels just touching: starting lower would launch the aircraft off its compressed gear.
    s.set('ic/h-agl-ft', this.ac.startAglFt);
    s.set('ic/psi-true-deg', headingDeg);
    s.set('ic/vc-kts', 0);
    s.set('ic/theta-deg', 0);
    s.set('ic/phi-deg', 0);
    s.runIC();
    for (let e = 0; e < this.ac.engines; e++) s.set(`propulsion/engine[${e}]/set-running`, 1);
    if (this.ac.kind === 'piston') {
      // A piston engine needs about 3 s of cranking with the throttle cracked open before it catches.
      s.set('fcs/mixture-cmd-norm', 1); s.set('propulsion/magneto_cmd', 3); s.set('propulsion/starter_cmd', 1);
      s.set('fcs/throttle-cmd-norm', 0.15);
    }
    s.set('gear/gear-cmd-norm', 1);
    s.set('gear/gear-pos-norm', 1);
    // Let the gear settle before the first frame.
    s.set('fcs/left-brake-cmd-norm', 1); s.set('fcs/right-brake-cmd-norm', 1);
    s.step(PHYSICS_HZ * (this.ac.kind === 'piston' ? 4 : 2));
    s.set('propulsion/starter_cmd', 0);
    this.acc = 0;
  }

  /** Starts in flight, level, gear up, at a height above sea level and an indicated airspeed. */
  placeInAir(lat: number, lon: number, headingDeg: number, altFt: number, kts: number, terrainM: number) {
    const s = this.sim;
    s.set('ic/lat-geod-deg', lat);
    s.set('ic/long-gc-deg', lon);
    s.set('ic/terrain-elevation-ft', terrainM * 3.28084);
    s.set('ic/h-sl-ft', altFt);
    s.set('ic/psi-true-deg', headingDeg);
    s.set('ic/vc-kts', kts);
    s.set('ic/gamma-deg', 0);
    s.set('ic/theta-deg', 2);
    s.set('ic/phi-deg', 0);
    s.runIC();
    for (let e = 0; e < this.ac.engines; e++) s.set(`propulsion/engine[${e}]/set-running`, 1);
    if (this.ac.kind === 'piston') { s.set('fcs/mixture-cmd-norm', 1); s.set('propulsion/magneto_cmd', 3); }
    s.set('gear/gear-cmd-norm', 0);
    s.set('gear/gear-pos-norm', 0);
    s.set('fcs/left-brake-cmd-norm', 0); s.set('fcs/right-brake-cmd-norm', 0);
    this.acc = 0;
  }

  /** Advances the sim by real elapsed seconds. Returns the number of steps taken. */
  /**
   * Advances by real elapsed seconds. `tick`, if given, runs every 4 physics steps (30 Hz) with its
   * own fixed dt, so controllers such as the autopilot stay stable whatever the frame rate.
   */
  advance(dt: number, beforeStep?: () => void, tick?: (dt: number) => void) {
    this.acc += Math.min(dt, 0.25);
    let n = Math.floor(this.acc * PHYSICS_HZ);
    if (n > MAX_STEPS_PER_FRAME) n = MAX_STEPS_PER_FRAME;
    if (n <= 0) return 0;
    this.acc -= n / PHYSICS_HZ;
    const t0 = performance.now();
    beforeStep?.();
    if (tick) {
      for (let left = n; left > 0; left -= TICK_STEPS) {
        const k = Math.min(TICK_STEPS, left);
        tick(k / PHYSICS_HZ);
        this.sim.step(k);
      }
    } else this.sim.step(n);
    this.lastStepMs = performance.now() - t0;
    return n;
  }
}
