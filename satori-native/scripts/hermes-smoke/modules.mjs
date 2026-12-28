// Writes modules.js beside it: a loader for every copied module the app has, so the smoke loads each one in the phone's
// engine. Read from the folders, so a new file is in the next run.
import { readdirSync, writeFileSync } from 'node:fs';

const src = new URL('../../src/', import.meta.url);
const FOLDERS = ['central', 'chain', 'engine', 'neuron', 'nostr', 'db', 'keys', 'platform'];
const NODE_ONLY = /(^|\/)driver-node\.js$/;
const files = [
  ...readdirSync(src).map((f) => f),
  ...FOLDERS.flatMap((d) => readdirSync(new URL(`${d}/`, src), { recursive: true }).map((f) => `${d}/${f}`)),
].filter((f) => f.endsWith('.js') && !f.endsWith('.test.js') && !NODE_ONLY.test(f));
// the name without the phone's extension: Metro then takes the phone's file, as the app does
const names = [...new Set(files.map((f) => f.replace(/(\.(native|android))?\.js$/, '')))].sort();
writeFileSync(new URL('modules.js', import.meta.url),
  `export default {\n${names.map((n) => `  '${n}': () => require('../../src/${n}'),`).join('\n')}\n};\n`);
console.log(`${names.length} modules`);
