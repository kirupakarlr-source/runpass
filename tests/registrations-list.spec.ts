import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import { formFields } from './form.ts';
import { fmtRunTime, runTime } from '../shared/runTime.ts';
import { startOfRun } from '../server/time.ts';
import type { Participant } from '../shared/types.ts';

/** Admin → Registrations: birthday, when they registered, got the T-shirt and finished – and how long they ran. */
const BASE = 'http://localhost:5180';
const device = async (browser: Browser) => (await browser.newContext({ baseURL: BASE })).request;
async function openList(page: Page) {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('participant-row').first()).toBeVisible();
}
const people = async (page: Page) => (await (await page.request.get('/api/admin/participants')).json()) as Participant[];
const row = (page: Page, barcode: string) => page.locator(`[data-testid="participant-row"][data-barcode="${barcode}"]`);
const times = (page: Page) => page.getByTestId('run-time').evaluateAll((l) => l.map((e) => ({ running: e.getAttribute('data-running') === 'true', text: e.querySelectorAll('p')[1]?.textContent ?? '' })));
const minutes = (t: string) => { const m = /(?:(\d+) h )?(\d+) min/.exec(t)!; return Number(m[1] ?? 0) * 60 + Number(m[2]); };

test('run time: from the start of the run, or the T-shirt when that was later; nothing for people who never came back', () => {
  const at = (min: number) => new Date(Date.parse('2027-01-12T00:30:00Z') + min * 60_000).toISOString(); // minutes after 6:00 am in Salem
  const start = startOfRun({ eventDate: '2027-01-12', eventTime: '06:00' })!;
  expect(start).toBe(at(0));
  const took = (shirt?: number, finish?: number, from?: string, now = 0) => runTime({ tshirtIssuedAt: shirt === undefined ? undefined : at(shirt), certificateIssuedAt: finish === undefined ? undefined : at(finish) }, from, Date.parse(at(now)));
  expect(took(-40, 32, start)).toMatchObject({ ms: 32 * 60_000, official: true, running: false }); // T-shirt at 5:20, ran from 6:00
  expect(took(5, 32, start)).toMatchObject({ ms: 27 * 60_000, official: false }); // came late
  expect(took(-40, 32)).toMatchObject({ ms: 72 * 60_000, official: false }); // no start time set
  expect(took(-40, undefined, start, 12)).toMatchObject({ ms: 12 * 60_000, running: true });
  expect(took(-40, undefined, start, -10)).toMatchObject({ ms: 30 * 60_000, official: false, running: true }); // before the start: since the T-shirt
  expect(took(-40, undefined, start, 13 * 60)).toBeNull(); // hours later: went home, or was never scanned
  expect(took(undefined, 30, start)).toBeNull();
  expect([20_000, 35 * 60_000 + 59_000, 72 * 60_000].map(fmtRunTime)).toEqual(['under 1 min', '35 min', '1 h 12 min']);
  expect(startOfRun({ eventDate: '2027-01-12' })).toBeUndefined();
});

test('every row shows the birthday, the three times and the run time; the export has them too', async ({ page, browser }) => {
  const phone = `8${String(Date.now()).slice(-9)}`, own = await device(browser), vol = await device(browser);
  const { barcode } = await (await own.post('/api/register', { data: { name: 'Kavitha Selvaraj', phone, tshirtSize: 'L', ...formFields(phone), dob: '1961-03-09' } })).json();
  await vol.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
  await openList(page);
  const mine = row(page, barcode);
  await expect(mine.getByTestId('row-details')).toContainText(/Size L · Age 6\d · Female/);
  await expect(mine.getByTestId('row-dob')).toHaveText('Born 9 Mar 1961');
  await expect(mine.getByTestId('cell-registered')).toContainText(/\d{1,2} \w{3}.*\d{1,2}:\d{2}\s?[ap]m/i);
  await expect(mine.getByTestId('badge-t-shirt')).toContainText('Not yet');
  await expect(mine.getByTestId('run-time')).toContainText('—');
  await vol.post('/api/scan/tshirt', { data: { barcode } });
  await expect(mine.getByTestId('badge-t-shirt')).toContainText(/\d{1,2}:\d{2}\s?[ap]m.*volunteer1/i, { timeout: 8000 });
  await expect(mine.getByTestId('run-time')).toContainText('so far');
  await vol.post('/api/scan/certificate', { data: { barcode } });
  await expect(mine.getByTestId('badge-certificate')).toHaveAttribute('data-on', 'true', { timeout: 8000 });
  await expect(mine.getByTestId('run-time')).toHaveAttribute('data-running', 'false');

  const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-csv').click()]);
  const [head, ...lines] = fs.readFileSync((await file.path())!, 'utf8').replace(/^\ufeff/, '').split('\r\n').map((l) => l.split(',').map((c) => c.replace(/^"|"$/g, '')));
  const line = lines.find((l) => l.includes(barcode))!, cell = (name: string) => line[head.indexOf(name)];
  expect(cell('dateOfBirth')).toBe('1961-03-09');
  for (const c of ['registeredAt', 'tshirtIssuedAt', 'certificateIssuedAt']) expect(cell(c)).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/); // Excel reads this as a time
  expect(cell('runTimeMinutes')).toBe('0');
});

test('a tap on a heading sorts the list: quickest first, then slowest first; people without a time come last', async ({ page }) => {
  await openList(page);
  await page.getByTestId('sort-time').click();
  await expect(page.getByRole('columnheader', { name: 'Run time' })).toHaveAttribute('aria-sort', 'ascending');
  const up = await times(page), done = up.filter((t) => t.text && !t.running);
  expect(done.length).toBeGreaterThan(3);
  expect(up.slice(0, done.length).every((t) => !t.running)).toBe(true); // finishers first
  const list = done.map((t) => (t.text.startsWith('under') ? 0 : minutes(t.text)));
  expect(list).toEqual([...list].sort((a, b) => a - b));
  await page.getByTestId('sort-time').click();
  await expect(page.getByRole('columnheader', { name: 'Run time' })).toHaveAttribute('aria-sort', 'descending');
  expect((await times(page)).slice(0, done.length).map((t) => (t.text.startsWith('under') ? 0 : minutes(t.text)))).toEqual([...list].reverse());
  await page.getByTestId('sort-name').click();
  const names = await page.getByTestId('participant-row').locator('[translate="no"].line-clamp-2').allTextContents();
  expect(names).toEqual([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
});

test('who is still out there: one tap shows them; with a start time everyone counts from the start', async ({ page }) => {
  await openList(page);
  const chip = page.getByTestId('still-running'), out = Number(/\((\d+)\)/.exec((await chip.textContent())!)![1]);
  await chip.click();
  await expect(page.getByTestId('participant-row')).toHaveCount(out);
  expect((await times(page)).every((t) => t.running)).toBe(true);
  await chip.click();
  await expect(page.getByTestId('run-time-note')).toContainText('from the T-shirt');
  // the run started 45 minutes ago (on the clock in Salem)
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(Date.now() - 45 * 60_000), get = (t: string) => p.find((x) => x.type === t)!.value;
  try {
    expect((await page.request.put('/api/admin/runner-page', { data: { eventDate: `${get('year')}-${get('month')}-${get('day')}`, eventTime: `${get('hour')}:${get('minute')}` } })).ok()).toBe(true);
    await expect(page.getByTestId('run-time-note')).toContainText('from the start on', { timeout: 8000 });
    const startsAt = (await (await page.request.get('/api/event')).json()).startsAt as string;
    const who = (await people(page)).find((x) => x.tshirtIssuedAt! < startsAt && x.certificateIssuedAt! > startsAt)!, t = runTime(who, startsAt)!;
    expect(t.official).toBe(true);
    await expect(row(page, who.barcode).getByTestId('run-time')).toContainText(fmtRunTime(t.ms));
  } finally {
    await page.request.put('/api/admin/runner-page', { data: { eventDate: '', eventTime: '' } });
  }
});
