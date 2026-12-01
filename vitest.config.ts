import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    globals: true,
    // Default `pnpm test` skips the smoke suite (it spawns `pnpm build`
    // and takes ~30s). Run it explicitly with `pnpm test:smoke`.
    //
    // `.claude/` is gitignored and can hold agent worktrees: whole second
    // checkouts whose tests would otherwise run here too, doubling the count
    // and resolving `@/` against this checkout's src instead of their own.
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '.claude/**',
      'tests/smoke/**',
      'tests/a11y/**',
    ],
  },
});
