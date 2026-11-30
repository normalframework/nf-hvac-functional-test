'use strict';

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    ignores: ['node_modules/**', 'coverage/**', 'local/**', 'static/vendor/**', 'vendor/open-fdd/**', 'tests/fixtures/open-fdd/**', 'generated/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      eqeqeq: ['error', 'always'],
    },
  },
  {
    files: ['static/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    // Shared by the hooks (CommonJS) and the page (browser global); the page gets a generated copy in static/.
    files: ['hooks/lib/core/evidence.js', 'hooks/lib/apps/functional-test/vav/strategies.js', 'hooks/lib/core/scope.js', 'hooks/lib/apps/airside-g36/reference/trim_respond.js', 'hooks/lib/apps/airside-g36/tr_scenario.js', 'hooks/lib/apps/chiller-plant/plant_model.js', 'hooks/lib/apps/chiller-plant/teaching_plant.js', 'hooks/lib/apps/chiller-plant/dashboards.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['static/echarts-global.js'],
    languageOptions: { sourceType: 'module' },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: { ...globals.node } },
  },
];
