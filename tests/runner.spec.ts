import { formFields } from './form.ts';
import { test, expect, type APIRequestContext, type Browser } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PNG } from 'pngjs';

// The runners' side: own registration form → username / password → personal page (barcode → bib → certificate),
// forgot password, lockout, notifications (in the page, live, and as phone notifications), Google Sheet backup.
const BASE = 'http://localhost:5180';
let seq = 0;
const uid = () => `${Date.now()}${(seq++ % 100).toString().padStart(2, '0')}`;
function person(first = 'Runner') {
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
/** A separate device (own cookies). */
const device = async (browser: Browser) => (await browser.newContext({ baseURL: BASE })).request;
async function volunteerReq(browser: Browser) {
  const v = await device(browser);
  expect((await v.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } })).ok()).toBe(true);
  return v;
}
async function adminReq(browser: Browser) {
  const a = await device(browser);
  expect((await a.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBe(true);
  return a;
}

test('form checks every answer (page and server); Age fills itself from the date of birth', async ({ page, request }) => {
  await page.goto('/register');
  await page.getByTestId('register-submit').click();
  const errors = page.locator('.field-error');
  await expect(errors).toHaveCount(6); // name, phone, date of birth, size, gender, Blood Group (emergency contact is off by default)
  await page.getByLabel('Phone number').fill('98ab40-012345678');
  await expect(page.getByLabel('Phone number')).toHaveValue('9840012345'); // digits only, 10 at most
  const dob = new Date(Date.now() - (30 * 365.25 + 20) * 86_400_000).toISOString().slice(0, 10);
  await page.getByTestId('dob-picker').evaluate((el: HTMLInputElement, v: string) => { const s2 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!; s2.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, dob);
  await expect(page.getByTestId('age')).toHaveValue('30');
  // T-shirt: one choice only
  await page.getByRole('radio', { name: 'S', exact: true }).click();
  await page.getByRole('radio', { name: 'XXL' }).click();
  await expect(page.getByRole('radio', { name: 'XXL' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: 'S', exact: true })).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('radio', { name: 'XS' })).toHaveCount(0);

  // the server checks too
  const p = person();
  const bad = async (patch: Record<string, string>, msg: RegExp) => {
    const r = await request.post('/api/register', { data: { ...p, ...patch } });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(msg);
  };
  await bad({ phone: '12345' }, /Phone number/);
  await bad({ phone: '5840012345' }, /Phone number/); // Indian mobiles start 6–9
  await bad({ dob: '2999-01-01' }, /date of birth/);
  await bad({ dob: '2001-02-30' }, /date of birth/);
  await bad({ tshirtSize: 'XS' }, /T-shirt size/);
  await bad({ gender: 'Something else' }, /gender/);
  // register p first so its phone is in the database (emergency contact is off by default: not required)
  await register(request, p);
  // +91 / 0 in front is fine (a fresh number — p is already registered above)
  const p2 = person();
  const ok = await request.post('/api/register', { data: { ...p2, phone: `+91 ${p2.phone}` } });
  expect(ok.status()).toBe(201);
});

test('registering gives a username (first 3 letters + "_swadeshi", numbered when taken) and a password (5 random digits), copyable', async ({ page, context, request }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const tag = `Q${crypto.randomBytes(2).toString('hex').replace(/\d/g, 'x')}`.slice(0, 3); // a fresh 3-letter start
  const a = person(`${tag}alpha`), b = person(`${tag}beta`), c = person(`${tag}gamma`);
  const base = `${tag.toLowerCase()}_swadeshi`;
  expect((await register(request, a)).username).toBe(base);
  expect((await register(request, b)).username).toBe(`${base}2`);
  const rc = await register(request, c);
  expect(rc.username).toBe(`${base}3`);
  expect(rc.password).toMatch(/^\d{5}$/);
  // the example from the brief
  expect((await register(request, person('Nirmesh'))).username).toMatch(/^nir_swadeshi\d*$/);

  // through the page: credentials shown with Copy / Copy both, and the registration notice
  const d = person('Kavya');
  await page.goto('/register');
  await page.getByLabel('Full name').fill(d.name);
  await page.getByLabel('Phone number').fill(d.phone);
  await page.getByTestId('dob-picker').evaluate((el: HTMLInputElement, v: string) => { const s2 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!; s2.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, d.dob);
  await page.getByRole('radio', { name: 'XL', exact: true }).click();
  await page.getByRole('radio', { name: 'Female', exact: true }).click();
  await page.getByRole('radio', { name: 'O+', exact: true }).click();
  await page.getByTestId('register-submit').click();
  await expect(page.getByTestId('register-notification')).toContainText('Your registration is confirmed. A unique QR code has been created for you – please log in to view it.');
  // credentials first (top), the registration message below them
  const credBox = (await page.getByTestId('credentials').boundingBox())!;
  const noteBox = (await page.getByTestId('register-notification').boundingBox())!;
  expect(credBox.y + credBox.height).toBeLessThanOrEqual(noteBox.y + 1);
  const user = (await page.getByTestId('cred-username').textContent())!;
  const pass = (await page.getByTestId('cred-password').textContent())!;
  expect(user).toMatch(/^kav_swadeshi\d*$/);
  expect(pass).toMatch(/^\d{5}$/);
  await page.getByTestId('copy-username').click();
  await expect(page.getByTestId('copy-username')).toHaveText('✓ Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(user);
  await page.getByTestId('copy-password').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(pass);
  await page.getByTestId('copy-both').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`RunPass login\nUsername: ${user}\nPassword: ${pass}`);
  await expect(page.getByText('Save these in your notes')).toBeVisible();

  // admin sees the new answers, and the export carries them
  const admin = await adminReq(page.context().browser()!);
  const row = (await (await admin.get('/api/admin/participants')).json()).find((x: { username?: string }) => x.username === user);
  expect(row).toMatchObject({ name: d.name, phone: d.phone, dob: d.dob, age: expect.any(Number), tshirtSize: 'XL', gender: 'Female', emergencyName: '', emergencyPhone: '' }); // emergency contact off by default
  expect(row.passwordHash).toBeUndefined(); // not even the hash leaves the server
  expect(JSON.stringify(row)).not.toContain(pass);
});

test('login → personal page with the barcode; 5 wrong passwords lock the account for 15 minutes', async ({ page, browser, request }) => {
  const p = { ...person('Lock'), name: '' };
  p.name = `A. Lock Kumar ${uid().slice(-4)}`; // initial + first + second + third name
  const r = await register(request, p);
  await page.goto('/login');
  await expect(page.getByTestId('forgot-link')).toBeVisible(); // Forgot password? under the login
  await page.getByLabel('Username').fill(r.username);
  await page.getByLabel('Password').fill('000000000');
  await page.getByTestId('runner-login').click();
  await expect(page.getByTestId('login-error')).toHaveText('Username or password is wrong.');
  await page.getByLabel('Password').fill(r.password);
  await page.getByTestId('runner-login').click();
  await expect(page.getByTestId('runner-greeting')).toHaveText(`Hi, ${p.name}`); // the full name, never just the first word
  await expect(page).toHaveURL(/\/me$/);
  await expect(page.locator(`svg[data-barcode="${r.barcode}"]`)).toBeVisible();
  await expect(page.getByTestId('steps').locator('li[data-done="true"]')).toHaveCount(1);
  // the registration message is displayed only below the QR code (no Messages section before check-in),
  // and the Save QR picture button sits just below the QR code itself, above that message
  await expect(page.getByTestId('below-barcode-message')).toContainText('A unique QR code has been created for you');
  await expect(page.getByTestId('messages')).toHaveCount(0);
  const saveBox = (await page.getByTestId('save-qr-picture').boundingBox())!;
  const barcodeSvgBox = (await page.locator('svg[data-barcode]').boundingBox())!;
  const belowMsgBox = (await page.getByTestId('below-barcode-message').boundingBox())!;
  expect(saveBox.y).toBeGreaterThanOrEqual(barcodeSvgBox.y + barcodeSvgBox.height - 1);
  expect(belowMsgBox.y).toBeGreaterThanOrEqual(saveBox.y + saveBox.height - 1);

  // lockout (another device)
  const other = await device(browser);
  for (let i = 0; i < 4; i++) expect((await other.post('/api/runner/login', { data: { username: r.username, password: '111222333' } })).status()).toBe(401);
  const fifth = await other.post('/api/runner/login', { data: { username: r.username, password: '111222333' } });
  expect(fifth.status()).toBe(429);
  expect((await fifth.json()).error).toMatch(/Too many wrong tries. Please wait 15 minutes/);
  const right = await other.post('/api/runner/login', { data: { username: r.username, password: r.password } });
  expect(right.status()).toBe(429); // even the right password waits
  expect((await other.get('/api/runner/me')).status()).toBe(401);
});

test('forgot password: phone + date of birth → username and a NEW password (copyable); wrong details never say if a number is registered; lockout', async ({ page, browser, request }) => {
  const p = person('Forgot');
  const r = await register(request, p);
  await page.goto('/login');
  await page.getByTestId('forgot-link').click();
  await expect(page).toHaveURL(/\/forgot$/);
  await expect(page.getByTestId('forgot-login-as-volunteer')).toBeVisible(); // bottom-most option on the page
  await expect(page.getByTestId('forgot-login-as-volunteer')).toHaveAttribute('href', '/volunteer/login');
  await page.getByLabel('Phone number').fill(p.phone);
  await page.getByTestId('dob-picker').evaluate((el: HTMLInputElement, v: string) => { const s2 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!; s2.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, '1990-01-01');
  await page.getByTestId('forgot-submit').click();
  const wrongMsg = await page.getByTestId('forgot-error').textContent();
  expect(wrongMsg).toMatch(/don't match a registration/);
  await page.getByTestId('dob-picker').evaluate((el: HTMLInputElement, v: string) => { const s2 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!; s2.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, p.dob);
  await page.getByTestId('forgot-submit').click();
  await expect(page.getByTestId('forgot-done')).toBeVisible();
  await expect(page.getByTestId('cred-username')).toHaveText(r.username);
  const fresh = (await page.getByTestId('cred-password').textContent())!;
  expect(fresh).toMatch(/^\d{5}$/);
  await expect(page.getByTestId('copy-both')).toBeVisible();

  const other = await device(browser);
  if (fresh !== r.password) expect((await other.post('/api/runner/login', { data: { username: r.username, password: r.password } })).status()).toBe(401); // old one is gone
  expect((await other.post('/api/runner/login', { data: { username: r.username, password: fresh } })).status()).toBe(200);

  // an unregistered number gets exactly the same answer as a wrong date of birth
  const nobody = await other.post('/api/runner/forgot', { data: { phone: '6000000001', dob: '1990-01-01' } });
  expect(nobody.status()).toBe(400);
  expect((await nobody.json()).error).toBe(wrongMsg);
  // 5 wrong tries for a number → locked, even with the right date of birth
  const q = person('Forgot2');
  await register(request, q);
  for (let i = 0; i < 4; i++) expect((await other.post('/api/runner/forgot', { data: { phone: q.phone, dob: '1980-01-01' } })).status()).toBe(400);
  expect((await other.post('/api/runner/forgot', { data: { phone: q.phone, dob: '1980-01-01' } })).status()).toBe(429);
  expect((await other.post('/api/runner/forgot', { data: { phone: q.phone, dob: q.dob } })).status()).toBe(429);
});

test('check-in by any volunteer → bib number + bib picture appear live; check-out → 4K certificate (PNG + PDF) to download; notifications for each', async ({ page, browser, request }) => {
  const p = person('Finisher');
  const r = await register(request, p);
  await page.goto('/login');
  await page.getByLabel('Username').fill(r.username);
  await page.getByLabel('Password').fill(r.password);
  await page.getByTestId('runner-login').click();
  await expect(page.getByTestId('my-barcode')).toBeVisible();
  // the registration message sits below the QR code; the "Show this QR code…" instruction stays above it
  await expect(page.getByTestId('below-barcode-message')).toContainText('A unique QR code has been created for you');
  await expect(page.getByTestId('my-barcode')).toContainText('Show this QR code at check-in');
  const rpMsgBox = (await page.getByTestId('below-barcode-message').boundingBox())!;
  const bcSvgBox = (await page.getByTestId('my-barcode').locator('svg[data-barcode]').boundingBox())!;
  expect(rpMsgBox.y).toBeGreaterThanOrEqual(bcSvgBox.y + bcSvgBox.height - 1);
  await expect(page.getByTestId('bib-card')).toHaveCount(0);
  expect((await page.request.get('/api/runner/bib.png')).status()).toBe(404);
  expect((await page.request.get('/api/runner/certificate.png')).status()).toBe(404);

  // volunteer2 checks them in – the open page updates by itself
  const vol = await device(browser);
  await vol.post('/api/auth/login', { data: { username: 'volunteer2', password: 'volunteer123', portal: 'volunteer' } });
  expect((await (await vol.post('/api/scan/tshirt', { data: { barcode: r.barcode } })).json()).color).toBe('green');
  await expect(page.getByTestId('toast')).toContainText('You have been checked in. Your BIB NUMBER is ready – kindly collect it at the bib counter.', { timeout: 8000 });
  const bib = Number(await page.getByTestId('bib-number').textContent());
  expect(bib).toBeGreaterThanOrEqual(1001);
  await expect(page.getByTestId('bib-image')).toBeVisible();
  // after check-in: registration message stays below the barcode; the check-in message is only below the bib number
  await expect(page.getByTestId('below-barcode-message')).toContainText('A unique QR code has been created for you');
  await expect(page.getByTestId('below-bib-message')).toContainText('You have been checked in. Your BIB NUMBER is ready');
  const bbMsgBox = (await page.getByTestId('below-bib-message').boundingBox())!;
  const bibCardBox = (await page.getByTestId('bib-card').boundingBox())!;
  expect(bbMsgBox.y).toBeGreaterThanOrEqual(bibCardBox.y + bibCardBox.height - 1);
  await expect(page.locator('[data-testid="notification"][data-kind="checkin"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="notification"][data-kind="registered"]')).toHaveCount(0);
  await expect(page.getByTestId('messages')).toHaveCount(0);
  const bibPng = await page.request.get('/api/runner/bib.png');
  expect(bibPng.headers()['content-type']).toContain('image/png');
  const bibImg = PNG.sync.read(await bibPng.body());
  expect([bibImg.width, bibImg.height]).toEqual([1200, 1500]);

  // check-out
  expect((await (await vol.post('/api/scan/certificate', { data: { barcode: r.barcode } })).json()).color).toBe('green');
  await expect(page.getByTestId('toast')).toContainText('Congratulations on completing the run! Your CERTIFICATE is ready – please download and keep it as a memento of your achievement.', { timeout: 8000 });
  await expect(page.getByTestId('certificate-image')).toBeVisible();
  // after check-out the check-out message is displayed only below the certificate
  await expect(page.getByTestId('below-certificate-message')).toContainText('CERTIFICATE is ready');
  await expect(page.locator('[data-testid="notification"][data-kind="checkout"]')).toHaveCount(0);
  await expect(page.getByTestId('messages')).toHaveCount(0);
  const coMsgBox = (await page.getByTestId('below-certificate-message').boundingBox())!;
  const certBox = (await page.getByTestId('certificate-card').boundingBox())!;
  expect(coMsgBox.y).toBeGreaterThanOrEqual(certBox.y + certBox.height - 1);
  await expect(page.getByTestId('steps').locator('li[data-done="true"]')).toHaveCount(3);
  const [png] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-png').click()]);
  expect(png.suggestedFilename()).toMatch(/^certificate-finisher-.*\.png$/);
  const cert = PNG.sync.read(fs.readFileSync((await png.path())!));
  expect(Math.max(cert.width, cert.height)).toBe(3840); // 4K, in the shape of the certificate paper (Printer page)
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-pdf').click()]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
  expect(fs.readFileSync((await pdf.path())!).subarray(0, 5).toString()).toBe('%PDF-');

  // the notification list: newest first, the exact words
  const me = await (await page.request.get('/api/runner/me')).json();
  expect(me.bib).toBe(bib);
  expect(me.notifications.map((n: { kind: string }) => n.kind)).toEqual(['checkout', 'checkin', 'registered']);
  expect(me.notifications[1].body).toBe('You have been checked in. Your BIB NUMBER is ready – kindly collect it at the bib counter.');
  // another runner can't see these pictures
  const stranger = await device(browser);
  expect((await stranger.get('/api/runner/certificate.png')).status()).toBe(401);
});

test('bib numbers go in check-in order (not registration order); the admin can check in / out by hand', async ({ page, browser, request }) => {
  const first = await register(request, person('Early'));
  const second = await register(request, person('Late'));
  const vol = await volunteerReq(browser);
  await vol.post('/api/scan/tshirt', { data: { barcode: second.barcode } }); // registered later, checked in first
  await vol.post('/api/scan/tshirt', { data: { barcode: first.barcode } });
  const admin = await adminReq(browser);
  const all = await (await admin.get('/api/admin/participants')).json();
  const num = (b: string) => all.find((x: { barcode: string }) => x.barcode === b).printNumber as number;
  expect(num(first.barcode)).toBe(num(second.barcode) + 1);

  // by hand from Registrations (row menu)
  const p = person('Desk');
  const r = await register(request, p);
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Search registrations').fill(r.username);
  const row = page.locator(`[data-testid="participant-row"][data-barcode="${r.barcode}"]`);
  await expect(row.getByTestId('row-username')).toHaveText(r.username);
  await expect(row.getByTestId('row-details')).toContainText(/Age \d+ · Female/); // the row shows size · age · gender
  await row.getByTestId('row-menu').click();
  await expect(page.getByTestId('row-checkout')).toHaveCount(0); // not before check-in
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('row-checkin').click();
  await expect(row.getByTestId('badge-t-shirt')).toHaveAttribute('data-on', 'true', { timeout: 8000 });
  await expect(row.getByTestId('print-number')).toBeVisible();
  await row.getByTestId('row-menu').click();
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('row-checkout').click();
  await expect(row.getByTestId('badge-certificate')).toHaveAttribute('data-on', 'true', { timeout: 8000 });
  const runner = await device(browser);
  await runner.post('/api/runner/login', { data: { username: r.username, password: r.password } });
  const me = await (await runner.get('/api/runner/me')).json();
  expect(me.notifications.map((n: { kind: string }) => n.kind)).toEqual(['checkout', 'checkin', 'registered']);

  // help desk: a new password (the old one stops working, the runner is signed out)
  page.once('dialog', (d) => { expect(d.message()).toContain('old password stops working'); d.accept(); });
  await row.getByTestId('row-new-login').click();
  await expect(page.getByTestId('credentials-dialog')).toBeVisible();
  const fresh = (await page.getByTestId('credentials-dialog').getByTestId('cred-password').textContent())!;
  expect((await runner.get('/api/runner/me')).status()).toBe(401);
  expect((await runner.post('/api/runner/login', { data: { username: r.username, password: fresh } })).status()).toBe(200);
  // volunteers can't do any of this
  expect((await vol.post(`/api/admin/participants/${all[0].id}/login`)).status()).toBe(403);
  expect((await vol.post(`/api/admin/participants/${all[0].id}/scan/tshirt`)).status()).toBe(403);
});

/** RFC 8291 decryption, as the browser does it – proves the message is readable only with the browser's keys. */
function decryptPush(body: Buffer, ua: crypto.ECDH, auth: Buffer) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const data = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, info, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}

test('phone notifications: the runner turns them on, check-in / check-out send an encrypted, signed Web Push', async ({ browser, request }) => {
  const got: { headers: http.IncomingHttpHeaders; body: Buffer }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { got.push({ headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(201).end(); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = (server.address() as AddressInfo).port;
    const p = person('Pushy');
    const r = await register(request, p);
    const runner = await device(browser);
    await runner.post('/api/runner/login', { data: { username: r.username, password: r.password } });
    const me = await (await runner.get('/api/runner/me')).json();
    expect(me.pushOn).toBe(false);
    const ua = crypto.createECDH('prime256v1');
    ua.generateKeys();
    const auth = crypto.randomBytes(16);
    const sub = { endpoint: `http://127.0.0.1:${port}/push/abc`, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
    // only real push services are accepted (no posting to any address a browser hands us)
    expect((await runner.post('/api/runner/push', { data: { subscription: { ...sub, endpoint: 'https://evil.example.com/x' } } })).status()).toBe(400);
    expect((await runner.post('/api/runner/push', { data: { subscription: sub } })).ok()).toBe(true);
    expect((await (await runner.get('/api/runner/me')).json()).pushOn).toBe(true);

    const vol = await volunteerReq(browser);
    await vol.post('/api/scan/tshirt', { data: { barcode: r.barcode } });
    await expect.poll(() => got.length, { timeout: 8000 }).toBe(1);
    const h = got[0].headers;
    expect(h['content-encoding']).toBe('aes128gcm');
    const [, jwt, key] = String(h.authorization).match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(key).toBe(me.pushKey);
    // the signature checks out with the public key the page was given
    const [hd, cl, sig] = jwt.split('.');
    const pub = Buffer.from(key, 'base64url');
    const verifyKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
    expect(crypto.verify('sha256', Buffer.from(`${hd}.${cl}`), { key: verifyKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(cl, 'base64url').toString()).aud).toBe(`http://127.0.0.1:${port}`);
    expect(decryptPush(got[0].body, ua, auth)).toEqual({ title: 'Your BIB NUMBER is ready', body: 'You have been checked in. Your BIB NUMBER is ready – kindly collect it at the bib counter.', url: '/me', tag: 'checkin' });

    await vol.post('/api/scan/certificate', { data: { barcode: r.barcode } });
    await expect.poll(() => got.length, { timeout: 8000 }).toBe(2);
    expect(decryptPush(got[1].body, ua, auth).body).toBe('Congratulations on completing the run! Your CERTIFICATE is ready – please download and keep it as a memento of your achievement.');
  } finally {
    server.close();
  }
});

test('messages category: admin edits the runner message texts; registration, check-in and duplicate attempts use them', async ({ page, browser, request }) => {
  const admin = await adminReq(browser);
  const before = await (await admin.get('/api/admin/messages')).json();
  try {
    // through the admin UI: Messages tab, edit two texts, Save
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'messages' }).click();
    await page.getByLabel('Registration message').fill('Welcome {name}! Your barcode is *{barcode}*.');
    await page.getByLabel('Check-in message').fill('Hi {name}! Bib *{bib}* ready, size {size}.');
    await expect(page.getByTestId('preview-checkin')).toContainText('Bib 1001 ready');
    await page.getByTestId('msg-text-size').selectOption('xl'); // message text size is set here, in Messages
    await page.getByRole('button', { name: 'Save messages' }).click();
    await expect(page.getByTestId('messages-status')).toContainText('Saved');

    // a new registration gets the custom welcome text, frozen onto their notification
    const p = person('Msg');
    const r = await register(request, p);
    const runner = await device(browser);
    expect((await runner.post('/api/runner/login', { data: { username: r.username, password: r.password } })).status()).toBe(200);
    const me = await (await runner.get('/api/runner/me')).json();
    expect(me.notifications[0]).toMatchObject({ kind: 'registered', body: `Welcome ${p.name}! Your barcode is *${r.barcode}*.` });
    expect(me.messageTextSize).toBe('xl');

    // on the runner page the message body uses the size picked in Admin → Messages (xl = 18px)
    const runnerPage = await browser.newPage();
    await runnerPage.goto('/login');
    await runnerPage.getByLabel('Username').fill(r.username);
    await runnerPage.getByLabel('Password').fill(r.password);
    await runnerPage.getByTestId('runner-login').click();
    await expect(runnerPage.getByTestId('below-barcode-message')).toContainText(`Welcome ${p.name}!`);
    expect(await runnerPage.getByTestId('below-barcode-message').locator('p').last().evaluate((el) => getComputedStyle(el).fontSize)).toBe('18px');
    await runnerPage.close();

    // the same backend message renders in the runner's chosen language when asked for it
    // (give it a Tamil version first: the English edit above cleared the stale default translation)
    const curTemplates = (await (await admin.get('/api/admin/messages')).json()).templates;
    await admin.put('/api/admin/messages', { data: { ...curTemplates, barcode: { en: curTemplates.barcode.en, ta: 'வணக்கம் {name}! உங்கள் பார்கோடு *{barcode}*.', hi: '' } } });
    const taMe = await (await runner.get('/api/runner/me', { headers: { 'x-runpass-lang': 'ta' } })).json();
    expect(taMe.notifications.find((n: { kind: string }) => n.kind === 'registered').body).toContain('பார்கோடு');

    // check-in uses the custom check-in text with bib + size filled in
    const vol = await volunteerReq(browser);
    expect((await (await vol.post('/api/scan/tshirt', { data: { barcode: r.barcode } })).json()).color).toBe('green');
    const me2 = await (await runner.get('/api/runner/me')).json();
    expect(me2.notifications[0]).toMatchObject({ kind: 'checkin', body: `Hi ${p.name}! Bib *${me2.bib}* ready, size M.` });

    // registering again with the same phone: the registered runner gets the duplicate message
    await request.post('/api/register', { data: { ...person('MsgDup'), phone: p.phone } });
    await expect.poll(async () => (await (await runner.get('/api/runner/me')).json()).notifications[0]?.kind).toBe('duplicate');
    const me3 = await (await runner.get('/api/runner/me')).json();
    expect(me3.notifications[0].title).toBe('Already registered');
    expect(me3.notifications[0].body).toContain(r.barcode);

    // the registration message cannot be saved empty
    const bad = await admin.put('/api/admin/messages', { data: { ...before.templates, barcode: '   ' } });
    expect(bad.status()).toBe(400);
    expect((await bad.json()).error).toContain('cannot be empty');
  } finally {
    await admin.put('/api/admin/messages', { data: { ...before.templates, textSize: before.textSize ?? 'm' } });
  }
});

test('messages auto-translate: a blank Tamil/Hindi version is translated from the English text and stored', async ({ browser, request }) => {
  // fake MyMemory endpoint (RUNPASS_MT_BASE_URL in playwright.config): echoes a marker, keeps {placeholders}
  const mt = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://localhost');
    const q = u.searchParams.get('q') ?? '';
    const lang = (u.searchParams.get('langpair') ?? 'en|ta').split('|')[1] ?? 'ta';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ responseData: { translatedText: `AUTO-${lang.toUpperCase()}:${q}` }, responseStatus: 200, quotaFinished: false }));
  });
  await new Promise<void>((resolve) => mt.listen(4199, '127.0.0.1', resolve));
  const admin = await adminReq(browser);
  const before = await (await admin.get('/api/admin/messages')).json();
  try {
    // English only: Tamil/Hindi are blank, so saving auto-translates them and stores the result
    const saved = await (await admin.put('/api/admin/messages', { data: { ...before.templates, barcode: { en: 'Hello {name}, your code is *{barcode}*.', ta: '', hi: '' } } })).json();
    expect(saved.templates.barcode.ta).toContain('AUTO-TA:');
    expect(saved.templates.barcode.ta).toContain('{name}'); // placeholders survive translation
    expect(saved.templates.barcode.hi).toContain('AUTO-HI:');

    // a new registration gets the auto-translated variants on the success screen payload…
    const p = person('AutoTr');
    const r = await register(request, p);
    expect(JSON.stringify(r)).toContain('AUTO-TA:');
    // …and the runner page renders them when Tamil is picked
    const runner = await device(browser);
    expect((await runner.post('/api/runner/login', { data: { username: r.username, password: r.password } })).status()).toBe(200);
    const taMe = await (await runner.get('/api/runner/me', { headers: { 'x-runpass-lang': 'ta' } })).json();
    const body = taMe.notifications.find((n: { kind: string }) => n.kind === 'registered').body as string;
    expect(body).toContain('AUTO-TA:');
    expect(body).toContain(p.name);
    expect(body).toContain(r.barcode);
    expect(body).not.toContain('__RP_PH_');
  } finally {
    await admin.put('/api/admin/messages', { data: before.templates });
    await new Promise<void>((resolve) => mt.close(() => resolve()));
  }
});

test('older runners with no messages get their milestone messages backfilled when they open their page', async ({ page, browser }) => {
  // seeded participant #21 (index 20): checked in and finished long ago, but never had any messages
  const runner = await device(browser);
  const forgot = await runner.post('/api/runner/forgot', { data: { phone: '9840010020', dob: '1990-03-10' } });
  expect(forgot.status()).toBe(200);
  const { username, password } = await forgot.json();
  expect((await runner.post('/api/runner/login', { data: { username, password } })).status()).toBe(200);
  const me = await (await runner.get('/api/runner/me')).json();
  expect(me.notifications.map((n: { kind: string }) => n.kind)).toEqual(['checkout', 'checkin', 'registered']);
  expect(me.notifications[2].body).toContain('A unique QR code has been created for you');
  const again = await (await runner.get('/api/runner/me')).json();
  expect(again.notifications).toHaveLength(3); // persisted once — no duplicates on later visits

  // …and each displayed below its item: registration below the barcode, check-in below the bib, check-out below the certificate
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByTestId('runner-login').click();
  await expect(page.getByTestId('below-certificate-message')).toContainText('CERTIFICATE is ready');
  await expect(page.getByTestId('below-bib-message')).toContainText('You have been checked in');
  await expect(page.getByTestId('below-barcode-message')).toContainText('A unique QR code has been created for you');
  await expect(page.getByTestId('messages')).toHaveCount(0);
});

test('Google Sheet backup: off until connected; then every registration is posted as a row; failures retry', async ({ browser, request }) => {
  const rows: unknown[][] = [];
  let fail = true;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (fail) return res.writeHead(500).end('nope');
      const j = JSON.parse(body);
      rows.push(...j.rows);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, added: j.rows.length }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const admin = await adminReq(browser);
  try {
    const port = (server.address() as AddressInfo).port;
    const cfg = await (await admin.get('/api/admin/runner-page')).json();
    expect(cfg.backup.enabled).toBe(false);
    expect(cfg.script).toContain('function doPost(e)');
    expect((await admin.put('/api/admin/sheet-backup', { data: { enabled: true } })).status()).toBe(400); // no address yet
    expect((await admin.put('/api/admin/sheet-backup', { data: { url: 'https://example.com/exec' } })).status()).toBe(400); // only script.google.com
    expect((await admin.put('/api/admin/sheet-backup', { data: { url: `http://127.0.0.1:${port}/macros/s/x/exec`, enabled: true } })).ok()).toBe(true);

    const p = person('Backup');
    const r = await register(request, p);
    await expect.poll(async () => (await (await admin.get('/api/admin/runner-page')).json()).backup.lastError ?? '', { timeout: 8000 }).toContain('500');
    fail = false; // the Sheet is back – tried again by itself
    await expect.poll(() => rows.some((x) => x[1] === p.name), { timeout: 10_000 }).toBe(true);
    const row = rows.find((x) => x[1] === p.name)!;
    expect(row.slice(1)).toEqual([p.name, p.phone, p.dob, expect.any(Number), 'M', p.gender, '', '', r.barcode, r.username]); // emergency contact off by default
    const st = (await (await admin.get('/api/admin/runner-page')).json()).backup;
    expect(st.lastError).toBeUndefined();
    // a name starting with = can't become a formula in the Sheet
    const evil = { ...person('Evil'), name: '=HYPERLINK("x")' };
    await register(request, evil);
    await expect.poll(() => rows.some((x) => x[1] === `'=HYPERLINK("x")`), { timeout: 8000 }).toBe(true);
  } finally {
    await admin.put('/api/admin/sheet-backup', { data: { enabled: false, url: '' } });
    server.close();
  }
});

test('Reg form tab: event name, bib start; shows the Printer certificate design (no wording / logo of its own); settings validated', async ({ page }) => {
  await page.goto('/admin?tab=reg+form');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  // the registration link / QR card was removed from this tab (it lives in the Share link tab now)
  await expect(page.getByTestId('form-link')).toHaveCount(0);
  await expect(page.getByTestId('form-qr')).toHaveCount(0);
  await expect(page.getByTestId('form-poster')).toHaveCount(0);

  await expect(page.getByTestId('rp-bibFrom')).toHaveValue('1001');
  await page.getByTestId('rp-eventName').fill('Swadeshi 5K 2026');
  await page.getByTestId('rp-subHeading').fill('Run for Swadeshi');
  for (const gone of ['rp-certificateTitle', 'rp-certificateLine', 'rp-signName', 'rp-signRole', 'rp-logo']) await expect(page.getByTestId(gone)).toHaveCount(0);
  await page.getByTestId('rp-save').click();
  await expect(page.getByTestId('rp-msg')).toContainText('Saved');
  expect((await (await page.request.get('/api/admin/runner-page')).json()).settings.subHeading).toBe('Run for Swadeshi');
  await expect(page.getByTestId('rp-cert-preview')).toBeVisible();
  const cert = PNG.sync.read(await (await page.request.get('/api/admin/runner-page/certificate-preview.png')).body());
  expect(Math.max(cert.width, cert.height)).toBe(3840);
  await expect(page.getByTestId('rp-edit-certificate')).toHaveAttribute('href', '/admin?tab=printer');
  expect(await (await page.request.get('/api/event')).json()).toMatchObject({ eventName: 'Swadeshi 5K 2026' });
  // the register page always reads Swadeshi Run
  await page.goto('/register');
  await expect(page.getByText('Swadeshi Run · Registration')).toBeVisible();

  for (const bad of [{ eventName: '' }, { bibFrom: 0 }, { eventName: 'x'.repeat(61) }]) {
    expect((await page.request.put('/api/admin/runner-page', { data: bad })).status()).toBe(400);
  }
  const ok = await (await page.request.put('/api/admin/runner-page', { data: { eventName: '5 km Run', logo: 'x', certificateTitle: 'y' } })).json();
  expect(ok.settings).toMatchObject({ eventName: '5 km Run', bibFrom: 1001 }); // old certificate wording / logo are not kept

  // registration header: two admin text fields (heading + description) appear on the form,
  // and the single advertisement banner sits between Gender and Emergency contact
  await page.goto('/admin?tab=reg+form');
  await page.getByTestId('rp-regHeading').fill('Karyalaya');
  await page.getByTestId('rp-regDescription').fill('10 Kms');
  await page.getByTestId('rp-regDescription-add').click();
  await page.getByTestId('rp-regDescription').nth(1).fill('21 Kms');
  await page.getByTestId('rp-save').click();
  await expect(page.getByTestId('rp-msg')).toContainText('Saved');
  expect(await (await page.request.get('/api/event')).json()).toMatchObject({ heading: 'Karyalaya', description: '10 Kms', descriptions: ['10 Kms', '21 Kms'] });
  await page.goto('/register');
  await expect(page.getByTestId('reg-heading')).toHaveText('Karyalaya · Registration');
  await expect(page.getByTestId('reg-description')).toContainText('10 Kms');
  await expect(page.getByTestId('reg-description')).toContainText('21 Kms');
  await expect(page.getByTestId('ad-bar')).toBeVisible();
  await expect(page.getByTestId('ad-bar-top')).toHaveCount(0);
  await expect(page.getByTestId('ad-bar-bottom')).toHaveCount(0);
  const genderBox = await page.getByRole('radio', { name: 'Female', exact: true }).boundingBox();
  const adBox = await page.getByTestId('ad-bar').boundingBox();
  expect(Math.round(adBox!.height)).toBe(368); // +15% more overall: was 320px (308px image + 6px glass rim top/bottom), now 356px image + rim
  expect(adBox!.y).toBeGreaterThanOrEqual(genderBox!.y + genderBox!.height - 1);
  await expect(page.locator('fieldset')).toHaveCount(0); // emergency contact is off by default
});

test('certificate uploaded in Printer → Bib & certificate: runners get that design, with their name where the name field is placed', async ({ browser, request }) => {
  const a = await adminReq(browser);
  const before = await (await a.get('/api/admin/print')).json();
  const L = before.settings.exitLayout ?? before.settings.layout;
  const W = L.paperWidthMm as number, H = L.paperHeightMm as number;
  // a plain blue design, so the test can tell it apart from the built-in cream certificate
  const design = new PNG({ width: 400, height: 300 });
  for (let i = 0; i < design.data.length; i += 4) design.data.set([30, 90, 200, 255], i);
  const name = { id: 'name', kind: 'name', enabled: true, xMm: W / 2, yMm: H * 0.4, align: 'center', fontPt: 36, bold: true, color: '#ffffff', widthMm: 0, heightMm: 0, showText: false, whiteBox: false, text: '' };
  try {
    expect((await a.post('/api/admin/print/template/image?for=exit', { headers: { 'content-type': 'image/png' }, data: PNG.sync.write(design) })).ok()).toBe(true);
    expect((await a.put('/api/admin/print/template', { data: { exitElements: [name] } })).ok()).toBe(true);
    expect((await (await a.get('/api/admin/runner-page')).json()).uploadedCertificate).toBe(true);

    const p = person('Designed');
    const r = await register(request, p);
    const vol = await volunteerReq(browser);
    await vol.post('/api/scan/tshirt', { data: { barcode: r.barcode } });
    await vol.post('/api/scan/certificate', { data: { barcode: r.barcode } });
    const runner = await device(browser);
    expect((await runner.post('/api/runner/login', { data: { username: r.username, password: r.password } })).ok()).toBe(true);
    const res = await runner.get('/api/runner/certificate.png');
    expect(res.headers()['content-type']).toContain('image/png');
    const img = PNG.sync.read(await res.body());
    // the paper's shape from the Printer page, longest side 4K
    expect(Math.max(img.width, img.height)).toBe(3840);
    expect(Math.abs(img.width / img.height - W / H)).toBeLessThan(0.01);
    const px = (x: number, y: number) => { const i = (y * img.width + x) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
    expect(px(10, 10)).toEqual([30, 90, 200]); // the uploaded design is the background
    // the name is drawn in its field: white text from 40 % down (a long name shrinks to fit, centred on its line), nothing white near the bottom
    const whiteIn = (y0: number, y1: number) => { let n = 0; for (let y = y0; y < y1; y += 2) for (let x = 0; x < img.width; x += 2) { const [R, G, B] = px(x, y); if (R > 200 && G > 200 && B > 200) n++; } return n; };
    const y40 = Math.round(img.height * 0.4);
    expect(whiteIn(y40, Math.round(img.height * 0.8))).toBeGreaterThan(500);
    expect(whiteIn(0, Math.round(img.height * 0.35))).toBe(0);
    expect(whiteIn(Math.round(img.height * 0.85), img.height)).toBe(0);
    // the PDF holds the same design
    const pdf = await runner.get('/api/runner/certificate.pdf');
    expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
    // the page shows it as two layers: the design (the same for everyone, no name) + this runner's strip, where the name field is
    const view = await (await runner.get('/api/runner/certificate-view.json')).json();
    expect(view.layered).toBe(true);
    expect(Math.max(view.width, view.height)).toBe(1600);
    expect(view.box.y / view.height).toBeGreaterThan(0.3); // the name sits from 40 % down (shrunk names a bit lower)
    expect(view.box.y / view.height).toBeLessThan(0.8);
    const bgRes = await runner.get(view.background);
    expect(bgRes.headers()['content-type']).toContain('image/jpeg');
    const topRes = await runner.get(view.top);
    const top = PNG.sync.read(await topRes.body());
    expect([top.width, top.height]).toEqual([view.box.w, view.box.h]);
    expect(top.data.some((v, i) => i % 4 === 3 && v > 200)).toBe(true); // the name is in the strip
    expect((await runner.get(view.top, { headers: { 'if-none-match': topRes.headers().etag } })).status()).toBe(304);
    const other = await device(browser); // a runner who is not logged in gets nothing
    expect((await other.get('/api/runner/certificate-view.json')).status()).toBe(401);
    // the Reg form preview shows it too
    const prev = PNG.sync.read(await (await a.get('/api/admin/runner-page/certificate-preview.png')).body());
    expect(Math.max(prev.width, prev.height)).toBe(3840);

    // design removed → still the Printer certificate (plain paper with the name), never another design
    await a.delete('/api/admin/print/template/image?for=exit');
    expect((await (await a.get('/api/admin/runner-page')).json()).uploadedCertificate).toBe(false);
    const back = PNG.sync.read(await (await runner.get('/api/runner/certificate.png')).body());
    expect(Math.abs(back.width / back.height - W / H)).toBeLessThan(0.01);
    expect([back.data[0], back.data[1], back.data[2]]).toEqual([255, 255, 255]);
  } finally {
    await a.put('/api/admin/print/template', { data: { enabled: before.template.enabled, exitElements: before.template.exitElements } });
    await a.delete('/api/admin/print/template/image?for=exit');
  }
});

test('certificate: a long name in an oversized name field shrinks to stay on the paper; Reg form shows the Printer paper and design', async ({ page, browser, request }) => {
  const a = await adminReq(browser);
  const before = await (await a.get('/api/admin/print')).json();
  const L = before.settings.exitLayout ?? before.settings.layout;
  const W = L.paperWidthMm as number;
  // a field stretched far past the paper with a huge font – like dragging the corner too far in the editor
  const name = { id: 'name', kind: 'name', enabled: true, xMm: W / 2, yMm: 5, align: 'center', fontPt: 300, bold: true, color: '#000000', widthMm: Math.min(1000, W * 3), heightMm: 0, showText: false, whiteBox: false, text: '' };
  try {
    expect((await a.put('/api/admin/print/template', { data: { exitElements: [name] } })).ok()).toBe(true);
    const p = { ...person('Long'), name: '' };
    p.name = `Venkatasubramanian Ramachandran Krishnamoorthy ${uid().slice(-3)}`;
    const r = await register(request, p);
    const vol = await volunteerReq(browser);
    await vol.post('/api/scan/tshirt', { data: { barcode: r.barcode } });
    await vol.post('/api/scan/certificate', { data: { barcode: r.barcode } });
    const runner = await device(browser);
    await runner.post('/api/runner/login', { data: { username: r.username, password: r.password } });
    const img = PNG.sync.read(await (await runner.get('/api/runner/certificate.png')).body());
    const darkInColumn = (x: number) => { for (let y = 0; y < img.height; y++) { const i = (y * img.width + x) * 4; if (img.data[i] < 128) return true; } return false; };
    expect(darkInColumn(0) || darkInColumn(1) || darkInColumn(img.width - 1) || darkInColumn(img.width - 2)).toBe(false); // nothing cut off at the edges
    let dark = 0;
    for (let x = 0; x < img.width; x += 4) if (darkInColumn(x)) dark++;
    expect(dark).toBeGreaterThan(img.width / 4 / 3); // ...but the name is still drawn, large

    await page.goto('/admin?tab=reg+form');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('rp-cert-paper')).toContainText(`${L.paperWidthMm} × ${L.paperHeightMm} mm`);
    const prev = PNG.sync.read(await (await a.get('/api/admin/runner-page/certificate-preview.png')).body());
    expect(Math.abs(prev.width / prev.height - L.paperWidthMm / L.paperHeightMm)).toBeLessThan(0.01); // the Printer page's paper shape
  } finally {
    await a.put('/api/admin/print/template', { data: { exitElements: before.template.exitElements } });
  }
});

test('scratch cards: admin uploads images + phone, a random card lands on /me and scratching reveals it for good', async ({ page, browser, request }) => {
  const p = person('Scratch');
  const r = await register(request, p);
  const admin = await adminReq(browser);
  const prizePng = (() => { const im = new PNG({ width: 16, height: 16 }); for (let n = 0; n < im.data.length; n += 4) im.data.set([18, 183, 106, 255], n); return PNG.sync.write(im); })();
  const productPng = (() => { const im = new PNG({ width: 400, height: 300 }); for (let n = 0; n < im.data.length; n += 4) im.data.set([238, 122, 32, 255], n); return PNG.sync.write(im); })();
  try {
    // through the admin UI: two cards stacked one below the other, image uploads, then Save
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'scratch cards' }).click();
    await page.getByTestId('scratch-add').click();
    await page.getByTestId('scratch-image').first().setInputFiles({ name: 'prize.png', mimeType: 'image/png', buffer: prizePng });
    await expect(page.getByTestId('scratch-image-preview').first()).toBeVisible();
    await page.getByTestId('scratch-phone').first().fill('+91 98400 12345');
    // one vendor field per card, at the top under the phone number — not one per product
    await expect(page.getByTestId('scratch-vendor').first()).toBeVisible();
    await expect(page.getByTestId('scratch-product-vendor')).toHaveCount(0);
    for (let n = 0; n < 3; n++) {
      await page.getByTestId('scratch-product-image').nth(n).setInputFiles({ name: `product${n}.png`, mimeType: 'image/png', buffer: productPng });
      await expect(page.getByTestId('scratch-product-preview').nth(n)).toBeVisible();
    }
    await page.getByTestId('scratch-add').click();
    await page.getByTestId('scratch-image').nth(1).setInputFiles({ name: 'prize2.png', mimeType: 'image/png', buffer: prizePng });
    await page.getByTestId('scratch-phone').nth(1).fill('9876543210');
    for (let n = 0; n < 3; n++) {
      await page.getByTestId('scratch-product-image').nth(3 + n).setInputFiles({ name: `product-b${n}.png`, mimeType: 'image/png', buffer: productPng });
      await expect(page.getByTestId('scratch-product-preview').nth(3 + n)).toBeVisible();
    }
    await page.getByTestId('scratch-save').click();
    await expect(page.getByText(/Saved — runners see their scratch card/)).toBeVisible({ timeout: 5000 });
    const cards = (await (await admin.get('/api/admin/scratch')).json()).cards;
    expect(cards).toHaveLength(2);
    expect(cards.every((c: { imageDataUrl?: string }) => (c.imageDataUrl ?? '').startsWith('data:image/png'))).toBe(true);
    expect(cards.every((c: { products?: string[] }) => (c.products ?? []).length === 3 && c.products!.every((p: string) => p.startsWith('data:image/')))).toBe(true);
    // more than 3 products on one card is rejected, and the saved cards are untouched
    const tooMany = await admin.put('/api/admin/scratch', { data: { cards: [{ ...cards[0], products: [cards[0].imageDataUrl, cards[0].imageDataUrl, cards[0].imageDataUrl, cards[0].imageDataUrl] }] } });
    expect(tooMany.status()).toBe(400);
    expect((await tooMany.json()).error).toContain('up to 3');

    // this runner is assigned one card (same on every visit), not yet revealed
    const runner = await device(browser);
    expect((await runner.post('/api/runner/login', { data: { username: r.username, password: r.password } })).status()).toBe(200);
    const me = await (await runner.get('/api/runner/me')).json();
    expect(me.scratch.revealed).toBe(false);
    expect(me.scratch.imageUrl).toContain(`/api/scratch/${me.scratch.cardId}/image?v=`);
    expect(me.scratch.products).toHaveLength(3);
    expect(me.scratch.products[0]).toContain(`/api/scratch/${me.scratch.cardId}/products/0/image?v=`);
    expect(me.scratch.products[2]).toContain(`/api/scratch/${me.scratch.cardId}/products/2/image?v=`);
    const prodImg = await runner.get(me.scratch.products[1]);
    expect(prodImg.status()).toBe(200);
    expect(prodImg.headers()['content-type']).toContain('image/');
    expect((await runner.get(`/api/scratch/${me.scratch.cardId}/products/3/image`)).status()).toBe(404);
    expect(cards.map((c: { phone: string }) => c.phone)).toContain(me.scratch.phone);
    const again = await (await runner.get('/api/runner/me')).json();
    expect(again.scratch.cardId).toBe(me.scratch.cardId);

    // shuffle: the next runner is assigned the other (least-used) card, not the same one
    const p2 = person('ScratchTwo');
    const r2 = await register(request, p2);
    const runner2 = await device(browser);
    expect((await runner2.post('/api/runner/login', { data: { username: r2.username, password: r2.password } })).status()).toBe(200);
    const me2 = await (await runner2.get('/api/runner/me')).json();
    expect(me2.scratch.cardId).not.toBe(me.scratch.cardId);
    expect(cards.map((c: { id: string }) => c.id)).toContain(me2.scratch.cardId);

    // on the page: foil canvas below the steps bar; scratching it away reveals + persists
    await page.goto('/login');
    await page.getByLabel('Username').fill(r.username);
    await page.getByLabel('Password').fill(r.password);
    await page.getByTestId('runner-login').click();
    await expect(page.getByTestId('scratch-card')).toBeVisible();
    expect(await page.getByTestId('scratch-card').evaluate((el) => getComputedStyle(el).opacity)).toBe('0.85');
    await expect(page.getByTestId('scratch-canvas')).toBeVisible();
    const stepsBox = await page.getByTestId('steps').boundingBox();
    const cardBox = await page.getByTestId('scratch-card').boundingBox();
    const greetBox = await page.getByTestId('runner-greeting').boundingBox();
    expect(cardBox!.y).toBeLessThan(stepsBox!.y); // above the steps bar, under the header
    expect(greetBox!.y).toBeGreaterThanOrEqual(cardBox!.y + cardBox!.height - 1);
    await expect(page.getByTestId('below-barcode-message')).toBeVisible(); // registration message below the barcode, before check-in
    const adBarBox = await page.getByTestId('ad-bar').boundingBox();
    const barcodeBox = await page.getByTestId('my-barcode').boundingBox();
    expect(adBarBox!.y + adBarBox!.height).toBeLessThanOrEqual(barcodeBox!.y + 1); // banner just above the barcode
    // measure untransformed heights: the card shakes while unscratched, so boundingBox() rides the animation
    const heights = await page.evaluate(() => ({
      canvas: (document.querySelector('[data-testid="scratch-canvas"]') as HTMLElement).offsetHeight,
      ad: (document.querySelector('[data-testid="ad-link"]') as HTMLElement).offsetHeight,
    }));
    const box = (await page.getByTestId('scratch-canvas').boundingBox())!;
    expect(Math.abs(heights.ad - (heights.canvas * 1.955 + 11.46))).toBeLessThanOrEqual(2); // banner total (image + 12px rim) is 70% then 15% taller than the scratch-card height (measured untransformed: the card shakes while unscratched, which shifts its bounding box)
    await page.mouse.move(box.x + 8, box.y + 10);
    await page.mouse.down();
    for (let row = 0; row < 5; row++) {
      const y = box.y + 14 + row * ((box.height - 28) / 4);
      await page.mouse.move(box.x + 10, y, { steps: 12 });
      await page.mouse.move(box.x + box.width - 10, y, { steps: 20 });
      await page.mouse.move(box.x + 10, y, { steps: 20 });
    }
    await page.mouse.up();
    await expect(page.getByTestId('scratch-canvas')).toHaveCount(0, { timeout: 8000 });
    await expect(page.getByTestId('scratch-image')).toBeVisible();
    await expect(page.getByTestId('scratch-phone')).toContainText(me.scratch.phone);

    // Display Products: transparent glass button under the card image; products stay hidden until tapped,
    // then sit in one aligned row between the card image and the phone number (uniform columns with the image)
    const displayBtn = page.getByTestId('scratch-display-products');
    await expect(displayBtn).toBeVisible({ timeout: 8000 });
    await expect(displayBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('scratch-products')).toHaveCount(0);
    const mediaBox = (await page.getByTestId('scratch-image').boundingBox())!;
    const btnBox = (await displayBtn.boundingBox())!;
    const phoneBox = (await page.getByTestId('scratch-phone').boundingBox())!;
    expect(btnBox.y).toBeGreaterThanOrEqual(mediaBox.y + mediaBox.height - 1); // button below the card image
    expect(phoneBox.y).toBeGreaterThanOrEqual(btnBox.y + btnBox.height - 1); // phone below the button
    expect(btnBox.height).toBeGreaterThanOrEqual(44); // 44px touch target
    await displayBtn.click({ force: true }); // shaking button is never 'stable' for a normal click
    await expect(displayBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('scratch-products')).toBeVisible();
    await expect(page.getByTestId('scratch-product-image')).toHaveCount(3);
    const prodBoxes = await page.getByTestId('scratch-product-image').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    expect(Math.max(...prodBoxes.map((b) => b.y)) - Math.min(...prodBoxes.map((b) => b.y))).toBeLessThanOrEqual(1); // one aligned row
    expect(Math.max(...prodBoxes.map((b) => b.w)) - Math.min(...prodBoxes.map((b) => b.w))).toBeLessThanOrEqual(2); // uniform widths
    expect(prodBoxes[1].x).toBeGreaterThan(prodBoxes[0].x + prodBoxes[0].w - 1);
    expect(prodBoxes[2].x).toBeGreaterThan(prodBoxes[1].x + prodBoxes[1].w - 1);
    expect(Math.abs(prodBoxes[0].x - mediaBox.x)).toBeLessThanOrEqual(2); // flush with the card image edges
    expect(Math.abs(prodBoxes[2].x + prodBoxes[2].w - (mediaBox.x + mediaBox.width))).toBeLessThanOrEqual(2);
    const prodBottom = Math.max(...prodBoxes.map((b) => b.y + b.h));
    const phoneBox2 = (await page.getByTestId('scratch-phone').boundingBox())!;
    expect(phoneBox2.y).toBeGreaterThanOrEqual(prodBottom - 1); // phone number follows the products, as before

    // a Cash on Delivery button sits below every product; with no vendor linked yet, tapping it explains itself
    await expect(page.getByTestId('scratch-order-cod')).toHaveCount(3);
    await page.getByTestId('scratch-order-cod').first().click();
    await expect(page.getByTestId('scratch-order-error')).toContainText('cannot be ordered yet');

    // tap a product → full-screen viewer; pinch spreads to zoom, double-tap zooms back out,
    // the top-right close button zooms the picture out and closes the viewer
    await page.getByTestId('scratch-product-open').nth(1).click();
    await expect(page.getByTestId('product-viewer')).toBeVisible();
    await expect(page.getByTestId('product-viewer-counter')).toHaveText('2 / 3');
    const viewerImgBox = (await page.getByTestId('product-viewer-image').boundingBox())!;
    expect(viewerImgBox.height).toBeGreaterThan(prodBoxes[1].h * 2); // full screen, far larger than the thumbnail
    await page.getByTestId('product-viewer-stage').evaluate((el) => {
      const fire = (type: string, id: number, x: number, y: number) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      fire('pointerdown', 11, 190, 400); fire('pointerdown', 12, 290, 400);
      fire('pointermove', 11, 140, 400); fire('pointermove', 12, 340, 400);
      fire('pointerup', 11, 140, 400); fire('pointerup', 12, 340, 400);
    });
    await expect.poll(() => page.getByTestId('product-viewer-image').evaluate((el) => (el as HTMLElement).style.transform)).toContain('scale(2)');
    await page.getByTestId('product-viewer-image').dblclick();
    await expect.poll(() => page.getByTestId('product-viewer-image').evaluate((el) => (el as HTMLElement).style.transform)).toContain('scale(1)');
    await expect(page.getByTestId('product-viewer-cod')).toBeVisible(); // the viewer carries the same Cash on Delivery button
    await page.getByTestId('product-viewer-close').click();
    await expect(page.getByTestId('product-viewer')).toHaveCount(0);

    // the next product opens the same way, and Escape closes it
    await page.getByTestId('scratch-product-open').nth(2).click();
    await expect(page.getByTestId('product-viewer-counter')).toHaveText('3 / 3');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('product-viewer')).toHaveCount(0);

    await displayBtn.click({ force: true }); // shaking button is never 'stable' for a normal click
    await expect(page.getByTestId('scratch-products')).toHaveCount(0); // tapping again hides them

    // revealed stays revealed (server-side) on the next visit
    const after = await (await runner.get('/api/runner/me')).json();
    expect(after.scratch).toMatchObject({ cardId: me.scratch.cardId, revealed: true });
    expect(after.scratchFinish).toBeUndefined(); // no second card before check-out

    // check-in + check-out: a SECOND scratch card unlocks with the certificate
    const vol = await volunteerReq(browser);
    expect((await (await vol.post('/api/scan/tshirt', { data: { barcode: r.barcode } })).json()).color).toBe('green');
    expect((await (await vol.post('/api/scan/certificate', { data: { barcode: r.barcode } })).json()).color).toBe('green');
    const atFinish = await (await runner.get('/api/runner/me')).json();
    expect(atFinish.scratchFinish).toBeDefined();
    expect(atFinish.scratchFinish.revealed).toBe(false);
    expect(atFinish.scratchFinish.cardId).not.toBe(atFinish.scratch.cardId); // a different card from the first
    expect(atFinish.scratchFinish.imageUrl).toContain(`/api/scratch/${atFinish.scratchFinish.cardId}/image?v=`);

    // scratch the finish card on the page too (below the steps, by the certificate)
    await page.goto('/me');
    const finishCanvas = page.getByTestId('scratch-canvas');
    await expect(finishCanvas).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId('scratch-card')).toHaveCount(1); // the first card has vanished — finish is the only scratch shown
    const fbox = (await finishCanvas.boundingBox())!;
    await page.mouse.move(fbox.x + 8, fbox.y + 10);
    await page.mouse.down();
    for (let row = 0; row < 5; row++) {
      const y = fbox.y + 14 + row * ((fbox.height - 28) / 4);
      await page.mouse.move(fbox.x + 10, y, { steps: 12 });
      await page.mouse.move(fbox.x + fbox.width - 10, y, { steps: 20 });
      await page.mouse.move(fbox.x + 10, y, { steps: 20 });
    }
    await page.mouse.up();
    await expect(finishCanvas).toHaveCount(0, { timeout: 8000 });
    await expect(page.getByTestId('scratch-image')).toHaveCount(1); // only the finish card's image — the first card is gone from view
    const done2 = await (await runner.get('/api/runner/me')).json();
    expect(done2.scratchFinish).toMatchObject({ cardId: atFinish.scratchFinish.cardId, revealed: true });
  } finally {
    await admin.put('/api/admin/scratch', { data: { cards: [] } });
  }
});

test('batch scan: many barcodes in one request, in order; duplicates come back amber', async ({ browser, request }) => {
  const a = await register(request, person('BatchA'));
  const b = await register(request, person('BatchB'));
  const vol = await volunteerReq(browser);
  const r = await vol.post('/api/scan/batch', { data: { point: 'tshirt', barcodes: [a.barcode, b.barcode, a.barcode, 'RUN-NOPE0000'] } });
  expect(r.status()).toBe(200);
  const { results } = await r.json();
  expect(results.map((x: { result: { color: string } }) => x.result.color)).toEqual(['green', 'green', 'amber', 'red']);
  expect(results.map((x: { barcode: string }) => x.barcode)).toEqual([a.barcode, b.barcode, a.barcode, 'RUN-NOPE0000']);
  // bib numbers were given in list order
  const admin = await adminReq(browser);
  const all = await (await admin.get('/api/admin/participants')).json();
  const num = (bc: string) => all.find((x: { barcode: string }) => x.barcode === bc).printNumber as number;
  expect(num(b.barcode)).toBe(num(a.barcode) + 1);
  // the cap is enforced
  const tooMany = await vol.post('/api/scan/batch', { data: { point: 'tshirt', barcodes: Array.from({ length: 100_001 }, () => 'RUN-X0000000') } });
  expect(tooMany.status()).toBe(400);
  expect((await tooMany.json()).error).toMatch(/100000/);
});

