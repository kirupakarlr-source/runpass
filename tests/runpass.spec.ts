import { formFields } from './form.ts';
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import fs from 'node:fs';

const uid = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const person = () => {
  const id = uid();
  return { name: `Runner ${id}`, phone: `9${id.slice(-9)}`, tshirtSize: 'L', ...formFields(`9${id.slice(-9)}`) };
};

async function apiRegister(request: APIRequestContext, p: ReturnType<typeof person>) {
  const res = await request.post('/api/register', { data: p });
  return { status: res.status(), body: await res.json() };
}

async function login(page: Page, portal: 'admin' | 'volunteer', username: string, password: string) {
  await page.goto(portal === 'admin' ? '/admin' : '/volunteer/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function scan(page: Page, barcode: string) {
  await page.getByLabel('Manual code').fill(barcode);
  await page.getByRole('button', { name: 'Submit' }).click();
  return page.getByTestId('scan-result');
}

test('register → admin sees Name | Phone | Barcode → T-shirt scan → certificate scan', async ({ page, browser }) => {
  const p = person();
  await page.goto('/register');
  await page.getByLabel('Full name').fill(p.name);
  await page.getByLabel('Phone number').fill(`+${p.phone.slice(0, 2)} ${p.phone.slice(2, 6)}-${p.phone.slice(6)}`);
  await expect(page.getByLabel('Phone number')).toHaveValue(p.phone); // spaces, + and - dropped as you type
  await page.getByTestId('dob-picker').evaluate((el: HTMLInputElement, v: string) => { const s2 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!; s2.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, p.dob);
  await page.getByRole('radio', { name: 'L', exact: true }).click();
  await page.getByRole('radio', { name: p.gender }).click();
  await page.getByRole('radio', { name: 'O+', exact: true }).click();
  await page.getByTestId('register-submit').click();

  await expect(page.getByTestId('register-done')).toBeVisible();
  const username = (await page.getByTestId('person-primary-creds').locator('li').first().locator('span').textContent())!;
  const password = (await page.getByTestId('person-primary-creds').locator('li').nth(1).locator('span').textContent())!;
  await page.getByTestId('person-primary-login').click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('textbox', { name: 'Username' })).toHaveValue(username);
  await page.getByLabel('Password').fill(password);
  await page.getByTestId('runner-login').click();
  const svg = page.getByTestId('my-barcode').locator('svg[data-barcode]');
  await expect(svg).toBeVisible();
  const barcode = (await svg.getAttribute('data-barcode'))!;
  expect(barcode).toMatch(/^RUN-[A-Z0-9]{8}$/);
  // the runner's name sits on top of the barcode
  await expect(page.getByTestId('qr-name')).toHaveText(p.name);
  const nameBox = (await page.getByTestId('qr-name').boundingBox())!;
  const barsBox = (await svg.boundingBox())!;
  expect(nameBox.y + nameBox.height).toBeLessThanOrEqual(barsBox.y + 1);
  // the public pass page still works, with the PNG download
  await page.goto(`/pass/${barcode}`);
  await expect(page.getByRole('heading', { name: p.name })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download PNG' }).click()]);
  const png = fs.readFileSync((await download.path())!);
  const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  expect(w).toBeGreaterThan(300);
  expect(h).toBeGreaterThan(220); // bars alone are ~166 px tall (120 px bars + the code); the name adds a 64 px band

  // Admin (separate browser context = separate device)
  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await login(admin, 'admin', 'admin', 'admin123');
  const row = admin.locator(`[data-testid="participant-row"][data-barcode="${barcode}"]`);
  await expect(row).toBeVisible();
  const cells = row.locator('td'); // first cell is the select tick box
  await expect(cells.nth(1)).toContainText(p.name);
  await expect(cells.nth(2).locator('div').first()).toHaveText(p.phone); // normalised digits
  await expect(cells.nth(2)).not.toContainText('SOS'); // emergency contact is off by default
  await expect(cells.nth(3).locator(`svg[data-barcode="${barcode}"]`)).toBeVisible();
  await expect(cells.nth(3).getByTestId('qr-name')).toHaveText(p.name); // name on top of the barcode in the table too
  await expect(row.getByTestId('badge-t-shirt')).toHaveAttribute('data-on', 'false');

  // Volunteer
  await login(page, 'volunteer', 'volunteer1', 'volunteer123');
  await expect(page.getByRole('link', { name: 'Issue T-Shirt' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Issue Certificate' })).toBeVisible();

  await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
  let res = await scan(page, barcode.toLowerCase());
  await expect(res).toHaveAttribute('data-color', 'green');
  await expect(res).toContainText('Entry Made');
  await expect(res).toContainText(p.name);
  await expect(res).toContainText('T-Shirt: L');
  await expect(res).toBeHidden({ timeout: 5000 }); // auto-reset after 3 s

  await page.getByRole('link', { name: '← Back' }).click();
  await page.getByRole('link', { name: 'Issue Certificate' }).click();
  res = await scan(page, barcode);
  await expect(res).toHaveAttribute('data-color', 'green');
  await expect(res).toContainText('Finished 5 Kms');
  await expect(res).toContainText('Issue Certificate');

  // Registrations are static now: badges update only after Refresh (no auto-polling)
  await admin.getByTestId('registrations-refresh').click();
  await expect(row.getByTestId('badge-t-shirt')).toHaveAttribute('data-on', 'true', { timeout: 8000 });
  await expect(row.getByTestId('badge-certificate')).toHaveAttribute('data-on', 'true', { timeout: 8000 });
  await adminCtx.close();
});

test('certificate before T-shirt = Entry Not Made, nothing recorded', async ({ page, request }) => {
  const { body } = await apiRegister(request, person());
  await login(page, 'volunteer', 'volunteer2', 'volunteer123');
  await page.getByRole('link', { name: 'Issue Certificate' }).click();
  const res = await scan(page, body.barcode);
  await expect(res).toHaveAttribute('data-color', 'red');
  await expect(res).toContainText('Entry Not Made');

  await login(page, 'admin', 'admin', 'admin123');
  const row = page.locator(`[data-testid="participant-row"][data-barcode="${body.barcode}"]`);
  await expect(row.getByTestId('badge-certificate')).toHaveAttribute('data-on', 'false');
  await expect(row.getByTestId('badge-t-shirt')).toHaveAttribute('data-on', 'false');
});

test('duplicate phone on the form → Already registered (log in / forgot password), no second barcode, logged', async ({ page, request }) => {
  const p = person();
  expect((await apiRegister(request, p)).status).toBe(201);

  await page.goto('/register');
  await page.getByLabel('Full name').fill('Someone Else');
  await page.getByLabel('Phone number').fill(p.phone);
  await page.getByTestId('dob-picker').evaluate((el: HTMLInputElement, v: string) => { const s2 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!; s2.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, '2001-02-03');
  await page.getByRole('radio', { name: 'M', exact: true }).click();
  await page.getByRole('radio', { name: 'Female', exact: true }).click();
  await page.getByRole('radio', { name: 'O+', exact: true }).click();
  await page.getByTestId('register-submit').click();
  await expect(page.getByRole('heading', { name: 'Already registered' })).toBeVisible();
  await expect(page.getByTestId('credentials')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeVisible();

  await login(page, 'admin', 'admin', 'admin123');
  await expect(page.getByTestId('participant-row').filter({ hasText: p.name })).toHaveCount(1);
  await page.getByRole('button', { name: /duplicates/ }).click();
  await expect(page.getByTestId('duplicate-row').filter({ hasText: 'Someone Else' }).filter({ hasText: p.phone })).toHaveCount(1);
});

test('duplicate phone (formatted differently) → Already registered', async ({ request }) => {
  const p = person();
  expect((await apiRegister(request, p)).status).toBe(201);
  const dup = await apiRegister(request, { ...person(), phone: `(${p.phone.slice(0, 3)}) ${p.phone.slice(3, 6)} ${p.phone.slice(6)}` });
  expect(dup.status).toBe(409);
  expect(dup.body).toEqual({ ok: false, reason: 'duplicate', message: 'Already registered' });
  expect(dup.body.barcode).toBeUndefined();
});

test('double scan: second scan is amber; simultaneous scans issue only once', async ({ page, request }) => {
  const a = (await apiRegister(request, person())).body.barcode;
  const b = (await apiRegister(request, person())).body.barcode;

  await login(page, 'volunteer', 'volunteer1', 'volunteer123');
  await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
  let res = await scan(page, a);
  await expect(res).toHaveAttribute('data-color', 'green');
  await expect(res).toBeHidden({ timeout: 5000 });
  res = await scan(page, a);
  await expect(res).toHaveAttribute('data-color', 'amber');
  await expect(res).toContainText('Already issued at');

  // Two volunteer devices scanning the same barcode at the same instant
  const ctx = page.context().request;
  const results = await Promise.all(
    Array.from({ length: 6 }, () => ctx.post('/api/scan/tshirt', { data: { barcode: b } }).then((r) => r.json())),
  );
  expect(results.filter((r) => r.color === 'green')).toHaveLength(1);
  expect(results.filter((r) => r.color === 'amber')).toHaveLength(5);
});

test('unknown barcode = Invalid; volunteer cannot reach admin endpoints', async ({ page }) => {
  await login(page, 'volunteer', 'volunteer1', 'volunteer123');
  await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
  const res = await scan(page, 'RUN-NOTREAL1');
  await expect(res).toHaveAttribute('data-color', 'red');
  await expect(res).toContainText('Invalid QR code');
  const r = await page.context().request.get('/api/admin/participants');
  expect(r.status()).toBe(403);
});

test('volunteer account on Admin page gets a clear message and a link to Volunteer login', async ({ page }) => {
  await login(page, 'admin', 'volunteer1', 'volunteer123');
  await expect(page.getByText('This is a volunteer account. Use the Volunteer login page.')).toBeVisible();
  await page.getByRole('link', { name: /Go to Volunteer login/ }).click();
  await expect(page).toHaveURL(/\/volunteer\/login$/);
  await expect(page.getByRole('heading', { name: 'RunPass Volunteer' })).toBeVisible();
  await page.getByLabel('Username').fill('volunteer1');
  await page.getByLabel('Password').fill('volunteer123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'Issue T-Shirt' })).toBeVisible();
});

test('clicking a total opens the list of just those people', async ({ page, browser }) => {
  const shirtOnly = person();
  const both = person();
  const none = person();
  const ids: Record<string, string> = {};
  for (const [k, p] of Object.entries({ shirtOnly, both, none })) ids[k] = (await (await page.request.post('/api/register', { data: p })).json()).barcode;
  const vol = await (await browser.newContext()).request;
  await vol.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
  await vol.post('/api/scan/tshirt', { data: { barcode: ids.shirtOnly } });
  await vol.post('/api/scan/tshirt', { data: { barcode: ids.both } });
  await vol.post('/api/scan/certificate', { data: { barcode: ids.both } });

  await login(page, 'admin', 'admin', 'admin123');
  const rows = page.getByTestId('participant-row');
  const has = (b: string) => page.locator(`[data-testid="participant-row"][data-barcode="${b}"]`);
  await expect(has(ids.none)).toHaveCount(1);
  const all = await rows.count();

  // T-shirts issued → only people with a T-shirt, from any tab
  await page.getByRole('button', { name: 'volunteers', exact: true }).click();
  await page.getByTestId('total-tshirts-tile').click();
  await expect(page.getByTestId('list-filter')).toContainText('Showing T-shirts issued');
  await expect(page.getByTestId('total-tshirts-tile')).toHaveAttribute('aria-pressed', 'true');
  await expect(has(ids.shirtOnly)).toHaveCount(1);
  await expect(has(ids.both)).toHaveCount(1);
  await expect(has(ids.none)).toHaveCount(0);
  const shirts = Number(await page.getByTestId('total-tshirts').textContent());
  await expect(rows).toHaveCount(shirts);
  for (const b of await rows.getByTestId('badge-t-shirt').all()) await expect(b).toHaveAttribute('data-on', 'true');

  // Certificates issued → only finishers
  await page.getByTestId('total-certificates-tile').click();
  await expect(page.getByTestId('list-filter')).toContainText('Showing Certificates issued');
  await expect(has(ids.both)).toHaveCount(1);
  await expect(has(ids.shirtOnly)).toHaveCount(0);
  await expect(rows).toHaveCount(Number(await page.getByTestId('total-certificates').textContent()));

  // Clicking the same total again, or "Show everyone", goes back to all
  await page.getByTestId('total-certificates-tile').click();
  await expect(page.getByTestId('list-filter')).toHaveCount(0);
  await expect(rows).toHaveCount(all);
  await page.getByTestId('total-tshirts-tile').click();
  await page.getByRole('button', { name: 'Show everyone' }).click();
  await expect(rows).toHaveCount(all);
  await page.getByTestId('total-tshirts-tile').click();
  await page.getByTestId('total-registered-tile').click();
  await expect(page.getByTestId('list-filter')).toHaveCount(0);
  await expect(rows).toHaveCount(all);
});

test('each total has its own page address; Back button works', async ({ page }) => {
  await login(page, 'admin', 'admin', 'admin123');
  await expect(page.getByTestId('participant-row').first()).toBeVisible();
  const all = await page.getByTestId('participant-row').count();

  await page.getByTestId('total-tshirts-tile').click();
  await expect(page).toHaveURL(/\/admin\?list=tshirts$/);
  await expect(page.getByTestId('list-title')).toContainText('T-shirts issued');
  await page.getByTestId('total-certificates-tile').click();
  await expect(page).toHaveURL(/\/admin\?list=certificates$/);
  await expect(page.getByTestId('list-title')).toContainText('Certificates issued');

  await page.goBack();
  await expect(page).toHaveURL(/list=tshirts/);
  await expect(page.getByTestId('list-title')).toContainText('T-shirts issued');
  await page.goBack();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByTestId('list-title')).toHaveCount(0);
  await expect(page.getByTestId('participant-row')).toHaveCount(all);

  // Opening the address directly (bookmark / shared link) lands on that list
  await page.goto('/admin?list=certificates');
  await expect(page.getByTestId('list-title')).toContainText('Certificates issued');
  await expect(page.getByTestId('total-certificates-tile')).toHaveAttribute('aria-pressed', 'true');
  // wait for the live data (the box shows 0 until the first load), then the list matches the box
  await expect.poll(async () => Number(await page.getByTestId('total-certificates').textContent())).toBeGreaterThan(0);
  const n = Number(await page.getByTestId('total-certificates').textContent());
  await expect(page.getByTestId('participant-row')).toHaveCount(n);
  await page.getByRole('button', { name: 'Back to everyone' }).click();
  await expect(page).toHaveURL(/\/admin$/);

  // Tabs have addresses too
  await page.getByRole('button', { name: 'volunteers', exact: true }).click();
  await expect(page).toHaveURL(/tab=volunteers/);
  await page.reload();
  await expect(page.getByRole('button', { name: 'volunteers', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('rename the T-shirts and Certificates boxes in place (Registered cannot be renamed)', async ({ page, request }) => {
  await login(page, 'admin', 'admin', 'admin123');
  await expect(page.getByTestId('total-registered-name')).toHaveText('Registered');
  await expect(page.getByTestId('total-registered-name')).not.toHaveAttribute('title', /rename/i); // not a button

  // Click the title → field → Enter saves → back to the normal box
  await page.getByTestId('total-tshirts-name').click();
  const input = page.getByTestId('total-tshirts-name-input');
  await expect(input).toHaveValue('T-shirts issued');
  await input.fill('Kits given');
  await input.press('Enter');
  await expect(input).toHaveCount(0);
  await expect(page.getByTestId('total-tshirts-name')).toHaveText('Kits given');
  // The Status column uses the same name
  await expect(page.getByTestId('badge-t-shirt').first()).toContainText('Kits given');
  await expect(page.getByTestId('badge-t-shirt').filter({ hasText: 'T-shirts issued' })).toHaveCount(0);

  // Esc cancels without saving
  await page.getByTestId('total-certificates-name').click();
  await page.getByTestId('total-certificates-name-input').fill('Nope');
  await page.getByTestId('total-certificates-name-input').press('Escape');
  await expect(page.getByTestId('total-certificates-name')).toHaveText('Certificates issued');

  // ✓ button saves too; the name is used on the list page; it survives a reload (saved on the server)
  await page.getByTestId('total-certificates-name').click();
  await page.getByTestId('total-certificates-name-input').fill('  Finishers  ');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByTestId('total-certificates-name')).toHaveText('Finishers');
  await page.getByTestId('total-certificates-tile').click();
  await expect(page.getByTestId('list-title')).toContainText('Finishers');
  await expect(page.getByTestId('list-filter')).toContainText('Showing Finishers');
  await page.reload();
  await expect(page.getByTestId('total-tshirts-name')).toHaveText('Kits given');
  await expect(page.getByTestId('total-certificates-name')).toHaveText('Finishers');
  // Clicking the number still opens the list, not the rename field
  await page.getByTestId('total-tshirts-tile').click();
  await expect(page).toHaveURL(/list=tshirts/);
  await expect(page.getByTestId('total-tshirts-name-input')).toHaveCount(0);

  // Empty name → back to the default; volunteers can't rename
  await page.getByTestId('total-tshirts-name').click();
  await page.getByTestId('total-tshirts-name-input').fill('');
  await page.getByTestId('total-tshirts-name-input').press('Enter');
  await expect(page.getByTestId('total-tshirts-name')).toHaveText('T-shirts issued');
  await page.request.put('/api/admin/labels', { data: { certificates: '' } });
  await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
  expect((await request.put('/api/admin/labels', { data: { tshirts: 'x' } })).status()).toBe(403);
});


test('Admin Reg: create, sign in, disable, remove – removed accounts can never sign in', async ({ page, browser }) => {
  const name = `admin${Date.now().toString().slice(-6)}`;
  await login(page, 'admin', 'admin', 'admin123');
  await page.getByRole('button', { name: 'admin reg', exact: true }).click();
  await expect(page).toHaveURL(/tab=admin\+reg|tab=admin%20reg/);
  const me = page.locator('[data-testid="admin-row"][data-username="admin"]');
  await expect(me).toContainText('you');
  await expect(me.getByRole('button')).toHaveCount(0); // can't disable or remove yourself

  // Default passwords are refused for admins
  await page.getByLabel('Username').fill(name);
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Pick a password other than the default ones')).toBeVisible();
  await page.getByLabel('Password').fill('Second-Admin-1');
  await page.getByRole('button', { name: 'Create' }).click();
  const row = page.locator(`[data-testid="admin-row"][data-username="${name}"]`);
  await expect(row).toContainText('Active');
  await expect(row.getByRole('button', { name: 'Remove' })).toHaveCount(0); // only once disabled

  const other = await (await browser.newContext()).request;
  const signIn = () => other.post('/api/auth/login', { data: { username: name, password: 'Second-Admin-1', portal: 'admin' } });
  expect((await signIn()).status()).toBe(200);

  await row.getByRole('button', { name: 'Disable' }).click();
  await expect(row).toContainText('Disabled');
  expect((await signIn()).status()).toBe(401);
  expect((await other.get('/api/admin/participants')).status()).toBe(401); // its open session stops too

  page.once('dialog', (d) => { expect(d.message()).toContain(`"${name}" for good`); d.accept(); });
  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(row).toHaveCount(0);
  expect((await signIn()).status()).toBe(401);

  // Server guards: can't disable yourself; can't remove an enabled account
  const list = await (await page.request.get('/api/admin/admins')).json();
  const self = list.find((a: { username: string }) => a.username === 'admin');
  expect((await page.request.patch(`/api/admin/admins/${self.id}`, { data: { disabled: true } })).status()).toBe(409);
  expect((await page.request.delete(`/api/admin/admins/${self.id}`)).status()).toBe(409);
});

test('Volunteers: a disabled volunteer can be removed and can no longer sign in', async ({ page, browser }) => {
  const name = `vol${Date.now().toString().slice(-6)}`;
  await login(page, 'admin', 'admin', 'admin123');
  await page.getByRole('button', { name: 'volunteers', exact: true }).click();
  await page.getByLabel('Username').fill(name);
  await page.getByLabel('Password').fill('scan-1234');
  await page.getByRole('button', { name: 'Create' }).click();
  const row = page.locator(`[data-testid="volunteer-row"][data-username="${name}"]`);
  await expect(row).toContainText('Active');
  const other = await (await browser.newContext()).request;
  const signIn = () => other.post('/api/auth/login', { data: { username: name, password: 'scan-1234', portal: 'volunteer' } });
  expect((await signIn()).status()).toBe(200);
  await expect(row.getByRole('button', { name: 'Remove' })).toHaveCount(0);
  await row.getByRole('button', { name: 'Disable' }).click();
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(row).toHaveCount(0);
  expect((await signIn()).status()).toBe(401);
  // tab order: Reg form after Duplicates, then Messages, Printer … Vendors after Volunteers, Scratch cards and Advertisements last
  await expect(page.getByRole('navigation').getByRole('button')).toHaveText([/^registrations$/, /^duplicates/, /^reg form$/, /^messages$/, /^printer$/, /^scan points$/, /^volunteers$/, /^vendors$/, /^admin reg$/, /^share link$/, /^scratch cards$/, /^advertisements$/]);
});

test('Volunteers tab: activity at the bottom shows who is present and their check-ins / check-outs', async ({ page, browser, request }) => {
  const name = `act${Date.now().toString().slice(-6)}`;
  await login(page, 'admin', 'admin', 'admin123');
  await page.getByRole('button', { name: 'volunteers', exact: true }).click();
  await page.getByLabel('Username').fill(name);
  await page.getByLabel('Password').fill('scan-1234');
  await page.getByRole('button', { name: 'Create' }).click();
  const card = page.getByTestId('volunteer-activity');
  const row = card.locator(`[data-testid="activity-row"][data-username="${name}"]`);
  await expect(row).toContainText('not seen yet');
  const present = Number(await card.getByTestId('activity-present').innerText().then((t) => t.split('/')[0]));
  const ins = Number(await card.getByTestId('activity-checkins').innerText());
  const outs = Number(await card.getByTestId('activity-checkouts').innerText());

  const vol = (await browser.newContext()).request;
  expect((await vol.post('/api/auth/login', { data: { username: name, password: 'scan-1234', portal: 'volunteer' } })).status()).toBe(200);
  const a = (await apiRegister(request, person())).body.barcode;
  const b = (await apiRegister(request, person())).body.barcode;
  for (const x of [a, b]) expect((await (await vol.post('/api/scan/tshirt', { data: { barcode: x } })).json()).color).toBe('green');
  expect((await (await vol.post('/api/scan/certificate', { data: { barcode: a } })).json()).color).toBe('green');
  expect((await (await vol.post('/api/scan/tshirt', { data: { barcode: a } })).json()).color).not.toBe('green'); // repeat scan: not counted

  await expect(row).not.toContainText('not seen yet', { timeout: 10_000 });
  await expect(row.getByTestId('activity-row-in')).toHaveText('2');
  await expect(row.getByTestId('activity-row-out')).toHaveText('1');
  await expect(card.getByTestId('activity-present')).toContainText(`${present + 1}`);
  await expect(card.getByTestId('activity-checkins')).toHaveText(String(ins + 2));
  await expect(card.getByTestId('activity-checkouts')).toHaveText(String(outs + 1));

  // collapse: a one-line summary, remembered after reload
  await card.getByTestId('activity-toggle').click();
  await expect(row).toHaveCount(0);
  await expect(card.getByTestId('activity-toggle')).toContainText('present ·');
  await page.reload();
  await expect(page.getByTestId('activity-row')).toHaveCount(0);
  await page.getByTestId('activity-toggle').click();
  await expect(row).toBeVisible();

  // Clear: counts start again from 0 (scan log kept); a new scan counts; "Show all again" brings the old counts back
  page.once('dialog', (d) => d.accept());
  await card.getByTestId('activity-clear').click();
  await expect(card.getByTestId('activity-checkins')).toHaveText('0');
  await expect(card.getByTestId('activity-checkouts')).toHaveText('0');
  await expect(card.getByTestId('activity-present')).toContainText('0');
  await expect(row).toContainText('not seen yet');
  await expect(card.getByTestId('activity-since')).toContainText('Counting since');
  expect((await (await vol.post('/api/scan/certificate', { data: { barcode: b } })).json()).color).toBe('green');
  await expect(row.getByTestId('activity-row-out')).toHaveText('1', { timeout: 10_000 });
  await expect(row.getByTestId('activity-row-in')).toHaveText('0');
  await expect(card.getByTestId('activity-checkouts')).toHaveText('1');
  await card.getByTestId('activity-unclear').click();
  await expect(row.getByTestId('activity-row-in')).toHaveText('2');
  await expect(row.getByTestId('activity-row-out')).toHaveText('2');
  await expect(card.getByTestId('activity-unclear')).toHaveCount(0);

  expect((await vol.get('/api/admin/volunteer-activity')).status()).toBe(403); // volunteers can't read it
  expect((await vol.post('/api/admin/volunteer-activity/clear', { data: {} })).status()).toBe(403); // or clear it
});

test('Reg form tab: barcode prefix (up to 5 letters/digits) is used for new barcodes; old barcodes still scan', async ({ page, request, browser }) => {
  const old = await apiRegister(request, person());
  expect(old.body.barcode).toMatch(/^RUN-[A-Z0-9]{8}$/);

  await login(page, 'admin', 'admin', 'admin123');
  await page.getByRole('button', { name: 'reg form', exact: true }).click();
  const box = page.getByTestId('barcode-prefix');
  await expect(box).toHaveValue('RUN');
  await expect(page.getByTestId('barcode-prefix-save')).toBeDisabled();
  await box.fill('m-t9x');
  await expect(box).toHaveValue('MT9X'); // capitals, letters/digits only
  await box.fill('');
  await box.pressSequentially('abcdefg');
  await expect(box).toHaveValue('ABCDE'); // max 5
  await box.fill('');
  await expect(page.getByTestId('barcode-prefix-save')).toBeDisabled();
  await box.fill('expo');
  await expect(page.getByTestId('barcode-prefix-example')).toHaveText('EXPO-7K3QX9MP');
  await page.getByTestId('barcode-prefix-save').click();
  await expect(page.getByTestId('barcode-prefix-msg')).toContainText('EXPO-');
  await page.reload();
  await expect(page.getByTestId('barcode-prefix')).toHaveValue('EXPO');

  const fresh = await apiRegister(request, person());
  expect(fresh.body.barcode).toMatch(/^EXPO-[A-Z0-9]{8}$/);

  // the server checks too; volunteers can't change it
  for (const bad of ['TOOLONG', 'A-B', '']) expect((await page.request.put('/api/admin/barcode-prefix', { data: { prefix: bad } })).status()).toBe(400);
  const vctx = await browser.newContext();
  const vol = await vctx.newPage();
  await login(vol, 'volunteer', 'volunteer1', 'volunteer123');
  await expect(vol.getByRole('link', { name: 'Issue T-Shirt' })).toBeVisible();
  expect((await vol.request.put('/api/admin/barcode-prefix', { data: { prefix: 'X' } })).status()).toBe(403);
  // both the new EXPO- and the earlier RUN- barcode scan fine
  await vol.getByRole('link', { name: 'Issue T-Shirt' }).click();
  await expect(await scan(vol, fresh.body.barcode)).toContainText(/checked in|T-Shirt/i);
  await expect(vol.getByTestId('scan-result')).toHaveAttribute('data-color', 'green');
  await vctx.close();
  const r = await (await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } })).json();
  expect(r.role).toBe('volunteer');
  expect((await (await request.post('/api/scan/tshirt', { data: { barcode: old.body.barcode } })).json()).color).toBe('green');

  expect((await page.request.put('/api/admin/barcode-prefix', { data: { prefix: 'run' } })).ok()).toBe(true); // back to RUN
});

test('Reg form tab: barcode suffix (optional, up to 10 letters/digits) goes after new barcodes, and they scan', async ({ page, request }) => {
  await login(page, 'admin', 'admin', 'admin123');
  await page.getByRole('button', { name: 'reg form', exact: true }).click();
  const box = page.getByTestId('barcode-suffix');
  await expect(box).toHaveValue(''); // none by default
  await expect(page.getByTestId('barcode-prefix-example')).toHaveText('RUN-7K3QX9MP');
  await box.pressSequentially('chennai-2025x');
  await expect(box).toHaveValue('CHENNAI202'); // capitals, letters/digits only, max 10
  await expect(page.getByTestId('barcode-prefix-example')).toHaveText('RUN-7K3QX9MP-CHENNAI202');
  await page.getByTestId('barcode-prefix-save').click();
  await expect(page.getByTestId('barcode-prefix-msg')).toContainText('RUN-…-CHENNAI202');
  await page.reload();
  await expect(page.getByTestId('barcode-suffix')).toHaveValue('CHENNAI202');

  const fresh = await apiRegister(request, person());
  expect(fresh.body.barcode).toMatch(/^RUN-[A-Z0-9]{8}-CHENNAI202$/);
  // the server checks too
  expect((await page.request.put('/api/admin/barcode-prefix', { data: { suffix: 'ABCDEFGHIJK' } })).status()).toBe(400);
  expect((await page.request.put('/api/admin/barcode-prefix', { data: { suffix: 'A-B' } })).status()).toBe(400);
  // it scans (and lower case typed by hand works too)
  await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
  expect((await (await request.post('/api/scan/tshirt', { data: { barcode: fresh.body.barcode.toLowerCase() } })).json()).color).toBe('green');

  // emptied → no suffix again
  await page.getByTestId('barcode-suffix').fill('');
  await expect(page.getByTestId('barcode-prefix-example')).toHaveText('RUN-7K3QX9MP');
  await page.getByTestId('barcode-prefix-save').click();
  await expect(page.getByTestId('barcode-prefix-msg')).toBeVisible();
  expect((await apiRegister(request, person())).body.barcode).toMatch(/^RUN-[A-Z0-9]{8}$/);
});

test('scans are never refused as "too many": 3500 scans from one volunteer in a minute all get an answer', async ({ browser }) => {
  test.setTimeout(120_000);
  const vol = (await browser.newContext()).request;
  expect((await vol.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } })).status()).toBe(200);
  const statuses = new Map<number, number>();
  for (let batch = 0; batch < 35; batch++) {
    const rs = await Promise.all(Array.from({ length: 100 }, (_, i) => vol.post('/api/scan/certificate', { data: { barcode: `NOPE-${batch}-${i}` } })));
    for (const r of rs) statuses.set(r.status(), (statuses.get(r.status()) ?? 0) + 1);
  }
  expect([...statuses.entries()]).toEqual([[200, 3500]]); // every one answered (red "Invalid barcode"), none refused
});

test('installable app: manifest with 192 / 512 icons, start page, standalone; service worker and icons are served', async ({ page, request }) => {
  await page.goto('/volunteer/login');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const m = await (await request.get(href!)).json();
  expect(m).toMatchObject({ name: 'RunPass', start_url: '/volunteer', display: 'standalone' });
  const sizes = m.icons.map((i: { sizes: string }) => i.sizes);
  expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
  expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
  for (const i of m.icons) {
    const r = await request.get(i.src);
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toContain('image/png');
  }
  const sw = await request.get('/sw.js');
  expect(sw.status()).toBe(200);
  expect(await sw.text()).toContain("addEventListener('fetch'");
  expect((await request.get(await page.locator('link[rel="apple-touch-icon"]').getAttribute('href') ?? '')).status()).toBe(200);
});

test('Scan points: choose how many (up to 100), name each, set the order rule – volunteers scan at each one', async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const p = person();
  const reg = await apiRegister(request, p);
  const barcode = reg.body.barcode as string;
  await login(page, 'admin', 'admin', 'admin123');
  await page.getByRole('button', { name: 'scan points', exact: true }).click();
  const rows = page.getByTestId('point-row');
  await expect(rows).toHaveCount(2); // the two built-in ones
  try {
    // rename the two built-in points
    await rows.nth(0).getByTestId('point-name').fill('Check-in');
    await rows.nth(1).getByTestId('point-name').fill('Check-out');
    // "How many?" 2 → 4 adds two at the end
    await page.getByTestId('points-count').fill('4');
    await page.getByTestId('points-count').press('Enter');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(2).getByTestId('point-name')).toHaveValue('Scan point 3');
    await rows.nth(2).getByTestId('point-name').fill('Water station');
    await rows.nth(3).getByTestId('point-name').fill('Medal');
    await rows.nth(3).getByTestId('point-after').selectOption({ label: 'Only after Water station' }); // a new point after another new one
    // same name twice is not allowed
    await rows.nth(3).getByTestId('point-name').fill('check-in');
    await expect(page.getByTestId('points-problem')).toContainText('same name');
    await expect(page.getByTestId('points-save')).toBeDisabled();
    await rows.nth(3).getByTestId('point-name').fill('Medal');
    await page.getByTestId('points-save').click();
    await expect(page.getByTestId('points-msg')).toContainText('4 scan points');

    const pts = await (await page.request.get('/api/scan-points')).json();
    expect(pts.map((x: { name: string }) => x.name)).toEqual(['Check-in', 'Check-out', 'Water station', 'Medal']);
    const water = pts[2].id as string;
    const medal = pts[3].id as string;
    expect(pts[3].after).toBe(water);
    expect(pts[1].after).toBe('tshirt'); // Check-out still only after Check-in
    // totals: Registered + one box per point, with their names
    await expect(page.getByTestId('totals').getByTestId(/^total-.*-tile$/)).toHaveCount(5);
    await expect(page.getByTestId('total-tshirts-name')).toHaveText('Check-in');
    await expect(page.getByTestId(`total-point-${water}-name`)).toHaveText('Water station');

    // the volunteer sees all four, by name
    const vctx = await browser.newContext();
    const vol = await vctx.newPage();
    await login(vol, 'volunteer', 'volunteer1', 'volunteer123');
    await expect(vol.getByTestId('point-tile')).toHaveText([/Check-in/, /Check-out/, /Water station/, /Medal/]);
    // Medal only after Water station
    await vol.getByRole('link', { name: 'Medal' }).click();
    await expect(vol.getByRole('heading', { name: 'Medal' })).toBeVisible();
    await expect(await scan(vol, barcode)).toContainText('Water station not done yet');
    await expect(vol.getByTestId('scan-result')).toHaveAttribute('data-color', 'red');
    await vol.getByRole('link', { name: '← Back' }).click();
    await vol.getByRole('link', { name: 'Water station' }).click();
    await expect(await scan(vol, barcode)).toContainText('Water station ✓');
    await expect(vol.getByTestId('scan-result').first()).toHaveAttribute('data-color', 'green');
    await vol.waitForTimeout(400);
    await expect(await scan(vol, barcode.toLowerCase())).toContainText('Already scanned here');
    await vol.getByRole('link', { name: '← Back' }).click();
    await vol.getByRole('link', { name: 'Medal' }).click();
    await expect(await scan(vol, barcode)).toContainText('Medal ✓');
    // the built-in point still works as before under its new name
    await vol.getByRole('link', { name: '← Back' }).click();
    await vol.getByRole('link', { name: 'Check-in' }).click();
    await expect(await scan(vol, barcode)).toContainText('Entry Made');
    await vctx.close();

    // Admin: counts, the point's own list, the badge in the table
    // (Registrations is a static list — Refresh reloads it before the totals are checked.)
    await page.getByRole('button', { name: 'registrations', exact: true }).click();
    await page.getByTestId('registrations-refresh').click();
    await expect(page.getByTestId(`total-point-${water}`)).toHaveText(/^[1-9]\d*$/);
    await page.getByTestId(`total-point-${water}-tile`).click();
    await expect(page).toHaveURL(new RegExp(`list=${water}`));
    await expect(page.getByTestId('list-title')).toContainText('Water station');
    const row = page.locator(`[data-testid="participant-row"][data-barcode="${barcode}"]`);
    await expect(row.getByTestId(`badge-point-${water}`)).toHaveAttribute('data-on', 'true');
    await expect(row.getByTestId(`badge-point-${medal}`)).toContainText('volunteer1');
    // census: one status per point
    await page.getByRole('button', { name: 'reg form', exact: true }).click();
    await page.getByTestId('census-pick').selectOption({ label: 'Water station Status' });
    await expect(page.locator('[data-testid="census-value"][data-value="Scanned"]')).toBeVisible();

    // remove Medal: its scans are kept, volunteers can't scan there any more
    await page.getByRole('button', { name: 'scan points', exact: true }).click();
    page.once('dialog', (d) => d.accept());
    await rows.nth(3).getByTestId('point-remove').click();
    await expect(rows).toHaveCount(3);
    await page.getByTestId('points-save').click();
    await expect(page.getByTestId('points-msg')).toContainText('3 scan points');
    expect((await (await page.request.get('/api/admin/participants')).json()).find((x: { barcode: string }) => x.barcode === barcode).stamps[medal]).toBeTruthy();
    const v = await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
    expect(v.ok()).toBe(true);
    expect(await (await request.post(`/api/scan/${medal}`, { data: { barcode } })).json()).toEqual({ color: 'red', reason: 'removed' });
    expect((await request.put('/api/admin/scan-points', { data: { points: [{ name: 'X' }] } })).status()).toBe(403); // volunteers can't change them

    // up to 100
    await page.getByTestId('points-count').fill('500');
    await page.getByTestId('points-count').press('Enter');
    await expect(rows).toHaveCount(100);
    await expect(page.getByTestId('points-plus')).toBeDisabled();
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(rows).toHaveCount(3);
    expect((await page.request.put('/api/admin/scan-points', { data: { points: Array.from({ length: 101 }, (_, i) => ({ name: `P${i}` })) } })).status()).toBe(400);
    expect((await page.request.put('/api/admin/scan-points', { data: { points: [] } })).status()).toBe(400);
  } finally {
    // back to the two built-in points with their usual names
    await page.request.put('/api/admin/scan-points', { data: { points: [{ id: 'tshirt', name: 'T-shirts issued' }, { id: 'certificate', name: 'Certificates issued', after: 'tshirt' }] } });
  }
});
