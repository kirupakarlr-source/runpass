import { test, expect } from '@playwright/test';
import { formFields } from './form.ts';

/** Extra people on one registration: each gets their OWN account (QR + username + password + /me),
 *  shares the primary's phone; success screen shows them side by side; Admin groups them. */

test('API: primary + 2 companions created atomically with distinct logins/QRs sharing one phone', async ({ request }) => {
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const phone = `9${id.slice(-9)}`;
  const res = await request.post('/api/register', {
    data: {
      name: `Main Person ${id}`, phone, dob: '1990-01-15', tshirtSize: 'M', gender: 'Male', emergencyName: 'Emergency', emergencyPhone: `6${id.slice(-9)}`,
      answers: { 'q-bloodgroup': 'O+' },
      companions: [
        { name: `Extra One ${id}`, dob: '1992-03-04', tshirtSize: 'S', gender: 'Female', answers: { 'q-bloodgroup': 'A+' } },
        { name: `Extra One ${id}`, dob: '2015-05-06', tshirtSize: 'L', gender: 'Male', answers: { 'q-bloodgroup': 'B+' } }, // same name on purpose
      ],
    },
  });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  expect(body.companions).toHaveLength(2);
  const all = [body, ...body.companions];
  const barcodes = new Set(all.map((x: { barcode: string }) => x.barcode));
  const usernames = new Set(all.map((x: { username: string }) => x.username));
  const passwords = new Set(all.map((x: { password: string }) => x.password));
  expect(barcodes.size).toBe(3);
  expect(usernames.size).toBe(3);
  expect(passwords.size).toBe(3);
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
  // forgot password still resolves the primary by phone + own DOB
  const forgot = await request.post('/api/runner/forgot', { data: { phone, dob: '1990-01-15' } });
  expect(forgot.ok()).toBeTruthy();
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
