// Keyboard and gamepad input mapped to JSBSim control properties.
import type { FDM } from './fdm';
import type { AircraftDef } from './aircraft';
import { comboOf, type KeyBindings } from './keys';
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const approach = (v: number, target: number, rate: number) =>
  v < target ? Math.min(target, v + rate) : Math.max(target, v - rate);

/** Keys the page would scroll with; held flight keys must not scroll it. */
const ACTION_HELD_CODES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'PageUp', 'PageDown']);

export class Controls {
  elevator = 0; aileron = 0; rudder = 0; throttle = 0; trim = 0;
  flapIndex = 0; gearDown = true; parkingBrake = true; speedbrake = 0; reverse = false;
  private keys = new Set<string>();
  /** The pilot moved the stick or the throttle this frame (disconnects the autopilot or autothrottle). */
  pilotInput = false; throttleInput = false;
  /** Steering or brake keys held this frame (cancels auto-taxi). */
  groundInput = false;
  onAction: (a: string) => void = () => {};
  /**
   * Keyboard stick mode. Hold: the arrow keys move the stick at a steady rate and it stays where it
   * is left (centre it with the centre key). Spring: it returns to neutral when the keys are let go.
   */
  stickHold = true;

  constructor(public ac: AircraftDef, public bindings: KeyBindings) {
    this.setAircraft(ac);
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
    addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e) || bindings.capturing) return;
      const combo = comboOf(e);
      // An unbound Shift combo falls back to the bare key, so Shift+G still works the gear.
      const action = bindings.pressed(combo) ?? (e.shiftKey ? bindings.pressed(e.code) : undefined);
      if (!e.repeat && action) this.press(action);
      this.keys.add(e.code);
      if (action || ACTION_HELD_CODES.has(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  /** Resets the controls for a newly loaded aircraft, with takeoff flaps preselected. */
  setAircraft(ac: AircraftDef) {
    this.ac = ac;
    Object.assign(this, { elevator: 0, aileron: 0, rudder: 0, throttle: 0, trim: 0, gearDown: true, parkingBrake: true, speedbrake: 0, reverse: false });
    this.flapIndex = ac.kind === 'piston' ? 0 : Math.min(ac.flaps.length - 1, Math.max(1, Math.round(ac.flaps.length * 0.4)));
  }

  private press(a: string) {
    switch (a) {
      case 'gear': this.gearDown = !this.gearDown; break;
      case 'flapsDown': this.flapIndex = clamp(this.flapIndex + 1, 0, this.ac.flaps.length - 1); break;
      case 'flapsUp': this.flapIndex = clamp(this.flapIndex - 1, 0, this.ac.flaps.length - 1); break;
      case 'parkingBrake': this.parkingBrake = !this.parkingBrake; break;
      case 'speedbrake': this.speedbrake = this.speedbrake > 0 ? 0 : 1; break;
      case 'reverse': if (this.ac.kind === 'jet') this.reverse = !this.reverse; break;
      case 'center': this.elevator = this.aileron = this.rudder = 0; break;
      default: this.onAction(a);
    }
  }

  get flapLabel() { return this.ac.flaps[this.flapIndex].label; }

  update(dt: number, fdm: FDM) {
    const K = this.keys, B = this.bindings, on = (id: string) => B.held(id, K);
    // Keyboard: in hold mode a held key moves the stick and releasing it leaves it there; in spring
    // mode the stick ramps toward a partial deflection and springs back when released.
    const pitchKey = (on('pitchUp') ? -1 : 0) + (on('pitchDown') ? 1 : 0);
    const rollKey = (on('rollRight') ? 1 : 0) + (on('rollLeft') ? -1 : 0);
    const yawKey = (on('yawRight') ? 1 : 0) + (on('yawLeft') ? -1 : 0);
    const thrUp = on('throttleUp'), thrDn = on('throttleDown');
    this.pilotInput = !!(pitchKey || rollKey);
    this.groundInput = !!yawKey || on('brakes');
    this.throttleInput = thrUp || thrDn;
    if (this.stickHold) {
      this.elevator = clamp(this.elevator + pitchKey * dt * 0.5, -1, 1);
      this.aileron = clamp(this.aileron + rollKey * dt * 0.6, -1, 1);
    } else {
      this.elevator = approach(this.elevator, pitchKey * 0.6, dt * (pitchKey ? 1.2 : 2.5));
      this.aileron = approach(this.aileron, rollKey * 0.7, dt * (rollKey ? 1.5 : 3));
    }
    this.rudder = approach(this.rudder, yawKey, dt * (yawKey ? 1.5 : 3));
    if (thrUp) this.throttle = clamp(this.throttle + dt * 0.4, 0, 1);
    if (thrDn) this.throttle = clamp(this.throttle - dt * 0.4, 0, 1);
    if (on('trimDown')) this.trim = clamp(this.trim - dt * 0.15, -1, 1);
    if (on('trimUp')) this.trim = clamp(this.trim + dt * 0.15, -1, 1);
    const braking = on('brakes');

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

