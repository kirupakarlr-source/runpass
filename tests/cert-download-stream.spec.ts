import { test, expect } from '@playwright/test';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { formFields } from './form.ts';

/** Regression tests for the Dec 2026 fix pass:
 *  - certificate rendered blank when the name field width exceeded the paper (hosted: widthMm 663 on A4)
 *  - certificate scan results carried no runner name (volunteer couldn't confirm who was scanned)
 *  - QR download filename carried no runner name
 *  - an expired/forbidden volunteer session during scanning silently vanished (no outcome shown)
 */

const nonWhite = (rgba: Buffer) => {
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const l = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    if (l < 200) n++;
  }
  return n;
};

test('certificate preview renders the name even with an oversized field width', async ({ request }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } });
  expect(login.ok()).toBeTruthy();
  const overview = await (await request.get('/api/admin/print')).json();
  const tpl = structuredClone(overview.template);
  tpl.exitElements = (tpl.exitElements ?? []).map((e: any) => (e.kind === 'name' ? { ...e, enabled: true, widthMm: 900, fontPt: 134 } : e));
  if (!(tpl.exitElements ?? []).some((e: any) => e.kind === 'name')) {
    tpl.exitElements = [{ id: 'exit-name', kind: 'name', enabled: true, xMm: 148.5, yMm: 90, align: 'center', bold: true, color: '#000000', widthMm: 900, heightMm: 0, fontPt: 134, showText: true, whiteBox: false, text: '' }];
  }
  const res = await request.get(`/api/admin/print/preview?template=exit&tpl=${encodeURIComponent(JSON.stringify(tpl))}`);
  expect(res.ok()).toBeTruthy();
  const img = PNG.sync.read(await res.body());
  expect(nonWhite(img.data), 'certificate name must be drawn (not a blank page)').toBeGreaterThan(1000);
});

test('certificate preview still draws the name when its field sits off-paper (clamped onto the sheet)', async ({ request }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } });
  expect(login.ok()).toBeTruthy();
  const overview = await (await request.get('/api/admin/print')).json();
  const tpl = structuredClone(overview.template);
  tpl.exitElements = (tpl.exitElements ?? []).map((e: any) => (e.kind === 'name' ? { ...e, enabled: true, xMm: 1000, yMm: 100, fontPt: 48 } : { ...e, enabled: false }));
  const res = await request.get(`/api/admin/print/preview?template=exit&tpl=${encodeURIComponent(JSON.stringify(tpl))}`);
  expect(res.ok()).toBeTruthy();
  const img = PNG.sync.read(await res.body());
  expect(nonWhite(img.data), 'off-paper name field is clamped onto the page, not invisible').toBeGreaterThan(1000);
});

test('certificate scan returns the runner name; QR download is named <Name>-<code>.png; certificate picture is not blank', async ({ request }) => {
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const name = `Dl Test ${id}`;
  const phone = `9${id.slice(-9)}`;
  const reg = await request.post('/api/register', { data: { name, phone, tshirtSize: 'M', ...formFields(phone) } });
  expect(reg.ok()).toBeTruthy();
  const { barcode, username, password } = await reg.json();
  expect(barcode).toBeTruthy();

  const vLogin = await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
  expect(vLogin.ok()).toBeTruthy();
  const inRes = await (await request.post('/api/scan/tshirt', { data: { barcode } })).json();
  expect(inRes.color).toBe('green');
  expect(inRes.name).toBe(name);
  const outRes = await (await request.post('/api/scan/certificate', { data: { barcode } })).json();
  expect(outRes.color).toBe('green');
  expect(outRes.name).toBe(name); // the volunteer sees WHOSE certificate this is

  const rLogin = await request.post('/api/runner/login', { data: { username, password } });
  expect(rLogin.ok()).toBeTruthy();

  const dl = await request.get('/api/runner/qr.png?download=1');
  expect(dl.ok()).toBeTruthy();
  const safe = name.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
  expect(dl.headers()['content-disposition']).toContain(`${safe}-${barcode}.png`);

  const cert = await request.get('/api/runner/certificate-view.jpg');
  expect(cert.ok()).toBeTruthy();
  const img = jpeg.decode(await cert.body(), { useTArray: true });
  expect(nonWhite(Buffer.from(img.data)), 'certificate picture must not be blank').toBeGreaterThan(1000);
});

test('scanner: an ended session shows a clear “Session ended” outcome instead of vanishing', async ({ page }) => {
  await page.goto('/volunteer/login');
  await page.getByLabel('Username').fill('volunteer1');
  await page.getByLabel('Password').fill('volunteer123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
  // Simulate the session dying mid-event: the page itself still believes we're signed in,
  // but the scan endpoint now answers 403 (expired/wrong-role session).
  await page.route('**/api/scan/batch', (route) => route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Forbidden' }) }));
  await page.getByLabel('Manual code').fill('RUN-TESTCODE1');
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByTestId('session-ended')).toBeVisible();
  await expect(page.getByTestId('scan-result')).toContainText('Session ended');
});
