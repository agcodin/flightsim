// Runs JSBSim (compiled to WebAssembly) at a fixed rate, decoupled from the render loop.

const FILES = [
  'aircraft/777-300ER/777-300ER.xml',
  'engine/GE90-115B.xml',
  'engine/direct.xml',
];

export interface JSBSim {
  load(model: string): boolean;
  get(name: string): number;
  set(name: string, v: number): boolean;
  runIC(): boolean;
  setDt(dt: number): void;
  step(n: number): boolean;
}

export const PHYSICS_HZ = 120;
const MAX_STEPS_PER_FRAME = PHYSICS_HZ / 4; // never try to catch up more than 250 ms

export class FDM {
  sim!: JSBSim;
  private acc = 0;
  lastStepMs = 0;

  async init(model: string) {
    const { default: create } = await import('./wasm/jsbsim.mjs');
    const M = await create({ locateFile: (f: string) => '/wasm/' + f, print: () => {}, printErr: console.warn });
    const texts = await Promise.all(FILES.map((f) => fetch('/fdm/' + f).then((r) => r.text())));
    FILES.forEach((f, i) => {
      M.FS.mkdirTree('/jsb/' + f.slice(0, f.lastIndexOf('/')));
      M.FS.writeFile('/jsb/' + f, texts[i]);
    });
    this.sim = new M.Sim();
    if (!this.sim.load(model)) throw new Error('JSBSim could not load ' + model);
    this.sim.setDt(1 / PHYSICS_HZ);
  }

  get(p: string) { return this.sim.get(p); }
  set(p: string, v: number) { this.sim.set(p, v); }

  /** Starts the aircraft on the ground at a position, heading and terrain height (metres, ellipsoid). */
  placeOnGround(lat: number, lon: number, headingDeg: number, terrainM: number) {
    const s = this.sim;
    s.set('ic/lat-geod-deg', lat);
    s.set('ic/long-gc-deg', lon);
    s.set('ic/terrain-elevation-ft', terrainM * 3.28084);
    // CG sits 15.5 ft above the wheel contact points; starting lower would launch the aircraft off its gear.
    s.set('ic/h-agl-ft', 15.6);
    s.set('ic/psi-true-deg', headingDeg);
    s.set('ic/vc-kts', 0);
    s.set('ic/theta-deg', 0);
    s.set('ic/phi-deg', 0);
    s.runIC();
    for (let e = 0; e < 2; e++) s.set(`propulsion/engine[${e}]/set-running`, 1);
    s.set('gear/gear-cmd-norm', 1);
    s.set('gear/gear-pos-norm', 1);
    // Let the gear settle before the first frame.
    s.set('fcs/left-brake-cmd-norm', 1); s.set('fcs/right-brake-cmd-norm', 1);
    s.step(PHYSICS_HZ * 2);
    this.acc = 0;
  }

  /** Advances the sim by real elapsed seconds. Returns the number of steps taken. */
  advance(dt: number, beforeStep?: () => void) {
    this.acc += Math.min(dt, 0.25);
    let n = Math.floor(this.acc * PHYSICS_HZ);
    if (n > MAX_STEPS_PER_FRAME) n = MAX_STEPS_PER_FRAME;
    if (n <= 0) return 0;
    this.acc -= n / PHYSICS_HZ;
    const t0 = performance.now();
    beforeStep?.();
    this.sim.step(n);
    this.lastStepMs = performance.now() - t0;
    return n;
  }
}
