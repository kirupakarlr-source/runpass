import { defineConfig, devices } from '@playwright/test';

// Tests run against their own data file and ports, so your dev data is untouched.
const env = {
  DB_FILE: 'data/e2e.json', API_PORT: '4100', WEB_PORT: '5180', VITE_BACKEND: 'mock',
  CLOUDFLARED_BIN: 'tests/fixtures/fake-cloudflared.sh', // no real internet link in tests
  SHARE_SKIP_BUILD: '1',
  RATE_LIMIT_FORM: '1000', // the camera speed test signs up many runners within a minute
  RATE_LIMIT_LOGIN: '1000', // runner login / forgot password tests try many times
  SHEET_BACKUP_ALLOW_ANY_URL: '1', // fake Google Sheet web app on localhost (tests/runner.spec.ts)
  SHEET_BACKUP_RETRY_MS: '1000',
  PUSH_ALLOW_ANY_ENDPOINT: '1', // fake push service on localhost (tests/runner.spec.ts)
  SHARE_STATE_FILE: 'data/e2e-share.json',
  SHARE_WATCH_MS: '1000', // the share-link watchdog checks every second in tests
  PRINT_AGENT_KEY_FILE: 'data/e2e-agent.key', // print agent key for the test server only
  PRINT_TEMPLATE_DIR: 'data/e2e-templates', // uploaded label templates (test copy)
  PRINT_LEASE_MS: '3000', // a claimed job with no answer becomes "not confirmed" after 3 s
  PRINT_AGENT_STALE_MS: '3000',
  RUNPASS_AUTO_TRANSLATE: 'on', // message auto-translation uses the fake endpoint below in tests (no real network)
  RUNPASS_MT_BASE_URL: 'http://127.0.0.1:4199/get',
};

export default defineConfig({
  testDir: 'tests',
  timeout: 30_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:5180', ...devices['Desktop Chrome'] },
  webServer: [
    { command: 'npm run seed && npm run start:api', url: 'http://localhost:4100/api/auth/me', env, reuseExistingServer: false },
    { command: 'npx vite --bypass-lock', url: 'http://localhost:5180', env, reuseExistingServer: false },
  ],
});
