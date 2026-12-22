// Which builds carry the wallet's token swap: every build but the iPhone app's (Apple reads a swap as
// an exchange service). One decision, in vite.config.ts's swapOff(); scripts/build.mjs checks the output.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const SWAP_MODULES = [
  'src/store/evmSwap.ts',
  'src/services/chain/evm/uniswapV3.ts',
  'src/screens/live/LiveSwap.tsx',
  'src/screens/live/SwapStatusBar.tsx',
];

type Resolve = (
  this: { resolve: (source: string) => Promise<{ id: string }> },
  source: string,
  importer: string,
  options: object,
) => Promise<{ id: string } | string | null>;

/** What a build for `target` puts in place of each of the swap's modules. */
async function resolvedFor(target: string): Promise<string[]> {
  vi.resetModules();
  vi.stubEnv('TARGET', target);
  const config = (await import('../../vite.config')).default as { plugins: Array<{ name?: string; resolveId?: Resolve }> };
  const plugin = config.plugins.find((p) => p?.name === 'satori-swap-off');
  expect(plugin, 'the swap switch is in the build').toBeDefined();
  return Promise.all(
    SWAP_MODULES.map(async (file) => {
      const id = root + file;
      const out = await plugin!.resolveId!.call({ resolve: async () => ({ id }) }, './x', `${root}src/x.ts`, {});
      const resolved = out === null ? id : typeof out === 'string' ? out : out.id;
      return resolved.slice(root.length);
    }),
  );
}

afterEach(() => vi.unstubAllEnvs());

describe('swap, by build target', () => {
  it('is left out of the iPhone app: each of its modules gets the stand-in', async () => {
    expect(await resolvedFor('ios')).toEqual(SWAP_MODULES.map((f) => f.replace(/\.(tsx?)$/, '.off.$1')));
  });

  it.each(['android', 'chrome', 'edge', 'firefox'])('is in the %s build whole', async (target) => {
    expect(await resolvedFor(target)).toEqual(SWAP_MODULES);
  });
});
