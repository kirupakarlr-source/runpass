import { test, expect, type Page } from '@playwright/test';

// Adaptive theme: the app follows the phone's own Light/Dark setting automatically (no in-app option),
// applied before first paint. Dark must repaint every surface (cards, fields, text) — not just the backdrop.
const rgb = (s: string) => s.match(/\d+/g)!.map(Number);
const datasetTheme = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);

test('system dark: the whole register page goes dark, text included', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'Register for the run' })).toBeVisible();
  expect(await datasetTheme(page)).toBe('dark');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toContain('11, 15, 42');
  // heading has no colour class of its own – it inherits the (now light) body colour
  await expect.poll(async () => { const [r, g, b] = rgb(await page.getByRole('heading', { name: 'Register for the run' }).evaluate((el) => getComputedStyle(el).color)); return r > 200 && g > 200 && b > 200; }).toBe(true);
  // the form card is a dark surface, fields are dark too
  const dark = (s: string) => rgb(s).slice(0, 3).every((v) => v < 90);
  expect(dark(await page.locator('form').evaluate((el) => getComputedStyle(el).backgroundColor))).toBe(true);
  expect(dark(await page.getByLabel('Full name').evaluate((el) => getComputedStyle(el).backgroundColor))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await ctx.close();
});

test('a previously saved manual preference is ignored — the phone setting wins', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await ctx.addInitScript(() => localStorage.setItem('runpass-theme', 'light')); // an older version's saved choice
  const page = await ctx.newPage();
  await page.goto('/register');
  expect(await datasetTheme(page)).toBe('dark'); // dark system, regardless of the old saved value
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toContain('11, 15, 42');
  expect(await page.evaluate(() => localStorage.getItem('runpass-theme'))).toBeNull(); // discarded
  await ctx.close();
});

test('no in-app theme option anywhere — the app just follows the phone setting', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); // light system
  const page = await ctx.newPage();
  await page.goto('/login');
  await expect(page.getByTestId('theme-toggle')).toHaveCount(0);
  expect(await datasetTheme(page)).toBe('light'); // follows the light system
  await page.goto('/register');
  await expect(page.getByTestId('theme-toggle')).toHaveCount(0);
  await ctx.close();
});

test('switching the OS theme while the app is open flips it instantly (System preference)', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('/login');
  expect(await datasetTheme(page)).toBe('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => datasetTheme(page)).toBe('dark');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toContain('11, 15, 42');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => datasetTheme(page)).toBe('light');
  await ctx.close();
});

test('admin and volunteer screens adapt in dark mode too', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('theme-toggle')).toHaveCount(0);
  await expect(page.getByTestId('totals')).toBeVisible();
  const cardBg = await page.getByTestId('totals').locator('.card').first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(cardBg).toBe('rgb(22, 27, 66)');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  await page.goto('/volunteer/login');
  await page.getByLabel('Username').fill('volunteer1');
  await page.getByLabel('Password').fill('volunteer123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('point-tile').first()).toBeVisible();
  expect(await page.getByTestId('point-tile').first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(22, 27, 66)');
  await ctx.close();
});

test('volunteer screens go light in light mode (not a dark island)', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); // light system
  const page = await ctx.newPage();
  await page.goto('/volunteer/login');
  await page.getByLabel('Username').fill('volunteer1');
  await page.getByLabel('Password').fill('volunteer123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('point-tile').first()).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(239, 242, 250)');
  // tile title is dark text on the light surface
  const [r] = rgb(await page.getByTestId('point-tile').first().evaluate((el) => getComputedStyle(el).color));
  expect(r).toBeLessThan(80);
  await ctx.close();
});

test('the print poster stays light even in dark mode', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto('/admin/poster?url=http%3A%2F%2Flocalhost%3A5180%2Fregister');
  await expect(page.getByRole('heading', { name: 'Scan to register' })).toBeVisible();
  await expect.poll(() => datasetTheme(page)).toBe('light');
  await expect.poll(() => page.getByTestId('poster').evaluate((el) => getComputedStyle(el).backgroundColor)).toContain('255, 255, 255');
  await ctx.close();
});
