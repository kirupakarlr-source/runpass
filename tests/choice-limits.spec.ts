import { test, expect } from '@playwright/test';
import { formFields } from './form.ts';

/** Per-option seat limits ("Stall Size" style): admin sets totals in Reg form → Questions;
 *  the public form shows live remaining counters; registrations count down the seats on
 *  both sides; a full option disables and rejects further registrations. */

const mkImageToken = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

async function setupStallQuestion(request: import('@playwright/test').APIRequestContext) {
  expect((await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBeTruthy();
  const cur = (await (await request.get('/api/admin/reg-form/questions')).json()).questions as Array<Record<string, unknown>>;
  const stall = {
    id: 'q-stall', label: 'Stall Size', type: 'choice',
    options: ['SMALL STALL', 'BIG STALL', 'WORKSHOP'],
    limits: { 'SMALL STALL': 2, 'BIG STALL': 1, 'WORKSHOP': 5 },
    required: true, included: true,
  };
  const questions = [...cur.filter((q) => q.id !== 'q-stall'), stall];
  const put = await request.put('/api/admin/reg-form/questions', { data: { questions } });
  expect(put.ok()).toBeTruthy();
  return async () => { // restore
    const orig = (await (await request.get('/api/admin/reg-form/questions')).json()).questions as Array<Record<string, unknown>>;
    await request.put('/api/admin/reg-form/questions', { data: { questions: orig.filter((q) => q.id !== 'q-stall') } });
  };
}

const regWithStall = async (request: import('@playwright/test').APIRequestContext, stall: string) => {
  const id = mkImageToken();
  const phone = `9${id.slice(-9)}`;
  return request.post('/api/register', { data: { name: `Stall ${id}`, phone, dob: '1995-06-15', gender: 'Female', tshirtSize: 'M', emergencyName: 'Emergency', emergencyPhone: `6${id.slice(-9)}`, answers: { 'q-bloodgroup': 'O+', 'q-stall': stall } } });
};

test('seat limits: public counters, atomic decrement, full option rejected and disabled', async ({ page, request }) => {
  test.setTimeout(90_000);
  const restore = await setupStallQuestion(request);
  try {
    // /api/event carries the live counters
    let ev = await (await request.get('/api/event')).json();
    const quota = (ev.quotas ?? []).find((q: { questionId: string }) => q.questionId === 'q-stall');
    expect(quota?.options.find((o: { option: string }) => o.option === 'BIG STALL')).toMatchObject({ limit: 1, taken: 0, remaining: 1 });

    // 1 registration for SMALL STALL of 2 → 1 left on both the public counters and admin quotas
    expect((await regWithStall(request, 'SMALL STALL')).ok()).toBeTruthy();
    ev = await (await request.get('/api/event')).json();
    expect((ev.quotas as Array<{ options: Array<{ option: string; remaining: number }> }>).find((q) => q.options.some((o) => o.option === 'SMALL STALL'))?.options.find((o) => o.option === 'SMALL STALL')?.remaining).toBe(1);
    const adminQ = await (await request.get('/api/admin/reg-form/questions')).json();
    expect((adminQ.quotas as Array<{ questionId: string; options: Array<{ option: string; taken: number; remaining: number }> }>).find((q) => q.questionId === 'q-stall')?.options.find((o) => o.option === 'SMALL STALL')).toMatchObject({ taken: 1, remaining: 1 });

    // fill BIG STALL (limit 1): next registration for it is rejected
    expect((await regWithStall(request, 'BIG STALL')).ok()).toBeTruthy();
    const full = await regWithStall(request, 'BIG STALL');
    expect(full.status()).toBe(400);
    expect((await full.json()).error).toContain('is full');

    // front end: buttons show remaining, full one disabled + "Full"
    await page.goto('/register');
    const bigBtn = page.locator('[data-testid="choice-option"]', { hasText: 'BIG STALL' });
    await expect(bigBtn).toBeDisabled();
    await expect(bigBtn).toContainText('Full');
    const smallBtn = page.locator('[data-testid="choice-option"]', { hasText: 'SMALL STALL' });
    await expect(smallBtn).toContainText('1 left');
    await expect(smallBtn).not.toBeDisabled();
    const wsBtn = page.locator('[data-testid="choice-option"]', { hasText: 'WORKSHOP' });
    await expect(wsBtn).toContainText('5 left');
  } finally {
    await restore();
  }
});

test('admin Questions editor shows the seat graph (taken of limit · remaining)', async ({ page, request }) => {
  test.setTimeout(90_000);
  const restore = await setupStallQuestion(request);
  try {
    expect((await regWithStall(request, 'SMALL STALL')).ok()).toBeTruthy();
    const now = (await (await request.get('/api/admin/reg-form/questions')).json()).quotas
      .find((q: { questionId: string }) => q.questionId === 'q-stall').options.find((o: { option: string }) => o.option === 'SMALL STALL') as { taken: number; limit: number };
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await page.goto('/admin?tab=reg form');
    await page.getByTestId('regform-tab-questions').click();
    await page.waitForTimeout(2500);
    const stallCard = page.locator('[data-testid="regq-card"]').filter({ has: page.locator('[data-testid^="q-limit-"]') }).last();
    await expect(stallCard.getByTestId('quota-text').first()).toContainText(`${now.taken} of ${now.limit} registered`);
    // limit input round-trips
    await stallCard.locator('[data-testid^="q-limit-"]').first().fill('25');
    await page.getByRole('button', { name: 'Save questions' }).click();
    await page.waitForTimeout(1200);
    const ev = await (await request.get('/api/event')).json();
    expect((ev.quotas as Array<{ options: Array<{ option: string; limit: number }> }>).find((q) => q.options.some((o) => o.option === 'SMALL STALL'))?.options.find((o) => o.option === 'SMALL STALL')?.limit).toBe(25);
  } finally {
    await restore();
  }
});
