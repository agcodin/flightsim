// Scripted takeoff and climb, printing a log so the FDM can be tuned without a browser.
import { loadSim } from './jsbsim-node.mjs';
// Exits with 1 unless it is climbing with its wings level at the end.
// usage: node tools/testflight.mjs [model] [startAglFt] [rotateKias] [engines]
const [model = '777-300ER', hagl = '15.6', vr = '160', nEng = '2'] = process.argv.slice(2);
const sim = await loadSim(model);
const g = (p) => sim.get(p), s = (p, v) => sim.set(p, v);
s('ic/lat-geod-deg', 28.55); s('ic/long-gc-deg', 77.1); s('ic/terrain-elevation-ft', 750);
s('ic/h-agl-ft', +hagl); s('ic/psi-true-deg', 280); s('ic/vc-kts', 0);
sim.runIC();
sim.setDt(1 / 120);
for (let e = 0; e < +nEng; e++) { s(`propulsion/engine[${e}]/set-running`, 1); s(`fcs/mixture-cmd-norm[${e}]`, 1); s(`propulsion/magneto_cmd`, 3); s('propulsion/starter_cmd', 1); }
s('fcs/flap-cmd-norm', model === 'c172p' ? 0 : 0.5); s('gear/gear-cmd-norm', 1);
const log = (t) => console.log(
  `t=${t.toFixed(0).padStart(3)} kias=${g('velocities/vc-kts').toFixed(0).padStart(3)} agl=${g('position/h-agl-ft').toFixed(0).padStart(5)} ` +
  `pitch=${(g('attitude/theta-deg')).toFixed(1)} roll=${g('attitude/phi-deg').toFixed(1)} vs=${(g('velocities/h-dot-fps')*60).toFixed(0)} ` +
  `thrust=${(g('propulsion/engine[0]/thrust-lbs')/1000).toFixed(0)}k n1=${g('propulsion/engine[0]/n1').toFixed(0)} ` +
  `w=${(g('inertia/weight-lbs')/2.2046/1000).toFixed(0)}t alpha=${g('aero/alpha-deg').toFixed(1)} elev=${g('fcs/elevator-pos-rad').toFixed(2)} gear=${g('gear/gear-pos-norm').toFixed(1)} hdg=${g('attitude/psi-deg').toFixed(1)} wow=${g('gear/unit[1]/WOW')}`);
let rotated = false, pitchI = 0;
for (let t = 0; t <= 150; t += 0.5) {
  if (t === 0) log(-1);
  if (t % 5 === 0) log(t);
  const kias = g('velocities/vc-kts');
  for (let e = 0; e < +nEng; e++) s(`fcs/throttle-cmd-norm[${e}]`, 1);
  if (kias > +vr) rotated = true;
  // Simple pitch-attitude hold: rotate to 10 deg, gear up at 300 ft.
  const target = rotated ? (model === 'c172p' ? 6 : 10) : 0;
  const err = target - g('attitude/theta-deg');
  pitchI = Math.max(-1, Math.min(1, pitchI + err * 0.002));
  const kp = model === 'c172p' ? 0.03 : 0.08, kq = model === 'c172p' ? 0.3 : 1.5;
  s('fcs/elevator-cmd-norm', rotated ? Math.max(-1, Math.min(1, -(err * kp + pitchI) + g('velocities/q-rad_sec') * kq)) : 0);
  s('fcs/aileron-cmd-norm', Math.max(-1, Math.min(1, -g('attitude/phi-deg') * 0.05)));
  if (g('position/h-agl-ft') > 300) s('gear/gear-cmd-norm', 0);
  if (!sim.step(60)) { console.log('sim terminated'); break; }
}
const agl = g('position/h-agl-ft'), fpm = g('velocities/h-dot-fps') * 60, roll = g('attitude/phi-deg');
const ok = agl > 1500 && fpm > 300 && Math.abs(roll) < 5;
console.log(`${ok ? 'PASS' : 'FAIL'}  ${agl.toFixed(0)} ft and climbing at ${fpm.toFixed(0)} fpm after 150 s, roll ${roll.toFixed(1)} deg`);
process.exit(ok ? 0 : 1);
