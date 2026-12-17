import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'dist-tv', 'node_modules', 'test-results', 'playwright-report'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    // Binary parsers index bytes inside loops whose bounds are already checked.
    // With noUncheckedIndexedAccess each read is `number | undefined`, so `!`
    // is the honest way to say "in bounds" here. Elsewhere it stays forbidden.
    files: ['src/transmux/**/*.ts', 'test/**/*.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
);
