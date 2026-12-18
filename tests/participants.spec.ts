import { formFields } from './form.ts';
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';

// Admin → Registrations: block / unblock and remove participants, one by one or many at once.
const uid = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
async function add(request: APIRequestContext, tag: string) {
  const id = uid();
  const p = { name: `${tag} ${id}`, phone: `7${id.slice(-9)}`, tshirtSize: 'M', ...formFields(`7${id.slice(-9)}`) };
  const r = await request.post('/api/register', { data: p });
  expect(r.status()).toBe(201);
  const j = await r.json();
  return { ...p, barcode: j.barcode as string, username: j.username as string, password: j.password as string };
}
async function adminPage(page: Page) {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('participant-row').first()).toBeVisible();
}
const row = (page: Page, barcode: string) => page.locator(`[data-testid="participant-row"][data-barcode="${barcode}"]`);
async function volunteer(request: APIRequestContext) {
  await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
}

test('block one participant from the row menu: scans show Blocked, their login stops working; unblock restores', async ({ page, browser }) => {
  const p = await add(page.request, 'Blocky');
  await adminPage(page);
  await page.getByLabel('Search registrations').fill(p.name);
  await row(page, p.barcode).getByTestId('row-menu').click();
  await page.getByTestId('row-block').click();
  await expect(row(page, p.barcode).getByTestId('blocked-pill')).toBeVisible();
  await expect(row(page, p.barcode)).toHaveAttribute('data-blocked', 'true');
  expect((await page.request.get(`/api/pass/${p.barcode}`)).status()).toBe(404);
  const runner = (await browser.newContext({ baseURL: 'http://localhost:5180' })).request;
  expect((await runner.post('/api/runner/login', { data: { username: p.username, password: p.password } })).status()).toBe(401);

  const vctx = await browser.newContext({ baseURL: 'http://localhost:5180' });
  const vreq = vctx.request;
  await volunteer(vreq);
  expect(await (await vreq.post('/api/scan/tshirt', { data: { barcode: p.barcode } })).json()).toEqual({ color: 'red', reason: 'blocked', name: p.name });
  expect(await (await vreq.post('/api/scan/certificate', { data: { barcode: p.barcode } })).json()).toEqual({ color: 'red', reason: 'blocked', name: p.name });
  // the volunteer screen says so
  const vp = await vctx.newPage();
  await vp.goto('/volunteer/tshirt');
  await vp.getByLabel('Manual code').fill(p.barcode);
  await vp.getByRole('button', { name: 'Submit' }).click();
  await expect(vp.getByTestId('scan-result')).toContainText('Blocked');
  await expect(vp.getByTestId('scan-result')).toHaveAttribute('data-color', 'red');

  await row(page, p.barcode).getByTestId('row-menu').click();
  await page.getByTestId('row-unblock').click();
  await expect(row(page, p.barcode)).toHaveAttribute('data-blocked', 'false');
  expect((await (await vreq.post('/api/scan/tshirt', { data: { barcode: p.barcode } })).json()).color).toBe('green');
  expect((await runner.post('/api/runner/login', { data: { username: p.username, password: p.password } })).status()).toBe(200);
  await vctx.close();
});

test('select several → block / unblock / remove them at once; remove one from its menu', async ({ page }) => {
  const tag = `Bulk${uid().slice(-6)}`;
  const people = [await add(page.request, tag), await add(page.request, tag), await add(page.request, tag)];
  await adminPage(page);
  await page.getByLabel('Search registrations').fill(tag);
  await expect(page.getByTestId('participant-row')).toHaveCount(3);

  await page.getByTestId('select-all').click();
  await expect(page.getByTestId('selection-count')).toHaveText('3 selected');
  await page.getByTestId('bulk-block').click();
  for (const p of people) await expect(row(page, p.barcode)).toHaveAttribute('data-blocked', 'true');
  await expect(page.getByTestId('selection-bar')).toHaveCount(0); // done → selection cleared

  await page.getByTestId('select-all').click();
  await page.getByTestId('bulk-unblock').click();
  for (const p of people) await expect(row(page, p.barcode)).toHaveAttribute('data-blocked', 'false');

  // one by one from the ⋯ menu – Cancel keeps them
  page.once('dialog', (d) => d.dismiss());
  await row(page, people[0].barcode).getByTestId('row-menu').click();
  await page.getByTestId('row-remove').click();
  await expect(row(page, people[0].barcode)).toHaveCount(1);
  page.once('dialog', (d) => { expect(d.message()).toContain(people[0].name); d.accept(); });
  await row(page, people[0].barcode).getByTestId('row-menu').click();
  await page.getByTestId('row-remove').click();
  await expect(row(page, people[0].barcode)).toHaveCount(0);

  // the other two, ticked one by one
  await row(page, people[1].barcode).getByTestId('select-row').click();
  await row(page, people[2].barcode).getByTestId('select-row').click();
  await expect(page.getByTestId('selection-count')).toHaveText('2 selected');
  page.once('dialog', (d) => { expect(d.message()).toContain('Remove 2 participants'); d.accept(); });
  await page.getByTestId('bulk-remove').click();
  await expect(page.getByTestId('participant-row')).toHaveCount(0);
  await page.reload();
  await page.getByLabel('Search registrations').fill(tag);
  await expect(page.getByTestId('participant-row')).toHaveCount(0);

  const all = await (await page.request.get('/api/admin/participants')).json();
  expect(all.some((x: { name: string }) => x.name.startsWith(tag))).toBe(false);
  await volunteer(page.request);
  expect(await (await page.request.post('/api/scan/tshirt', { data: { barcode: people[1].barcode } })).json()).toEqual({ color: 'red', reason: 'invalid' });
});

test('volunteers cannot block or remove; bad requests are refused', async ({ request }) => {
  await volunteer(request);
  expect((await request.post('/api/admin/participants/block', { data: { ids: ['x'] } })).status()).toBe(403);
  expect((await request.post('/api/admin/participants/remove', { data: { ids: ['x'] } })).status()).toBe(403);
  await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } });
  expect((await request.post('/api/admin/participants/remove', { data: { ids: [] } })).status()).toBe(400);
  expect((await request.post('/api/admin/participants/block', { data: {} })).status()).toBe(400);
});

test('Duplicates tab: remove entries one by one or several at once (registrations stay)', async ({ page }) => {
  const orig = await add(page.request, 'Dupe');
  const tries: string[] = [];
  for (let i = 0; i < 3; i++) {
    const name = `Dupe Again ${uid()}`;
    tries.push(name);
    expect((await page.request.post('/api/register', { data: { ...orig, name } })).status()).toBe(409);
  }
  await adminPage(page);
  await page.getByRole('button', { name: /^duplicates/ }).click();
  const dupRow = (name: string) => page.getByTestId('duplicate-row').filter({ hasText: name });
  for (const n of tries) await expect(dupRow(n)).toHaveCount(1);

  // one from its ⋯ menu
  page.once('dialog', (d) => { expect(d.message()).toContain(tries[0]); expect(d.message()).toContain('registrations stay'); d.accept(); });
  await dupRow(tries[0]).getByTestId('row-menu').click();
  await expect(page.getByTestId('row-block')).toHaveCount(0); // no block for duplicate entries
  await page.getByTestId('row-remove').click();
  await expect(dupRow(tries[0])).toHaveCount(0);

  // two ticked → Remove 2
  await dupRow(tries[1]).getByTestId('dup-select-row').click();
  await dupRow(tries[2]).getByTestId('dup-select-row').click();
  await expect(page.getByTestId('selection-count')).toHaveText('2 selected');
  page.once('dialog', (d) => { expect(d.message()).toContain('Remove 2 duplicate entries'); d.accept(); });
  await page.getByTestId('bulk-remove').click();
  await expect(dupRow(tries[1])).toHaveCount(0);
  await expect(dupRow(tries[2])).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: /^duplicates/ }).click();
  for (const n of tries) await expect(dupRow(n)).toHaveCount(0);

  // the original registration is untouched
  const all = await (await page.request.get('/api/admin/participants')).json();
  expect(all.some((x: { barcode: string }) => x.barcode === orig.barcode)).toBe(true);
  const dups = await (await page.request.get('/api/admin/duplicates')).json();
  expect(dups.every((d: { id?: string }) => typeof d.id === 'string')).toBe(true); // older entries got ids too
});

test('volunteers cannot remove duplicate entries', async ({ request }) => {
  await volunteer(request);
  expect((await request.post('/api/admin/duplicates/remove', { data: { ids: ['x'] } })).status()).toBe(403);
});
