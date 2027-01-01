import { defineConfig } from '@playwright/test';
const port = Number(process.env.TX_TEST_PORT) || 1461;
export default defineConfig({
  testDir: './scripts',
  testMatch: 'screenshots.spec.ts',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
    screenshot: 'off',
    launchOptions: { args: ['--disable-3d-apis'] },
  },
  webServer: {
    command: `npx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !!process.env.TX_TEST_REUSE,
  },
});
