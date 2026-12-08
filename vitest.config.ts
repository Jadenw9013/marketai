import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    // Tests create isolated temp data dirs; they never touch ./data.
    pool: 'forks',
  },
});
