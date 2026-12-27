import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  // platforms/ios and platforms/android are the Xcode and Gradle projects of the
  // native apps; their App/App/public and assets/public are generated copies of
  // dist/<target>, not source. marketing is the store-page site. satori-native is its own project, with its own config.
  { ignores: ['dist', 'release', 'node_modules', 'docs', 'coverage', 'marketing', 'platforms/ios', 'platforms/android', 'satori-native'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser, chrome: 'readonly' },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['scripts/**/*.mjs', 'public/*.js'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, chrome: 'readonly' },
    },
  },
);
