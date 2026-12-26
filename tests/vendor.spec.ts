import { formFields } from './form.ts';
import { test, expect, type APIRequestContext, type Browser } from '@playwright/test';
import { PNG } from 'pngjs';

// Vendor flow: admin creates a vendor account and links their username to a scratch-card product;
// the runner taps Cash on Delivery under it (or in the full-screen viewer) and the order lands in the vendor's page.
const BASE = 'http://localhost:5180';
let seq = 0;
const uid = () => `${Date.now()}${(seq++ % 100).toString().padStart(2, '0')}`;
function person(first = 'Buyer') {
  const id = uid();
  const phone = `9${id.slice(-9)}`;
  return { name: `${first} ${id.slice(-6)}`, phone, tshirtSize: 'M', ...formFields(phone) };
}
type Person = ReturnType<typeof person>;
async function register(request: APIRequestContext, p: Person) {
  const r = await request.post('/api/register', { data: p });
  expect(r.status()).toBe(201);
  return (await r.json()) as { barcode: string; username: string; password: string };
}
const device = async (browser: Browser) => (await browser.newContext({ baseURL: BASE })).request;
async function adminReq(browser: Browser) {
  const a = await device(browser);
  expect((await a.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBe(true);
  return a;
}
const solid = (w: number, h: number, rgb: [number, number, number]) => {
  const im = new PNG({ width: w, height: h });
  for (let n = 0; n < im.data.length; n += 4) im.data.set([...rgb, 255], n);
  return `data:image/png;base64,${PNG.sync.write(im).toString('base64')}`;
};

test('admin login page offers Login as Volunteer and Login as Vendor at the bottom', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByTestId('login-as-volunteer')).toBeVisible();
  await expect(page.getByTestId('login-as-volunteer')).toHaveAttribute('href', '/volunteer/login');
  await expect(page.getByTestId('login-as-vendor')).toBeVisible();
  await page.getByTestId('login-as-vendor').click();
  await expect(page.getByRole('heading', { name: 'RunPass Vendor' })).toBeVisible();
  await expect(page.getByTestId('vendor-login-as-volunteer')).toBeVisible();
  await expect(page.getByTestId('vendor-login-as-volunteer')).toHaveText('Login as Volunteer');
  await expect(page.getByTestId('vendor-login-as-volunteer')).toHaveAttribute('href', '/volunteer/login');
});

test('vendor flow: linked product orders with Cash on Delivery land in the vendor page with buyer name + phone', async ({ page, browser, request }) => {
  const p = person('Buyer');
  const r = await register(request, p);
  const admin = await adminReq(browser);
  const beforeTemplates = (await (await admin.get('/api/admin/messages')).json()).templates;
  const cardImg = solid(16, 16, [18, 183, 106]);
  const productImg = solid(400, 300, [238, 122, 32]);
  try {
    // admin creates the vendor account from the Vendors tab (like volunteers)
    await page.goto('/admin?tab=vendors');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Create vendor account' }).waitFor(); // dashboard mounted (login form gone)
    await page.getByLabel('Username').fill('shopvendor');
    await page.getByLabel('Password').fill('vendor12345');
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByTestId('vendor-row').filter({ hasText: 'shopvendor' })).toBeVisible();

    // linking to a vendor that does not exist is rejected; the real vendor links fine
    const badLink = await admin.put('/api/admin/scratch', { data: { cards: [{ id: '', display: '', phone: '+91 98400 99999', active: true, imageDataUrl: cardImg, products: [productImg], productVendors: ['nosuchvendor'] }] } });
    expect(badLink.status()).toBe(400);
    expect((await badLink.json()).error).toContain('does not exist');
    const put = await admin.put('/api/admin/scratch', { data: { cards: [{ id: '', display: '', phone: '+91 98400 99999', active: true, imageDataUrl: cardImg, products: [productImg], productVendors: ['shopvendor'] }] } });
    expect(put.status()).toBe(200);

    // this runner's card is orderable; another runner cannot order from someone else's card
    const runner = await device(browser);
    expect((await runner.post('/api/runner/login', { data: { username: r.username, password: r.password } })).status()).toBe(200);
    const me = await (await runner.get('/api/runner/me')).json();
    expect(me.scratch.orderable).toEqual([true]);
    expect(me.scratch.ordered).toEqual([false]);
    const otherP = person('Other');
    const r2 = await register(request, otherP);
    const other = await device(browser);
    expect((await other.post('/api/runner/login', { data: { username: r2.username, password: r2.password } })).status()).toBe(200);
    expect((await other.post('/api/runner/order', { data: { cardId: me.scratch.cardId, product: 0 } })).status()).toBe(404);

    // on the page: scratch, open Display Products, tap Cash on Delivery under the item
    await page.goto('/login');
    await page.getByLabel('Username').fill(r.username);
    await page.getByLabel('Password').fill(r.password);
    await page.getByTestId('runner-login').click();
    await expect(page.getByTestId('scratch-card')).toBeVisible();
    await page.getByTestId('scratch-canvas').scrollIntoViewIfNeeded();
    const box = (await page.getByTestId('scratch-canvas').boundingBox())!;
    await page.mouse.move(box.x + 8, box.y + 10);
    await page.mouse.down();
    for (let row = 0; row < 5; row++) {
      const y = box.y + 14 + row * ((box.height - 28) / 4);
      await page.mouse.move(box.x + 10, y, { steps: 12 });
      await page.mouse.move(box.x + box.width - 10, y, { steps: 20 });
      await page.mouse.move(box.x + 10, y, { steps: 20 });
    }
    await page.mouse.up();
    await page.getByTestId('scratch-display-products').click();
    await expect(page.getByTestId('scratch-products')).toBeVisible();
    await expect(page.getByTestId('scratch-order-cod').first()).toBeVisible();
    await page.getByTestId('scratch-order-cod').first().click();
    await expect(page.getByTestId('scratch-order-cod').first()).toContainText('Ordered ✓');

    // ordering again is idempotent (same order, already: true)
    const again = await (await runner.post('/api/runner/order', { data: { cardId: me.scratch.cardId, product: 0 } })).json();
    expect(again).toMatchObject({ ok: true, already: true });
    expect(again.order).toMatchObject({ vendor: 'shopvendor', name: p.name, phone: p.phone, product: 0 });

    // the WhatsApp reply text is editable in Admin → Messages (Vendor reply message) and rendered per order
    await admin.put('/api/admin/messages', { data: { ...beforeTemplates, vendor: 'Hello {name}, your item {item} order is confirmed! Photo: {image}' } });

    // the full-screen viewer carries the same button, already in its ordered state
    await page.getByTestId('scratch-product-open').first().click();
    await expect(page.getByTestId('product-viewer-cod')).toBeVisible();
    await expect(page.getByTestId('product-viewer-cod')).toContainText('Ordered ✓');
    await page.getByTestId('product-viewer-close').click();
    await expect(page.getByTestId('product-viewer')).toHaveCount(0);

    // vendor signs in (Login as Vendor entry point) and sees the order with a WhatsApp reply link
    await page.goto('/volunteer/login');
    await expect(page.getByTestId('login-as-vendor')).toBeVisible();
    await page.getByTestId('login-as-vendor').click();
    await page.getByRole('heading', { name: 'RunPass Vendor' }).waitFor(); // vendor login form mounted (volunteer form gone)
    await page.getByLabel('Username').fill('shopvendor');
    await page.getByLabel('Password').fill('vendor12345');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('order-row').first()).toBeVisible();
    await expect(page.getByTestId('order-row').first()).toContainText(p.name);
    await expect(page.getByTestId('order-row').first()).toContainText(p.phone);
    // Respond is a plain wa.me link carrying the template text (with the product picture link)
    const waHref = await page.getByTestId('order-whatsapp').first().getAttribute('href');
    expect(waHref).toContain(`wa.me/91${p.phone}`);
    const waText = decodeURIComponent((waHref ?? '').split('?text=')[1] ?? '');
    expect(waText).toContain(`Hello ${p.name}, your item 1 order is confirmed!`);
    expect(waText).toContain(`/api/scratch/${me.scratch.cardId}/products/0/image?v=`);
  } finally {
    await admin.put('/api/admin/messages', { data: beforeTemplates });
    await admin.put('/api/admin/scratch', { data: { cards: [] } });
    const vendors = await (await admin.get('/api/admin/vendors')).json();
    const v = vendors.find((x: { username: string }) => x.username === 'shopvendor');
    if (v) {
      await admin.patch(`/api/admin/vendors/${v.id}`, { data: { disabled: true } });
      await admin.delete(`/api/admin/vendors/${v.id}`);
    }
  }
});
