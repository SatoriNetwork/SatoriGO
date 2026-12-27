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
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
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
