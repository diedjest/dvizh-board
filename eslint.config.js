import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { packages } = require('./scripts/package-contract.cjs');

const noDomPackages = Object.entries(packages)
  .filter(([, p]) => p.env === 'pure' || p.env === 'dom-free' || p.env === 'worker')
  .map(([name]) => `packages/${name}/**/*.{ts,tsx}`);

const domGlobals = [
  'document',
  'window',
  'navigator',
  'localStorage',
  'sessionStorage',
  'location',
];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/target/**',
      '**/test-results/**',
      '**/playwright-report/**',
      'apps/desktop/public/pyodide/**',
      'apps/desktop/src-tauri/gen/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2023, globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      eqeqeq: ['error', 'always'],
    },
  },
  {
    // ARCHITECTURE.md section 5.1 rule 2 is enforced by tsconfig (no DOM lib); this is the second line of defence.
    files: noDomPackages,
    rules: {
      'no-restricted-globals': [
        'error',
        ...domGlobals.map((name) => ({
          name,
          message: 'DOM globals are not available in this package.',
        })),
      ],
    },
  },
  {
    // CommonJS config and tooling scripts (dependency-cruiser requires a .cjs config).
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['packages/ui/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: ['apps/*/src/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}', 'packages/render*/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },
);
