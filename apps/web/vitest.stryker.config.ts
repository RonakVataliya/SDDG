// Test run used by Stryker (npm run mutation): the normal Vitest setup, limited to the test files that exercise
// the mutated modules, so each mutant run stays short.
import { defineConfig, mergeConfig } from 'vitest/config'
import base from './vite.config'

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: [
        'src/features/auth/password.test.ts',
        'src/features/auth/auth-pages.coverage.test.tsx',
        'src/features/search/search.test.ts',
        'src/features/search/search.coverage.test.tsx',
        'src/features/search/search-page.test.tsx',
        'src/features/tests/coverage.test.ts',
        'src/features/tests/tests-parts.coverage.test.tsx',
        'src/features/tests/tests-tabs.coverage.test.tsx',
        'src/features/tests/tests-page.test.tsx',
        'src/features/viewer/layout-geometry.test.ts',
        'src/features/viewer/layout-geometry.coverage.test.ts',
        'src/features/viewer/layout.test.tsx',
        'src/features/viewer/layout-canvas.coverage.test.tsx',
        'src/features/viewer/style.test.ts',
        'src/features/viewer/style-panel.test.tsx',
        'src/features/viewer/style-panel.coverage.test.tsx',
        'src/lib/contrast.test.ts',
      ],
    },
  }),
)
