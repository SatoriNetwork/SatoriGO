// The screens, their parts, the shell and every *.native.test.js, under React Native's preset (it takes the phone's
// *.native.js files). All other tests are vitest's (vitest.config.mjs).
module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['<rootDir>/src/{screens,parts,shell}/**/*.test.{js,jsx}', '<rootDir>/src/**/*.native.test.js'],
  maxWorkers: 2,
  // A test's time, for a loaded machine, not jest's 5 s. A test that draws one of React Native's parts first in its file
  // waits while it is compiled, and every commit empties jest's cache (babel.config.js stamps the commit in). Measured: a
  // screen test of 0.1 s took 1.4 s on a new commit and 11.7 s with eight busy loops beside it too; the slowest test with
  // the whole app (RealApp) took 8 s alone and 61 s under such load.
  testTimeout: 120_000,
};
