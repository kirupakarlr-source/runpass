import { test, expect } from '@playwright/test';
import { PNG } from 'pngjs';
import { formFields } from './form.ts';

/** Attention vibration on the runner's scratch card:
 *  - pulses while the foil is unscratched; stops at reveal;
 *  - resumes for the Display Products button; stops for good once it has been tapped. */

const vibes = (page: import('@playwright/test').Page) =>
  page.evaluate(() => ((window as unknown as { __vibes: unknown[] }).__vibes ?? []).filter((v) => Array.isArray(v)).length);

test('scratch card vibrates until revealed, then Display Products vibrates until tapped', async ({ page, request }) => {
  test.skip(true, 'The vibration was replaced by a shake (commit 1600e49) – see scratch-attention.spec.ts');
  test.setTimeout(60_000);
  // one active scratch card with one product (admin API, separate jar)
  expect((await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBeTruthy();
  const mk = (r: number, g: number, b: number) => {
    const p = new PNG({ width: 16, height: 12 });
    for (let i = 0; i < p.data.length; i += 4) { p.data[i] = r; p.data[i + 1] = g; p.data[i + 2] = b; p.data[i + 3] = 255; }
    return `data:image/png;base64,${PNG.sync.write(p).toString('base64')}`;
  };
  const put = await request.put('/api/admin/scratch', {
    data: { cards: [{ id: '', display: 'Vibrate prize', phone: '9840000000', active: true, imageDataUrl: mk(200, 40, 40), products: [mk(40, 200, 40)], productVendors: ['vendor1'] }] },
  });
  expect(put.ok()).toBeTruthy();

  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const phone = `9${id.slice(-9)}`;
  const reg = await request.post('/api/register', { data: { name: `Vibe ${id}`, phone, tshirtSize: 'M', ...formFields(phone) } });
  expect(reg.ok()).toBeTruthy();
  const { username, password } = await reg.json();

  // record every navigator.vibrate call (headless Chromium has no vibrator to observe)
  await page.addInitScript(() => {
    const w = window as unknown as { __vibes: unknown[] };
    w.__vibes = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (p: unknown) => { w.__vibes.push(p); return true; } });
  });
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByTestId('runner-login').click();
  await expect(page.getByTestId('scratch-canvas')).toBeVisible();
  // attention: glowing card + bobbing "scratch here" hint while unscratched
  await expect(page.getByTestId('scratch-card')).toHaveClass(/scratch-glow/);
  await expect(page.getByTestId('scratch-hint')).toBeVisible();
  await expect(page.getByTestId('scratch-hint')).toContainText('Scratch here');

  // 1) unscratched foil: pulses keep coming
  await expect.poll(() => vibes(page), { timeout: 8000 }).toBeGreaterThanOrEqual(2);

  // scratch the whole foil away (same sweep pattern as runner.spec)
  const box = (await page.getByTestId('scratch-canvas').boundingBox())!;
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
  const btn = page.getByTestId('scratch-display-products');
  await expect(btn).toBeVisible();
  // attention handed over: card glow off, Display Products pulsing until first tapped
  await expect(page.getByTestId('scratch-card')).not.toHaveClass(/scratch-glow/);
  await expect(btn).toHaveClass(/scratch-btn-pulse/);

  // 2) revealed but products not yet opened: pulses continue (now aimed at the button)
  const atReveal = await vibes(page);
  await page.waitForTimeout(1600);
  expect(await vibes(page)).toBeGreaterThan(atReveal);

  // 3) tap Display Products: pulses stop for good
  await btn.click();
  await expect(btn).not.toHaveClass(/scratch-btn-pulse/);
  await expect(page.getByTestId('scratch-products')).toBeVisible();
  await page.waitForTimeout(600); // let any in-flight pulse land and the cancel fire
  const afterOpen = await vibes(page);
  await page.waitForTimeout(1600);
  expect(await vibes(page)).toBe(afterOpen);
});
