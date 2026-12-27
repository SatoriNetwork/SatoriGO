import { configDefaults, defineConfig } from 'vitest/config';

// The copied logic and its tests, run in Node as the site runs them. What draws the screen, or needs React Native's
// files (*.native.test.js), is jest's (jest.config.js).
export default defineConfig({
  test: {
    include: ['src/**/*.test.js'],
    exclude: [...configDefaults.exclude, 'src/{screens,parts,shell}/**', 'src/**/*.native.test.js'],
    maxWorkers: 2,
  },
});
