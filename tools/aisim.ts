// Headless AI traffic run at an airport: logs phase changes and stuck taxiers.
// usage: npx tsx tools/aisim.ts KSFO 28R [seconds]
import fs from 'node:fs';
(globalThis as any).self = globalThis;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, o?: any) => {
  if (typeof u === 'string' && u.startsWith('/data/')) return new Response(fs.readFileSync('public' + u));
  if (typeof u === 'string' && u.includes('interpreter')) {
    const f = '/private/tmp/claude-501/s/391803732686/scratchpad/ovp-' + Buffer.from(u).toString('base64url').slice(-40);
    if (fs.existsSync(f)) return new Response(fs.readFileSync(f));
    const r = await realFetch(u, o); const t = await r.text();
    if (r.ok) fs.writeFileSync(f, t);
    return new Response(t, { status: r.status });
  }
  return realFetch(u, o);
}) as any;
const { AITraffic } = await import('../src/traffic/ai.ts');
const { runwayEnds } = await import('../src/airports.ts');
const { airportLayout } = await import('../src/airportData.ts');
const [icao = 'KSFO', rwy = '28R', secs = '1500'] = process.argv.slice(2);
const terrain = { get: () => 0 } as any;
const ai = new AITraffic(terrain);
ai.setRunways(await runwayEnds(icao), rwy);
const L = await airportLayout(icao);
console.log('stands', L?.stands.length, 'nodes', L?.nodes.size);
ai.setLayout(L, { lat: 0, lon: 0 });
const phases = new Map<string, string>();
const counts: Record<string, number> = {};
let maxStuck = 0;
for (let t = 0; t < +secs; t += 0.25) {
  ai.update(0.25, t, []);
  for (const a of ai.aircraft.values()) {
    if (phases.get(a.id) !== a.phase) {
      if (a.phase !== 'parked' || phases.has(a.id)) { console.log(`${t.toFixed(0).padStart(5)}s ${a.callsign.padEnd(8)} ${phases.get(a.id) ?? 'new'} -> ${a.phase}`); counts[a.phase] = (counts[a.phase] ?? 0) + 1; }
      phases.set(a.id, a.phase);
    }
    maxStuck = Math.max(maxStuck, (a as any).stuck ?? 0);
  }
}
console.log(counts, 'max stuck', maxStuck.toFixed(0), 's');
const { dist } = await import('../src/traffic/types.ts');
for (const a of ai.aircraft.values()) if (a.phase === 'taxiOut' || a.phase === 'pushback' || a.phase === 'enter') {
  const p = (a as any).path, last = p[p.length - 1];
  console.log(a.callsign, a.phase, 'pi', a.pi, '/', p.length, 'gs', a.gs.toFixed(1), 'stuck', ((a as any).stuck ?? 0).toFixed(0), 'toEnd', dist(a.lat, a.lon, last.lat, last.lon).toFixed(0), 'toNext', dist(a.lat, a.lon, p[a.pi].lat, p[a.pi].lon).toFixed(0), 'hdg', a.heading.toFixed(0));
}
const { toEN, rad } = await import('../src/traffic/types.ts');
const r = ai.departureRwy!;
for (const o of ai.aircraft.values()) {
  const [e, n] = toEN(r.lat, r.lon, o.lat, o.lon); const h = rad(r.heading);
  const along = e * Math.sin(h) + n * Math.cos(h), across = -e * Math.cos(h) + n * Math.sin(h);
  if (Math.abs(across) < r.widthM / 2 + 120 && along > -6000 && along < r.lengthM + 200) console.log('near rwy', o.callsign, o.phase, 'along', along.toFixed(0), 'across', across.toFixed(0), 'alt', o.alt.toFixed(0));
}
const A: any = ai;
for (const a of ai.aircraft.values()) if (a.phase === 'taxiOut') {
  console.log(a.callsign, 'busy', A.runwayBusy(a.rwy, A.movers(), a.id, 3), 'movers', A.movers().map((m: any) => m.callsign + ':' + m.phase).join(','));
  for (const o of ai.aircraft.values()) if (o !== a && o.onGround && o.phase !== 'parked' && dist(a.lat, a.lon, o.lat, o.lon) < 120) console.log('   close', o.callsign, o.phase, dist(a.lat, a.lon, o.lat, o.lon).toFixed(0));
}
for (const a of ai.aircraft.values()) if (a.phase === 'taxiOut') {
  const before = [a.lat, a.lon, a.gs];
  const ground = [...ai.aircraft.values()].filter((x) => x.onGround && x.phase !== 'parked');
  for (let k = 0; k < 40; k++) A.step(a, 0.25, []); console.log("busyNow", A.runwayBusy(a.rwy, A.movers(), a.id, 3), "pathEnd", JSON.stringify(a.path[a.path.length-1]), "pi", a.pi, a.path.length, "pos", a.lat.toFixed(6), a.lon.toFixed(6));
  console.log('after 10s', a.callsign, a.phase, 'moved', dist(before[0], before[1], a.lat, a.lon).toFixed(1), 'gs', a.gs.toFixed(1), 'hdg', a.heading.toFixed(0));
}
const { bearing, angleDiff } = await import('../src/traffic/types.ts');
for (const a of ai.aircraft.values()) if (a.phase === 'taxiOut') {
  for (const o of ai.aircraft.values()) {
    if (o === a || !o.onGround || o.phase === 'parked') continue;
    const d = dist(a.lat, a.lon, o.lat, o.lon), cone = Math.abs(angleDiff(bearing(a.lat, a.lon, o.lat, o.lon), a.heading));
    if (d < 80) console.log('blk?', a.callsign, a.remain?.toFixed(0), '<-', o.callsign, o.phase, (o as any).remain?.toFixed(0), 'd', d.toFixed(0), 'cone', cone.toFixed(0));
  }
}
for (const a of ai.aircraft.values()) if (a.phase === 'lineup') {
  const r = a.rwy, h = rad(r.heading);
  console.log('LINEUP', a.callsign, 't', a.t.toFixed(0), 'rwy', r.ident, 'busy', A.runwayBusy(r, A.movers(), a.id, 2));
  for (const o of A.movers()) {
    if (o === a) continue;
    const [e, n] = toEN(r.lat, r.lon, o.lat, o.lon);
    const along = e * Math.sin(h) + n * Math.cos(h), across = -e * Math.cos(h) + n * Math.sin(h);
    console.log('   ', o.callsign, o.phase, 'along', along.toFixed(0), 'across', across.toFixed(0), 'agl', (o.alt - (r.elev ?? 0)).toFixed(0));
  }
}
for (const a of ai.aircraft.values()) if (a.phase === 'enter') {
  const p = a.path![0];
  for (let k = 0; k < 12; k++) { A.step(a, 0.5, []); console.log('ENTER', a.gs.toFixed(1), a.heading.toFixed(0), 'want', bearing(a.lat, a.lon, p.lat, p.lon).toFixed(0), 'd', dist(a.lat, a.lon, p.lat, p.lon).toFixed(0), 'rwy', a.rwy.heading.toFixed(0)); }
}
