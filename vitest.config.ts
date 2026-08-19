import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Default environment for most tests.
    environment: 'node',
    globals: true,
    include: ['tests/unit/**/*.test.ts'],
    // E2E specs are driven by Playwright's own runner, not Vitest.
    exclude: ['tests/e2e/**', 'node_modules/**', 'dist/**'],
    setupFiles: ['tests/unit/setup.ts'],
  },
  resolve: {
    alias: {
      '~': '/src',
    },
  },
});
