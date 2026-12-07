// Autopilot and autothrottle: heading, altitude, vertical speed and speed, plus localizer and
// glideslope tracking with a flare and retard for autoland. Writes JSBSim control commands directly.
import { ilsDeviation, GS_DEG, type IlsTarget, type IlsDev } from './nav';

export interface SimIO { get(p: string): number; set(p: string, v: number): void }
export type LatMode = 'HDG' | 'LOC' | 'ROLLOUT';
export type VertMode = 'ALT' | 'VS' | 'GS' | 'FLARE' | 'ROLLOUT';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const wrap180 = (d: number) => ((d + 540) % 360) - 180;

/** Gains for a big jet and a light piston aircraft. */
/** Flare multipliers on the sink-rate loop's P and I gains, and pitch (deg) per fpm/s of vertical acceleration. */
export interface FlareGains { p: number; i: number; kd: number }
const NO_FLARE_GAINS: FlareGains = { p: 1, i: 1, kd: 0 };

const GAINS = {
  jet: { roll: 0.045, rollRate: 0.25, bankMax: 25, pitch: 0.09, pitchI: 0.03, pitchRate: 1.2, vsToPitch: 0.0035, vsI: 0.0012, thrP: 0.03, thrI: 0.006 },
  piston: { roll: 0.03, rollRate: 0.15, bankMax: 18, pitch: 0.06, pitchI: 0.02, pitchRate: 0.35, vsToPitch: 0.004, vsI: 0.0015, thrP: 0.04, thrI: 0.008 },
};

export class Autopilot {
  engaged = false;
  athr = false;
  // Selected targets.
  hdg = 0; alt = 3000; vs = 0; spd = 160;
  lat: LatMode = 'HDG';
  vert: VertMode = 'ALT';
  locArmed = false; gsArmed = false;
  ils: IlsTarget | null = null;
  dev: IlsDev | null = null;
  /** Set when the autopilot disconnects itself, for the display to flash. */
  message = '';
  // Controller state.
  private vsPrev = 0; private vsAcc = 0;
  private pitchCmd = 0; private pitchI = 0; private thrI = 0.5; private crossPrev = 0; private crossInt = 0; private crossRate = 0;
  private kind: 'jet' | 'piston' = 'jet';

  constructor(private sim: SimIO) {}

  /** Flare loop gains; each airframe needs its own (see AircraftDef.flare). */
  private flare: FlareGains = NO_FLARE_GAINS;
  setKind(kind: 'jet' | 'piston', flare: FlareGains = NO_FLARE_GAINS) { this.kind = kind; this.flare = flare; }

  engage(on = !this.engaged) {
    const s = this.sim;
    if (on && !this.engaged) {
      this.hdg = Math.round((s.get('attitude/psi-deg') + 360) % 360);
      const alt = s.get('position/h-sl-ft');
      if (Math.abs(this.alt - alt) > 3000 || !this.alt) this.alt = Math.round(alt / 100) * 100;
      this.lat = 'HDG'; this.vert = Math.abs(s.get('velocities/h-dot-fps') * 60) > 300 ? 'VS' : 'ALT';
      this.vs = Math.round(s.get('velocities/h-dot-fps') * 60 / 100) * 100;
      this.pitchCmd = s.get('attitude/theta-deg'); this.pitchI = 0;
      this.message = '';
    }
    this.engaged = on;
  }

  setAthr(on = !this.athr) {
    if (on && !this.athr) { this.spd = Math.round(this.sim.get('velocities/vc-kts')); this.thrI = this.sim.get('fcs/throttle-cmd-norm[0]') || 0.5; }
    this.athr = on;
  }

  /** Arms localizer and glideslope capture on the tuned ILS. */
  armApproach() { if (this.ils) { this.locArmed = true; this.gsArmed = true; } }

  disconnect(reason: string) { this.engaged = false; this.locArmed = this.gsArmed = false; this.message = reason; }

  /**
   * Runs one frame. Returns the throttle the autothrottle wants (or null), and writes elevator and
   * aileron commands to the sim when engaged.
   */
  update(dt: number, aglFt: number): number | null {
    const s = this.sim, G = GAINS[this.kind];
    this.dev = this.ils ? ilsDeviation(this.ils, s.get('position/lat-geod-deg'), s.get('position/long-gc-deg'), s.get('position/h-sl-ft')) : null;
    if (dt <= 0) return null;
    const dev = this.dev;
    const onGround = s.get('gear/unit[1]/WOW') > 0 || s.get('gear/unit[2]/WOW') > 0;
    let throttle: number | null = null;

    if (this.engaged) {
      // ---- mode transitions ----
      if (this.locArmed && dev?.valid && Math.abs(dev.locDeg) < 2.5) { this.lat = 'LOC'; this.locArmed = false; this.crossInt = 0; this.crossPrev = dev.crossM; this.crossRate = 0; }
      if (this.gsArmed && this.lat === 'LOC' && dev?.gsValid && dev.gsDeg > -0.25 && dev.gsDeg < 0.6) { this.vert = 'GS'; this.gsArmed = false; }
      // Flare: a pitch-up kick on entry, then sink rate shrinks with height.
      // Flare height is measured above the threshold as well as the ground, so high terrain under the
      // approach (hills short of the runway) does not start the flare miles out.
      const flareH = this.kind === 'jet' ? 60 : 30;
      const hThr = this.ils ? s.get('position/h-sl-ft') - this.ils.elevFt : aglFt;
      if (this.vert === 'GS' && aglFt < flareH && hThr < flareH + 25) { this.vert = 'FLARE'; this.pitchCmd += this.kind === 'jet' ? 2.5 : 3; }
      if (this.vert === 'FLARE' && hThr > flareH + 120 && dev?.gsValid) this.vert = 'GS';
      if ((this.vert === 'FLARE' || this.vert === 'GS') && onGround) { this.vert = 'ROLLOUT'; this.lat = 'ROLLOUT'; }
      if (this.lat === 'LOC' && dev && !dev.valid) { this.lat = 'HDG'; this.hdg = Math.round(s.get('attitude/psi-deg')); }

      // ---- lateral ----
      const psi = s.get('attitude/psi-deg'), phi = s.get('attitude/phi-deg');
      // Turn rate damps the heading loop so it settles instead of weaving.
      const r = s.get('velocities/r-rad_sec') * 57.3;
      const toBank = (err: number) => clamp(err * 1.1 - r * 3, -G.bankMax, G.bankMax);
      let bankCmd = 0;
      if (this.lat === 'HDG') {
        bankCmd = toBank(wrap180(this.hdg - psi));
      } else if (this.lat === 'LOC' && dev && this.ils) {
        // Fly to the centreline: intercept angle from cross-track distance and its rate, with a slow
        // integral for crosswind drift.
        const rate = (dev.crossM - this.crossPrev) / dt; this.crossPrev = dev.crossM;
        this.crossRate += (rate - this.crossRate) * Math.min(1, dt * 2);
        // Only trim out steady drift once settled (little cross-track rate), or the intercept itself
        // winds it up. A steady offset of any size still gets trimmed.
        if (Math.abs(dev.crossM) < 400 && Math.abs(this.crossRate) < 1.5) this.crossInt = clamp(this.crossInt + dev.crossM * dt * 0.0004, -8, 8);
        // Slow aircraft close on the centreline at fewer metres per second per degree, so the rate
        // term scales up to keep the same damping.
        const vMs = Math.max(20, s.get('velocities/vg-fps') * 0.3048);
        const intercept = clamp(-(dev.crossM * 0.035 + this.crossRate * 0.35 * Math.max(1, 75 / vMs)) - this.crossInt, -30, 30);
        bankCmd = toBank(wrap180(this.ils.course + intercept - psi));
        if (aglFt < 100) bankCmd = clamp(bankCmd, -5, 5);
      }
      if (this.lat === 'ROLLOUT') {
        // Wings level and steer on the centreline with the nosewheel and rudder.
        s.set('fcs/aileron-cmd-norm', clamp(-phi * 0.05, -1, 1));
        if (dev && this.ils) {
          const steer = clamp(wrap180(this.ils.course - clamp(dev.crossM * 0.4, -10, 10) - psi) * 0.15, -1, 1);
          // Nosewheel authority fades with speed, as with the pilot's pedals (see Controls).
          const gsKt = s.get('velocities/vg-fps') * 0.5925;
          s.set('fcs/steer-cmd-norm', steer * (gsKt < 12 ? 1 : Math.max(0.1, 12 / gsKt))); s.set('fcs/rudder-cmd-norm', -steer);
        }
      } else {
        const p = s.get('velocities/p-rad_sec') * 57.3;
        s.set('fcs/aileron-cmd-norm', clamp((bankCmd - phi) * G.roll - p * G.rollRate * 0.1, -1, 1));
      }

      // ---- vertical ----
      const alt = s.get('position/h-sl-ft'), vs = s.get('velocities/h-dot-fps') * 60;
      const gs = s.get('velocities/vg-fps') * 0.5925;
      let vsCmd: number | null = null;
      if (this.vert === 'VS') {
        vsCmd = this.vs;
        // Altitude capture when the selected altitude is ahead in the direction of climb.
        if ((this.vs > 0 && alt > this.alt - Math.abs(vs) * 0.15) || (this.vs < 0 && alt < this.alt + Math.abs(vs) * 0.15)) this.vert = 'ALT';
      }
      if (this.vert === 'ALT') {
        const limit = Math.max(500, Math.abs(this.vs) || 1500);
        vsCmd = clamp((this.alt - alt) * 4, -limit, limit);
      } else if (this.vert === 'GS' && dev) {
        // Descent rate for a 3° path at this ground speed, corrected toward the beam.
        const nominal = -gs * 101.27 * Math.tan(GS_DEG * Math.PI / 180);
        vsCmd = nominal - clamp(dev.gsHeightErrFt * 5, -800, 800);
      } else if (this.vert === 'FLARE') {
        vsCmd = -(aglFt * 5 + 80);
      }
      if (this.vert === 'ROLLOUT') {
        // Nose down gently, ground spoilers up and medium autobrake.
        s.set('fcs/elevator-cmd-norm', 0.2);
        s.set('fcs/speedbrake-cmd-norm', 1);
        const brake = this.kind === 'jet' ? 0.45 : 0.6;
        s.set('fcs/left-brake-cmd-norm', brake); s.set('fcs/right-brake-cmd-norm', brake);
      } else if (vsCmd !== null) {
        // Outer loop: vertical speed to pitch attitude (PI). Inner loop: pitch attitude to elevator.
        const err = vsCmd - vs;
        // Most airframes need a tighter sink-rate loop in the flare: with the thrust at idle the
        // speed bleeds off, and the normal gains let them settle onto the runway at 400+ fpm.
        // Damping on vertical acceleration (fpm/s, filtered) keeps the tighter loop from ballooning.
        const f = this.vert === 'FLARE' ? this.flare : NO_FLARE_GAINS;
        this.vsAcc += ((vs - this.vsPrev) / dt - this.vsAcc) * Math.min(1, dt / 0.3);
        this.vsPrev = vs;
        this.pitchCmd = clamp(this.pitchCmd + err * G.vsI * f.i * dt, -10, 15);
        const theta = s.get('attitude/theta-deg');
        const tgt = clamp(this.pitchCmd + err * G.vsToPitch * f.p - f.kd * this.vsAcc, -12, 18);
        const q = s.get('velocities/q-rad_sec') * 57.3;
        this.pitchI = clamp(this.pitchI + (tgt - theta) * G.pitchI * dt, -0.6, 0.6);
        // JSBSim: positive elevator is nose down.
        s.set('fcs/elevator-cmd-norm', clamp(-((tgt - theta) * G.pitch + this.pitchI) + q * G.pitchRate * 0.1, -1, 1));
      }
    }

    // ---- autothrottle ----
    if (this.athr) {
      const ias = s.get('velocities/vc-kts');
      if ((this.engaged && (this.vert === 'FLARE' && aglFt < 30)) || this.vert === 'ROLLOUT' && this.engaged) {
        this.thrI = 0; throttle = 0; // retard for touchdown
      } else {
        const err = this.spd - ias;
        this.thrI = clamp(this.thrI + err * G.thrI * dt, 0, 1);
        throttle = clamp(this.thrI + err * G.thrP, 0, 1);
      }
    }
    if (this.engaged && this.vert === 'ROLLOUT' && s.get('velocities/vg-fps') * 0.5925 < 30) this.disconnect('AUTOLAND COMPLETE');
    return throttle;
  }

  get fma() {
    return {
      athr: this.athr ? (this.vert === 'FLARE' || this.vert === 'ROLLOUT' ? 'RETARD' : 'SPD') : '',
      lat: this.engaged ? this.lat : '', latArmed: this.locArmed ? 'LOC' : '',
      vert: this.engaged ? (this.vert === 'ALT' && Math.abs(this.sim.get('position/h-sl-ft') - this.alt) > 200 ? 'ALT*' : this.vert) : '',
      vertArmed: this.gsArmed ? 'G/S' : '',
      ap: this.engaged ? 'AP' : '',
    };
  }
}
