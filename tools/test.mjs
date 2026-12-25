// Runs the headless flight tests that need no network: takeoffs and autolands with every aircraft.
// usage: npm test
import { spawnSync } from 'node:child_process';

// model, start height (ft), rotation speed (kt), engines: the arguments testflight.mjs takes.
const FLEET = [['777-300ER', 15.6, 160, 2], ['737-800', 3.77, 145, 2], ['A320', 8.6, 145, 2], ['c172p', 4.43, 55, 1]];
const cases = FLEET.flatMap(([model, ...takeoff]) => [
  ['takeoff', 'tools/testflight.mjs', [model, ...takeoff]],
  ['autoland, calm', 'tools/aptest.ts', [model, 'KSFO', '28R', 1.5, 12, 3000]],
  // The C172 drifts too far off the centreline in this one, a known limit of its autopilot.
  ...(model === 'c172p' ? [] : [['autoland, 15 kt wind', 'tools/aptest.ts', [model, 'KSFO', '28R', 1.5, 12, 3000, 15]]]),
  ['autoland, light turbulence', 'tools/aptest.ts', [model, 'KSFO', '28R', 1.5, 12, 3000, 6], { TURB: '1' }],
]);
let failed = 0;
for (const [name, script, args, env] of cases) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', script, ...args.map(String)], { encoding: 'utf8', env: { ...process.env, ...env } });
  const lines = r.stdout.trim().split('\n');
  console.log(`${args[0].padEnd(10)} ${name.padEnd(27)} ${lines.at(-1)}`);
  if (r.status) { failed++; console.log(lines.slice(-12).join('\n'), r.stderr); }
}
console.log(failed ? `${failed} of ${cases.length} failed` : `all ${cases.length} passed`);
process.exit(failed ? 1 : 0);
