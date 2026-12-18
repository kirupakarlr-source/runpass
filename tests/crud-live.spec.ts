import { test, expect, type APIRequestContext, type Browser } from '@playwright/test';
import { mergeSchemas } from '../server/postgresDb.ts';
import type { Schema } from '../server/db.ts';

// CRUD consistency: deletions must stay deleted (hosted merge tombstones) and Admin account
// lists must refresh live (revision feed) instead of resurrecting rows or going stale.
const BASE = 'http://localhost:5180';
const device = async (browser: Browser) => (await browser.newContext({ baseURL: BASE })).request;
async function adminReq(browser: Browser) {
  const a = await device(browser);
  expect((await a.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBe(true);
  return a;
}

test('unit: a deleted vendor never resurrects through a concurrent merge', () => {
  const base: Schema = {
    users: [
      { id: 'a1', username: 'admin', passwordHash: 'x', role: 'admin' },
      { id: 'v1', username: 'oldvendor', passwordHash: 'x', role: 'vendor' },
    ],
    participants: [], duplicates: [], advertisements: [],
  };
  // Instance A deleted the vendor (tombstoned); instance B (stale) saved an unrelated participant.
  const ours = JSON.parse(JSON.stringify(base)) as Schema;
  ours.users = ours.users.filter((u) => u.id !== 'v1');
  ours.tombstones = { users: ['v1'] };
  const theirs = JSON.parse(JSON.stringify(base)) as Schema;
  theirs.participants.push({ id: 'p1', barcode: 'RUN-X' } as never);
  const merged = mergeSchemas(ours, theirs, base);
  expect(merged.users.map((u) => u.username)).toEqual(['admin']);
  expect(merged.participants.map((p) => p.id)).toEqual(['p1']); // concurrent write kept
  expect(merged.tombstones?.users).toContain('v1');
});

test('vendors CRUD: create/disable/remove reflect immediately and stay gone', async ({ page, browser }) => {
  const admin = await adminReq(browser);
  const uname = `tmpvendor${Date.now() % 100000}`;
  try {
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'vendors' }).click();
    await page.getByLabel('Username').fill(uname);
    await page.getByLabel('Password').fill('vendorpass1');
    await page.getByRole('button', { name: 'Create' }).click();
    const row = page.getByTestId('vendor-row').filter({ hasText: uname });
    await expect(row).toBeVisible({ timeout: 10_000 });

    // disable, then remove (must vanish at once and stay gone after reload)
    await row.getByRole('button', { name: 'Disable' }).click();
    await expect(row).toContainText('Disabled', { timeout: 10_000 });
    page.once('dialog', (d) => d.accept());
    await row.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByTestId('vendor-row').filter({ hasText: uname })).toHaveCount(0);
    await page.reload();
    await page.getByRole('button', { name: 'vendors' }).click();
    await expect(page.getByTestId('vendor-row').filter({ hasText: uname })).toHaveCount(0);
    const list = await (await admin.get('/api/admin/vendors')).json();
    expect(list.some((u: { username: string }) => u.username === uname)).toBe(false);
  } finally {
    const list = await (await admin.get('/api/admin/vendors')).json().catch(() => []);
    const v = (list as Array<{ id: string; username: string }>).find((x) => x.username === uname);
    if (v) {
      await admin.patch(`/api/admin/vendors/${v.id}`, { data: { disabled: true } });
      await admin.delete(`/api/admin/vendors/${v.id}`);
    }
  }
});

test('vendor created in a second session appears live in the first (no refresh)', async ({ page, browser }) => {
  const admin = await adminReq(browser);
  const uname = `livevendor${Date.now() % 100000}`;
  try {
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'vendors' }).click();
    await expect(page.getByTestId('vendor-row').filter({ hasText: uname })).toHaveCount(0);
    // created via API (another session) — the open tab must pick it up by itself
    expect((await admin.post('/api/admin/vendors', { data: { username: uname, password: 'vendorpass1' } })).status()).toBe(201);
    await expect(page.getByTestId('vendor-row').filter({ hasText: uname })).toBeVisible({ timeout: 10_000 });
  } finally {
    const list = await (await admin.get('/api/admin/vendors')).json().catch(() => []);
    const v = (list as Array<{ id: string; username: string }>).find((x) => x.username === uname);
    if (v) {
      await admin.patch(`/api/admin/vendors/${v.id}`, { data: { disabled: true } });
      await admin.delete(`/api/admin/vendors/${v.id}`);
    }
  }
});
