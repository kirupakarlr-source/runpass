import { formFields } from './form.ts';
import { test, expect, type APIRequestContext } from '@playwright/test';

// In-app language mode (like Dhooro): a 🌐 picker at the top-right of every user-facing page switches
// the whole frontend language instantly, and the choice is remembered on this device.
const uid = () => `${Date.now()}${Math.floor(Math.random() * 90 + 10)}`;
function person() {
  const phone = `9${uid().slice(-9)}`;
  return { name: `Lang ${uid().slice(-6)}`, phone, tshirtSize: 'M', ...formFields(phone) };
}
async function register(request: APIRequestContext, p: ReturnType<typeof person>) {
  const r = await request.post('/api/register', { data: p });
  if (r.status() !== 201) throw new Error(`register failed: ${r.status()} ${await r.text()}`);
  return (await r.json()) as { username: string; password: string };
}

async function pickLanguage(page: import('@playwright/test').Page, code: 'ta' | 'hi') {
  await page.getByTestId('language-button').click();
  await expect(page.getByTestId('language-picker')).toBeVisible();
  await page.getByTestId(`language-option-${code}`).click();
  await page.getByTestId('language-confirm').click();
  await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe(code);
}

test('register page switches to Tamil from the top-right picker and remembers it', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'Register for the run' })).toBeVisible();
  await pickLanguage(page, 'ta');
  await expect(page.getByRole('heading', { name: 'ஓட்டத்திற்கு பதிவு செய்யவும்' })).toBeVisible();
  await expect(page.getByLabel('முழுப் பெயர்')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('runpass-lang'))).toBe('ta');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'ஓட்டத்திற்கு பதிவு செய்யவும்' })).toBeVisible(); // persisted, no English flash needed
  await ctx.close();
});

test('runner page switches to Hindi from its header button', async ({ browser, request }) => {
  const p = person();
  const r = await register(request, p);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Username').fill(r.username);
  await page.getByLabel('Password').fill(r.password);
  await page.getByTestId('runner-login').click();
  await expect(page.getByText('Race pass')).toBeVisible();
  await pickLanguage(page, 'hi');
  await expect(page.getByText('रेस पास')).toBeVisible();
  await expect(page.getByRole('button', { name: 'लॉग आउट' })).toBeVisible();
  // backend-generated messages follow the selected language too (re-rendered by the server)
  await expect(page.getByTestId('below-barcode-message')).toContainText('आपका पंजीकरण पक्का हो गया है।');
  await ctx.close();
});

test('volunteer login page switches to Tamil too', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('/volunteer/login');
  await expect(page.getByTestId('login-as-runner')).toBeVisible();
  await pickLanguage(page, 'ta');
  await expect(page.getByTestId('login-as-runner')).toContainText('பங்கேற்பாளராக உள்நுழையவும்');
  await ctx.close();
});
