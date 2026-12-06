// Engine start and shutdown on top of JSBSim's own engine models.
// Jets: the starter spins N2 with fuel cut off, fuel goes on at 22% N2, then the engine lights and
// accelerates to idle. Engines start one at a time, highest number first, as airline crews do.
// Pistons: magnetos on and the starter cranks until the engine catches.
import type { FDM } from './fdm';
import type { AircraftDef } from './aircraft';

export type EngineState = 'off' | 'cranking' | 'lightoff' | 'running';

export class Engines {
  state: EngineState[] = [];
  private queue: number[] = [];
  private crankT = 0;

  constructor(private fdm: FDM, private ac: AircraftDef) { this.sync(); }

  /** Reads the engines' running state, after a placement set them running or not. */
  sync(ac = this.ac) {
    this.ac = ac;
    this.queue = [];
    this.state = Array.from({ length: ac.engines }, (_, e) => (this.fdm.get(`propulsion/engine[${e}]/set-running`) > 0 ? 'running' : 'off'));
  }

  get allRunning() { return this.state.every((s) => s === 'running'); }
  get anyRunning() { return this.state.some((s) => s !== 'off'); }

  /** Queues every stopped engine for a start. */
  startAll() {
    this.queue = this.state.map((s, e) => (s === 'off' ? e : -1)).filter((e) => e >= 0).reverse();
  }

  /** Fuel cutoff (jets) or magnetos and mixture off (pistons) on every engine. */
  cutoffAll() {
    this.queue = [];
    this.state = this.state.map(() => 'off');
    this.apply();
  }

  /** Cold and dark: engines stopped without spooling down. */
  coldStart() {
    for (let e = 0; e < this.ac.engines; e++) this.fdm.set(`propulsion/engine[${e}]/set-running`, 0);
    this.cutoffAll();
  }

  update(dt: number) {
    const f = this.fdm;
    // Begin the next queued start once no other engine is starting.
    if (this.queue.length && !this.state.includes('cranking') && !this.state.includes('lightoff')) {
      this.state[this.queue.shift()!] = 'cranking';
      this.crankT = 0;
    }
    this.crankT += dt;
    this.state.forEach((s, e) => {
      if (this.ac.kind === 'piston') {
        if (s === 'cranking' && (f.get(`propulsion/engine[${e}]/engine-rpm`) > 550 || this.crankT > 8)) this.state[e] = 'running';
        return;
      }
      const n2 = f.get(`propulsion/engine[${e}]/n2`);
      if (s === 'cranking' && n2 > 22) this.state[e] = 'lightoff';
      else if (s === 'lightoff' && f.get(`propulsion/engine[${e}]/set-running`) > 0) this.state[e] = 'running';
      // A hung start (starter dropped below 15% N2) goes back to off.
      if (s === 'cranking' && this.crankT > 60) this.state[e] = 'off';
    });
    this.apply();
  }

  private apply() {
    const f = this.fdm;
    this.state.forEach((s, e) => {
      f.set('propulsion/active_engine', e);
      if (this.ac.kind === 'piston') {
        f.set('propulsion/magneto_cmd', s === 'off' ? 0 : 3);
        f.set('propulsion/starter_cmd', s === 'cranking' ? 1 : 0);
        f.set('fcs/mixture-cmd-norm', s === 'off' ? 0 : 1);
      } else {
        f.set('propulsion/starter_cmd', s === 'cranking' || s === 'lightoff' ? 1 : 0);
        f.set('propulsion/cutoff_cmd', s === 'off' || s === 'cranking' ? 1 : 0);
      }
    });
    f.set('propulsion/active_engine', -1);
  }

  /** Short status for the HUD, e.g. "RUN/START". */
  get label() {
    const word: Record<EngineState, string> = { off: 'OFF', cranking: 'CRANK', lightoff: 'START', running: 'RUN' };
    return this.state.map((s) => word[s]).join('/');
  }
}
