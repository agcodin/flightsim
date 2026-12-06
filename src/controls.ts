// Keyboard and gamepad input mapped to JSBSim control properties.
import type { FDM } from './fdm';
import type { AircraftDef } from './aircraft';
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const approach = (v: number, target: number, rate: number) =>
  v < target ? Math.min(target, v + rate) : Math.max(target, v - rate);

export class Controls {
  elevator = 0; aileron = 0; rudder = 0; throttle = 0; trim = 0;
  flapIndex = 0; gearDown = true; parkingBrake = true; speedbrake = 0; reverse = false;
  private keys = new Set<string>();
  /** The pilot moved the stick or the throttle this frame (disconnects the autopilot or autothrottle). */
  pilotInput = false; throttleInput = false;
  /** Steering or brake keys held this frame (cancels auto-taxi). */
  groundInput = false;
  onAction: (a: string) => void = () => {};

  constructor(public ac: AircraftDef) {
    this.setAircraft(ac);
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
    addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || typing(e)) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (!e.repeat) this.press(k, e.shiftKey);
      this.keys.add(k);
      if (k.startsWith('Arrow') || k === ' ' || k.startsWith('Page')) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key));
    addEventListener('blur', () => this.keys.clear());
  }

  /** Resets the controls for a newly loaded aircraft, with takeoff flaps preselected. */
  setAircraft(ac: AircraftDef) {
    this.ac = ac;
    Object.assign(this, { elevator: 0, aileron: 0, rudder: 0, throttle: 0, trim: 0, gearDown: true, parkingBrake: true, speedbrake: 0, reverse: false });
    this.flapIndex = ac.kind === 'piston' ? 0 : Math.min(ac.flaps.length - 1, Math.max(1, Math.round(ac.flaps.length * 0.4)));
  }

  private press(k: string, shift: boolean) {
    switch (k) {
      case 'g': this.gearDown = !this.gearDown; break;
      case 'f': this.flapIndex = clamp(this.flapIndex + (shift ? -1 : 1), 0, this.ac.flaps.length - 1); break;
      case 'v': this.flapIndex = clamp(this.flapIndex - 1, 0, this.ac.flaps.length - 1); break;
      case 'b': if (shift) this.parkingBrake = !this.parkingBrake; break;
      case 'e': this.onAction(shift ? 'cutoff' : 'start'); break;
      case 'a': this.onAction(shift ? 'athr' : 'ap'); break;
      case 'n': this.onAction('app'); break;
      case '/': this.speedbrake = this.speedbrake > 0 ? 0 : 1; break;
      case 'r': if (shift) this.onAction('reset'); else if (this.ac.kind === 'jet') this.reverse = !this.reverse; break;
      default: this.onAction(k);
    }
  }

  get flapLabel() { return this.ac.flaps[this.flapIndex].label; }

  update(dt: number, fdm: FDM) {
    const K = this.keys;
    // Keyboard: ramp toward full deflection while held, spring back when released.
    const pitchKey = (K.has('ArrowDown') ? -1 : 0) + (K.has('ArrowUp') ? 1 : 0);
    const rollKey = (K.has('ArrowRight') ? 1 : 0) + (K.has('ArrowLeft') ? -1 : 0);
    const yawKey = (K.has('x') ? 1 : 0) + (K.has('z') ? -1 : 0);
    this.pilotInput = !!(pitchKey || rollKey);
    this.groundInput = !!yawKey || K.has('b') || K.has(' ') || K.has('.');
    this.throttleInput = K.has('PageUp') || K.has('=') || K.has('+') || K.has('PageDown') || K.has('-');
    this.elevator = approach(this.elevator, pitchKey * 0.6, dt * (pitchKey ? 1.2 : 2.5));
    this.aileron = approach(this.aileron, rollKey * 0.7, dt * (rollKey ? 1.5 : 3));
    this.rudder = approach(this.rudder, yawKey, dt * (yawKey ? 1.5 : 3));
    if (K.has('PageUp') || K.has('=') || K.has('+')) this.throttle = clamp(this.throttle + dt * 0.4, 0, 1);
    if (K.has('PageDown') || K.has('-')) this.throttle = clamp(this.throttle - dt * 0.4, 0, 1);
    if (K.has(']')) this.trim = clamp(this.trim - dt * 0.15, -1, 1);
    if (K.has('[')) this.trim = clamp(this.trim + dt * 0.15, -1, 1);
    const braking = K.has('b') || K.has(' ') || K.has('.');

    // Gamepad overrides the keyboard axes when a stick is moved.
    const pad = navigator.getGamepads?.().find((p) => p && p.connected);
    if (pad) {
      const dz = (v: number) => (Math.abs(v) < 0.06 ? 0 : v);
      const [lx, ly, rx, ry] = pad.axes.map(dz);
      if (lx || ly) { this.aileron = lx; this.elevator = ly; this.pilotInput = true; }
      if (rx) this.rudder = rx;
      if (ry) this.throttle = clamp(this.throttle - ry * dt * 0.5, 0, 1);
    }

    fdm.set('fcs/elevator-cmd-norm', this.elevator);
    fdm.set('fcs/aileron-cmd-norm', this.aileron);
    // JSBSim's positive rudder yaws the nose left; positive steering turns right.
    fdm.set('fcs/rudder-cmd-norm', -this.rudder);
    // Tiller authority at walking pace, fading to pedal steering (a few degrees) at takeoff speed.
    const gs = fdm.get('velocities/vg-fps') * 0.5925;
    fdm.set('fcs/steer-cmd-norm', this.rudder * (gs < 12 ? 1 : Math.max(0.1, 12 / gs)));
    fdm.set('fcs/pitch-trim-cmd-norm', this.trim);
    for (let e = 0; e < this.ac.engines; e++) {
      fdm.set(`fcs/throttle-cmd-norm[${e}]`, this.throttle);
      fdm.set(`propulsion/engine[${e}]/reverser-angle-rad`, this.reverse ? Math.PI / 2 : 0);
    }
    fdm.set('fcs/flap-cmd-norm', this.ac.flaps[this.flapIndex].norm);
    fdm.set('gear/gear-cmd-norm', this.gearDown ? 1 : 0);
    fdm.set('fcs/speedbrake-cmd-norm', this.speedbrake);
    const brake = braking || this.parkingBrake ? 1 : 0;
    fdm.set('fcs/left-brake-cmd-norm', brake);
    fdm.set('fcs/right-brake-cmd-norm', brake);
  }
}

export const HELP = `FLIGHT CONTROLS
Arrows        pitch / roll
Z / X         rudder + nosewheel
PgUp/PgDn +/- throttle
[ / ]         pitch trim up / down
F / Shift+F   flaps down / up
G             gear
B, Space      brakes (hold)
Shift+B       parking brake
/             speedbrake
R             reversers
E             start engines (one at a time)
Shift+E       fuel cutoff, all engines
A             autopilot on / off
Shift+A       autothrottle on / off
N             arm ILS approach (LOC + G/S)
D             passenger and cargo doors open / closed
J             airport diagram (click a gate or runway to taxi there)
U             auto taxi along the planned route on / off
Shift+R       reset to runway
C             camera (chase / cockpit)
L             airport lights auto / on / off
T             time of day +1 hour
Q             graphics quality (low / medium / high)
O             3D buildings on / off
I             traffic on / off
K             traffic labels on / off
Mouse drag    look around
Wheel         zoom (chase)
P             pause
H             this help`;
