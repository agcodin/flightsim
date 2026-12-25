// Exterior model animation: control surfaces, flaps, slats, spoilers, gear, reversers, doors
// and spinning fans/wheels, mapped from the sim to each FlightGear model's own properties.
import * as Cesium from 'cesium';
import { asset } from './asset';
import { NodeAnimator, type Anim } from './anim';
import type { FDM } from './fdm';
import type { Controls } from './controls';
import type { AircraftDef } from './aircraft';

const approach = (v: number, target: number, rate: number) =>
  v < target ? Math.min(target, v + rate) : Math.max(target, v - rate);
const DEG = 180 / Math.PI;

/** Slow-moving parts we animate ourselves, 0 = stowed/closed, 1 = deployed/open. */
export interface ExteriorState { doors: boolean; cargo: boolean }

export class Exterior {
  private animator: NodeAnimator | null = null;
  hasGearAnims = false;
  // Smoothed positions.
  private rev = 0; private doors = 0; private cargo = 0; private gearDoor = 0; private wheelRpm = 0;
  private fdm!: FDM; private controls!: Controls; private ac!: AircraftDef;
  state: ExteriorState = { doors: false, cargo: false };

  constructor(id: string) {
    fetch(asset(`models/${id}/model.json`))
      .then((r) => (r.ok && (r.headers.get('content-type') ?? '').includes('json') ? r.json() : null))
      .then((j) => {
        if (!j) return;
        this.animator = new NodeAnimator(j.animations as Anim[], j.order);
        this.hasGearAnims = (j.animations as Anim[]).some((a) => /gear\[\d\]\/position-norm|gear-pos/.test(a.property));
      })
      .catch(() => {});
  }

  update(dt: number, model: Cesium.Model, fdm: FDM, controls: Controls, ac: AircraftDef) {
    this.fdm = fdm; this.controls = controls; this.ac = ac;
    const g = fdm.get('gear/gear-pos-norm');
    this.rev = approach(this.rev, controls.reverse ? 1 : 0, dt / 2);
    this.doors = approach(this.doors, this.state.doors ? 1 : 0, dt / 6);
    this.cargo = approach(this.cargo, this.state.cargo ? 1 : 0, dt / 8);
    // Main gear doors open while the gear travels and close once it is up or down.
    this.gearDoor = approach(this.gearDoor, g > 0.02 && g < 0.98 ? 1 : 0, dt / 1.5);
    // Wheel rpm from ground speed (0.65 m tyre radius), only while rolling on the ground.
    const onGround = fdm.get('gear/unit[1]/WOW') > 0 || fdm.get('gear/unit[2]/WOW') > 0;
    const gsMs = fdm.get('velocities/vg-fps') * 0.3048;
    this.wheelRpm = onGround ? gsMs / (2 * Math.PI * 0.65) * 60 : approach(this.wheelRpm, 0, dt * 60);
    this.animator?.apply(model, this.prop, dt);
  }

  private prop = (p: string): number | undefined => {
    const fdm = this.fdm, c = this.controls;
    const idx = Number(/\[(\d+)\]/.exec(p)?.[1] ?? 0);
    const sb = fdm.get('fcs/speedbrake-pos-norm');
    if (p.startsWith('controls/doors/') || p.startsWith('sim/model/door-positions/')) {
      // 737 over-wing exits (E*) stay shut; C* and cargo* are the hold doors.
      if (/\/E[LR][FR]Door/.test(p)) return 0;
      return /\/C[FR]Door|cargo/.test(p) ? this.cargo : this.doors;
    }
    if (p.startsWith('controls/flight/spoiler-')) return sb;
    if (p.startsWith('systems/fcs/spoiler-')) return sb * 40;
    switch (p.replace(/\[\d+\]/, '[n]')) {
      case 'fcs/left-out-aileron/final-deg': case 'fcs/left-in-aileron/final-deg': return fdm.get('fcs/left-aileron-pos-rad') * DEG;
      case 'fcs/right-out-aileron/final-deg': case 'fcs/right-in-aileron/final-deg': return fdm.get('fcs/right-aileron-pos-rad') * DEG;
      case 'fcs/left-elevator/final-deg': case 'fcs/right-elevator/final-deg': return fdm.get('fcs/elevator-pos-rad') * DEG;
      case 'fcs/rudder/final-deg': return fdm.get('fcs/rudder-pos-rad') * DEG;
      case 'surface-positions/left-aileron-pos-norm': return fdm.get('fcs/left-aileron-pos-norm');
      case 'surface-positions/right-aileron-pos-norm': return fdm.get('fcs/right-aileron-pos-norm');
      case 'surface-positions/elevator-pos-norm': return fdm.get('fcs/elevator-pos-norm');
      case 'surface-positions/rudder-pos-norm': return fdm.get('fcs/rudder-pos-norm');
      case 'controls/flight/elevator-trim': return c.trim;
      case 'surface-positions/flap-pos-norm': return fdm.get('fcs/flap-pos-norm');
      case 'surface-positions/slats': return this.slats();
      case 'gear/gear[n]/position-norm': return fdm.get('gear/gear-pos-norm');
      // FlightGear's JSBSim bridge publishes the strut compression in feet under this name.
      // The 737 model adds 0.1 m to its main struts, which left the tyres 10 cm off the runway.
      case 'gear/gear[n]/compression-norm': return fdm.get(`gear/unit[${idx}]/compression-ft`)
        - (this.ac.id === '737-800' && idx > 0 ? 0.1 / 0.3048 : 0);
      case 'gear/gear[n]/rollspeed-ms':return this.wheelRpm * 2 * Math.PI * 0.65 / 60;
      case 'systems/hydraulic/gear/door-left': case 'systems/hydraulic/gear/door-right': case 'systems/hydraulic/gear/door-nose': return this.gearDoor;
      case 'controls/gear/nosegear-steering-cmd-norm': return this.steer();
      case 'controls/gear/maingear-steering-cmd-norm': return 0;
      case 'fdm/jsbsim/fcs/steer-pos-deg': return this.steer() * (this.ac.kind === 'piston' ? 10 : 60);
      case 'engines/engine/reverser-pos-norm': case 'engines/engine[n]/reverser-pos-norm': return this.rev;
      case 'engines/engine[n]/n1': return fdm.get(`propulsion/engine[${idx >= 3 ? idx - 3 : idx}]/n1`);
      case 'engines/engine[n]/rpm': return this.ac.kind === 'piston'
        ? fdm.get('propulsion/engine[0]/engine-rpm')
        : fdm.get(`propulsion/engine[${idx}]/n1`) * 25;
      case 'sim/multiplay/generic/float[n]': return this.ac.id === '777-300ER' ? this.float777(idx)
        : this.ac.id === '737-800' ? this.float737(idx) : this.ac.id === 'A320' ? this.floatA320(idx) : undefined;
    }
    return undefined;
  };

  private slats() { return Math.min(1, this.fdm.get('fcs/flap-pos-norm') * 6); }
  /** Nosewheel steering follows the rudder pedals on the ground only. */
  private steer() { return this.fdm.get('gear/unit[0]/WOW') > 0 ? this.controls.rudder : 0; }

  /** The 777 model publishes most moving parts as multiplayer floats. */
  private float777(i: number): number | undefined {
    const sb = this.fdm.get('fcs/speedbrake-pos-norm');
    if (i === 6 || i === 76 || (i >= 16 && i <= 19)) return this.rev;
    if (i === 10 || i === 11 || (i >= 20 && i <= 25) || i === 73 || i === 74) return this.doors;
    if (i >= 26 && i <= 29) return this.cargo;
    if (i === 50 || i === 51 || i === 60 || i === 61) return sb * 45; // degrees, the model's factor is -1
    if (i === 55) return this.gearDoor;
    if (i >= 47 && i <= 49) return this.wheelRpm / 10;
    return undefined;
  }

  /** 737-800 (YV3399): ailerons, elevator and rudder as normalised floats. */
  private float737(i: number): number | undefined {
    const f = this.fdm;
    switch (i) {
      case 7: return f.get('fcs/left-aileron-pos-norm');
      case 8: return f.get('fcs/right-aileron-pos-norm');
      case 10: return f.get('fcs/elevator-pos-norm');
      case 11: return f.get('fcs/rudder-pos-norm');
    }
    return undefined;
  }

  /** A320 (legoboyvdlp): surfaces in degrees, flaps and slats normalised. */
  private floatA320(i: number): number | undefined {
    const f = this.fdm;
    switch (i) {
      case 1: return this.steer();
      case 4: case 5: return f.get('fcs/elevator-pos-rad') * DEG;
      case 6: return f.get('fcs/left-aileron-pos-rad') * DEG;
      case 7: return f.get('fcs/right-aileron-pos-rad') * DEG;
      case 8: return f.get('fcs/rudder-pos-rad') * DEG;
      case 11: return this.slats();
      case 12: return f.get('fcs/flap-pos-norm');
    }
    return undefined;
  }
}
