// What the app's bundle has to hold, walked from the section's entry as Metro resolves it: a .android or .native file
// before the plain one. A package that is imported and not in package.json fails the whole bundle.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import pkg from '../../package.json';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** The specifiers a file imports, in order. */
function imports(file) {
  const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const found = code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)['"]([^'"\n]+)['"]/g);
  return [...found].map((m) => m[1]);
}

const isFile = (p) => existsSync(p) && statSync(p).isFile();
function resolved(from, specifier) {
  const base = resolve(dirname(from), specifier);
  const tries = [base, ...['', '/index'].flatMap((i) => ['.android.js', '.native.js', '.js', '.json'].map((e) => `${base}${i}${e}`))];
  // an import that names its .js is taken as written
  return tries.find(isFile);
}

test('every package the section imports is in package.json, and every file is there', () => {
  const seen = new Set();
  const missing = [];
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!file.endsWith('.js')) return;
    for (const s of imports(file)) {
      if (s.startsWith('.')) {
        const to = resolved(file, s);
        if (to) walk(to);
        else missing.push(`${s} (from ${relative(SRC, file)})`);
      } else {
        const name = s.split('/').slice(0, s.startsWith('@') ? 2 : 1).join('/');
        if (!pkg.dependencies[name]) missing.push(`${name} (from ${relative(SRC, file)})`);
      }
    }
  };
  walk(join(SRC, 'shell/Root.js'));
  expect(seen).toContain(join(SRC, 'platform/phone.native.js')); // the walk went the phone's way
  expect(missing).toEqual([]);
});

// The day's job loads app.js with no screen, so without the frame: what the engine lacks is installed by app.js itself.
test("app.js installs the browser's stand-ins before anything else loads", () => {
  expect(imports(join(SRC, 'app.js'))[0]).toBe('./platform/globals');
});
