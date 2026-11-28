import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      // process entry point and type-only module
      exclude: ['src/index.ts', 'src/engine/types.ts'],
      reporter: ['text', 'html'],
    },
  },
});
