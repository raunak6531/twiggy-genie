import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 15_000,
    // Prevent multiple Supabase integration suites from saturating the remote pool concurrently.
    fileParallelism: false,
  },
});
