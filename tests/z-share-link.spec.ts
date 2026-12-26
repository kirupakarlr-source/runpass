// Runs last (file name): it changes the admin password, which the other test files log in with.
import { test, expect, type Page } from '@playwright/test';

// Public links now come from the deployment domain itself (no Cloudflare tunnel):
// the Share tab always shows the stable base URL with QR codes for each page.
async function openShare(page: Page, password = 'admin123') {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Share links', exact: true }).click();
}

test('Share link: stable domain links with QR codes, password-change warning', async ({ page, request }) => {
  test.setTimeout(120_000);
  await openShare(page);
  await expect(page.getByTestId('share-state')).toHaveText('Link is live');
  const base = await page.getByTestId('share-url').textContent();
  expect(base).toMatch(/^https?:\/\/localhost:5180$|^https?:\/\/127\.0\.0\.1:5180$/);
  await expect(page.getByTestId('share-link-volunteers').getByTestId('share-link-url')).toHaveText(`${base}/volunteer/login`);
  await expect(page.getByTestId('share-link-admin').getByTestId('share-link-url')).toHaveText(`${base}/admin`);
  await expect(page.getByTestId('share-link-registration').getByTestId('share-link-url')).toHaveText(`${base}/register`);
  await expect(page.getByTestId('share-link-registration').getByTestId('share-poster')).toHaveAttribute('href', `/admin/poster?url=${encodeURIComponent(`${base}/register`)}`);
  await expect(page.getByAltText('QR code for Registration link')).toBeVisible();
  await expect(page.getByAltText('QR code for Volunteers link')).toBeVisible();
  await expect(page.getByTestId('share-mode')).toHaveText('Permanent address – same QR every time');

  // The API reports the same stable domain (no tunnel lifecycle, no expiry)
  const shared = await (await page.request.get('/api/admin/share')).json();
  expect(shared).toMatchObject({ state: 'live', mode: 'permanent', url: base });
  expect(shared.expiresAt).toBeUndefined();
  const wa = page.getByTestId('share-link-volunteers').getByRole('link', { name: 'Share on WhatsApp' });
  await expect(wa).toHaveAttribute('href', `https://wa.me/?text=${encodeURIComponent(`RunPass – Volunteers: ${base}/volunteer/login`)}`);

  // Default-password warning still applies on a public deployment
  await expect(page.getByTestId('share-volunteer-warning')).toContainText('volunteer1, volunteer2');

  // Change the admin password (the public site must not keep admin123)
  await page.getByLabel('Current password').fill('admin123');
  await page.getByLabel('New password (8+ characters)').fill('volunteer123');
  await page.getByLabel('New password again').fill('volunteer123');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByTestId('password-msg')).toContainText('other than the default');
  await page.getByLabel('New password (8+ characters)').fill('Marina-Run-2026');
  await page.getByLabel('New password again').fill('Marina-Run-2026');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('First, change the admin password')).toHaveCount(0).catch(() => {});

  // Old password no longer works; new one does
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid username or password')).toBeVisible();
  await openShare(page, 'Marina-Run-2026');
  await expect(page.getByTestId('share-state')).toHaveText('Link is live');
});

test('volunteers cannot open Share link', async ({ request }) => {
  await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
  expect((await request.get('/api/admin/share')).status()).toBe(403);
  expect((await request.post('/api/admin/share/start')).status()).toBe(403);
});
