import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  retries: 0,
  use: {
    headless: true,
    viewport: { width: 1360, height: 900 },
  },
  reporter: [['list']],
});
