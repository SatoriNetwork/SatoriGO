// The screens, their parts and the shell, under React Native's preset. All other tests are vitest's (vitest.config.mjs).
module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['<rootDir>/src/{screens,parts,shell}/**/*.test.{js,jsx}'],
  maxWorkers: 2,
};
