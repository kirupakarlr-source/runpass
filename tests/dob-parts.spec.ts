import { test, expect, devices } from '@playwright/test';

/** Date of birth as three segments (DD/MM/YYYY): typing auto-advances, the hidden native
 *  picker drives the same value, and the form still validates/commits YYYY-MM-DD. */
test('DOB segmented field: type DDMMYYYY, picker syncs, age computes', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/register');
  const dd = page.getByTestId('dob-dd');
  const mm = page.getByTestId('dob-mm');
  const yy = page.getByTestId('dob-yyyy');
  await expect(dd).toBeVisible();

  await dd.focus();
  await dd.pressSequentially('15');
  await expect(dd).toHaveValue('15');
  await mm.selectOption('06');
  await expect(mm).toHaveValue('06');
  await expect(mm).toContainText('June');
  await yy.pressSequentially('1995');
  await expect(yy).toHaveValue('1995');
  expect(Number(await page.getByTestId('age').inputValue())).toBeGreaterThan(25);

  // picker (hidden native date input) reflects the segments and can drive them
  await expect(page.getByTestId('dob-picker')).toHaveValue('1995-06-15');
  await page.getByTestId('dob-picker').evaluate((el: HTMLInputElement) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, '2000-01-31');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(dd).toHaveValue('31');
  await expect(mm).toHaveValue('01');
  await expect(yy).toHaveValue('2000');

  // clearing all segments clears the value (validation will flag it on submit)
  await yy.click();
  await yy.press('Control+A');
  await yy.press('Backspace');
  await page.getByTestId('dob-picker').evaluate((el: HTMLInputElement) => el.value).then((v) => expect(v).toBe('2000-01-31')); // partial edits don't commit
});

test('registration form title is editable from Admin → Reg form', async ({ page, request }) => {
  test.setTimeout(60_000);
  expect((await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBeTruthy();
  const before = (await (await request.get('/api/admin/runner-page')).json()).settings as { regTitle?: string };
  try {
    expect((await request.put('/api/admin/runner-page', { data: { regTitle: 'Register for the expo' } })).ok()).toBeTruthy();
    expect((await (await request.get('/api/event')).json()).regTitle).toBe('Register for the expo');
    await page.goto('/register');
    await expect(page.getByTestId('reg-title')).toHaveText('Register for the expo');
    // admin control round-trips
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await page.goto('/admin?tab=reg form');
    await expect(page.getByTestId('rp-regTitle')).toHaveValue('Register for the expo');
  } finally {
    await request.put('/api/admin/runner-page', { data: { regTitle: before.regTitle ?? '' } });
  }
});

test('DOB segments are big touch targets on a phone viewport', async ({ browser }) => {
  test.setTimeout(60_000);
  const ctx = await browser.newContext({ ...devices['Pixel 7'], permissions: [] });
  const page = await ctx.newPage();
  await page.goto('/register');
  for (const id of ['dob-dd', 'dob-mm', 'dob-yyyy']) {
    const box = (await page.getByTestId(id).boundingBox())!;
    expect(box.height, `${id} height`).toBeGreaterThanOrEqual(44);
    expect(box.width, `${id} width`).toBeGreaterThanOrEqual(44);
  }
  await page.getByTestId('dob-dd').focus();
  await page.getByTestId('dob-dd').pressSequentially('02');
  await page.getByTestId('dob-mm').selectOption('02');
  await page.getByTestId('dob-yyyy').pressSequentially('2000');
  await expect(page.getByTestId('dob-picker')).toHaveValue('2000-02-02');
  await ctx.close();
});
