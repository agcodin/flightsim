// Loads the WASM JSBSim in Node with the FDM files from public/fdm.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export async function loadSim(model = '777-300ER') {
  const { default: create } = await import(path.join(root, 'src/wasm/jsbsim.mjs'));
  const M = await create({ locateFile: (f) => path.join(root, 'public/wasm', f) });
  const copy = (src, dst) => {
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, e.name), d = dst + '/' + e.name;
      if (e.isDirectory()) { M.FS.mkdirTree(d); copy(s, d); } else M.FS.writeFile(d, fs.readFileSync(s));
    }
  };
  M.FS.mkdirTree('/jsb'); copy(path.join(root, 'public/fdm'), '/jsb');
  const sim = new M.Sim();
  if (!sim.load(model)) throw new Error('load failed');
  return sim;
}
