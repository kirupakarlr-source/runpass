import { test, expect } from '@playwright/test';
import { formFields } from './form.ts';

/** Extra people on one registration: each gets their OWN account (QR + username + password + /me),
 *  with their own contact phone when given; success screen shows them side by side; Admin groups them. */

test('API: primary + 1 companion (second is dropped by the cap) with distinct logins/QRs and own contact phone', async ({ request }) => {
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const phone = `9${id.slice(-9)}`;
  const companionPhone = `8${id.slice(-9)}`;
  const res = await request.post('/api/register', {
    data: {
      name: `Main Person ${id}`, phone, dob: '1990-01-15', tshirtSize: 'M', gender: 'Male', emergencyName: 'Emergency', emergencyPhone: `6${id.slice(-9)}`,
      answers: { 'q-bloodgroup': 'O+' },
      companions: [
        { name: `Extra One ${id}`, dob: '1992-03-04', phone: companionPhone, tshirtSize: 'S', gender: 'Female', answers: { 'q-bloodgroup': 'A+' } },
        { name: `Extra Two ${id}`, dob: '2015-05-06', tshirtSize: 'L', gender: 'Male', answers: { 'q-bloodgroup': 'B+' } }, // beyond the 1-person cap: ignored
      ],
    },
  });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  expect(body.companions).toHaveLength(1);
  const all = [body, ...body.companions];
  const barcodes = new Set(all.map((x: { barcode: string }) => x.barcode));
  const usernames = new Set(all.map((x: { username: string }) => x.username));
  const passwords = new Set(all.map((x: { password: string }) => x.password));
  expect(barcodes.size).toBe(2);
  expect(usernames.size).toBe(2);
  expect(passwords.size).toBe(2);
  expect(all.every((x: { username: string }) => x.username.endsWith('_swadeshi') || /_swadeshi\d+$/.test(x.username))).toBe(true);

  // every companion can log in and sees their OWN /me (name + barcode)
  for (const c of body.companions) {
    const login = await request.post('/api/runner/login', { data: { username: c.username, password: c.password } });
    expect(login.ok()).toBeTruthy();
    const me = await (await request.get('/api/runner/me')).json();
    expect(me.name).toBe(c.name);
    expect(me.barcode).toBe(c.barcode);
    await request.post('/api/runner/logout');
  }
  // the companion's own phone is on their row, and forgot-password resolves them by it + their DOB
  expect((await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBeTruthy();
  const rows = await (await request.get('/api/admin/participants')).json();
  const compRow = rows.find((r: { barcode: string }) => r.barcode === body.companions[0].barcode);
  expect(compRow?.phone).toBe(companionPhone);
  await request.post('/api/auth/logout', { data: { portal: 'admin' } });
  const compForgot = await request.post('/api/runner/forgot', { data: { phone: companionPhone, dob: '1992-03-04' } });
  expect(compForgot.ok()).toBeTruthy();
  expect((await compForgot.json()).username).toBe(body.companions[0].username);
  // forgot password still resolves the primary by phone + own DOB
  const forgot = await request.post('/api/runner/forgot', { data: { phone, dob: '1990-01-15' } });
  expect(forgot.ok()).toBeTruthy();
});

test('success screen shows primary and the one extra person side by side, each with QR download + credentials', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/register');
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  await page.getByLabel('Full name').fill(`Family Main ${id}`);
  await page.getByLabel('Phone number').fill(`9${id.slice(-9)}`);
  await page.getByTestId('dob-dd').first().focus();
  await page.getByTestId('dob-dd').first().pressSequentially('15');
  await page.getByTestId('dob-mm').first().selectOption('01');
  await page.getByTestId('dob-yyyy').first().pressSequentially('1990');
  const form = page.locator('form');
  await form.getByRole('radio', { name: 'Male', exact: true }).click();
  await form.locator('[data-testid="choice-option"]').filter({ hasText: /^M(\s|$)/ }).first().click();
  await form.locator('[data-testid="choice-option"]', { hasText: 'O+' }).first().click();

  await page.getByTestId('add-companion').click();
  await expect(page.getByTestId('add-companion')).toHaveCount(0); // at most ONE extra person
  await page.getByLabel('Extra person name').fill(`Family Extra ${id}`);
  await page.getByLabel('Extra person contact phone number').fill(`8${id.slice(-9)}`);
  await page.getByTestId('dob-dd').nth(1).focus();
  await page.getByTestId('dob-dd').nth(1).pressSequentially('04');
  await page.getByTestId('dob-mm').nth(1).selectOption('03');
  await page.getByTestId('dob-yyyy').nth(1).pressSequentially('1992');
  await page.locator('[data-testid="companion-0"] [data-testid="choice-option"]', { hasText: 'Female' }).click();
  await page.locator('[data-testid="companion-0"] [data-testid="choice-option"]', { hasText: 'A+' }).first().click();
  await page.getByTestId('register-submit').click();

  await expect(page.getByTestId('register-done')).toBeVisible();
  await expect(page.getByTestId('person-primary')).toContainText(`Family Main ${id}`);
  await expect(page.getByTestId('person-companion-0')).toContainText(`Family Extra ${id}`);
  await expect(page.getByTestId('person-companion-0-creds')).toContainText('Username:');
  await expect(page.getByTestId('person-companion-0-download')).toBeVisible();
  await expect(page.getByTestId('person-primary-download')).toBeVisible();
  // each card's QR carries that person's own code (scannable at check-in)
  const p1 = (await page.getByTestId('person-primary').boundingBox())!;
  const p2 = (await page.getByTestId('person-companion-0').boundingBox())!;
  const sameRow = Math.abs(p2.y - p1.y) < 8;
  expect(sameRow ? p2.x >= p1.x + p1.width - 40 : p2.y >= p1.y + p1.height - 40).toBe(true);
  const qr1 = await page.getByTestId('person-primary').locator('svg[data-qr]').getAttribute('data-qr');
  const qr2 = await page.getByTestId('person-companion-0').locator('svg[data-qr]').getAttribute('data-qr');
  expect(qr1).toMatch(/^RUN-/);
  expect(qr2).toMatch(/^RUN-/);
  expect(qr1).not.toBe(qr2);
});

test('admin registrations group companions under their primary, each with own QR', async ({ page, request }) => {
  test.setTimeout(60_000);
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const phone = `9${id.slice(-9)}`;
  const res = await request.post('/api/register', {
    data: {
      name: `Group Main ${id}`, phone, dob: '1990-01-15', tshirtSize: 'M', gender: 'Male', emergencyName: 'Emergency', emergencyPhone: `6${id.slice(-9)}`,
      answers: { 'q-bloodgroup': 'O+' },
      companions: [{ name: `Group Extra ${id}`, dob: '1992-03-04', tshirtSize: 'S', gender: 'Female', answers: { 'q-bloodgroup': 'A+' } }],
    },
  });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();

  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
  await page.getByLabel('Search registrations').fill(`Group Main ${id}`);
  const rows = page.locator('[data-testid="participant-row"]');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute('data-barcode', body.barcode);
  await expect(rows.nth(1)).toHaveAttribute('data-barcode', body.companions[0].barcode);
  await expect(rows.nth(1)).toContainText('+1');
  await expect(rows.nth(1).getByTestId('qr-name')).toContainText(`Group Extra ${id}`);
});
