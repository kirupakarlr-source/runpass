import { test, expect } from '@playwright/test';
import { PNG } from 'pngjs';
import { formFields } from './form.ts';

/** Regression tests for the marathon-speed pass (Dec 2026):
 *  - Admin participants/duplicates lists answer 304 to a matching ETag (5 s auto-refresh stays cheap)
 *  - Bulk scan batch persists correctly with deferred (single) writes: green → amber on re-scan
 *  - The name on a saved QR picture is pure black
 *  - Admin → Scratch cards previews (card + product thumbnails) actually load
 */

const adminLogin = async (request: import('@playwright/test').APIRequestContext) =>
  request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } });
const volunteerLogin = async (request: import('@playwright/test').APIRequestContext) =>
  request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });

test('participants and duplicates answer 304 when the ETag still matches', async ({ request }) => {
  expect((await adminLogin(request)).ok()).toBeTruthy();
  const p1 = await request.get('/api/admin/participants');
  expect(p1.ok()).toBeTruthy();
  const etag = p1.headers()['etag'];
  expect(etag).toBeTruthy();
  const p2 = await request.get('/api/admin/participants', { headers: { 'if-none-match': etag } });
  expect(p2.status()).toBe(304);

  const d1 = await request.get('/api/admin/duplicates');
  expect(d1.ok()).toBeTruthy();
  const dEtag = d1.headers()['etag'];
  expect(dEtag).toBeTruthy();
  const d2 = await request.get('/api/admin/duplicates', { headers: { 'if-none-match': dEtag } });
  expect(d2.status()).toBe(304);
});

test('bulk scan batch: all green with names, persisted (re-scan is amber), visible in the admin list', async ({ request }) => {
  const runners: { name: string; barcode: string }[] = [];
  for (let i = 0; i < 3; i++) {
    const id = `${Date.now()}${i}${Math.floor(Math.random() * 100)}`;
    const phone = `8${id.slice(-9)}`;
    const name = `Batch ${id}`;
    const reg = await request.post('/api/register', { data: { name, phone, tshirtSize: 'M', ...formFields(phone) } });
    expect(reg.ok()).toBeTruthy();
    runners.push({ name, barcode: (await reg.json()).barcode });
  }
  expect((await volunteerLogin(request)).ok()).toBeTruthy();
  const batch = (await (await request.post('/api/scan/batch', { data: { point: 'tshirt', barcodes: runners.map((r) => r.barcode) } })).json()).results;
  expect(batch).toHaveLength(3);
  for (const [i, item] of batch.entries()) {
    expect(item.result.color).toBe('green');
    expect(item.result.name).toBe(runners[i].name);
  }
  const again = (await (await request.post('/api/scan/batch', { data: { point: 'tshirt', barcodes: runners.map((r) => r.barcode) } })).json()).results;
  for (const item of again) expect(item.result.color).toBe('amber');

  expect((await adminLogin(request)).ok()).toBeTruthy();
  const list = await (await request.get('/api/admin/participants')).json();
  for (const r of runners) {
    const row = list.find((x: { barcode: string }) => x.barcode === r.barcode);
    expect(row?.tshirtIssuedAt, `admin list shows t-shirt issued for ${r.name}`).toBeTruthy();
  }
});

test('saved QR picture carries the name in pure black', async ({ request }) => {
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const phone = `9${id.slice(-9)}`;
  const reg = await request.post('/api/register', { data: { name: `Black Ink ${id}`, phone, tshirtSize: 'M', ...formFields(phone) } });
  const { username, password } = await reg.json();
  expect((await request.post('/api/runner/login', { data: { username, password } })).ok()).toBeTruthy();
  const res = await request.get('/api/runner/qr.png');
  expect(res.ok()).toBeTruthy();
  const img = PNG.sync.read(await res.body());
  let pureBlackInNameStrip = false;
  const stripRows = Math.min(84, img.height);
  for (let y = 0; y < stripRows && !pureBlackInNameStrip; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      if (img.data[i] === 0 && img.data[i + 1] === 0 && img.data[i + 2] === 0) { pureBlackInNameStrip = true; break; }
    }
  }
  expect(pureBlackInNameStrip, 'name strip of the saved QR picture contains pure-black pixels').toBe(true);

  // …and the code (RUN-…) is printed under the QR, as on the runner's page
  let pureBlackInCodeStrip = false;
  for (let y = Math.max(0, img.height - 64); y < img.height && !pureBlackInCodeStrip; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      if (img.data[i] === 0 && img.data[i + 1] === 0 && img.data[i + 2] === 0) { pureBlackInCodeStrip = true; break; }
    }
  }
  expect(pureBlackInCodeStrip, 'code strip under the QR contains pure-black pixels').toBe(true);
  // …and the whole code fits (no clipped glyphs touching the left/right edges)
  let minX = img.width, maxX = -1;
  for (let y = Math.max(0, img.height - 64); y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      if (img.data[i] === 0 && img.data[i + 1] === 0 && img.data[i + 2] === 0) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
    }
  }
  expect(minX, 'code text is not clipped at the left edge').toBeGreaterThan(2);
  expect(maxX, 'code text is not clipped at the right edge').toBeLessThan(img.width - 3);
});

test('vendor page: signing into admin in the same browser must not disturb the vendor session', async ({ page }) => {
  await page.goto('/vendor');
  await page.getByLabel('Username').fill('vendor1'); // the seeded test vendor
  await page.getByLabel('Password').fill('vendor123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Cash on Delivery orders')).toBeVisible();
  await expect(page.getByTestId('vendor-empty')).toBeVisible(); // fresh test DB: no orders yet
  // another tab signs in as admin — with per-portal cookies this must NOT log the vendor out
  const flip = await page.request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } });
  expect(flip.ok()).toBeTruthy();
  await page.waitForTimeout(6500); // past the next 5 s vendor refresh
  expect(page.url()).toContain('/vendor');
  await expect(page.getByTestId('vendor-empty')).toBeVisible(); // still signed in, still working
  await expect(page.getByText(/Forbidden/)).toHaveCount(0);
});

test('registration eyebrow line is editable from Admin → Reg form, with its text size', async ({ page, request }) => {
  expect((await adminLogin(request)).ok()).toBeTruthy();
  const before = (await (await request.get('/api/admin/runner-page')).json()).settings as { regEyebrow?: string; regEyebrowSize?: number };
  try {
    const put = await request.put('/api/admin/runner-page', { data: { regEyebrow: 'Test Eyebrow Line', regEyebrowSize: 22 } });
    expect(put.ok()).toBeTruthy();
    const ev = await (await request.get('/api/event')).json();
    expect(ev.regEyebrow).toBe('Test Eyebrow Line');
    expect(ev.regEyebrowSize).toBe(22);
    await page.goto('/register');
    const heading = page.getByTestId('reg-heading');
    await expect(heading).toHaveText('Test Eyebrow Line');
    await expect.poll(() => heading.evaluate((el) => getComputedStyle(el).fontSize)).toBe('22px');

    // Reg-form controls exist and round-trip a size change
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await page.goto('/admin?tab=reg form');
    await expect(page.getByTestId('rp-regEyebrow')).toHaveValue('Test Eyebrow Line');
    await page.getByTestId('rp-regEyebrow-size-inc').click();
    await expect(page.getByTestId('rp-regEyebrow-size-value')).toHaveText('23px');
    await page.getByTestId('rp-save').click();
    await expect(page.getByTestId('rp-msg')).toContainText('Saved');
    expect((await (await request.get('/api/event')).json()).regEyebrowSize).toBe(23);
  } finally {
    await request.put('/api/admin/runner-page', { data: { regEyebrow: before.regEyebrow ?? '', regEyebrowSize: before.regEyebrowSize ?? 0 } });
  }
});

test('admin scratch cards: card and product preview thumbnails load', async ({ page, request }) => {
  expect((await adminLogin(request)).ok()).toBeTruthy();
  const mk = (r: number, g: number, b: number) => {
    const p = new PNG({ width: 16, height: 12 });
    for (let i = 0; i < p.data.length; i += 4) { p.data[i] = r; p.data[i + 1] = g; p.data[i + 2] = b; p.data[i + 3] = 255; }
    return `data:image/png;base64,${PNG.sync.write(p).toString('base64')}`;
  };
  const put = await request.put('/api/admin/scratch', {
    data: { cards: [{ id: '', display: 'Preview prize', phone: '9840000000', active: true, imageDataUrl: mk(200, 40, 40), products: [mk(40, 200, 40)], productVendors: [''] }] },
  });
  expect(put.ok()).toBeTruthy();

  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'scratch cards', exact: true }).click();
  await expect.poll(() => page.getByTestId('scratch-image-preview').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
  await expect.poll(() => page.getByTestId('scratch-product-preview').first().evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
});
