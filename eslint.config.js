import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Time comes from the clock that is handed over, so that a test can move it (L01, rule 22). */
const NO_CLOCK = [
  { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: 'Use the Clock.' },
  { selector: "CallExpression[callee.name='Date']", message: 'Use the Clock.' },
];
const TIMERS = ['timers', 'timers/promises', 'node:timers', 'node:timers/promises'];
/** Only the gateway hands the owner's words to the one module that holds a value on its way into the vault (L80). */
const INTAKE = { regex: '(^|/)intake\\.ts$', message: 'Only the gateway uses the intake of the vault.' };
/** What the owner has typed and not sent reaches no model (R-096). */
const NO_OWNER_STATE = [
  'MemberExpression[property.name=/^(ownerState|onState)$/]',
  'Literal[value=/owner_state/]',
  'TemplateElement[value.raw=/owner_state/]',
].map((selector) => ({ selector, message: 'No model reads owner state.' }));

export default tseslint.config(
  { ignores: ['**/node_modules/', 'dist/', 'docs/', 'spikes/', 'tools/.cache/', 'apps/', 'proto/gen/'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      'no-undef': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            { from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite'] },
          ],
        },
      ],
    },
  },
  {
    files: ['daemon/src/**/*.ts'],
    ignores: ['daemon/src/clock.ts'],
    rules: {
      // `FAULT:` marks what a release build leaves out (daemon/src/engine/fault.ts).
      'no-unused-labels': 'off',
      'no-restricted-globals': [
        'error',
        ...['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate'],
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: 'Use the Clock.' },
        { object: 'performance', property: 'now', message: 'Use the Clock.' },
        { object: 'AbortSignal', property: 'timeout', message: 'Use the Clock.' },
      ],
      'no-restricted-syntax': ['error', ...NO_CLOCK],
      'no-restricted-imports': ['error', { paths: [...TIMERS, 'sqlite', 'node:sqlite'], patterns: [INTAKE] }],
    },
  },
  {
    files: ['daemon/src/gateway/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: [...TIMERS, 'sqlite', 'node:sqlite'] }] },
  },
  // The one file that knows the SQLite binding.
  {
    files: ['daemon/src/store/driver-node-sqlite.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: TIMERS, patterns: [INTAKE] }] },
  },
  {
    files: ['daemon/src/{prompt,memory,runtime}/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', ...NO_CLOCK, ...NO_OWNER_STATE] },
  },
);
