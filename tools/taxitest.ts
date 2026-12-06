// Headless auto-taxi test on a real OSM taxi graph.
// usage: npx tsx tools/taxitest.ts [model] [airport] [stand ref | runway ident] [seed]
import fs from 'node:fs';
import { loadSim } from './jsbsim-node.mjs';
import { AIRCRAFT } from '../src/aircraft';

// Browser globals the app modules expect.
(globalThis as any).self = globalThis;
const realFetch = globalThis.fetch;
// Overpass answers are cached on disk: repeated runs otherwise get rate-limited.
const CACHE = '/tmp/flightsim-osm-cache';
fs.mkdirSync(CACHE, { recursive: true });
globalThis.fetch = (async (u: any, o?: any) => {
  u = String(u);
  if (u.startsWith('/data/')) return new Response(fs.readFileSync('public' + u));
  if (!u.includes('interpreter')) return realFetch(u, o);
  const f = `${CACHE}/${(await import('node:crypto')).createHash('md5').update(u.split('?')[1]).digest('hex')}.json`;
  if (fs.existsSync(f)) return new Response(fs.readFileSync(f));
  const r = await realFetch(u, o);
  if (!r.ok) return r;
  const text = await r.text(); fs.writeFileSync(f, text);
  return new Response(text);
}) as any;
const { airportLayout, distM, bearingDeg } = await import('../src/airportData');
const { runwayEnds } = await import('../src/airports');
const { planTaxi, TaxiRoute } = await import('../src/taxi');

const [model = '777-300ER', icao = 'KSFO', target = '', seed = '1'] = process.argv.slice(2);
const ac = AIRCRAFT.find((a) => a.id === model)!;
const L = (await airportLayout(icao))!;
const ends = await runwayEnds(icao);
// Start on a taxiway (not a taxilane) edge picked by the seed, facing along it.
const nodes = [...L.nodes.values()].filter((n) => n.edges.some((e) => e.name && e.name !== '?' && e.w > 40));
let rnd = +seed * 9301 % 233280;
const pick = <T,>(a: T[]) => { rnd = (rnd * 9301 + 49297) % 233280; return a[Math.floor(rnd / 233280 * a.length)]; };
const n0 = pick(nodes), e0 = n0.edges.find((e) => e.w > 40)!, n1 = L.nodes.get(e0.to)!;
const hdg = bearingDeg(n0.lat, n0.lon, n1.lat, n1.lon);
const rwy = ends.find((r) => r.ident === target);
const stand = L.stands.find((s) => s.ref === target) ?? pick(L.stands.filter((s) => distM(s.lat, s.lon, n0.lat, n0.lon) > 1500));
const dest = rwy ? { kind: 'runway' as const, rwy } : { kind: 'stand' as const, stand, stopBackM: ac.eye[0] * 0.75 };
const plan = planTaxi(L, n0.lat, n0.lon, hdg, dest);
if (!plan) { console.log('no route'); process.exit(1); }
const elev = ends[0].elevFt;

const sim = await loadSim(model);
const g = (p: string) => sim.get(p), s = (p: string, v: number) => sim.set(p, v);
s('ic/lat-geod-deg', n0.lat); s('ic/long-gc-deg', n0.lon); s('ic/terrain-elevation-ft', elev);
s('ic/h-agl-ft', ac.startAglFt); s('ic/psi-true-deg', hdg); s('ic/vc-kts', 0);
sim.runIC(); sim.setDt(1 / 120);
for (let e = 0; e < ac.engines; e++) s(`propulsion/engine[${e}]/set-running`, 1);
if (ac.kind === 'piston') { s('fcs/mixture-cmd-norm', 1); s('propulsion/magneto_cmd', 3); s('propulsion/starter_cmd', 1); }
s('gear/gear-cmd-norm', 1); s('gear/gear-pos-norm', 1);
sim.step(240);

const taxi = new TaxiRoute();
taxi.set(plan); taxi.auto = true;
console.log(`${model} ${icao}: ${taxi.guidance}, ${taxi.total.toFixed(0)} m, ${plan.pts.length} points`);
let maxCross = 0, sumCross = 0, n = 0, maxV = 0, lastG = '';
for (let t = 0; t < 1500; t += 1 / 30) {
  taxi.update(g('position/lat-geod-deg'), g('position/long-gc-deg'));
  const thr = taxi.drive(1 / 30, { get: g, set: s }, ac.id, ac.kind === 'piston', ac.engines);
  sim.step(4);
  const v = g('velocities/vg-fps') * 0.5925;
  maxV = Math.max(maxV, v);
  if (taxi.along > 20 && taxi.remaining > 20) { maxCross = Math.max(maxCross, Math.abs(taxi.crossM)); sumCross += Math.abs(taxi.crossM); n++; }
  if (taxi.guidance !== lastG && process.env.FINE) { console.log(`t=${t.toFixed(0)} ${taxi.guidance}`); lastG = taxi.guidance; }
  if (Math.abs(t % (process.env.STEP ? +process.env.STEP : 20)) < 1 / 30) console.log(`t=${t.toFixed(0).padStart(4)} along=${taxi.along.toFixed(0).padStart(5)}/${taxi.total.toFixed(0)} gs=${v.toFixed(1)}kt cross=${taxi.crossM.toFixed(1)}m thr=${thr?.toFixed(2)} steer=${g('fcs/steer-cmd-norm').toFixed(2)} | ${taxi.guidance}`);
  if (!taxi.auto) {
    const end = plan.pts[plan.pts.length - 1];
    console.log(`DONE t=${t.toFixed(0)}s stop error ${distM(g('position/lat-geod-deg'), g('position/long-gc-deg'), end.lat, end.lon).toFixed(1)} m, heading err ${(((g('attitude/psi-deg') - (dest.kind === 'stand' ? dest.stand.heading : 0)) + 540) % 360 - 180).toFixed(0)}°, cross max ${maxCross.toFixed(1)} mean ${(sumCross / n).toFixed(2)} m, max ${maxV.toFixed(0)} kt | ${taxi.guidance}`);
    process.exit(0);
  }
}
console.log('TIMEOUT', taxi.along.toFixed(0), '/', taxi.total.toFixed(0));
