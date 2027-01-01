import {defineConfig} from '@playwright/test';

const port = Number(process.env.TX_TEST_PORT) || 1434;
export default defineConfig({
  testDir: '.',
  testMatch: 'phone.spec.ts',
  fullyParallel: true,
  workers: 2,
  use: {baseURL: `http://127.0.0.1:${port}`, screenshot: 'only-on-failure'},
});
