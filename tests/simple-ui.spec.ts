import { test, expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import { fillDob, fillForm, formFields, nextStep } from './form.ts';

/**
 * The parts made for people of every age: big text, one small step at a time, a pass that is always at hand – and for
 * the desks: finding someone without a QR code, ticking off orders, new passwords for the team.
 */
const BASE = 'http://localhost:5180';
let seq = 0;
const uid = () => `${Date.now()}${(seq++ % 100).toString().padStart(2, '0')}`;
function person(first = 'Runner') {
  const id = uid(), phone = `9${id.slice(-9)}`;
  return { name: `${first} ${id.slice(-6)}`, phone, tshirtSize: 'M', ...formFields(phone) };
}
type Person = ReturnType<typeof person>;
async function register(request: APIRequestContext, p: Person) {
  const r = await request.post('/api/register', { data: p });
  expect(r.status()).toBe(201);
  return (await r.json()) as { barcode: string; username: string; password: string };
}
const device = async (browser: Browser) => (await browser.newContext({ baseURL: BASE })).request;
async function staff(browser: Browser, portal: 'admin' | 'volunteer' | 'vendor') {
  const r = await device(browser);
  const [username, password] = { admin: ['admin', 'admin123'], volunteer: ['volunteer1', 'volunteer123'], vendor: ['vendor1', 'vendor123'] }[portal];
  expect((await r.post('/api/auth/login', { data: { username, password, portal } })).ok()).toBe(true);
  return r;
}
async function signIn(page: Page, path: string, username: string, password: string) {
  await page.goto(path);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const square = (() => { const im = new PNG({ width: 16, height: 12 }); im.data.fill(180); return `data:image/png;base64,${PNG.sync.write(im).toString('base64')}`; })();

test('start page: register or open the pass; date, place and map appear once the organiser fills them in', async ({ page, browser }) => {
  await page.goto('/');
  await expect(page.getByTestId('home-register')).toHaveAttribute('href', '/register');
  await expect(page.getByTestId('home-pass')).toHaveAttribute('href', '/login');
  await expect(page.getByTestId('when-where')).toHaveCount(0);
  const admin = await staff(browser, 'admin');
  const day = new Date(Date.now() + 12 * 86_400_000).toLocaleDateString('en-CA');
  try {
    await signIn(page, '/admin?tab=reg+form', 'admin', 'admin123');
    await page.getByTestId('rp-eventDate').fill(day);
    await page.getByTestId('rp-eventTime').fill('06:00');
    await page.getByTestId('rp-venue').fill('Town Ground, Salem');
    await page.getByTestId('rp-mapUrl').fill('http://maps.example/x');
    await page.getByTestId('rp-save').click();
    await expect(page.getByTestId('rp-msg')).toContainText('starting with https://');
    await page.getByTestId('rp-mapUrl').fill('https://maps.example/x');
    await page.getByTestId('rp-save').click();
    await expect(page.getByTestId('rp-msg')).toContainText('Saved');
    await page.goto('/');
    await expect(page.getByTestId('when-where')).toContainText('Town Ground, Salem');
    await expect(page.getByTestId('when-where')).toContainText('6:00');
    await expect(page.getByTestId('when-where')).toContainText('12 days to go');
    await expect(page.getByRole('link', { name: 'Open the map' })).toHaveAttribute('href', 'https://maps.example/x');
    await page.goto('/register');
    await expect(page.getByText(/Town Ground, Salem/)).toBeVisible();
    for (const bad of [{ eventDate: '2027-02-31x' }, { eventTime: '25:00' }, { mapUrl: 'javascript:alert(1)' }]) expect((await admin.put('/api/admin/runner-page', { data: bad })).status()).toBe(400);
  } finally {
    await admin.put('/api/admin/runner-page', { data: { eventDate: '', eventTime: '', venue: '', mapUrl: '' } });
  }
});

test('text size: one button makes the whole page larger, twice; remembered, and nothing runs off a small phone', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, baseURL: BASE });
  const page = await ctx.newPage();
  await page.goto('/register');
  const size = () => page.getByRole('heading', { name: 'About you' }).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const normal = await size();
  await page.getByTestId('text-size').click();
  await page.getByTestId('text-size').click();
  await expect(page.getByTestId('text-size')).toHaveAttribute('data-size', 'largest');
  expect(await size()).toBeCloseTo(normal * 1.25, 1);
  await page.reload();
  expect(await size()).toBeCloseTo(normal * 1.25, 1);
  expect((await page.getByTestId('dob-month').boundingBox())!.width).toBeGreaterThan(110); // the month can still be read
  for (const path of ['/', '/register', '/login', '/forgot']) { await page.goto(path); expect(await noOverflow(page), path).toBe(true); }
  await page.getByTestId('text-size').click();
  await expect(page.getByTestId('text-size')).toHaveAttribute('data-size', 'normal');
  await ctx.close();
});

test('registration: the phone’s Back button goes one step back; a reload keeps the answers; "Change" goes to the right step', async ({ page }) => {
  const p = person('Steps');
  await page.goto('/register');
  await fillForm(page, p, false);
  await page.goBack();
  await expect(page.locator('form[data-step="kit"]')).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Phone number')).toHaveValue(p.phone);
  await page.reload();
  await expect(page.getByLabel('Phone number')).toHaveValue(p.phone);
  await nextStep(page, 'kit');
  await nextStep(page, 'check');
  await page.getByRole('button', { name: 'Change Date of birth' }).click();
  await expect(page.getByTestId('dob-year')).toHaveValue('1995');
  await page.goto('/register?step=4'); // everything is there: allowed
  await expect(page.locator('form[data-step="check"]')).toBeVisible();
  await page.evaluate(() => sessionStorage.clear());
  await page.goto('/register?step=4'); // nothing typed yet: starts at the start
  await expect(page.locator('form[data-step="you"]')).toBeVisible();
});

test('registered: the pass is there at once, and stays on the phone for when there is no internet; logging out removes it', async ({ page }) => {
  const p = person('Keep');
  await page.goto('/register');
  await fillForm(page, p);
  const code = (await page.getByTestId('register-done').locator('svg[data-barcode]').getAttribute('data-barcode'))!;
  await expect(page.getByTestId('share-pass')).toHaveAttribute('href', new RegExp(`wa\\.me/\\?text=.*${code}`));
  await page.getByTestId('open-pass').click();
  await expect(page.getByTestId('my-barcode')).toBeVisible();
  await expect(page.getByTestId('next-step')).toContainText('T-shirt desk');
  const saved = () => page.evaluate(async () => (await (await caches.match('/saved-pass'))?.text()) ?? '');
  await expect.poll(saved).toContain(code);
  expect(await saved()).toContain(p.name);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await saved()).toBe('');
  expect((await page.request.get('/api/runner/me')).status()).toBe(401);
});

test('volunteer: someone without a QR code is checked in by phone number; the size to hand over is easy to see', async ({ page, request }) => {
  const p = person('Paati');
  await register(request, p);
  await signIn(page, '/volunteer/login', 'volunteer1', 'volunteer123');
  await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
  await page.getByLabel('Manual code').fill(`+91 ${p.phone.slice(0, 5)} ${p.phone.slice(5)}`);
  await page.getByRole('button', { name: 'Submit' }).click();
  const res = page.getByTestId('scan-result');
  await expect(res).toHaveAttribute('data-color', 'green');
  await expect(res).toContainText(p.name);
  expect(await res.getByText('T-Shirt: M').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(32);
});

test('scan results are readable in both themes: white or dark text with strong contrast', async ({ browser }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme, baseURL: BASE });
    const page = await ctx.newPage();
    await signIn(page, '/volunteer/login', 'volunteer1', 'volunteer123');
    await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
    expect(await noOverflow(page)).toBe(true);
    await page.getByLabel('Manual code').fill('RUN-NOTREAL1');
    await page.getByRole('button', { name: 'Submit' }).click();
    const contrast = await page.getByTestId('scan-result').evaluate((el) => {
      const lum = (c: string) => { const [r, g, b] = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => { const x = Number(v) / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const [a, b] = [lum(getComputedStyle(el.querySelector('p')!).color), lum(getComputedStyle(el).backgroundColor)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    });
    expect(contrast, colorScheme).toBeGreaterThan(4.5); // was dark text on red in the light theme
    await ctx.close();
  }
});

test('scratch card opens without scratching too (keyboard, shaky hands); the vendor ticks the order off and can undo it', async ({ page, browser, request }) => {
  const p = person('Order');
  const r = await register(request, p);
  const admin = await staff(browser, 'admin');
  try {
    expect((await admin.put('/api/admin/scratch', { data: { cards: [{ id: '', display: '', phone: '9840099999', active: true, imageDataUrl: square, products: [square], productVendors: ['vendor1'] }] } })).ok()).toBe(true);
    await page.goto('/login');
    await page.getByLabel('Username').fill(r.username);
    await page.getByLabel('Password').fill(r.password);
    await page.getByTestId('runner-login').click();
    await page.getByTestId('scratch-open').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('scratch-canvas')).toHaveCount(0);
    await page.getByTestId('scratch-display-products').click();
    await page.getByTestId('scratch-order-cod').click();
    await expect(page.getByTestId('scratch-order-cod')).toContainText('Ordered ✓');

    await signIn(page, '/vendor/login', 'vendor1', 'vendor123');
    const row = page.getByTestId('order-row').filter({ hasText: p.name });
    await expect(row).toBeVisible();
    await row.getByTestId('order-done').click();
    await expect(row).toHaveCount(0); // off the to-do list
    await page.reload(); // kept on the server
    await page.getByTestId('orders-done').click();
    await expect(row).toContainText('Delivered');
    await row.getByTestId('order-undo').click();
    await page.getByTestId('orders-todo').click();
    await expect(row).toBeVisible();
    // only the vendor it belongs to can do that
    const id = (await (await page.request.get('/api/vendor/orders')).json()).orders.find((o: { name: string }) => o.name === p.name).id;
    expect((await (await staff(browser, 'volunteer')).patch(`/api/vendor/orders/${id}`, { data: { done: true } })).status()).toBe(403);
    expect((await page.request.patch('/api/vendor/orders/nope', { data: { done: true } })).status()).toBe(404);
  } finally {
    await admin.put('/api/admin/scratch', { data: { cards: [] } });
  }
});

test('no internet at the ground: the pass opens from the phone right after registering; it is gone after logging out', async ({ browser }) => {
  const c = await browser.newContext({ baseURL: BASE }), page = await c.newPage();
  const p = person('Offline');
  await page.goto('/register');
  await fillForm(page, { ...p, blood: 'O+' });
  await expect(page.getByTestId('register-done')).toBeVisible();
  await page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); }); // the built app does this by itself (main.tsx)
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await c.setOffline(true);
  await page.goto('/me');
  await expect(page.getByText('No internet right now')).toBeVisible();
  await expect(page.getByRole('heading', { name: p.name })).toBeVisible();
  await expect(page.locator('svg')).toBeVisible(); // the QR code
  await page.goto('/volunteer'); // nobody else's page shows it
  await expect(page.getByText('No connection')).toBeVisible();
  await c.setOffline(false);
  await page.goto('/me');
  page.once('dialog', (d) => d.accept()); // "Log out on this phone?"
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
  expect(await page.evaluate(() => caches.match('/saved-pass').then((r) => !!r))).toBe(false);
  await c.close();
});

test('the phone number typed on the form is ready on the login page – and never in the address', async ({ page, request }) => {
  const p = person('Again');
  await register(request, p);
  await page.goto('/register');
  await fillForm(page, { ...p, blood: 'O+' });
  await expect(page.getByTestId('register-duplicate')).toBeVisible();
  await page.getByRole('link', { name: 'Log in', exact: true }).click();
  await expect(page.getByLabel('Phone number or username')).toHaveValue(p.phone);
  expect(page.url()).not.toContain(p.phone);
});

test('news that arrives while someone logs out does not put their pass back on the phone', async ({ page, request }) => {
  const { username, password, barcode } = await register(request, person('Late'));
  await page.request.post('/api/runner/login', { data: { username, password } });
  await page.goto('/me');
  const saved = () => page.evaluate(async () => (await (await caches.match('/saved-pass'))?.text()) ?? '');
  await expect.poll(saved).toContain(barcode);
  let asked = false;
  await page.route('**/api/runner/me', async (route) => { const res = await route.fetch(); asked = true; await new Promise((r) => setTimeout(r, 1500)); await route.fulfill({ response: res }); }, { times: 1 });
  await register(request, person('News')); // something changed: the page asks – and gets a slow answer
  await expect.poll(() => asked).toBe(true);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.waitForTimeout(1800);
  expect(await saved()).toBe('');
});

/** Tests show every tab as being on screen; in a real browser only the front one is. */
const putAway = (page: Page, away: boolean) => page.evaluate((h) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  document.dispatchEvent(new Event('visibilitychange'));
}, away);

test('many tabs open in one browser: the next page still opens; a tab you come back to is up to date at once', async ({ browser }) => {
  const admin = await staff(browser, 'admin'), c = await browser.newContext({ baseURL: BASE });
  const open = async () => { const tab = await c.newPage(); await tab.goto('/', { timeout: 10_000 }); await expect(tab.getByTestId('home-register')).toBeVisible(); return tab; };
  try {
    const first = await open();
    await expect(first.getByTestId('when-where')).toHaveCount(0);
    await putAway(first, true);
    for (let i = 0; i < 7; i++) await putAway(await open(), true); // a browser allows six connections to one address
    await admin.put('/api/admin/runner-page', { data: { venue: 'Gandhi Stadium, Salem' } });
    await putAway(first, false);
    await expect(first.getByTestId('when-where')).toContainText('Gandhi Stadium, Salem', { timeout: 3000 });
  } finally {
    await admin.put('/api/admin/runner-page', { data: { venue: '' } });
    await c.close();
  }
});

test('phone taken out of the pocket after check-in: the bib number shows at once, also where there is no live line (hosted)', async ({ page, browser, request }) => {
  const p = person('Pocket'), { barcode, username, password } = await register(request, p);
  for (const line of ['**/api/events', '**/api/runner/stream']) await page.route(line, (r) => r.abort()); // as on the hosted site: only the regular check
  await page.request.post('/api/runner/login', { data: { username, password } });
  await page.goto('/me');
  await expect(page.getByTestId('my-barcode')).toBeVisible();
  await putAway(page, true);
  await page.waitForTimeout(2500); // now it checks only every 30 seconds
  expect((await (await staff(browser, 'volunteer')).post('/api/scan/tshirt', { data: { barcode } })).ok()).toBe(true);
  await page.waitForTimeout(2000);
  await expect(page.getByTestId('bib-number')).toHaveCount(0);
  await putAway(page, false);
  await expect(page.getByTestId('bib-number')).toHaveText(/^\d+$/, { timeout: 3000 });
});

test('volunteer on a weak signal: the scan counted but the answer got lost – scanning again shows green, a third scan amber', async ({ page, request }) => {
  const r = await register(request, person('Weak'));
  await signIn(page, '/volunteer/login', 'volunteer1', 'volunteer123');
  await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
  const scan = async () => { await page.getByLabel('Manual code').fill(r.barcode); await page.keyboard.press('Enter'); };
  await page.route('**/api/scan/batch', async (route) => { await route.fetch(); await route.abort('connectionreset'); }, { times: 1 });
  await scan();
  await expect(page.getByText('Not saved')).toBeVisible();
  await scan();
  await expect(page.getByText('Entry Made')).toBeVisible();
  await expect(page.getByText('T-Shirt: M')).toBeVisible();
  await scan();
  await expect(page.getByText(/Already issued at/)).toBeVisible();
});

test('admin, Scan points: a refresh keeps a number that is just being typed, and shows changes made elsewhere', async ({ page, browser }) => {
  await signIn(page, '/admin?tab=scan points', 'admin', 'admin123');
  const rows = page.getByTestId('point-row'), refreshed = () => page.waitForResponse((r) => r.url().endsWith('/api/scan-points') && r.request().method() === 'GET');
  await expect(rows).toHaveCount(2);
  const other = await staff(browser, 'admin');
  const before = (await (await other.get('/api/scan-points')).json()) as { id: string; name: string; after?: string }[];
  try {
    await page.getByTestId('points-count').fill('7');
    const again = refreshed();
    await other.put('/api/admin/scan-points', { data: { points: before } }); // any save makes the open pages fetch the list again
    await again;
    await page.waitForTimeout(300);
    await page.getByTestId('points-count').press('Enter');
    await expect(rows).toHaveCount(7); // was 2: the refresh had put the old number back
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(rows).toHaveCount(2);
    // another admin renames one: this page follows, because nothing is being edited on it
    expect((await other.put('/api/admin/scan-points', { data: { points: before.map((x, i) => (i ? x : { ...x, name: 'Welcome desk' })) } })).ok()).toBe(true);
    await expect(rows.first().getByTestId('point-name')).toHaveValue('Welcome desk', { timeout: 12_000 });
    await expect(page.getByTestId('points-save')).toBeDisabled();
  } finally {
    await other.put('/api/admin/scan-points', { data: { points: before } });
  }
});

test('admin: a new password for a volunteer who forgot theirs – the old one and open sign-ins stop working', async ({ page, browser }) => {
  const name = `forgot${uid().slice(-6)}`;
  await signIn(page, '/admin?tab=volunteers', 'admin', 'admin123');
  await page.getByRole('heading', { name: 'Create volunteer account' }).waitFor();
  await page.getByLabel('Username').fill(name);
  await page.getByLabel('Password').fill('first-pass');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.locator(`[data-testid="volunteer-row"][data-username="${name}"]`)).toBeVisible();
  const vol = await device(browser);
  const login = (password: string) => vol.post('/api/auth/login', { data: { username: name, password, portal: 'volunteer' } });
  expect((await login('first-pass')).status()).toBe(200);
  await page.locator(`[data-testid="volunteer-row"][data-username="${name}"]`).getByTestId('volunteer-password').click();
  const box = page.getByTestId('password-dialog');
  await box.getByLabel('New password').fill('volunteer123');
  await box.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByTestId('password-dialog-msg')).toContainText('other than the default');
  await box.getByLabel('New password').fill('second-pass');
  await box.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByTestId('password-dialog-msg')).toContainText('Password changed');
  expect((await vol.get('/api/scan-points')).status()).toBe(401);
  expect((await login('first-pass')).status()).toBe(401);
  expect((await login('second-pass')).status()).toBe(200);
});

test('guessing a staff password: after 8 wrong tries that account waits – only from there, and only that account', async ({ browser }) => {
  const other = await browser.newContext({ baseURL: BASE, extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.7' } });
  const guess = (password: string, username = 'volunteer2') => other.request.post('/api/auth/login', { data: { username, password, portal: 'volunteer' } });
  for (let i = 0; i < 8; i++) expect((await guess(`wrong${i}`)).status()).toBe(401);
  const locked = await guess('volunteer123');
  expect(locked.status()).toBe(429);
  expect((await locked.json()).error).toContain('Please wait 5 minutes');
  expect((await guess('volunteer123', 'volunteer1')).status()).toBe(200);
  const desk = await device(browser); // the real volunteer, at the desk, is not locked out
  expect((await desk.post('/api/auth/login', { data: { username: 'volunteer2', password: 'volunteer123', portal: 'volunteer' } })).status()).toBe(200);
});

test('admin on a phone: menu, runners as cards, nothing cut off at the side', async ({ browser, request }) => {
  await register(request, person('Mobile'));
  const ctx = await browser.newContext({ viewport: { width: 375, height: 760 }, baseURL: BASE });
  const page = await ctx.newPage();
  await signIn(page, '/admin', 'admin', 'admin123');
  const row = page.getByTestId('participant-row').first();
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(376);
  expect(await noOverflow(page)).toBe(true);
  await page.getByTestId('admin-menu-button').click();
  await page.getByRole('button', { name: 'Volunteers', exact: true }).click();
  await expect(page.getByTestId('volunteer-row').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeHidden(); // the menu closed again
  expect(await noOverflow(page)).toBe(true);
  await ctx.close();
});

test('a wrong address says so and offers the way back; a vendor on the volunteer page is sent to the right door', async ({ page }) => {
  await page.goto('/no-such-page');
  await expect(page.getByRole('heading', { name: 'This page doesn’t exist' })).toBeVisible();
  await page.getByRole('link', { name: 'Show my race pass' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await signIn(page, '/volunteer/login', 'vendor1', 'vendor123');
  await page.getByRole('link', { name: 'Go to Vendor login →' }).click();
  await expect(page.getByRole('heading', { name: 'RunPass Vendor' })).toBeVisible();
});
