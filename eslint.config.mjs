import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/generated/**',
      '**/coverage/**',
      '**/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      // Money is never a JS number: use @trova/money (docs/ACCOUNTING_RULES.md).
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'big.js', message: 'Use @trova/money.' }] },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message:
            'XSS risk (docs/SECURITY.md). Only the static theme script in app/layout.tsx may use it.',
        },
        {
          selector:
            "MemberExpression[object.name='prisma'][property.name=/^\\$(queryRawUnsafe|executeRawUnsafe)$/]",
          message: 'Unsafe raw SQL is banned. Use tagged $queryRaw / Prisma.sql.',
        },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['apps/web/app/layout.tsx'],
    rules: { 'no-restricted-syntax': 'off' },
  },
);
