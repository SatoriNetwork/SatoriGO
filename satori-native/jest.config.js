// The screens, their parts, the shell and every *.native.test.js, under React Native's preset (it takes the phone's
// *.native.js files). All other tests are vitest's (vitest.config.mjs).
module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['<rootDir>/src/{screens,parts,shell}/**/*.test.{js,jsx}', '<rootDir>/src/**/*.native.test.js'],
  maxWorkers: 2,
};
