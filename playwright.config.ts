import { defineConfig } from '@playwright/test';
// Another port lets several copies of the project test at the same time. TX_TEST_REUSE lets parts of one run share a server.
const port = Number(process.env.TX_TEST_PORT) || 1420;
export default defineConfig({
  testDir: './tests', fullyParallel: false, workers: 2,
  // WebGL is off so tests can read terminal text from the DOM renderer; webgl.spec.ts turns it on.
  use: { baseURL: `http://127.0.0.1:${port}`, viewport: { width: 1380, height: 880 }, screenshot: 'only-on-failure', launchOptions: { args: ['--disable-3d-apis'] } },
  webServer: { command: `npx vite preview --host 127.0.0.1 --port ${port} --strictPort`, url: `http://127.0.0.1:${port}`, reuseExistingServer: !!process.env.TX_TEST_REUSE },
});
