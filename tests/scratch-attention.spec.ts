import { test, expect } from '@playwright/test';
import { PNG } from 'pngjs';
import { formFields } from './form.ts';

/** Attention shake on the runner's scratch card:
 *  - the card shakes (scratch-shake) while the foil is unscratched; stops at reveal;
 *  - the Display Products button shakes (scratch-btn-shake) until it is tapped once. */

test('scratch card shakes until revealed, then Display Products shakes until tapped', async ({ page, request }) => {
  test.setTimeout(60_000);
  // one active scratch card with one product (admin API, separate jar)
  expect((await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBeTruthy();
  const mk = (r: number, g: number, b: number) => {
    const p = new PNG({ width: 16, height: 12 });
    for (let i = 0; i < p.data.length; i += 4) { p.data[i] = r; p.data[i + 1] = g; p.data[i + 2] = b; p.data[i + 3] = 255; }
    return `data:image/png;base64,${PNG.sync.write(p).toString('base64')}`;
  };
  const put = await request.put('/api/admin/scratch', {
    data: { cards: [{ id: '', display: 'Shake prize', phone: '9840000000', active: true, imageDataUrl: mk(200, 40, 40), products: [mk(40, 200, 40)], productVendors: ['vendor1'] }] },
  });
  expect(put.ok()).toBeTruthy();

  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const phone = `9${id.slice(-9)}`;
  const reg = await request.post('/api/register', { data: { name: `Shake ${id}`, phone, tshirtSize: 'M', ...formFields(phone) } });
  expect(reg.ok()).toBeTruthy();
  const { username, password } = await reg.json();

  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByTestId('runner-login').click();
  await expect(page.getByTestId('scratch-canvas')).toBeVisible();

  // 1) unscratched: card shakes + hint chip shows
  await expect(page.getByTestId('scratch-card')).toHaveClass(/scratch-shake/);
  await expect(page.getByTestId('scratch-hint')).toBeVisible();
  await expect(page.getByTestId('scratch-hint')).toContainText('Scratch here');

  // scratch the whole foil away (same sweep pattern as runner.spec)
  await page.getByTestId('scratch-canvas').scrollIntoViewIfNeeded();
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

  // 2) revealed: card stops shaking; button shakes until tapped
  await expect(page.getByTestId('scratch-card')).not.toHaveClass(/scratch-shake/);
  const btn = page.getByTestId('scratch-display-products');
  await expect(btn).toBeVisible();
  await expect(btn).toHaveClass(/scratch-btn-shake/);

  // 3) tap Display Products: shake stops for good (force: a shaking button is never "stable" for the click)
  await btn.click({ force: true });
  await expect(btn).not.toHaveClass(/scratch-btn-shake/);
  await expect(page.getByTestId('scratch-products')).toBeVisible();
});
