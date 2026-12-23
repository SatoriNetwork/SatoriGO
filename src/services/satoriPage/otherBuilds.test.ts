// The Satori page's code is the Android app's alone, and vite.config.ts's satoriPageGuard refuses it
// in any other build. The guard runs only when such a build is made, so the same rule is put to the
// source here, on every run of the tests: what each file imports, as the other build resolves it.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformWithEsbuild, type Plugin, type UserConfig } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

const src = fileURLToPath(new URL('../../', import.meta.url));
const relative = (file: string) => path.relative(src, file).split(path.sep).join('/');

/** vite.config.ts as it stands for this build. */
async function configFor(target: string) {
  vi.stubEnv('TARGET', target);
  vi.resetModules();
  const config = (await import('../../../vite.config')).default as UserConfig;
  const alias = config.resolve!.alias as { find: RegExp; replacement: string }[];
  const guard = (config.plugins as Plugin[]).find((p) => p.name === 'satori-page-guard')!;
  return {
    alias: (spec: string) => alias.find((a) => a.find.test(spec))?.replacement,
    /** The guard, given these modules as one chunk. It throws at what it refuses. */
    check: (chunk: string, modules: string[]) =>
      (guard.generateBundle as (options: unknown, bundle: unknown) => void)(
        {},
        { [chunk]: { type: 'chunk', fileName: chunk, modules: Object.fromEntries(modules.map((id) => [id, {}])) } },
      ),
  };
}

/** The sources a build may take: all but the tests, and the Satori page's own files. */
const sources = (readdirSync(src, { recursive: true }) as string[])
  .map((name) => path.join(src, name))
  .filter((file) => /\.tsx?$/.test(file) && statSync(file).isFile())
  .filter((file) => !/\.test\.tsx?$|^test\/|^services\/satoriPage\/|^screens\/satoriPage\/SatoriPageHost\.tsx$/.test(relative(file)));

/** What a file imports once its types are gone, as a build reads it. */
async function imports(file: string): Promise<string[]> {
  const { code } = await transformWithEsbuild(readFileSync(file, 'utf8'), file, { sourcemap: false });
  return [...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)"([^"\n]+)"/g)].map((m) => m[1]!);
}

/** The file a relative import names. */
function fileOf(from: string, spec: string): string | undefined {
  if (!spec.startsWith('.')) return undefined;
  const at = path.resolve(path.dirname(from), spec);
  return ['', '.ts', '.tsx', '/index.ts'].map((end) => at + end).find((f) => statSync(f, { throwIfNoEntry: false })?.isFile());
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the Satori page’s code', () => {
  it.each(['chrome', 'edge', 'firefox', 'ios'])('is imported by nothing the %s build takes', async (target) => {
    const { alias, check } = await configFor(target);
    for (const file of sources) {
      const named = (await imports(file)).map((spec) => alias(spec) ?? fileOf(file, spec) ?? spec);
      // The one door: the host, loaded only where the shell has such a page (SatoriPage.tsx).
      const host = relative(file) === 'screens/satoriPage/SatoriPage.tsx';
      check(`src/${relative(file)}`, host ? named.filter((id) => !id.endsWith('SatoriPageHost.tsx')) : named);
    }
  });

  it('gives the Android app the real derivation of its two keys', async () => {
    const { alias } = await configFor('android');
    expect(relative(alias('#derived-keys')!)).toBe('services/satoriPage/derivedKeys.ts');
  });
});
