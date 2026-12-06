import type { FDM } from './fdm';
import type { Controls } from './controls';
import type { RunwayStart } from './airports';
import type { QualityManager } from './quality';

export class Hud {
  private t = 0;
  constructor(private el: HTMLElement) {}
  update(fdm: FDM, c: Controls, start: RunwayStart, frames: number[], paused: boolean, q: QualityManager, world: string) {
    const now = performance.now();
    if (now - this.t < 100) return; // 10 Hz is plenty for text
    this.t = now;
    const g = (p: string) => fdm.get(p);
    const avg = frames.reduce((a, b) => a + b, 0) / frames.length;
    const ias = g('velocities/vc-kts'), alt = g('position/h-sl-ft'), agl = g('position/h-agl-ft');
    const vs = g('velocities/h-dot-fps') * 60;
    const hdg = (g('attitude/psi-deg') + 360) % 360;
    const n1 = [0, 1].map((e) => g(`propulsion/engine[${e}]/n1`).toFixed(0)).join('/');
    const gear = g('gear/gear-pos-norm');
    const flap = g('fcs/flap-pos-deg');
    const wt = g('inertia/weight-lbs') * 0.4536 / 1000;
    const stall = ias < 140 && agl > 50 && g('aero/alpha-deg') > 12;
    const line = (k: string, v: string, cls = '') => `${k.padEnd(6)}${cls ? `<span class="${cls}">${v}</span>` : v}`;
    this.el.innerHTML = [
      `<b>Boeing 777-300ER</b>  ${start.airport} ${start.runway}${paused ? '  <span class="warn">PAUSED</span>' : ''}`,
      line('IAS', `${ias.toFixed(0).padStart(4)} kt   GS ${(g('velocities/vg-fps') * 0.5925).toFixed(0)} kt   M ${g('velocities/mach').toFixed(3)}`, stall ? 'bad' : ''),
      line('ALT', `${alt.toFixed(0).padStart(6)} ft   AGL ${Math.max(0, agl - 18).toFixed(0)} ft`),
      line('V/S', `${vs.toFixed(0).padStart(6)} fpm`, vs < -1500 && agl < 2500 ? 'warn' : ''),
      line('HDG', `${hdg.toFixed(0).padStart(3, '0')}°   PITCH ${g('attitude/theta-deg').toFixed(1)}°   BANK ${g('attitude/phi-deg').toFixed(1)}°`),
      line('THR', `${(c.throttle * 100).toFixed(0).padStart(3)}%   N1 ${n1}%${c.reverse ? '  REV' : ''}`, c.reverse ? 'warn' : ''),
      line('FLAPS', `${c.flapsDeg}${Math.abs(flap - c.flapsDeg) > 0.5 ? ` (${flap.toFixed(0)})` : ''}   TRIM ${(c.trim * 100).toFixed(0)}%   SPDBRK ${c.speedbrake ? 'UP' : 'DN'}`),
      line('GEAR', gear > 0.99 ? 'DOWN' : gear < 0.01 ? 'UP' : 'TRANSIT', gear > 0.99 ? 'good' : gear < 0.01 ? '' : 'warn') +
        (c.parkingBrake ? '   <span class="warn">PARK BRK</span>' : ''),
      line('WT', `${wt.toFixed(0)} t   FUEL ${(g('propulsion/total-fuel-lbs') * 0.4536 / 1000).toFixed(1)} t`),
      line('PERF', `${(1000 / avg).toFixed(0)} fps  ${avg.toFixed(1)} ms   physics ${fdm.lastStepMs.toFixed(2)} ms`),
      line('GFX', `${q.quality.toUpperCase()}  render ${q.pixelRatio.toFixed(2)}x  (Q to change)`),
      line('WORLD', world),
      `H for controls`,
    ].join('\n');
  }
}
