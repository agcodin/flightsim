// Headless autopilot test: intercept the localizer, capture the glideslope and autoland.
// Exits with 1 unless it lands on the runway at under 400 fpm and stops near the centreline.
// usage: npx tsx tools/aptest.ts [model] [airport] [runway] [offsetNm] [startNm] [altFt] [windKt]
import fs from 'node:fs';
import { loadSim } from './jsbsim-node.mjs';
import { Autopilot } from '../src/autopilot';
import { AIRCRAFT } from '../src/aircraft';
import { LandingReport } from '../src/landing';

const [model = '777-300ER', icao = 'KSFO', rwy = '28R', offNm = '1.5', startNm = '14', altFt = '3000', windKt = '0'] = process.argv.slice(2);
const ac = AIRCRAFT.find((a) => a.id === model)!;
const db = JSON.parse(fs.readFileSync('public/data/runways.json', 'utf8'));
const row = db[icao].rwy.find((r: any) => r[0] === rwy || r[5] === rwy);
const hi = row[5] === rwy;
const [lat, lon, elev, disp] = hi ? [row[6], row[7], row[8], row[9]] : [row[1], row[2], row[3], row[4]];
const [olat, olon] = hi ? [row[1], row[2]] : [row[6], row[7]];
const brg = (a: number, b: number, c: number, d: number) => { const p1 = a * Math.PI / 180, p2 = c * Math.PI / 180, dl = (d - b) * Math.PI / 180; return (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * 180 / Math.PI + 360) % 360; };
const course = brg(lat, lon, olat, olon);
const R = 6371000, off = (la: number, lo: number, b: number, m: number) => [la + m * Math.cos(b * Math.PI / 180) / R * 180 / Math.PI, lo + m * Math.sin(b * Math.PI / 180) / (R * Math.cos(la * Math.PI / 180)) * 180 / Math.PI];
const [tl, to] = off(lat, lon, course, disp * 0.3048);
const ils = { airport: icao, ident: rwy, lat: tl, lon: to, course, lengthM: (row[10] - disp) * 0.3048, elevFt: elev };

const sim = await loadSim(model);
const g = (p: string) => sim.get(p), s = (p: string, v: number) => sim.set(p, v);
// Start on the approach side, startNm out and offNm right of the centreline, heading to intercept at 30°.
let [la, lo] = off(tl, to, course + 180, +startNm * 1852);
[la, lo] = off(la, lo, course + 90, +offNm * 1852);
s('ic/lat-geod-deg', la); s('ic/long-gc-deg', lo); s('ic/terrain-elevation-ft', elev);
s('ic/h-sl-ft', +altFt); s('ic/psi-true-deg', course - 30 * Math.sign(+offNm || 1)); s('ic/vc-kts', ac.vref + 20); s('ic/gamma-deg', 0);
sim.runIC(); sim.setDt(1 / 120);
for (let e = 0; e < ac.engines; e++) s(`propulsion/engine[${e}]/set-running`, 1);
if (ac.kind === 'piston') { s('fcs/mixture-cmd-norm', 1); s('propulsion/magneto_cmd', 3); s('propulsion/starter_cmd', 1); }
const flapsLanding = ac.flaps[ac.flaps.length - 1].norm;
s('fcs/flap-cmd-norm', flapsLanding); s('fcs/flap-pos-norm', flapsLanding); s('gear/gear-cmd-norm', 1); s('gear/gear-pos-norm', 1);
for (let e = 0; e < ac.engines; e++) s(`fcs/throttle-cmd-norm[${e}]`, 0.5);
// Let the engines settle and the flaps run out, re-trimming level as they move.
for (let i = 0; i < 8; i++) { sim.step(600); s('ic/lat-geod-deg', la); s('ic/long-gc-deg', lo); s('ic/h-sl-ft', +altFt); s('ic/psi-true-deg', course - 30 * Math.sign(+offNm || 1)); s('ic/vc-kts', ac.vref + 20); s('ic/gamma-deg', 0); sim.runIC(); s('simulation/do_simple_trim', 1); }
s('propulsion/starter_cmd', 0);
console.log('flaps', g('fcs/flap-pos-norm').toFixed(2));
const to180 = (+windKt) ? (course + 180 + 30) : 0; // wind from 30° right of the nose of the runway
// TURB=<severity 1-4> adds MIL-spec turbulence, scaled below 1000 ft by the wind argument.
if (process.env.TURB) { s('atmosphere/turb-type', 4); s('atmosphere/turbulence/milspec/severity', +process.env.TURB); s('atmosphere/turbulence/milspec/windspeed_at_20ft_AGL-fps', Math.max(3, +windKt) * 1.688); }
const ap = new Autopilot({ get: g, set: s });
const landing = new LandingReport();
ap.setKind(ac.kind, ac.flare); ap.ils = ils;
ap.engage(true); ap.hdg = Math.round(course - 30 * Math.sign(+offNm || 1)); ap.alt = +altFt; ap.setAthr(true); ap.spd = ac.vref + 5; ap.armApproach();
let lastLat = '', lastVert = '', touchdownFpm = Infinity, touchdownM = NaN;
for (let t = 0; t < 900; t += 1 / 30) {
  if (+windKt) { const dir = (course - 30 * Math.sign(+offNm || 1) + 360) % 360, to = (dir + 180) * Math.PI / 180; s('atmosphere/wind-north-fps', +windKt * 1.688 * Math.cos(to)); s('atmosphere/wind-east-fps', +windKt * 1.688 * Math.sin(to)); }
  void to180;
  const agl = g('position/h-agl-ft') - ac.startAglFt;
  const thr = ap.update(1 / 30, agl);
  if (thr !== null) for (let e = 0; e < ac.engines; e++) s(`fcs/throttle-cmd-norm[${e}]`, thr);
  // Step one frame at a time so the landing report sees the touchdown at 120 Hz.
  for (let k = 0; k < 4; k++) {
    sim.step(1);
    const r = landing.update(1 / 120, [0, 1, 2].some((i) => g(`gear/unit[${i}]/WOW`) > 0), g('position/h-agl-ft') - ac.startAglFt, -g('velocities/h-dot-fps'), g('accelerations/Nz'), g('velocities/vc-kts'));
    if (r) { touchdownFpm = Number(/(\d+) fpm/.exec(r)![1]); touchdownM = ap.dev!.alongM; }
    if (r) console.log(`${r}, ${ap.dev!.alongM.toFixed(0)} m past the threshold`);
  }
  const d = ap.dev!;
  const f = ap.fma;
  if (f.lat !== lastLat || f.vert !== lastVert || Math.abs(t % (t < 25 && process.env.FINE ? 1 : 10)) < 1 / 30) {
    console.log(`t=${t.toFixed(0).padStart(4)} ${f.lat.padEnd(7)} ${f.vert.padEnd(7)} arm=${f.latArmed}${f.vertArmed} kias=${g('velocities/vc-kts').toFixed(0)} agl=${agl.toFixed(0).padStart(5)} vs=${(g('velocities/h-dot-fps') * 60).toFixed(0).padStart(5)} hdg=${g('attitude/psi-deg').toFixed(0)} bank=${g('attitude/phi-deg').toFixed(1)} pitch=${g('attitude/theta-deg').toFixed(1)} cross=${d.crossM.toFixed(0)}m gsErr=${d.gsHeightErrFt.toFixed(0)}ft dist=${d.distNm.toFixed(1)} thr=${thr?.toFixed(2)} elev=${g('fcs/elevator-cmd-norm').toFixed(2)}`);
    lastLat = f.lat; lastVert = f.vert;
  }
  if (!ap.engaged) { console.log('AP off:', ap.message, 'along', d.alongM.toFixed(0), 'cross', d.crossM.toFixed(1), 'touchdown vs', (g('velocities/h-dot-fps') * 60).toFixed(0)); break; }
}
const crossM = Math.abs(ap.dev!.crossM);
const ok = ap.message === 'AUTOLAND COMPLETE' && touchdownFpm < 400 && touchdownM > 0 && touchdownM < ils.lengthM / 2 && crossM < 15;
console.log(`${ok ? 'PASS' : 'FAIL'}  ${touchdownFpm} fpm, ${touchdownM.toFixed(0)} m past the threshold, stopped ${crossM.toFixed(1)} m off the centreline`);
process.exit(ok ? 0 : 1);
