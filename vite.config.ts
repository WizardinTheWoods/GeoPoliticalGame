import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './', // relative asset paths, so the build works on static hosts such as GitHub Pages
  worker: { format: 'es' },
  // Long sim runs (minutes of game time) take a few seconds on slow CI runners.
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 30000 },
});
