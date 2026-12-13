// Runs last (file name): it changes the admin password, which the other test files log in with.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';

// A link from an earlier run would still be up (links outlive restarts on purpose) – end it first
try {
  const old = JSON.parse(fs.readFileSync('data/e2e-share.json', 'utf8'));
  for (const pid of [old.pid, old.awakePid]) if (pid) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
} catch { /* none */ }
for (const f of ['data/e2e-share.json', 'data/e2e-share-count', 'data/e2e-share-config.json']) fs.rmSync(f, { force: true });

async function openShare(page: Page, password = 'admin123') {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'share link', exact: true }).click();
}

test('Share link: blocked until admin password changes, then live links with QR, then stop', async ({ page, request }) => {
  test.setTimeout(120_000);
  await openShare(page);
  await expect(page.getByTestId('share-state')).toHaveText('No link yet');
  await expect(page.getByRole('button', { name: /^Create link/ })).toBeDisabled();
  await expect(page.getByText('First, change the admin password')).toBeVisible();
  await expect(page.getByTestId('share-volunteer-warning')).toContainText('volunteer1, volunteer2');
  // The server refuses too, not just the button
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } });
  expect(login.status()).toBe(200);
  expect((await request.post('/api/admin/share/start')).status()).toBe(409);

  // Defaults and short passwords are rejected
  await page.getByLabel('Current password').fill('admin123');
  await page.getByLabel('New password (8+ characters)').fill('volunteer123');
  await page.getByLabel('New password again').fill('volunteer123');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByTestId('password-msg')).toContainText('other than the default');
  await page.getByLabel('New password (8+ characters)').fill('Marina-Run-2026');
  await page.getByLabel('New password again').fill('Marina-Run-2026');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('First, change the admin password')).toHaveCount(0);

  await page.getByRole('button', { name: /^Create link/ }).click();
  await expect(page.getByTestId('share-state')).toHaveText('Link is live', { timeout: 15_000 });
  const base = 'https://brave-test-runners.trycloudflare.com';
  await expect(page.getByTestId('share-url')).toHaveText(base);
  await expect(page.getByTestId('share-link-volunteers').getByTestId('share-link-url')).toHaveText(`${base}/volunteer/login`);
  await expect(page.getByTestId('share-link-admin').getByTestId('share-link-url')).toHaveText(`${base}/admin`);
  await expect(page.getByTestId('share-link-registration').getByTestId('share-link-url')).toHaveText(`${base}/register`);
  await expect(page.getByTestId('share-link-registration').getByTestId('share-poster')).toHaveAttribute('href', `/admin/poster?url=${encodeURIComponent(`${base}/register`)}`);
  await expect(page.getByAltText('QR code for Registration link')).toBeVisible();
  const vBox = (await page.getByTestId('share-link-volunteers').boundingBox())!;
  const rBox = (await page.getByTestId('share-link-registration').boundingBox())!;
  const aBox = (await page.getByTestId('share-link-admin').boundingBox())!;
  const vw = page.viewportSize()!.width;
  expect(vBox.x).toBeLessThan(vw / 3); // left column
  expect(rBox.x).toBeGreaterThan(vw / 3 - 40); // centre column
  expect(rBox.x).toBeLessThan((vw * 2) / 3 - 40);
  expect(aBox.x).toBeGreaterThan((vw * 2) / 3 - 40); // right column
  await expect(page.getByAltText('QR code for Volunteers link')).toBeVisible();
  const wa = page.getByTestId('share-link-volunteers').getByRole('link', { name: 'Share on WhatsApp' });
  await expect(wa).toHaveAttribute('href', `https://wa.me/?text=${encodeURIComponent(`RunPass – Volunteers: ${base}/volunteer/login`)}`);

  // No expiry: the link stays up until Stop is pressed
  const shared = await (await page.request.get('/api/admin/share')).json();
  expect(shared.expiresAt).toBeUndefined();
  expect(shared.mode).toBe('temporary');
  await expect(page.getByTestId('share-mode')).toHaveText('Temporary address');
  await expect(page.getByTestId('share-expires')).toContainText('Never (unlimited)');
  await expect(page.getByTestId('share-left')).toContainText('Unlimited');
  await expect(page.getByText('Unlimited sharing – no expiry', { exact: true })).toBeVisible();
  const now1 = await page.getByTestId('share-now').textContent();
  await expect(page.getByTestId('share-now')).not.toHaveText(now1!, { timeout: 3000 }); // the clock ticks

  // The tunnel dies (network lost / killed): the watchdog brings it back by itself – a quick tunnel gets a new address
  process.kill(JSON.parse(fs.readFileSync('data/e2e-share.json', 'utf8')).pid, 'SIGKILL');
  await expect(page.getByTestId('share-reconnects')).toContainText('Came back by itself 1×', { timeout: 15_000 });
  await expect(page.getByTestId('share-url')).toHaveText('https://brave-test-runners-2.trycloudflare.com');
  await expect(page.getByTestId('share-url-changed')).toContainText('new address');

  // Permanent address: bad token refused, a real-shaped one switches the live link over – fixed URL
  await page.getByTestId('share-permanent-toggle').click();
  await page.getByTestId('share-token').fill('not-a-token');
  await page.getByTestId('share-hostname').fill('run.marina-test.com');
  await page.getByTestId('share-permanent-save').click();
  await expect(page.getByTestId('share-error')).toContainText('Tunnel token');
  const token = Buffer.from(JSON.stringify({ a: 'a'.repeat(32), t: '6ff42ae2-765d-4adf-8112-31c55c1551ef', s: 'c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0' })).toString('base64');
  await page.getByTestId('share-token').fill(token);
  await page.getByTestId('share-permanent-save').click();
  await expect(page.getByTestId('share-permanent-on')).toContainText('run.marina-test.com', { timeout: 15_000 });
  await expect(page.getByTestId('share-url')).toHaveText('https://run.marina-test.com');
  await expect(page.getByTestId('share-mode')).toHaveText('Permanent address – same QR every time');
  await expect(page.getByTestId('share-link-volunteers').getByTestId('share-link-url')).toHaveText('https://run.marina-test.com/volunteer/login');
  expect(JSON.stringify(await (await page.request.get('/api/admin/share')).json())).not.toContain(token); // the token never goes back to the browser
  // …and it keeps the same address after it drops
  process.kill(JSON.parse(fs.readFileSync('data/e2e-share.json', 'utf8')).pid, 'SIGKILL');
  await expect(page.getByTestId('share-reconnects')).toContainText('Came back by itself 2×', { timeout: 15_000 });
  await expect(page.getByTestId('share-url')).toHaveText('https://run.marina-test.com');
  // back to temporary
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('share-permanent-remove').click();
  await expect(page.getByTestId('share-mode')).toHaveText('Temporary address', { timeout: 15_000 });

  // Still live after a page reload (state survives), then stop
  await page.reload();
  await page.getByRole('button', { name: 'share link', exact: true }).click();
  await expect(page.getByTestId('share-state')).toHaveText('Link is live');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Stop link' }).click();
  await expect(page.getByTestId('share-state')).toHaveText('No link yet');

  // Old password no longer works; new one does
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid username or password')).toBeVisible();
  await openShare(page, 'Marina-Run-2026');
  await expect(page.getByRole('button', { name: /^Create link/ })).toBeEnabled();
});

test('volunteers cannot create a link', async ({ request }) => {
  await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
  expect((await request.post('/api/admin/share/start')).status()).toBe(403);
  expect((await request.get('/api/admin/share')).status()).toBe(403);
});
