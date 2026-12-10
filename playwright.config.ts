import { defineConfig, devices } from '@playwright/test';

const webServerEnv: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (typeof value === 'string') {
    webServerEnv[key] = value;
  }
}
webServerEnv.REQUIRE_AUTH = 'false';
webServerEnv.NEXT_PUBLIC_PROJECT_SERVER_PERSISTENCE = 'false';
webServerEnv.NEXTAUTH_URL = 'http://localhost:3000';
webServerEnv.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET || 'playwright-e2e-dev-secret';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'html',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: {
    command: 'npm run dev',
    port: 3000,
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
    env: webServerEnv,
  },
});