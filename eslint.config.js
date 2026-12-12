import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/**', 'Modelos 3D/*/**', 'dist/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module'
    },
    rules: {
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'warn'
    }
  },
  {
    files: ['server/**/*.js', 'desktop/**/*.js', 'test/**/*.js', 'tools/**/*.js', 'tools/**/*.mjs', 'eslint.config.js', 'playwright.config.js'],
    languageOptions: { globals: globals.node }
  },
  {
    // Páginas locales de las apps de escritorio (panel del servidor, conexión del cliente): navegador, script clásico
    files: ['server/admin/*.js', 'desktop/client/connect.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser }
  },
  {
    // Preload de Electron (CommonJS, con require)
    files: ['desktop/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node }
  },
  {
    files: ['client/**/*.js', 'Modelos 3D/**/*.js'],
    languageOptions: { globals: { ...globals.browser, io: 'readonly' } }
  },
  {
    // E2E: el código dentro de page.evaluate() corre en el navegador
    files: ['test/e2e/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } }
  },
  {
    files: ['shared/**/*.js'],
    languageOptions: { globals: globals['shared-node-browser'] }
  }
];
