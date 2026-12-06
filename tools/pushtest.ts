// Headless pushback test from real KSFO stands.
// usage: npx tsx tools/pushtest.ts [model] [airport] [stand refs comma-separated]
import fs from 'node:fs';
import crypto from 'node:crypto';
import { loadSim } from './jsbsim-node.mjs';
import { AIRCRAFT } from '../src/aircraft';

(globalThis as any).self = globalThis;
const realFetch = globalThis.fetch;
const CACHE = '/tmp/flightsim-osm-cache';
fs.mkdirSync(CACHE, { recursive: true });
globalThis.fetch = (async (u: any, o?: any) => {
  u = String(u);
  if (u.startsWith('/data/')) return new Response(fs.readFileSync('public' + u));
  if (!u.includes('interpreter')) return realFetch(u, o);
  const f = `${CACHE}/${crypto.createHash('md5').update(u.split('?')[1]).digest('hex')}.json`;
  if (fs.existsSync(f)) return new Response(fs.readFileSync(f));
  const r = await realFetch(u, o); if (!r.ok) return r;
  const text = await r.text(); fs.writeFileSync(f, text); return new Response(text);
}) as any;
const { airportLayout, distM } = await import('../src/airportData');
const { Pushback } = await import('../src/pushback');

const [model = '737-800', icao = 'KSFO', refs = 'F15,A6,B19,G10'] = process.argv.slice(2);
const ac = AIRCRAFT.find((a) => a.id === model)!;
const L = (await airportLayout(icao))!;
const elev = 13;
const LEN: Record<string, number> = { '777-300ER': 74, '737-800': 40, A320: 38, c172p: 8 };
for (const ref of refs.split(',')) {
  const st = L.stands.find((s) => s.ref === ref)!;
  for (const side of [90, -90]) {
    const sim = await loadSim(model);
    const g = (p: string) => sim.get(p), s = (p: string, v: number) => sim.set(p, v);
    const back = (st.heading + 180) * Math.PI / 180, d = ac.eye[0] * 0.75;
    const lat = st.lat + d * Math.cos(back) / 6378137 * 180 / Math.PI, lon = st.lon + d * Math.sin(back) / (6378137 * Math.cos(st.lat * Math.PI / 180)) * 180 / Math.PI;
    s('ic/lat-geod-deg', lat); s('ic/long-gc-deg', lon); s('ic/terrain-elevation-ft', elev); s('ic/h-agl-ft', ac.startAglFt); s('ic/psi-true-deg', st.heading); s('ic/vc-kts', 0);
    sim.runIC(); sim.setDt(1 / 120); s('gear/gear-cmd-norm', 1); s('gear/gear-pos-norm', 1); sim.step(240);
    const pb = new Pushback();
    if (!pb.plan(L, lat, lon, st.heading, (st.heading + side + 360) % 360, LEN[model])) { console.log(ref, side, 'no plan'); continue; }
    let maxErr = 0, t = 0;
    for (; t < 400 && pb.drive(1 / 30, { get: g, set: s }, model); t += 1 / 30) {
      sim.step(4);
      // distance from the path
      let md = Infinity; for (let k = 0; k <= 200; k++) { const p = (pb as any).pointAt(k * (pb as any).cum.at(-1) / 200); md = Math.min(md, distM(g('position/lat-geod-deg'), g('position/long-gc-deg'), p[0], p[1])); }
      maxErr = Math.max(maxErr, md);
      if (process.env.TRACE && Math.abs(t % 5) < 1 / 30) console.log(`  t=${t.toFixed(0)} along=${pb.along.toFixed(1)}/${(pb as any).cum.at(-1).toFixed(0)} off=${md.toFixed(1)} v=${(g('velocities/vg-fps') * 0.3048).toFixed(2)} hdg=${g('attitude/psi-deg').toFixed(0)} steer=${g('fcs/steer-cmd-norm').toFixed(2)} steerpos=${g('fcs/steer-pos-deg').toFixed(0)} F=${g('external_reactions/pushback/magnitude').toFixed(0)}`);
    }
    const end = pb.path.at(-1)!;
    const hErr = ((g('attitude/psi-deg') - (pb.tailBearing + 180)) % 360 + 540) % 360 - 180;
    console.log(`${model} ${ref} tail ${side > 0 ? 'right' : 'left'}: ${t.toFixed(0)}s, path ${(pb as any).cum.at(-1).toFixed(0)} m, max off-path ${maxErr.toFixed(1)} m, end error ${distM(g('position/lat-geod-deg'), g('position/long-gc-deg'), end[0], end[1]).toFixed(1)} m, heading vs lane ${hErr.toFixed(0)}°`);
  }
}
