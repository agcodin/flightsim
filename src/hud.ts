import type { FDM } from './fdm';
import type { Controls } from './controls';
import type { Placement } from './ui/topbar';
import type { QualityManager } from './quality';
import type { AircraftDef } from './aircraft';

export class Hud {
  private t = 0;
  /** Adds weight, fuel, performance and weather lines. */
  full = false;
  constructor(private el: HTMLElement) {}
  update(ac: AircraftDef, fdm: FDM, c: Controls, eng: string, start: Placement, frames: number[], paused: boolean, q: QualityManager, world: string, wx = '', apLine = '', atcLine = '', simRate = 1) {
    const now = performance.now();
    if (now - this.t < 100) return; // 10 Hz is plenty for text
    this.t = now;
    const g = (p: string) => fdm.get(p);
    const avg = frames.reduce((a, b) => a + b, 0) / frames.length;
    const ias = g('velocities/vc-kts'), alt = g('position/h-sl-ft'), agl = g('position/h-agl-ft');
    const vs = g('velocities/h-dot-fps') * 60;
    const hdg = (g('attitude/psi-deg') + 360) % 360;
    const n1 = ac.kind === 'piston' ? `RPM ${g('propulsion/engine[0]/engine-rpm').toFixed(0)}`
      : 'N1 ' + Array.from({ length: ac.engines }, (_, e) => g(`propulsion/engine[${e}]/n1`).toFixed(0)).join('/') + '%';
    const gear = g('gear/gear-pos-norm');
    const flapPct = g('fcs/flap-pos-norm') * 100, flapCmd = ac.flaps[c.flapIndex].norm * 100;
    const wt = g('inertia/weight-lbs') * 0.4536 / 1000;
    const stall = ias < ac.vref * 0.95 && agl > 50 && g('aero/alpha-deg') > 12;
    const span = (v: string, cls = '') => (cls ? `<span class="${cls}">${v}</span>` : v);
    const tile = (k: string, v: string, sub: string, cls = '') => `<div class="h-tile ${cls}"><i>${k}</i><b>${v}</b><s>${sub}</s></div>`;
    const aglFt = Math.max(0, agl - ac.startAglFt - 2);
    const engCls = eng.includes('OFF') ? 'warn' : eng.includes('RUN') && !/CRANK|START/.test(eng) ? 'good' : 'warn';
    const gearTxt = gear > 0.99 ? 'DOWN' : gear < 0.01 ? 'UP' : 'TRANSIT';
    const rows = [
      `<div class="h-top"><b>${ac.name}</b><span>${start.airport} ${start.label}</span>${paused ? '<span class="warn">PAUSED</span>' : ''}${simRate > 1 ? `<span class="warn">SIM RATE ${simRate}x</span>` : ''}</div>`,
      `<div class="h-tiles">${[
        tile('IAS', ias.toFixed(0), `GS ${(g('velocities/vg-fps') * 0.5925).toFixed(0)} kt`, stall ? 'bad' : ''),
        tile('ALT', Math.round(alt).toLocaleString('en-US'), aglFt < 2500 ? `AGL ${aglFt.toFixed(0)}` : `M ${g('velocities/mach').toFixed(2)}`),
        tile('V/S', `${vs > 0 ? '+' : ''}${(Math.round(vs / 10) * 10).toFixed(0)}`, 'fpm', vs < -1500 && agl < 2500 ? 'warn' : ''),
        tile('HDG', `${hdg.toFixed(0).padStart(3, '0')}°`, `P ${g('attitude/theta-deg').toFixed(0)}° B ${g('attitude/phi-deg').toFixed(0)}°`),
      ].join('')}</div>`,
      `<div class="h-row">${[
        `THR ${(c.throttle * 100).toFixed(0)}% ${n1}${c.reverse ? ' ' + span('REV', 'warn') : ''}`,
        `FLAPS ${c.flapLabel}${Math.abs(flapPct - flapCmd) > 2 ? '…' : ''}`,
        `GEAR ${span(gearTxt, gear > 0.99 ? 'good' : gear < 0.01 ? '' : 'warn')}`,
        c.speedbrake ? span('SPDBRK', 'warn') : '',
        c.parkingBrake ? span('PARK BRK', 'warn') : '',
        `ENG ${span(eng, engCls)}`,
      ].filter(Boolean).map((x) => `<u>${x}</u>`).join('')}</div>`,
      ...(apLine ? [`<div class="h-line good"><i>${/TAXI|PUSH/.test(apLine) ? 'GND' : 'AP'}</i>${apLine}</div>`] : []),
      ...(atcLine ? [`<div class="h-line atc"><i>ATC</i>${atcLine.length > 90 ? atcLine.slice(0, 88) + '…' : atcLine}</div>`] : []),
      ...(eng.includes('OFF') && !apLine ? [`<div class="h-line dim"><i>TIP</i>Press E to start the engines</div>`]
        : ias < ac.vr + 10 && start.kind === 'runway' && g('gear/unit[1]/WOW') > 0 && !apLine ? [`<div class="h-line dim"><i>TIP</i>${c.parkingBrake ? 'Shift B releases the parking brake. ' : ''}Hold = for full throttle, then hold ↓ at ${ac.vr} kt to lift off</div>`] : []),
    ];
    if (this.full) {
      const kv = (k: string, v: string) => `<div class="h-dbg"><i>${k}</i>${v}</div>`;
      rows.push(
        kv('WT', `${ac.kind === 'piston' ? (wt * 1000).toFixed(0) + ' kg' : wt.toFixed(0) + ' t'}   FUEL ${ac.kind === 'piston' ? (g('propulsion/total-fuel-lbs') / 6).toFixed(0) + ' gal' : (g('propulsion/total-fuel-lbs') * 0.4536 / 1000).toFixed(1) + ' t'}   TRIM ${(c.trim * 100).toFixed(0)}%`),
        kv('PERF', `${(1000 / avg).toFixed(0)} fps  ${avg.toFixed(1)} ms   physics ${fdm.lastStepMs.toFixed(2)} ms`),
        kv('GFX', `${q.quality.toUpperCase()}  render ${q.pixelRatio.toFixed(2)}x`),
        kv('WORLD', world),
        kv('WX', wx.replace(/^METAR /, '').slice(0, 64)));
    }
    this.el.innerHTML = rows.join('');
  }
}
