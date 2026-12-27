const js = require('@eslint/js');
const reactHooks = require('eslint-plugin-react-hooks');
const globals = require('globals');

module.exports = [
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx,mjs}'],
    languageOptions: {
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals['shared-node-browser'], __DEV__: 'readonly' },
    },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
  {
    files: ['src/{screens,parts,shell}/**/*.{js,jsx}'],
    languageOptions: { globals: { requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly' } }, // React Native's
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
  },
  {
    // Each is a window of its own: it would stand over the wallet's lock screen, and a touch on it would not count for the idle lock.
    files: ['src/{screens,parts,shell}/**/*.{js,jsx}'],
    rules: { 'no-restricted-imports': ['error', { paths: [{ name: 'react-native', importNames: ['Modal', 'Alert'], message: "A window of its own, over the wallet's lock screen: draw it in the page." }] }] },
  },
  {
    // Copied from the site as they are (README). The site has no linter: a file is not rewritten to please one.
    files: ['src/{central,chain,db,engine,keys,neuron,nostr}/**/*.js', 'src/*.js'],
    rules: { 'no-unused-vars': 'off', 'no-control-regex': 'off', 'no-useless-assignment': 'off', 'preserve-caught-error': 'off', 'no-loss-of-precision': 'off' },
  },
  {
    files: ['*.config.js'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
  },
  {
    files: ['src/**/*.test.{js,jsx}', 'test/**/*.{js,mjs}', 'scripts/**/*.{js,mjs}'],
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
  },
];
