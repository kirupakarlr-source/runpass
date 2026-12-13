import { formFields } from './form.ts';
import { test, expect, type APIRequestContext, type Browser } from '@playwright/test';

// Admin → Reg form → Questions: the registration form's questions are editable (include/exclude,
// required, choice options, new text/choice/date/number questions) and the public form follows them.
const BASE = 'http://localhost:5180';
let seq = 0;
const uid = () => `${Date.now()}${(seq++ % 100).toString().padStart(2, '0')}`;
function person(first = 'Form') {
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
async function volunteerReq(browser: Browser) {
  const v = await device(browser);
  expect((await v.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } })).ok()).toBe(true);
  return v;
}

test('Reg form → Questions: hide Gender, add a required Blood group choice, runners answer it', async ({ page, browser, request }) => {
  const admin = await adminReq(browser);
  const before = (await (await admin.get('/api/admin/reg-form/questions')).json()).questions;
  try {
    // builder UI: Reg form tab → Questions sub-tab, like the Messages editor
    await page.goto('/admin?tab=reg+form');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByTestId('regform-tab-questions').click();
    await expect(page.getByTestId('q-label-0')).toHaveValue('Full name'); // core questions are listed first
    await expect(page.getByTestId('q-included-0')).toBeDisabled(); // name is locked (needed for login)

    // hide Gender (index 4: name, phone, dob, tshirtSize, gender), then add Blood group
    await page.getByTestId('q-included-4').uncheck();
    await page.getByTestId('q-new-label').fill('Blood group');
    await page.getByTestId('q-new-type').selectOption('choice');
    await page.getByTestId('q-add-btn').click();
    const ci = before.length; // the new question's index in the draft
    await expect(page.getByTestId(`q-label-${ci}`)).toHaveValue('Blood group');
    await page.getByTestId(`q-option-${ci}-0`).fill('A+');
    await page.getByTestId(`q-add-option-${ci}`).click();
    await page.getByTestId(`q-option-${ci}-1`).fill('B+');
    await page.getByTestId(`q-add-option-${ci}`).click();
    await page.getByTestId(`q-option-${ci}-2`).fill('O+');
    await page.getByRole('button', { name: 'Save questions' }).click();
    await expect(page.getByTestId('regq-status')).toContainText('Saved');

    // the public form follows: no Gender, Blood group required
    const p = person('FormQ');
    await page.goto('/register');
    await expect(page.getByRole('radio', { name: 'Female', exact: true })).toHaveCount(0);
    await expect(page.getByRole('radio', { name: 'A+', exact: true })).toBeVisible();
    await page.getByLabel('Full name').fill(p.name);
    await page.getByLabel('Phone number').fill(p.phone);
    await page.getByLabel('Date of birth').fill(p.dob);
    await page.getByRole('radio', { name: 'M', exact: true }).click();
    await page.getByLabel('Emergency contact name').fill(p.emergencyName);
    await page.getByLabel('Emergency contact phone').fill(p.emergencyPhone);
    await page.getByTestId('register-submit').click();
    await expect(page.getByText('Blood group is required')).toBeVisible();
    await page.getByRole('radio', { name: 'A+', exact: true }).click();
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-done')).toBeVisible();

    // the answer is stored on the registration (by question label, like the old form answers)
    const rows = await (await admin.get('/api/admin/participants')).json();
    const me = rows.find((x: { phone: string }) => x.phone === p.phone);
    expect(me.answers).toMatchObject({ 'Blood group': 'A+' });

    // server-side: missing required and out-of-options answers are rejected
    const customId = before.find((q: { label: string }) => q.label === 'Blood group')?.id
      ?? (await (await admin.get('/api/admin/reg-form/questions')).json()).questions.find((q: { label: string }) => q.label === 'Blood group').id;
    const p2 = person('FormBad');
    const missing = await request.post('/api/register', { data: { ...p2, answers: {} } });
    expect(missing.status()).toBe(400);
    expect((await missing.json()).error).toContain('Blood group is required');
    const badChoice = await request.post('/api/register', { data: { ...p2, answers: { [customId]: 'ZZZ' } } });
    expect(badChoice.status()).toBe(400);
    expect((await badChoice.json()).error).toContain('Blood group');
  } finally {
    await admin.put('/api/admin/reg-form/questions', { data: { questions: before } });
  }
});

test('Reg form → Settings: the Bib number on/off toggle hides and shows the bib card on /me', async ({ page, browser, request }) => {
  const p = person('BibToggle');
  const r = await register(request, p);
  const vol = await volunteerReq(browser);
  expect((await (await vol.post('/api/scan/tshirt', { data: { barcode: r.barcode } })).json()).color).toBe('green'); // checked in, bib given
  const admin = await adminReq(browser);
  const runner = await device(browser);
  expect((await runner.post('/api/runner/login', { data: { username: r.username, password: r.password } })).status()).toBe(200);
  try {
    await page.goto('/admin?tab=reg+form');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('rp-bib-toggle')).toHaveAttribute('aria-checked', 'true'); // on by default

    // off: no bib number anywhere on the runner page (check-in itself still happened)
    await page.getByTestId('rp-bib-toggle').click();
    await expect(page.getByTestId('rp-bib-toggle')).toHaveAttribute('aria-checked', 'false');
    await page.getByTestId('rp-save').click();
    await expect(page.getByTestId('rp-msg')).toContainText('Saved');
    const off = await (await runner.get('/api/runner/me')).json();
    expect(off.bibOn).toBe(false);
    expect(off.bib).toBeUndefined();
    expect(off.checkedInAt).toBeTruthy();
    expect((await runner.get('/api/runner/bib.png')).status()).toBe(404); // the bib picture is off too
    await page.goto('/login');
    await page.getByLabel('Username').fill(r.username);
    await page.getByLabel('Password').fill(r.password);
    await page.getByTestId('runner-login').click();
    await expect(page.getByTestId('runner-greeting')).toBeVisible();
    await expect(page.getByTestId('bib-card')).toHaveCount(0);
    await expect(page.getByTestId('steps')).toContainText('Check-in');

    // on again: the bib card comes back with the same number
    await page.goto('/admin?tab=reg+form');
    await expect(page.getByTestId('rp-bib-toggle')).toHaveAttribute('aria-checked', 'false');
    await page.getByTestId('rp-bib-toggle').click();
    await page.getByTestId('rp-save').click();
    await expect(page.getByTestId('rp-msg')).toContainText('Saved');
    const on = await (await runner.get('/api/runner/me')).json();
    expect(on.bibOn).toBe(true);
    expect(on.bib).toBeGreaterThan(0);
    await page.goto('/me');
    await expect(page.getByTestId('bib-card')).toBeVisible();
    await expect(page.getByTestId('bib-number')).toHaveText(String(on.bib));
  } finally {
    await admin.put('/api/admin/runner-page', { data: { bibOn: true } });
  }
});
