import { defineConfig, devices } from '@playwright/test';

// Cross-browser responsive run: tests/responsive.spec.ts in Chromium, Firefox and WebKit.
// Usage: npx playwright test -c playwright.responsive.config.ts
const env = {
  DB_FILE: 'data/e2e.json', API_PORT: '4100', WEB_PORT: '5180', VITE_BACKEND: 'mock',
  CLOUDFLARED_BIN: 'tests/fixtures/fake-cloudflared.sh',
  SHARE_SKIP_BUILD: '1',
  RATE_LIMIT_FORM: '1000',
  RATE_LIMIT_LOGIN: '1000',
  SHEET_BACKUP_ALLOW_ANY_URL: '1',
  SHEET_BACKUP_RETRY_MS: '1000',
  PUSH_ALLOW_ANY_ENDPOINT: '1',
  SHARE_STATE_FILE: 'data/e2e-share.json',
  SHARE_WATCH_MS: '1000',
  PRINT_AGENT_KEY_FILE: 'data/e2e-agent.key',
  PRINT_TEMPLATE_DIR: 'data/e2e-templates',
  PRINT_LEASE_MS: '3000',
  PRINT_AGENT_STALE_MS: '3000',
};

export default defineConfig({
  testDir: 'tests',
  testMatch: /responsive\.spec\.ts$/,
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:5180' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: [
    { command: 'npm run seed && npm run start:api', url: 'http://localhost:4100/api/auth/me', env, reuseExistingServer: false },
    { command: 'npx vite --bypass-lock', url: 'http://localhost:5180', env, reuseExistingServer: false },
  ],
});
