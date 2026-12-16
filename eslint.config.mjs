import parser from '@typescript-eslint/parser';
import stylistic from '@stylistic/eslint-plugin';
import hooks from 'eslint-plugin-react-hooks';
import ingestorBoundary from './scripts/lint/ingestor-boundary.mjs';
import stableHookDefault from './scripts/lint/stable-hook-default.mjs';
import {
  nativeCssGeometry,
  nativeViewLogic,
  permissionPredicateHome,
} from './scripts/lint/native-boundary.mjs';

export default [
  {
    ignores: ['**/*.test.*', '**/__tests__/**', '**/node_modules/**', '**/.cache/**'],
  },
  {
    files: ['packages/*/src/**/*.{ts,tsx}', 'apps/*/src/**/*.{ts,tsx}'],
    languageOptions: { parser },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: {
      '@stylistic': stylistic,
    },
    rules: {
      '@stylistic/lines-between-class-members': [
        'error',
        {
          enforce: [
            { blankLine: 'always', prev: '*', next: 'method' },
            { blankLine: 'always', prev: 'method', next: '*' },
          ],
        },
        { exceptAfterOverload: true },
      ],
    },
  },
  {
    files: [
      'packages/app-ui/src/**/*.{ts,tsx}',
      'apps/desktop/src/renderer/**/*.{ts,tsx}',
      'apps/ios/src/**/*.{ts,tsx}',
      'apps/console/src/**/*.{ts,tsx}',
    ],
    languageOptions: { parser },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: {
      'react-hooks': hooks,
      silverhand: {
        rules: {
          'ingestor-boundary': ingestorBoundary,
          'stable-hook-default': stableHookDefault,
          'native-css-geometry': nativeCssGeometry,
          'native-view-logic': nativeViewLogic,
          'permission-predicate-home': permissionPredicateHome,
        },
      },
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'silverhand/ingestor-boundary': 'error',
      'silverhand/stable-hook-default': 'error',
      'silverhand/native-css-geometry': 'error',
      'silverhand/native-view-logic': 'error',
      'silverhand/permission-predicate-home': 'error',
    },
  },
];
