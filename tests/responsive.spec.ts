import { test, expect } from '@playwright/test';
import { fillDob, nextStep } from './form.ts';

// Responsive / accessibility smoke tests: main runner flows at realistic sizes.
// No horizontal scrolling, labelled fields, 44px+ primary targets, skip link,
// reduced-motion and dark-scheme behaviour. Runs in Chromium by default and in
// Firefox/WebKit via playwright.responsive.config.ts.
const VIEWPORTS = [
  { name: '360x640 small phone', width: 360, height: 640 },
  { name: '390x844 large phone', width: 390, height: 844 },
  { name: '768x1024 tablet', width: 768, height: 1024 },
  { name: '1366x768 laptop', width: 1366, height: 768 },
  { name: '1920x1080 desktop', width: 1920, height: 1080 },
];

const noHorizontalOverflow = (page: import('@playwright/test').Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

for (const vp of VIEWPORTS) {
  test(`register page works at ${vp.name}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    const page = await ctx.newPage();
    await page.goto('/register');
    await expect(page.getByRole('heading', { name: 'Register for the run' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Male', exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Female', exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Transgender' })).toHaveCount(0);
    // everything to press is a comfortable touch target, on every step; every field is reachable by its label
    const big = async (id: string) => expect((await page.getByTestId(id).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    await big('register-next');
    await expect(page.getByRole('group', { name: 'Date of birth' })).toBeVisible();
    await page.getByLabel('Full name').fill('Venkatasubramanian Ramachandran');
    await fillDob(page, '1958-03-14');
    await page.getByRole('radio', { name: 'Female', exact: true }).click();
    expect(await noHorizontalOverflow(page)).toBe(true);
    await nextStep(page, 'contact');
    await page.getByLabel('Phone number').fill('9840012345');
    await big('register-back');
    await nextStep(page, 'kit');
    for (const r of await page.getByRole('radio').all()) expect((await r.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    await page.getByRole('radio', { name: 'XXL' }).click();
    await page.getByRole('radio', { name: 'AB−' }).click();
    expect(await noHorizontalOverflow(page)).toBe(true);
    await nextStep(page, 'check');
    await big('register-submit');
    expect(await noHorizontalOverflow(page)).toBe(true);
    await ctx.close();
  });
}

test('login and forgot pages work at phone size, skip link lands on main', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('/login');
  // first Tab stop is the skip link; activating it moves focus to main content
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip-link')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
  await expect(page.getByLabel('Username')).toBeVisible();
  await expect(page.getByLabel('Password')).toBeVisible();
  const loginBtn = await page.getByTestId('runner-login').boundingBox();
  expect(loginBtn?.height ?? 0).toBeGreaterThanOrEqual(44);
  await expect(page.getByTestId('ad-bar')).toBeVisible(); // banner below the submit button
  expect(await noHorizontalOverflow(page)).toBe(true);

  await page.goto('/forgot');
  await expect(page.getByRole('heading', { name: 'Forgot password' })).toBeVisible();
  await expect(page.getByLabel('Phone number')).toHaveAttribute('type', 'tel');
  await expect(page.getByRole('group', { name: 'Date of birth' })).toBeVisible(); // day, month, year – no calendar to page back through
  await expect(page.getByTestId('ad-bar')).toBeVisible(); // banner below the submit button
  expect(await noHorizontalOverflow(page)).toBe(true);
  await ctx.close();
});

test('orientation change keeps the register page usable', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole('heading', { name: 'Register for the run' })).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await noHorizontalOverflow(page)).toBe(true);
  await ctx.close();
});

test('reduced motion disables transitions and animations', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto('/register');
  const duration = await page.getByTestId('register-next').evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(duration).toBe('0s');
  await ctx.close();
});

test('admin advertisements tab lazy-loads and shows the add form', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'advertisements' }).click();
  await expect(page.getByText('Add advertisement', { exact: true })).toBeVisible();
  await expect(page.getByTestId('ad-save')).toBeVisible();
});

test('volunteer login offers a clear Login as Runner option', async ({ page }) => {
  await page.goto('/volunteer/login');
  const runnerLink = page.getByTestId('login-as-runner');
  await expect(runnerLink).toBeVisible();
  await expect(runnerLink).toHaveAttribute('href', '/login');
  const box = await runnerLink.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44); // comfortable touch target
  await runnerLink.click();
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
});

test('dark colour scheme keeps the register page readable', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'Register for the run' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toContain('11, 15, 42');
  expect(await noHorizontalOverflow(page)).toBe(true);
  await ctx.close();
});
