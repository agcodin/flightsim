// Runs JSBSim (compiled to WebAssembly) at a fixed rate, decoupled from the render loop.

import type { AircraftDef } from './aircraft';
import { asset } from './asset';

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
      this.M = await create({ locateFile: (f: string) => asset('wasm/' + f), print: () => {}, printErr: console.warn });
    }
    const M = this.M;
    const todo = ac.files.filter((f) => !this.written.has(f));
    const texts = await Promise.all(todo.map((f) => fetch(asset('fdm/' + f)).then((r) => r.text())));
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
    this.runIC();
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
  /**
   * JSBSim's turbulence filters keep their state through a reset, and with turbulence on that state
   * turns into NaN and poisons the whole model (engines included). Turbulence is switched off for the
   * reset; the weather turns it back on next frame.
   */
  private runIC() {
    this.sim.set('atmosphere/turbulence/milspec/severity', 0);
    this.sim.set('atmosphere/turbulence/milspec/windspeed_at_20ft_AGL-fps', 0);
    this.sim.set('atmosphere/turb-type', 0);
    this.sim.runIC();
  }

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
    this.runIC();
    for (let e = 0; e < this.ac.engines; e++) s.set(`propulsion/engine[${e}]/set-running`, 1);
    if (this.ac.kind === 'piston') { s.set('fcs/mixture-cmd-norm', 1); s.set('propulsion/magneto_cmd', 3); }
    s.set('gear/gear-cmd-norm', 0);
    s.set('gear/gear-pos-norm', 0);
    s.set('fcs/left-brake-cmd-norm', 0); s.set('fcs/right-brake-cmd-norm', 0);
    this.acc = 0;
  }

  /**
   * Starts an approach the way tools/aptest.ts does, which works for every model: trim in level
   * flight 60 ft under the glidepath with the gear and flaps out (JSBSim's trim fails on a descent
   * for some models), re-placing it every 5 s while the flaps run and the engines settle. Then
   * `tick` (the autopilot, run every 4 steps like the main loop) captures the glidepath and flies
   * it for `settleS` seconds. The caller hands over from there.
   */
  placeOnApproach(lat: number, lon: number, headingDeg: number, glideAltFt: number, kts: number, terrainM: number, flapNorm: number,
                  settleS: number, tick: (dt: number) => void) {
    const s = this.sim, piston = this.ac.kind === 'piston';
    const ic = () => {
      s.set('ic/lat-geod-deg', lat); s.set('ic/long-gc-deg', lon); s.set('ic/terrain-elevation-ft', terrainM * 3.28084);
      s.set('ic/h-sl-ft', glideAltFt - 60); s.set('ic/psi-true-deg', headingDeg); s.set('ic/vc-kts', kts); s.set('ic/gamma-deg', 0);
      s.set('ic/phi-deg', 0);
      this.runIC();
    };
    ic();
    for (let e = 0; e < this.ac.engines; e++) { s.set(`propulsion/engine[${e}]/set-running`, 1); s.set(`fcs/throttle-cmd-norm[${e}]`, 0.5); }
    if (piston) { s.set('fcs/mixture-cmd-norm', 1); s.set('propulsion/magneto_cmd', 3); s.set('propulsion/starter_cmd', 1); }
    s.set('gear/gear-cmd-norm', 1); s.set('gear/gear-pos-norm', 1);
    s.set('fcs/flap-cmd-norm', flapNorm); s.set('fcs/flap-pos-norm', flapNorm);
    s.set('fcs/left-brake-cmd-norm', 0); s.set('fcs/right-brake-cmd-norm', 0);
    for (let i = 0; i < 8; i++) {
      s.step(600);
      ic();
      try { s.set('simulation/do_simple_trim', 1); } catch { /* keep the last trim */ }
    }
    if (piston) s.set('propulsion/starter_cmd', 0);
    for (let t = 0; t < settleS * PHYSICS_HZ; t += TICK_STEPS) { tick(TICK_STEPS / PHYSICS_HZ); s.step(TICK_STEPS); }
    this.acc = 0;
  }

  /**
   * Moves the aircraft to a point with its wings level, keeping the speed, angle of attack, flight
   * path angle, controls and engines it has. Used after the approach settle, which gets the pitch and
   * thrust right but can leave it off the centreline in a turn. `crabDeg` is added to the track.
   */
  reposition(lat: number, lon: number, altFt: number, trackDeg: number, crabDeg: number) {
    const s = this.sim;
    const alpha = s.get('aero/alpha-deg'), gamma = s.get('flight-path/gamma-deg'), kts = s.get('velocities/vc-kts');
    s.set('ic/lat-geod-deg', lat); s.set('ic/long-gc-deg', lon); s.set('ic/h-sl-ft', altFt);
    s.set('ic/psi-true-deg', trackDeg + crabDeg); s.set('ic/phi-deg', 0);
    s.set('ic/vc-kts', kts); s.set('ic/alpha-deg', alpha); s.set('ic/gamma-deg', gamma);
    s.set('ic/p-rad_sec', 0); s.set('ic/q-rad_sec', 0); s.set('ic/r-rad_sec', 0);
    this.runIC();
    this.acc = 0;
  }

  /** Advances the sim by real elapsed seconds. Returns the number of steps taken. */
  /**
   * Advances by real elapsed seconds. `tick`, if given, runs every 4 physics steps (30 Hz) with its
   * own fixed dt, so controllers such as the autopilot stay stable whatever the frame rate.
   */
  advance(dt: number, beforeStep?: () => void, tick?: (dt: number) => void, rate = 1) {
    // Sim rate runs more fixed steps per frame; the catch-up cap scales with it.
    this.acc += Math.min(dt, 0.25) * rate;
    let n = Math.floor(this.acc * PHYSICS_HZ);
    if (n > MAX_STEPS_PER_FRAME * rate) n = MAX_STEPS_PER_FRAME * rate;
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
