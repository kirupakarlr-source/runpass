import { formFields } from './form.ts';
import { test, expect, request as pwRequest, type APIRequestContext, type Locator } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { PrintJob, PrintOverview } from '../shared/print.ts';

// Automatic entry / exit printing, end to end: RunPass server → real print agent process →
// a fake ESC/POS network printer (TCP 9100-style).
// Nothing real is printed or sent.

const API = 'http://localhost:4100';
const KEY_FILE = 'data/e2e-agent.key';

class FakePrinter {
  port = 0;
  prints: Buffer[] = [];
  paperOut = false;
  bytesIn = 0; // every byte that reached the printer (status questions included)
  private server?: net.Server;
  private sockets = new Set<net.Socket>();
  async start(port = 0) {
    this.server = net.createServer((sock) => {
      this.sockets.add(sock);
      const chunks: Buffer[] = [];
      sock.on("data", (d: Buffer) => {
        this.bytesIn += d.length;
        if (d.length === 3 && d[0] === 0x10 && d[1] === 0x04) return void sock.write(Buffer.from([this.paperOut ? 0x72 : 0x12])); // DLE EOT 4
        chunks.push(d);
      });
      sock.on('end', () => { const b = Buffer.concat(chunks); if (b.length) this.prints.push(b); });
      sock.on('close', () => this.sockets.delete(sock));
      sock.on('error', () => {});
    });
    await new Promise<void>((r) => this.server!.listen(port, '127.0.0.1', r));
    this.port = (this.server!.address() as net.AddressInfo).port;
  }
  async stop() {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((r) => this.server!.close(() => r()));
  }
}

const printer = new FakePrinter();
let agent: ChildProcess | null = null;
let agentLog = '';
let admin: APIRequestContext;
let vol: APIRequestContext;

function startAgent(extraEnv: Record<string, string> = {}) {
  agent = spawn(process.execPath, ['print-agent/agent.mjs'], {
    env: {
      ...process.env, ...extraEnv, RUNPASS_URL: API, PRINT_AGENT_KEY_FILE: KEY_FILE, AGENT_JOURNAL: 'data/e2e-agent-journal.json',
      AGENT_PID_FILE: '', AGENT_HEARTBEAT_MS: '400', AGENT_CONNECT_TIMEOUT_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  agent.stdout!.on('data', (d) => (agentLog += d));
  agent.stderr!.on('data', (d) => (agentLog += d));
}
async function stopAgent() {
  if (!agent) return;
  const a = agent;
  agent = null;
  await new Promise<void>((r) => { a.once('exit', () => r()); a.kill('SIGTERM'); });
}

const overview = async (): Promise<PrintOverview> => (await admin.get('/api/admin/print')).json();
/** Make this the one and only printer (removes the others). Returns its id. */
async function onlyPrinter(p: { transport: string; address: string; name: string; role?: string }) {
  for (const x of (await overview()).status.printers) await admin.delete(`/api/admin/print/printers/${x.id}`);
  const r = await admin.post('/api/admin/print/printers', { data: p });
  expect(r.status()).toBe(201);
  return ((await r.json()) as PrintOverview).status.printers.find((x) => x.address === p.address)!.id;
}
let deskId = '';
const jobsFor = async (participantId: string) => (await overview()).jobs.filter((j) => j.participantId === participantId);
async function waitJobs(participantId: string, check: (jobs: PrintJob[]) => boolean, timeout = 15_000) {
  let jobs: PrintJob[] = [];
  await expect.poll(async () => check((jobs = await jobsFor(participantId))), { timeout }).toBe(true);
  return jobs;
}
async function registerRunner(tag: string) {
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const body = { name: `Print ${tag} ${id}`, phone: `98${id.slice(-8)}`, tshirtSize: 'L', ...formFields(`98${id.slice(-8)}`) };
  const r = await admin.post('/api/register', { data: body });
  expect(r.status()).toBe(201);
  const barcode = (await r.json()).barcode as string;
  const all = await (await admin.get('/api/admin/participants')).json();
  return all.find((p: { barcode: string }) => p.barcode === barcode) as { id: string; barcode: string; name: string; phone: string };
}
const scan = async (kind: 'tshirt' | 'certificate', barcode: string) => (await vol.post(`/api/scan/${kind}`, { data: { barcode } })).json();
const READY = /^(online|standby)$/; // standby = nothing queued: the printer is left alone
const isEscPosRaster = (b: Buffer) => b[0] === 0x1b && b[1] === 0x40 && b.includes(Buffer.from([0x1d, 0x76, 0x30, 0x00]));

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await printer.start();

  admin = await pwRequest.newContext({ baseURL: API });
  expect((await admin.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBe(true);
  vol = await pwRequest.newContext({ baseURL: API });
  expect((await vol.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } })).ok()).toBe(true);
  expect((await overview()).settings.paused).toBe(true); // printing starts stopped when RunPass starts
  await admin.put('/api/admin/print/settings', { data: { auto: true, entry: true, exit: true, includeRegistrationId: true, paused: false } });
  deskId = await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Test desk printer' });
  startAgent();
  await expect.poll(async () => (await overview()).status.state, { timeout: 15_000 }).toMatch(READY);
  await expect.poll(async () => (await overview()).stats.pending, { timeout: 15_000 }).toBe(0); // older test scans print first
});

test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) {
    console.log('--- agent log ---\n' + agentLog.split('\n').slice(-25).join('\n'));
    console.log('--- jobs ---\n' + JSON.stringify((await overview()).jobs.slice(0, 3).map((j) => ({ s: j.status, e: j.error, ev: j.event, a: j.attempts })), null, 1));
    console.log('--- status ---\n' + JSON.stringify((await overview()).status));
  }
});

test.afterAll(async () => {
  await stopAgent();
  await printer.stop().catch(() => {});
  await admin.dispose();
  await vol.dispose();
});

test('entry prints name + barcode (+ reg ID), exit prints the name only; amber / red never print', async () => {
  const p = await registerRunner('Entry');
  const before = printer.prints.length;

  expect(await scan('certificate', p.barcode)).toMatchObject({ color: 'red', reason: 'entry-not-made' });
  expect(await jobsFor(p.id)).toHaveLength(0);

  expect(await scan('tshirt', p.barcode)).toMatchObject({ color: 'green' });
  const [entry] = await waitJobs(p.id, (j) => j.length === 1 && j[0].status === 'PRINTED');
  expect(entry).toMatchObject({ event: 'ENTRY', template: 'entry', participantId: p.id, registrationId: p.id, attempts: 1 });
  expect(entry.id).toMatch(/^PJ-/);
  const reg = p.id.replace(/-/g, '').slice(0, 8).toUpperCase();
  expect(entry.data).toEqual({ name: p.name, barcode: p.barcode, registrationId: reg, reg, size: 'L', phone: p.phone, email: expect.any(String), time: expect.any(String) });
  expect(entry.printerId).toBe(deskId);
  await expect.poll(() => printer.prints.length).toBe(before + 1);
  expect(isEscPosRaster(printer.prints.at(-1)!)).toBe(true);

  // amber (already checked in) and red (unknown code): no job, no print
  expect(await scan('tshirt', p.barcode)).toMatchObject({ color: 'amber' });
  expect(await scan('tshirt', 'RUN-NOTREAL1')).toMatchObject({ color: 'red' });

  expect(await scan('certificate', p.barcode)).toMatchObject({ color: 'green' });
  const jobs = await waitJobs(p.id, (j) => j.length === 2 && j.every((x) => x.status === 'PRINTED'));
  const exit = jobs.find((j) => j.event === 'EXIT')!;
  expect(exit.template).toBe('exit');
  expect(exit.data).toEqual({ name: p.name, time: expect.any(String) }); // no barcode, no registration details
  expect(new Set(jobs.map((j) => j.transactionId)).size).toBe(2);
  await expect.poll(() => printer.prints.length).toBe(before + 2);
  expect(await scan('certificate', p.barcode)).toMatchObject({ color: 'amber' });
  await new Promise((r) => setTimeout(r, 1200));
  expect(await jobsFor(p.id)).toHaveLength(2);
  expect(printer.prints.length).toBe(before + 2);
});

test('the same barcode scanned at five desks at once → one job, one label', async () => {
  const p = await registerRunner('Burst');
  const before = printer.prints.length;
  const results = await Promise.all(Array.from({ length: 5 }, () => scan('tshirt', p.barcode)));
  expect(results.filter((r) => r.color === 'green')).toHaveLength(1);
  await waitJobs(p.id, (j) => j.length === 1 && j[0].status === 'PRINTED');
  await new Promise((r) => setTimeout(r, 1200));
  expect(await jobsFor(p.id)).toHaveLength(1);
  expect(printer.prints.length).toBe(before + 1);
});

test('printer offline: job waits, prints exactly once when the printer is back', async () => {
  const port = printer.port;
  await printer.stop();
  const p = await registerRunner('Offline');
  const before = printer.prints.length;
  expect(await scan('tshirt', p.barcode)).toMatchObject({ color: 'green' }); // a label waits → the printer is checked
  await expect.poll(async () => (await overview()).status.state, { timeout: 10_000 }).toBe('offline');
  expect((await overview()).status.error).toMatch(/not reachable/);
  await new Promise((r) => setTimeout(r, 1000));
  const [waiting] = await jobsFor(p.id);
  expect(waiting.status).toBe('PENDING');

  await printer.start(port); // printer switched back on
  await expect.poll(async () => (await overview()).status.state, { timeout: 10_000 }).toMatch(READY);
  const [done] = await waitJobs(p.id, (j) => j[0]?.status === 'PRINTED');
  expect(done.attempts).toBe(1);
  expect(printer.prints.length).toBe(before + 1);
});

test('out of paper shows as a printer error; disconnect holds jobs, reconnect prints them', async () => {
  printer.paperOut = true;
  const paper = await registerRunner('Paper');
  await scan('tshirt', paper.barcode); // a label waits → the printer is checked
  await expect.poll(async () => (await overview()).status, { timeout: 10_000 }).toMatchObject({ state: 'error', error: 'Out of paper' });
  expect((await jobsFor(paper.id))[0].status).toBe('PENDING');
  printer.paperOut = false;
  await waitJobs(paper.id, (j) => j[0]?.status === 'PRINTED');
  await expect.poll(async () => (await overview()).status.state, { timeout: 10_000 }).toMatch(READY);

  expect((await (await admin.post(`/api/admin/print/printers/${deskId}/disconnect`)).json()).status.state).toBe('disconnected');
  const p = await registerRunner('Disc');
  await scan('tshirt', p.barcode);
  await new Promise((r) => setTimeout(r, 1500));
  expect((await jobsFor(p.id))[0].status).toBe('PENDING');
  await admin.post(`/api/admin/print/printers/${deskId}/reconnect`);
  await waitJobs(p.id, (j) => j[0]?.status === 'PRINTED');
});

test('only a confirmed job is PRINTED; retries never double-print; agent key required', async () => {
  await expect.poll(async () => (await overview()).stats.pending, { timeout: 15_000 }).toBe(0);
  await stopAgent(); // drive the agent API by hand
  const key = fs.readFileSync(KEY_FILE, 'utf8').trim();
  const agentApi = await pwRequest.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: `Bearer ${key}` } });
  const bad = await pwRequest.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: 'Bearer wrong-key' } });
  try {
    expect((await bad.post('/api/agent/claim')).status()).toBe(401);
    expect((await admin.post('/api/agent/claim')).status()).toBe(401); // an admin cookie is not an agent key

    // 1) claimed, then the agent goes silent → FAILED "not confirmed", NOT retried automatically
    await admin.post('/api/admin/print/test', { data: { template: 'calibration' } });
    const c1 = await (await agentApi.post('/api/agent/claim', { data: { printerId: deskId } })).json();
    expect(c1.job.template).toBe('calibration');
    expect(c1.raster.widthDots % 8).toBe(0);
    let j1 = (await overview()).jobs.find((j) => j.id === c1.job.id)!;
    expect(j1.status).toBe('PRINTING');
    await new Promise((r) => setTimeout(r, 3500));
    j1 = (await overview()).jobs.find((j) => j.id === c1.job.id)!;
    expect(j1).toMatchObject({ status: 'FAILED' });
    expect(j1.error).toMatch(/No confirmation/);
    await admin.post('/api/admin/print/retry-failed'); // skips "not confirmed" (it may have printed)
    expect((await overview()).jobs.find((j) => j.id === c1.job.id)!.status).toBe('FAILED');
    expect((await agentApi.post('/api/agent/claim', { data: { printerId: deskId } })).status()).toBe(204);
    // …the late confirmation arrives → it did print
    expect((await agentApi.post(`/api/agent/jobs/${c1.job.id}/result`, { data: { leaseId: c1.job.leaseId, ok: true } })).ok()).toBe(true);
    expect((await overview()).jobs.find((j) => j.id === c1.job.id)!.status).toBe('PRINTED');
    expect((await admin.post(`/api/admin/print/jobs/${c1.job.id}/retry`)).status()).toBe(409); // printed jobs are never retried
    const after = await (await admin.post(`/api/admin/print/jobs/${c1.job.id}/reprint`)).json();
    const copy = after.jobs.find((j: PrintJob) => j.reprintOf === c1.job.id);
    expect(copy).toMatchObject({ status: 'PENDING', template: 'calibration' });
    expect(after.jobs.find((j: PrintJob) => j.id === c1.job.id).status).toBe('PRINTED'); // original record untouched
    await admin.post(`/api/admin/print/jobs/${copy.id}/cancel`);

    // 2) nothing reached the printer → back to the queue automatically (after a short wait)
    await admin.post('/api/admin/print/test', { data: { template: 'exit' } });
    const c2 = await (await agentApi.post('/api/agent/claim', { data: { printerId: deskId } })).json();
    await agentApi.post(`/api/agent/jobs/${c2.job.id}/result`, { data: { leaseId: c2.job.leaseId, ok: false, sent: false, error: 'printer not reachable' } });
    expect((await overview()).jobs.find((j) => j.id === c2.job.id)!.status).toBe('PENDING');
    expect((await agentApi.post('/api/agent/claim', { data: { printerId: deskId } })).status()).toBe(204); // waiting before the retry
    await new Promise((r) => setTimeout(r, 2200));
    const c3 = await (await agentApi.post('/api/agent/claim', { data: { printerId: deskId } })).json();
    expect(c3.job).toMatchObject({ id: c2.job.id, attempt: 2 });
    expect(c3.job.leaseId).not.toBe(c2.job.leaseId);
    // 3) failed mid-print (may be half printed) → FAILED, waits for the admin
    await agentApi.post(`/api/agent/jobs/${c3.job.id}/result`, { data: { leaseId: c3.job.leaseId, ok: false, sent: true, error: 'connection lost' } });
    expect((await overview()).jobs.find((j) => j.id === c2.job.id)!.status).toBe('FAILED');
    await admin.post(`/api/admin/print/jobs/${c2.job.id}/retry`);
    // an answer from an old attempt can't touch the retried job
    expect((await agentApi.post(`/api/agent/jobs/${c2.job.id}/result`, { data: { leaseId: c3.job.leaseId, ok: true } })).status()).toBe(409);
    const c4 = await (await agentApi.post('/api/agent/claim', { data: { printerId: deskId } })).json();
    expect(c4.job.id).toBe(c2.job.id);
    expect((await agentApi.post(`/api/agent/jobs/${c4.job.id}/result`, { data: { leaseId: c4.job.leaseId, ok: true } })).ok()).toBe(true);
    expect((await agentApi.post(`/api/agent/jobs/${c4.job.id}/result`, { data: { leaseId: c4.job.leaseId, ok: true } })).ok()).toBe(true); // repeat = no-op
    const final = (await overview()).jobs.find((j) => j.id === c2.job.id)!;
    expect(final).toMatchObject({ status: 'PRINTED', attempts: 3 });
    expect((await overview()).log.some((l) => l.jobId === c2.job.id && /Printed/.test(l.msg))).toBe(true);
  } finally {
    await agentApi.dispose();
    await bad.dispose();
    startAgent();
    await expect.poll(async () => (await overview()).status.state, { timeout: 15_000 }).toMatch(READY);
  }
});

test('Printer page: connect, live mm preview, save alignment, calibration print, switches', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Printer', exact: true }).click();

  await expect(page.getByTestId('print-dashboard')).toBeVisible();
  await expect(page.getByTestId('stat-printer').getByTestId('printer-state')).toHaveAttribute('data-state', READY);
  await expect(page.getByTestId('agent-info')).toContainText('Print agent running');

  // Edit the printer through the page
  await expect(page.getByTestId('printer-row')).toHaveCount(1);
  await page.getByTestId('printer-row').getByTestId('printer-edit').click();
  await page.getByTestId('printer-form').getByTestId('printer-label').fill('Front desk');
  await page.getByTestId('printer-save').click();
  await expect(page.getByTestId('printer-row').getByTestId('printer-name')).toHaveText('Front desk');
  await expect(page.getByTestId('printer-row')).toHaveAttribute('data-state', READY, { timeout: 10_000 });

  // Preview is a real image, sized from the millimetres
  await page.getByTestId('goto-paper').click();
  const img = page.getByTestId('print-preview');
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(400);
  const w58 = await img.evaluate((el: HTMLImageElement) => el.naturalWidth);
  await page.getByTestId('layout-paperWidthMm').fill('80');
  await page.getByTestId('layout-printableWidthMm').fill('72');
  await expect(page.getByTestId('preview-size')).toContainText('80 × 40 mm');
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(w58);
  await page.getByTestId('preview-exit').click();
  await expect(page.getByTestId('preview-size')).toContainText('name only');
  await page.getByTestId('layout-marginLeftMm').fill('150');
  await expect(page.getByText('0–100 mm')).toBeVisible();
  await expect(page.getByTestId('layout-save')).toBeDisabled();
  await page.getByTestId('layout-marginLeftMm').fill('3');
  await page.getByTestId('layout-offsetXMm').fill('1.5');
  await page.getByTestId('layout-save').click();
  await expect(page.getByTestId('layout-msg')).toContainText('Saved');
  await page.reload();
  await expect(page.getByTestId('layout-paperWidthMm')).toHaveValue('80');
  await expect(page.getByTestId('layout-offsetXMm')).toHaveValue('1.5');

  // Calibration print goes through the queue and the agent
  const before = printer.prints.length;
  await page.getByTestId('calibration-print').click();
  await expect(page.getByTestId('layout-msg')).toContainText('Calibration page sent');
  await expect.poll(() => printer.prints.length, { timeout: 10_000 }).toBe(before + 1);
  await page.getByTestId('goto-queue').click();
  await page.getByTestId('queue-filter-PRINTED').click();
  await expect(page.locator('[data-testid="print-job"][data-status="PRINTED"]').filter({ hasText: 'Calibration page' }).first()).toBeVisible();

  // Master switch off → a green scan prints nothing
  await page.getByTestId('goto-printers').click();
  await page.getByTestId('print-auto').click();
  await expect(page.getByTestId('print-auto')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('print-entry')).toBeDisabled();
  const p = await registerRunner('Off');
  expect(await scan('tshirt', p.barcode)).toMatchObject({ color: 'green' });
  expect(await jobsFor(p.id)).toHaveLength(0);
  await page.getByTestId('print-auto').click();
  await expect(page.getByTestId('print-auto')).toHaveAttribute('aria-checked', 'true');
  // Exit labels off on their own
  await page.getByTestId('print-exit').click();
  await expect(page.getByTestId('print-exit')).toHaveAttribute('aria-checked', 'false');
  expect(await scan('certificate', p.barcode)).toMatchObject({ color: 'green' });
  expect(await jobsFor(p.id)).toHaveLength(0);
  await page.getByTestId('print-exit').click();

  await page.getByTestId('goto-activity').click();
  await page.getByTestId('log-toggle').click();
  await expect(page.getByTestId('print-log')).toContainText('Printed');
  // back to defaults for other tests / real use
  await admin.put('/api/admin/print/settings', { data: { layout: { paperWidthMm: 58, printableWidthMm: 48, marginLeftMm: 2, offsetXMm: 0 } } });
});

test('paper sizes and units: presets (A4 …), mm / cm / in / m, custom size, rotate', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Printer', exact: true }).click();

  await page.getByTestId('goto-paper').click();
  await expect(page.getByTestId('paper-preset')).toHaveValue('roll58');
  await page.getByTestId('unit-in').click();
  await expect(page.getByTestId('layout-paperWidthMm')).toHaveValue('2.2835'); // 58 mm
  await page.getByTestId('paper-preset').selectOption('a4');
  await expect(page.getByTestId('layout-paperWidthMm')).toHaveValue('8.2677');
  await expect(page.getByTestId('layout-commandSet')).toHaveValue('driver'); // sheets → office printer
  await page.getByTestId('unit-cm').click();
  await expect(page.getByTestId('layout-paperWidthMm')).toHaveValue('21');
  await expect(page.getByTestId('layout-paperHeightMm')).toHaveValue('29.7');
  await expect(page.getByTestId('preview-size')).toContainText('21 × 29.7 cm');
  const img = page.getByTestId('print-preview');
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(1400); // big sheet → shrunk preview

  await page.getByTestId('paper-swap').click(); // landscape
  await expect(page.getByTestId('layout-paperWidthMm')).toHaveValue('29.7');
  await expect(page.getByTestId('paper-preset')).toHaveValue('a4'); // A4 landscape is still A4
  await page.getByTestId('paper-swap').click();
  await page.getByTestId('unit-m').click();
  await expect(page.getByTestId('layout-paperWidthMm')).toHaveValue('0.21');
  await page.getByTestId('unit-cm').click();
  await page.getByTestId('layout-paperWidthMm').fill('10');
  await expect(page.getByTestId('paper-preset')).toHaveValue('custom');
  await expect(page.getByTestId('paper-size-text')).toContainText('10 × 29.7 cm · 100 × 297 mm');
  await page.getByTestId('layout-save').click();
  await expect(page.getByTestId('layout-msg')).toContainText('Saved');
  const saved = (await overview()).settings.layout;
  expect(saved).toMatchObject({ paperPreset: 'custom', unit: 'cm', paperWidthMm: 100, paperHeightMm: 297, printableWidthMm: 100, commandSet: 'driver' });
  await page.reload();
  await expect(page.getByTestId('layout-paperWidthMm')).toHaveValue('10');
  await expect(page.getByTestId('unit-cm')).toHaveAttribute('aria-checked', 'true');
  // back to the defaults
  await admin.put('/api/admin/print/settings', { data: { layout: { paperPreset: 'roll58', unit: 'mm', paperWidthMm: 58, paperHeightMm: 40, printableWidthMm: 48, commandSet: 'generic', dpi: 203, marginLeftMm: 2, marginRightMm: 2, marginTopMm: 3, marginBottomMm: 3, feedMm: 4 } } });
});

test('office printer (A4 sheet): the whole page goes to the macOS printer as an exact-size image', async () => {
  const dir = fs.mkdtempSync('data/e2e-cups-');
  await stopAgent();
  startAgent({ PATH: `${process.cwd()}/tests/fixtures/fake-cups:${process.env.PATH}`, FAKE_CUPS_DIR: dir });
  try {
    await admin.put('/api/admin/print/settings', { data: { layout: { paperPreset: 'a4', paperWidthMm: 210, paperHeightMm: 297, printableWidthMm: 210, commandSet: 'driver', dpi: 300, marginLeftMm: 10, marginRightMm: 10, marginTopMm: 10, marginBottomMm: 10, feedMm: 0 } } });
    await onlyPrinter({ transport: 'usb', address: 'Office_A4', name: 'Office A4' });
    await expect.poll(async () => (await overview()).status.state, { timeout: 15_000 }).toMatch(READY);
    expect((await overview()).status.devices?.cups).toContainEqual({ name: 'Office_A4', uri: 'usb://Fake/OfficeA4?serial=1', usb: true, description: 'Office A4 Laser', ready: true });

    const p = await registerRunner('Sheet');
    expect(await scan('tshirt', p.barcode)).toMatchObject({ color: 'green' });
    await waitJobs(p.id, (j) => j[0]?.status === 'PRINTED');
    const files = fs.readdirSync(dir);
    const args = fs.readFileSync(`${dir}/${files.find((f) => f.endsWith('.args'))}`, 'utf8').split('\n');
    expect(args).toEqual(expect.arrayContaining(['-d', 'Office_A4', 'media=Custom.210x297mm', 'ppi=300', 'position=top-left']));
    const png = fs.readFileSync(`${dir}/${files.find((f) => f.endsWith('.data'))}`);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const w = png.readUInt32BE(16);
    const h = png.readUInt32BE(20);
    expect(Math.abs((w * 25.4) / 300 - 210)).toBeLessThan(1); // the full A4 width at 300 dpi
    expect(Math.abs((h * 25.4) / 300 - 297)).toBeLessThan(0.5);

    // Office mode on a Wi-Fi (IP) printer is refused clearly: the printer shows why, and nothing is sent to it
    deskId = await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Test desk printer' });
    await expect.poll(async () => (await overview()).status.printers[0]?.error ?? '', { timeout: 15_000 }).toContain('Office printer added by IP');
    const n = printer.prints.length;
    await admin.post('/api/admin/print/test', { data: { template: 'exit' } });
    await new Promise((r) => setTimeout(r, 1500));
    expect((await overview()).jobs[0].status).toBe('PENDING');
    expect(printer.prints.length).toBe(n);
    await admin.post(`/api/admin/print/jobs/${(await overview()).jobs[0].id}/cancel`);
  } finally {
    await admin.put('/api/admin/print/settings', { data: { layout: { paperPreset: 'roll58', unit: 'mm', paperWidthMm: 58, paperHeightMm: 40, printableWidthMm: 48, commandSet: 'generic', dpi: 203, marginLeftMm: 2, marginRightMm: 2, marginTopMm: 3, marginBottomMm: 3, feedMm: 4 } } });
    deskId = await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Test desk printer' });
    await stopAgent();
    startAgent();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('office printer on A4 paper: an A6 bib prints on the A4 in the tray; Printed only once the page is out; stuck / out of paper is shown', async ({ page }) => {
  const dir = fs.mkdtempSync('data/e2e-cups-');
  const FAKE = { PATH: `${process.cwd()}/tests/fixtures/fake-cups:${process.env.PATH}`, FAKE_CUPS_DIR: dir, AGENT_PAGE_TIMEOUT_MS: '1500' };
  const a6 = { paperPreset: 'a6', paperWidthMm: 148, paperHeightMm: 105, printableWidthMm: 148, commandSet: 'driver', dpi: 300, marginLeftMm: 6, marginRightMm: 6, marginTopMm: 6, marginBottomMm: 6, feedMm: 0 };
  const lastArgs = () => {
    const f = fs.readdirSync(dir).filter((x) => x.endsWith('.args')).sort().pop();
    return f ? fs.readFileSync(`${dir}/${f}`, 'utf8').split('\n') : [];
  };
  const testJob = async () => (await overview()).jobs.find((j: { event: string }) => j.event === 'TEST');
  await stopAgent();
  startAgent(FAKE);
  try {
    await admin.put('/api/admin/print/settings', { data: { layout: a6, paused: true } }); // printing stopped (as after a restart)
    const id = await onlyPrinter({ transport: 'usb', address: 'Office_A4', name: 'Office A4' });
    await expect.poll(async () => (await overview()).status.state, { timeout: 15_000 }).toMatch(READY);

    // 1. Test page while printing is stopped: still prints – on the A4 in the tray, at real size (not "Custom 148x105")
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await expect(page.getByTestId('printer-state').first()).toHaveText(/^(Ready|Online)$/);
    const row = page.getByTestId('printer-row').filter({ hasText: 'Office A4' });
    await row.getByTestId('printer-test').click();
    await expect(row.getByTestId('printer-test-status')).toHaveAttribute('data-status', 'PRINTED', { timeout: 15_000 });
    await expect(row.getByTestId('printer-test-status')).toContainText('Test page printed');
    expect(lastArgs()).toEqual(expect.arrayContaining(['-d', 'Office_A4', 'media=A4', 'position=top-left', 'fit-to-page=false']));

    // "Paper of exactly this size" asks for the label's own size
    await page.getByTestId('goto-paper').click();
    await expect(page.getByTestId('office-paper-tray')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('office-paper-exact').click();
    await expect(page.getByTestId('office-paper-exact')).toHaveAttribute('aria-checked', 'true');
    await admin.post('/api/admin/print/test', { data: { template: 'entry', printerId: id } });
    await expect.poll(async () => (await testJob())?.status, { timeout: 15_000 }).toBe('PRINTED');
    expect(lastArgs()).toEqual(expect.arrayContaining(['media=Custom.148x105mm']));
    await admin.put('/api/admin/print/settings', { data: { officePaper: 'tray' } });

    // 2. The printer never finishes the page → cancelled (no surprise print later), reported, not retried by itself
    await stopAgent();
    startAgent({ ...FAKE, FAKE_CUPS_STUCK: '1', AGENT_STUCK_MS: '600000' });
    await expect.poll(async () => (await overview()).status.state, { timeout: 15_000 }).toMatch(READY);
    await page.getByTestId('goto-printers').click();
    await row.getByTestId('printer-test').click();
    await expect(row.getByTestId('printer-test-status')).toHaveAttribute('data-status', 'FAILED', { timeout: 15_000 });
    await expect(row.getByTestId('printer-test-status')).toContainText('Nothing came out of the printer');
    expect(fs.readdirSync(dir).some((f) => f.endsWith('.cancelled'))).toBe(true);
    expect((await testJob())?.attempts).toBe(1);

    // a page left in the Mac's queue for minutes = stuck, shown on the printer (even with nothing to print)
    await stopAgent();
    fs.writeFileSync(`${dir}/job-0-old.args`, ''); // an old page nobody cancelled
    fs.utimesSync(`${dir}/job-0-old.args`, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000)); // sent an hour ago
    startAgent({ ...FAKE, FAKE_CUPS_STUCK: '1', AGENT_STUCK_MS: '1000' });
    await expect.poll(async () => (await overview()).status.printers[0]?.error ?? '', { timeout: 15_000 }).toContain('Stuck since');
    await expect(row.getByTestId('printer-error')).toContainText('in the Mac’s print queue');

    // 3. Out of paper: said in plain words
    await stopAgent();
    startAgent({ ...FAKE, FAKE_CUPS_ALERT: 'media-empty' });
    await expect.poll(async () => (await overview()).status.printers[0]?.error ?? '', { timeout: 15_000 }).toContain('Out of paper');
    await expect(page.getByTestId('stat-printer')).toContainText('Out of paper');
  } finally {
    await admin.put('/api/admin/print/settings', { data: { paused: false, officePaper: 'tray', layout: { paperPreset: 'roll58', unit: 'mm', paperWidthMm: 58, paperHeightMm: 40, printableWidthMm: 48, commandSet: 'generic', dpi: 203, marginLeftMm: 2, marginRightMm: 2, marginTopMm: 3, marginBottomMm: 3, feedMm: 4 } } });
    deskId = await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Test desk printer' });
    await stopAgent();
    startAgent();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('add printer: printers added on this Mac are listed (whatever tab is open) and one tap fills the form', async ({ page }) => {
  await stopAgent();
  startAgent({ PATH: `${process.cwd()}/tests/fixtures/fake-cups:${process.env.PATH}`, AGENT_DISCOVER_MS: '300' });
  try {
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await page.getByTestId('printer-add').click();
    const form = page.getByTestId('printer-form');
    await expect(form.getByTestId('transport-wifi')).toHaveAttribute('aria-current', 'page'); // the Wi-Fi tab is open …
    const mac = form.getByTestId('mac-printer'); // … and the Mac's printers are still there
    await expect(mac).toHaveCount(1, { timeout: 10_000 });
    await expect(mac).toContainText('Office A4 Laser');
    await expect(mac).toContainText('USB');
    await mac.click();
    await expect(form.getByTestId('transport-usb')).toHaveAttribute('aria-current', 'page');
    await expect(form.getByTestId('printer-device')).toHaveValue('Office_A4');
    await expect(form.getByTestId('printer-label')).toHaveValue('Office A4 Laser');
    await expect(form.getByTestId('mac-printer-office-hint')).toContainText('Office printer');
    await form.getByTestId('printer-save').click();
    await expect(page.getByTestId('printer-row').filter({ hasText: 'Office A4 Laser' })).toBeVisible();
    expect((await overview()).status.printers).toContainEqual(expect.objectContaining({ transport: 'usb', address: 'Office_A4', name: 'Office A4 Laser' }));
    // a second form shows it as already added
    await page.getByTestId('printer-add').click();
    await expect(page.getByTestId('printer-form').getByTestId('mac-printer')).toBeDisabled();
    await expect(page.getByTestId('printer-form').getByTestId('mac-printer')).toContainText('already added');
  } finally {
    deskId = await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Test desk printer' });
    await stopAgent();
    startAgent();
  }
});

test('ask before printing: labels wait until Print; Stop printing holds the queue until Start; office printer by IP is never sent a byte', async ({ page }) => {
  try {
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await expect(page.getByTestId('print-control-state')).toHaveText('Printing on');
    await expect(page.getByTestId('print-control')).toContainText('Queue empty');

    // 1. Ask before printing: a green scan makes a label that waits
    await page.getByTestId('print-askfirst').click();
    await expect(page.getByTestId('print-askfirst')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('print-control-state')).toContainText('asks before printing');
    const before = printer.prints.length;
    const a = await registerRunner('Held');
    expect(await scan('tshirt', a.barcode)).toMatchObject({ color: 'green' });
    expect((await jobsFor(a.id))[0].status).toBe('HELD');
    await page.waitForTimeout(1500);
    expect((await jobsFor(a.id))[0].status).toBe('HELD');
    expect(printer.prints.length).toBe(before); // nothing printed
    await expect(page.getByTestId('print-held-all')).toBeVisible();
    await page.getByTestId('goto-queue').click();
    const row = page.locator(`[data-testid="print-job"][data-id="${(await jobsFor(a.id))[0].id}"]`);
    await expect(row.getByTestId('job-status')).toHaveText('WAITING FOR PRINT');
    await row.getByTestId('job-print').click();
    await waitJobs(a.id, (j) => j[0].status === 'PRINTED');
    expect(printer.prints.length).toBe(before + 1);
    // Print all
    const b = await registerRunner('HeldAll');
    expect(await scan('tshirt', b.barcode)).toMatchObject({ color: 'green' });
    page.once('dialog', (d) => d.accept());
    await page.getByTestId('print-held-all').click();
    await waitJobs(b.id, (j) => j[0].status === 'PRINTED');
    await page.getByTestId('goto-printers').click();
    await page.getByTestId('print-askfirst').click();
    await expect(page.getByTestId('print-askfirst')).toHaveAttribute('aria-checked', 'false');

    // 2. Stop printing: labels queue up, nothing goes out; Start prints them
    await page.getByTestId('print-startstop').click();
    await expect(page.getByTestId('print-control')).toHaveAttribute('data-paused', 'true');
    await expect(page.getByTestId('print-control-state')).toHaveText('Printing stopped');
    const c = await registerRunner('Paused');
    expect(await scan('tshirt', c.barcode)).toMatchObject({ color: 'green' });
    await page.waitForTimeout(1500);
    expect((await jobsFor(c.id))[0].status).toBe('PENDING');
    await expect(page.getByTestId('print-control')).toContainText('1 bib / certificate label in the queue');
    await page.getByTestId('print-startstop').click();
    await expect(page.getByTestId('print-control')).toHaveAttribute('data-paused', 'false');
    await waitJobs(c.id, (j) => j[0].status === 'PRINTED');

    // 3. An office printer typed in by IP is never sent anything (it would print every status question as a page)
    await admin.put('/api/admin/print/settings', { data: { layout: { paperPreset: 'a4', paperWidthMm: 210, paperHeightMm: 297, printableWidthMm: 210, commandSet: 'driver', dpi: 300 } } });
    await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'placeholder' });
    const added = await admin.post('/api/admin/print/printers', { data: { transport: 'wifi', address: `127.000.000.001:${printer.port + 1}`, name: 'Brother by IP' } });
    expect(added.status()).toBe(201);
    const id = ((await added.json()) as PrintOverview).status.printers.find((p) => p.name === 'Brother by IP')!.id;
    expect((await overview()).status.printers.find((p) => p.id === id)!.address).toBe(`127.0.0.1:${printer.port + 1}`); // leading zeros dropped
    await admin.delete(`/api/admin/print/printers/${(await overview()).status.printers.find((p) => p.name === 'placeholder')!.id}`);
    await admin.put(`/api/admin/print/printers/${id}`, { data: { transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Brother by IP' } });
    await expect.poll(async () => (await overview()).status.printers.find((p) => p.id === id)?.error ?? '', { timeout: 10_000 }).toContain('Office printer added by IP');
    const bytes = printer.bytesIn;
    await page.waitForTimeout(2000);
    expect(printer.bytesIn).toBe(bytes);
    expect((await admin.post('/api/admin/print/printers', { data: { transport: 'wifi', address: '000.000.000.000', name: 'x' } })).status()).toBe(400);
  } finally {
    await admin.put('/api/admin/print/settings', { data: { askFirst: false, paused: false, layout: { paperPreset: 'roll58', unit: 'mm', paperWidthMm: 58, paperHeightMm: 40, printableWidthMm: 48, commandSet: 'generic', dpi: 203, marginLeftMm: 2, marginRightMm: 2, marginTopMm: 3, marginBottomMm: 3, feedMm: 4 } } });
    deskId = await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Test desk printer' });
    await expect.poll(async () => (await overview()).status.state, { timeout: 15_000 }).toMatch(READY);
  }
});

test('the printer is left alone while the queue is empty or printing is stopped; Start prints only what is queued', async () => {
  // queue empty → standby, and not a single byte (or connection) goes to the printer
  await expect.poll(async () => (await overview()).status.state, { timeout: 10_000 }).toBe('standby');
  let bytes = printer.bytesIn;
  await new Promise((r) => setTimeout(r, 2500));
  expect(printer.bytesIn).toBe(bytes);

  // Stop printing → labels queue up, the printer is still left alone
  await admin.put('/api/admin/print/settings', { data: { paused: true } });
  const a = await registerRunner('StopA');
  const b = await registerRunner('StopB');
  expect(await scan('tshirt', a.barcode)).toMatchObject({ color: 'green' });
  expect(await scan('tshirt', b.barcode)).toMatchObject({ color: 'green' });
  expect(await scan('tshirt', a.barcode)).toMatchObject({ color: 'amber' }); // scanned again: no second bib
  bytes = printer.bytesIn;
  const before = printer.prints.length;
  await new Promise((r) => setTimeout(r, 2500));
  expect(printer.bytesIn).toBe(bytes);
  expect((await overview()).status.state).toBe('standby');
  expect((await jobsFor(a.id)).length).toBe(1);

  // Start printing → exactly the queued bibs, one each; then back to standby, silent again
  await admin.put('/api/admin/print/settings', { data: { paused: false } });
  await waitJobs(a.id, (j) => j[0]?.status === 'PRINTED');
  await waitJobs(b.id, (j) => j[0]?.status === 'PRINTED');
  expect(printer.prints.length).toBe(before + 2);
  await expect.poll(async () => (await overview()).status.state, { timeout: 10_000 }).toBe('standby');
  await new Promise((r) => setTimeout(r, 1000));
  bytes = printer.bytesIn;
  await new Promise((r) => setTimeout(r, 2500));
  expect(printer.bytesIn).toBe(bytes);
});

test('several printers: add n printers; jobs spread across them; entry-only / exit-only roles; test print to one printer', async ({ page }) => {
  const second = new FakePrinter();
  const third = new FakePrinter();
  await second.start();
  await third.start();
  try {
    deskId = await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Desk A' });
    // add two more through the page
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await expect(page.getByTestId('printer-row')).toHaveCount(1);
    for (const [fp, name] of [[second, 'Desk B'], [third, 'Desk C']] as const) {
      await page.getByTestId('printer-add').click();
      const form = page.getByTestId('printer-form');
      await form.getByTestId('transport-wifi').click();
      await form.getByTestId('printer-address').fill(`127.0.0.1:${fp.port}`);
      await form.getByTestId('printer-label').fill(name);
      await form.getByTestId('printer-save').click();
      await expect(page.locator(`[data-testid="printer-row"][data-name="${name}"]`)).toBeVisible();
    }
    await expect(page.getByTestId('printer-row')).toHaveCount(3);
    // the same printer twice is refused
    await page.getByTestId('printer-add').click();
    await page.getByTestId('printer-form').getByTestId('printer-address').fill(`127.0.0.1:${second.port}`);
    await page.getByTestId('printer-save').click();
    await expect(page.getByTestId('print-error')).toContainText('already in the list');
    for (const name of ['Desk A', 'Desk B', 'Desk C']) {
      await expect(page.locator(`[data-testid="printer-row"][data-name="${name}"]`)).toHaveAttribute('data-state', READY, { timeout: 15_000 });
    }
    await expect(page.getByTestId('stat-printer')).toContainText('3 of 3 ready');
    const ids = Object.fromEntries((await overview()).status.printers.map((p) => [p.name, p.id]));

    // a rush of 9 check-ins spreads over the three printers – each label printed exactly once
    const before = [printer, second, third].map((x) => x.prints.length);
    const people = await Promise.all(Array.from({ length: 9 }, (_, i) => registerRunner(`Rush${i}`)));
    await Promise.all(people.map((p) => scan('tshirt', p.barcode)));
    for (const p of people) await waitJobs(p.id, (j) => j.length === 1 && j[0].status === 'PRINTED');
    const added = [printer, second, third].map((x, i) => x.prints.length - before[i]);
    expect(added.reduce((a, b) => a + b, 0)).toBe(9);
    const usedPrinters = new Set((await overview()).jobs.filter((j) => people.some((p) => p.id === j.participantId)).map((j) => j.printerId));
    expect(usedPrinters.size).toBeGreaterThan(1);

    // roles: A entry only, B exit only, C disconnected
    await page.locator('[data-testid="printer-row"][data-name="Desk A"]').getByTestId('printer-role').selectOption('entry');
    await page.locator('[data-testid="printer-row"][data-name="Desk B"]').getByTestId('printer-role').selectOption('exit');
    await page.locator('[data-testid="printer-row"][data-name="Desk C"]').getByTestId('printer-disconnect').click();
    await expect(page.locator('[data-testid="printer-row"][data-name="Desk C"]')).toHaveAttribute('data-state', 'disconnected');
    const q = await registerRunner('Roles');
    await scan('tshirt', q.barcode);
    await scan('certificate', q.barcode);
    const jobs = await waitJobs(q.id, (j) => j.length === 2 && j.every((x) => x.status === 'PRINTED'));
    expect(jobs.find((j) => j.event === 'ENTRY')!.printerId).toBe(ids['Desk A']);
    expect(jobs.find((j) => j.event === 'EXIT')!.printerId).toBe(ids['Desk B']);
    await page.getByTestId('goto-queue').click();
    await page.getByTestId('queue-filter-PRINTED').click();
    await expect(page.locator(`[data-testid="print-job"][data-name="${q.name}"][data-event="ENTRY"]`).getByTestId('job-printer')).toHaveText('Desk A');
    await expect(page.locator(`[data-testid="print-job"][data-name="${q.name}"][data-event="EXIT"]`).getByTestId('job-printer')).toHaveText('Desk B');

    // nobody takes exit labels → a clear warning, and the exit label waits
    await page.getByTestId('goto-printers').click();
    await page.locator('[data-testid="printer-row"][data-name="Desk B"]').getByTestId('printer-disconnect').click();
    await expect(page.getByTestId('printer-uncovered')).toContainText('exit labels');
    const r = await registerRunner('Waits');
    await scan('tshirt', r.barcode);
    await scan('certificate', r.barcode);
    await waitJobs(r.id, (j) => j.find((x) => x.event === 'ENTRY')?.status === 'PRINTED');
    await new Promise((res) => setTimeout(res, 1500));
    expect((await jobsFor(r.id)).find((j) => j.event === 'EXIT')!.status).toBe('PENDING');
    // Desk C back, taking both → it prints the waiting exit label
    await page.locator('[data-testid="printer-row"][data-name="Desk C"]').getByTestId('printer-reconnect').click();
    await expect(page.getByTestId('printer-uncovered')).toHaveCount(0);
    const done = await waitJobs(r.id, (j) => j.every((x) => x.status === 'PRINTED'));
    expect(done.find((j) => j.event === 'EXIT')!.printerId).toBe(ids['Desk C']);

    // Test goes to that printer only
    const cBefore = third.prints.length;
    await page.locator('[data-testid="printer-row"][data-name="Desk C"]').getByTestId('printer-test').click();
    await expect.poll(() => third.prints.length, { timeout: 10_000 }).toBe(cBefore + 1);

    // remove one
    page.once('dialog', (d) => d.accept());
    await page.locator('[data-testid="printer-row"][data-name="Desk B"]').getByTestId('printer-remove').click();
    await expect(page.getByTestId('printer-row')).toHaveCount(2);
  } finally {
    deskId = await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Test desk printer' });
    await second.stop();
    await third.stop();
  }
});

test('label template: upload one PNG/JPEG, choose fields, portrait/landscape, prints on thermal and in full colour on office printers', async ({ page }) => {
  const { PNG } = await import('pngjs');
  const jpeg = (await import('jpeg-js')).default;
  const dir = fs.mkdtempSync('data/e2e-tpl-');
  const art = new PNG({ width: 1200, height: 900 });
  for (let i = 0; i < art.data.length; i += 4) { art.data[i] = 20; art.data[i + 1] = 140; art.data[i + 2] = 230; art.data[i + 3] = 255; }
  const pngFile = `${dir}/event-art.png`;
  fs.writeFileSync(pngFile, PNG.sync.write(art));
  const jpgFile = `${dir}/event-art.jpg`;
  fs.writeFileSync(jpgFile, jpeg.encode({ data: Buffer.alloc(3840 * 2160 * 4, 200), width: 3840, height: 2160 }, 80).data); // 4K
  try {
    // only images are accepted; volunteers can't upload
    expect((await admin.post('/api/admin/print/template/image', { headers: { 'content-type': 'image/png' }, data: Buffer.from('not an image') })).status()).toBe(400);
    expect((await vol.post('/api/admin/print/template/image', { headers: { 'content-type': 'image/png' }, data: fs.readFileSync(pngFile) })).status()).toBe(403);

    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();

    await page.getByTestId('goto-template').click();
    await page.getByTestId('open-finetune').click();
    await page.getByTestId('template-file').setInputFiles(pngFile);
    await expect(page.getByTestId('template-msg')).toContainText('Uploaded event-art.png');
    await expect(page.getByTestId('template-px')).toContainText('1200 × 900 px');
    await expect(page.getByTestId('template-enabled')).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => page.getByTestId('template-thumb').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(1200);
    // one image at a time: a 4K JPEG replaces it
    await page.getByTestId('template-file').setInputFiles(jpgFile);
    await expect(page.getByTestId('template-px')).toContainText('3840 × 2160 px');
    await expect(page.getByTestId('template-quality')).toHaveText('Sharp');
    expect(fs.readdirSync('data/e2e-templates').filter((f) => f.startsWith('tpl-'))).toHaveLength(1);

    // pick fields: phone on, own text with placeholders
    const field = (kind: string) => page.locator(`[data-testid="template-field"][data-kind="${kind}"]`);
    await field('phone').getByTestId('field-on').click();
    await page.getByTestId('template-add-text').click();
    await field('text').getByTestId('field-text').fill('Size {size} · {time}');
    await field('name').getByTestId('field-size').fill('16');
    await page.getByTestId('template-save').click();
    await expect(page.getByTestId('template-msg')).toContainText('Template saved');
    const t = (await overview()).template;
    expect(t.elements.find((e) => e.kind === 'phone')!.enabled).toBe(true);
    expect(t.elements.find((e) => e.kind === 'text')!.text).toBe('Size {size} · {time}');
    const img = page.getByTestId('template-preview');
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(100);

    // 58 × 40 mm is landscape; portrait swaps the paper and the fields move with it
    await expect(page.getByTestId('orient-landscape')).toHaveAttribute('aria-checked', 'true');
    const nameY = t.elements.find((e) => e.kind === 'name')!.yMm;
    await page.getByTestId('orient-portrait').click();
    await expect(page.getByTestId('template-paper')).toContainText('40 × 58 mm');
    await page.getByTestId('template-save').click();
    await expect.poll(async () => (await overview()).settings.layout.paperWidthMm).toBe(40);
    await expect.poll(async () => (await overview()).template.elements.find((e) => e.kind === 'name')!.yMm).not.toBe(nameY);
    await page.getByTestId('orient-landscape').click();
    await expect(page.getByTestId('template-paper')).toContainText('58 × 40 mm');
    await page.getByTestId('template-save').click();
    await expect.poll(async () => (await overview()).settings.layout.paperWidthMm).toBe(58);

    // a check-in prints with the template on the thermal printer
    const before = printer.prints.length;
    const p = await registerRunner('Tpl');
    await scan('tshirt', p.barcode);
    const [job] = await waitJobs(p.id, (j) => j[0]?.status === 'PRINTED');
    expect(job.data).toMatchObject({ name: p.name, barcode: p.barcode, size: 'L', phone: p.phone });
    expect(printer.prints.length).toBe(before + 1);

    // office printer: the job is a full-colour page at the printer's resolution
    await stopAgent();
    const officeId = await onlyPrinter({ transport: 'usb', address: 'Office_A4', name: 'Office A4' });
    await admin.put('/api/admin/print/settings', { data: { layout: { paperPreset: 'a4', paperWidthMm: 210, paperHeightMm: 297, printableWidthMm: 210, commandSet: 'driver', dpi: 300, marginLeftMm: 10, marginRightMm: 10, marginTopMm: 10, marginBottomMm: 10, feedMm: 0 } } });
    await admin.post('/api/admin/print/test', { data: { template: 'entry', printerId: officeId } });
    const key = fs.readFileSync(KEY_FILE, 'utf8').trim();
    const agentApi = await pwRequest.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: `Bearer ${key}` } });
    const claim = await (await agentApi.post('/api/agent/claim', { data: { printerId: officeId } })).json();
    const page1 = Buffer.from(claim.image, 'base64');
    expect(claim.raster).toBeUndefined();
    expect(page1.subarray(1, 4).toString()).toBe('PNG');
    expect(page1.readUInt32BE(16)).toBe(2480); // A4 width at 300 dpi
    expect([2, 6]).toContain(page1[25]); // colour PNG (RGB / RGBA), not black-and-white
    await agentApi.post(`/api/agent/jobs/${claim.job.id}/result`, { data: { leaseId: claim.job.leaseId, ok: true } });
    await agentApi.dispose();

    // remove the image
    page.once('dialog', (d) => d.accept());
    await page.getByTestId('template-remove').click();
    await expect(page.getByTestId('template-upload')).toBeVisible();
    expect(fs.readdirSync('data/e2e-templates').filter((f) => f.startsWith('tpl-'))).toHaveLength(0);
  } finally {
    await admin.put('/api/admin/print/template', { data: { enabled: false } });
    await admin.delete('/api/admin/print/template/image');
    await admin.put('/api/admin/print/settings', { data: { layout: { paperPreset: 'roll58', unit: 'mm', paperWidthMm: 58, paperHeightMm: 40, printableWidthMm: 48, commandSet: 'generic', dpi: 203, marginLeftMm: 2, marginRightMm: 2, marginTopMm: 3, marginBottomMm: 3, feedMm: 4 } } });
    deskId = await onlyPrinter({ transport: 'wifi', address: `127.0.0.1:${printer.port}`, name: 'Test desk printer' });
    if (!agent) startAgent();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bib numbers: given at check-in in check-in order; scanning the number checks out; labels carry the number', async ({ page }) => {
  const set = async (numbering: object) => {
    const r = await admin.put('/api/admin/print/settings', { data: { numbering } });
    expect(r.ok()).toBe(true);
    return ((await r.json()) as PrintOverview);
  };
  const personOf = async (barcode: string) => (await (await admin.get('/api/admin/participants')).json()).find((x: { barcode: string }) => x.barcode === barcode);
  try {
    expect((await admin.put('/api/admin/print/settings', { data: { numbering: { from: 10, to: 5 } } })).status()).toBe(400);
    const o = await set({ enabled: true, from: 50001, to: 99999, entryCode: 'number', exitShows: 'name' });
    expect(o.numbering.waiting).toBe(0); // every checked-in runner already has a number
    expect(o.numbering.next).toBe(50001);

    // registering gives no number – checking in does
    const p = await registerRunner('Num');
    expect((await personOf(p.barcode)).printNumber).toBeUndefined();
    expect(await scan('tshirt', p.barcode)).toMatchObject({ color: 'green', name: p.name });
    const pn = (await personOf(p.barcode)).printNumber as number;
    expect(pn).toBe(50001);
    const [entry] = await waitJobs(p.id, (j) => j[0]?.status === 'PRINTED');
    expect(entry.data).toMatchObject({ barcode: String(pn), number: String(pn), name: p.name });
    expect(await scan('tshirt', String(pn))).toMatchObject({ color: 'amber' }); // same person by number
    // the number is never public: not a pass, and the pass shows the regular code
    expect((await admin.get(`/api/pass/${pn}`)).status()).toBe(404);
    expect(await (await admin.get(`/api/pass/${p.barcode}`)).json()).toEqual({ barcode: p.barcode, name: p.name });

    // exit: name + number (no barcode), checked out by scanning the number
    await set({ exitShows: 'name-number' });
    expect(await scan('certificate', String(pn))).toMatchObject({ color: 'green' });
    const done = await waitJobs(p.id, (j) => j.length === 2 && j.every((x) => x.status === 'PRINTED'));
    expect(done.find((j) => j.event === 'EXIT')!.data).toEqual({ name: p.name, time: expect.any(String), number: String(pn) });

    // check-in order, not registration order: B registers after A but checks in first
    await set({ exitShows: 'name-number-barcode', entryCode: 'barcode' });
    const a = await registerRunner('NumA');
    const q = await registerRunner('NumB');
    await scan('tshirt', q.barcode);
    await scan('tshirt', a.barcode);
    const qn = (await personOf(q.barcode)).printNumber as number;
    expect(qn).toBe(pn + 1);
    expect((await personOf(a.barcode)).printNumber).toBe(pn + 2);
    await scan('certificate', q.barcode);
    const qj = await waitJobs(q.id, (j) => j.length === 2 && j.every((x) => x.status === 'PRINTED'));
    expect(qj.find((j) => j.event === 'ENTRY')!.data.barcode).toBe(q.barcode);
    expect(qj.find((j) => j.event === 'EXIT')!.data).toMatchObject({ barcode: String(qn), number: String(qn) });
    await waitJobs(a.id, (j) => j[0]?.status === 'PRINTED');

    // page: card, stats, number next to the name, search by number
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByLabel('Search registrations').fill(String(qn));
    await expect(page.getByTestId('participant-row')).toHaveCount(1);
    await expect(page.getByTestId('participant-row').getByTestId('print-number')).toHaveText(`#${qn}`);
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await page.getByTestId('goto-numbers').click();
    await expect(page.getByTestId('numbering-enabled')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('numbering-stats')).toContainText(`Next check-in gets ${pn + 3}`);
    await expect(page.getByTestId('exit-shows-name-number-barcode')).toHaveAttribute('aria-checked', 'true');

    // range full: the next runner checks in without a number and prints the regular code
    await page.getByTestId('numbering-to').fill(String(pn + 2));
    await page.getByTestId('numbering-save').click();
    await set({ entryCode: 'number' });
    const r = await registerRunner('Full');
    await scan('tshirt', r.barcode);
    expect((await personOf(r.barcode)).printNumber).toBeUndefined();
    await expect(page.getByTestId('numbering-stats')).toContainText('range full – 1 without a number');
    const [rj] = await waitJobs(r.id, (j) => j[0]?.status === 'PRINTED');
    expect(rj.data.barcode).toBe(r.barcode);

    // renumber checked-in runners from the start of the range
    page.once('dialog', (d) => d.accept());
    await page.getByTestId('numbering-renumber').click();
    await expect(page.getByTestId('numbering-stats')).toContainText('have a number');
    const nums = (await (await admin.get('/api/admin/participants')).json()).map((x: { printNumber?: number }) => x.printNumber).filter(Boolean).sort((a: number, b: number) => a - b);
    expect(nums[0]).toBe(50001); // starts again from "from"
    expect(nums.every((v: number, i: number) => v === 50001 + i)).toBe(true); // no gaps

    // switched off: numbers no longer scan
    await page.getByTestId('numbering-enabled').click();
    await expect(page.getByTestId('numbering-enabled')).toHaveAttribute('aria-checked', 'false');
    expect(await scan('certificate', '50001')).toEqual({ color: 'red', reason: 'invalid' });
  } finally {
    await set({ enabled: false, from: 1001, to: 9999, entryCode: 'number', exitShows: 'name' });
  }
});

test('print queue: remove jobs one by one or ticked together; a job printing right now is kept', async ({ page }) => {
  // three waiting jobs on a disconnected printer, then cancelled → FAILED "Cancelled by admin"
  await admin.post(`/api/admin/print/printers/${deskId}/disconnect`);
  const made: string[] = [];
  for (let i = 0; i < 3; i++) {
    const o = await (await admin.post('/api/admin/print/test', { data: { template: 'exit', printerId: deskId } })).json() as PrintOverview;
    made.push(o.jobs[0].id);
  }
  for (const id of made) await admin.post(`/api/admin/print/jobs/${id}/cancel`);
  try {
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await page.getByTestId('goto-queue').click();
    const row = (id: string) => page.locator(`[data-testid="print-job"][data-id="${id}"]`);
    for (const id of made) await expect(row(id)).toBeVisible();

    // one from its ✕
    page.once('dialog', (d) => { expect(d.message()).toContain('check-in / check-out itself stays recorded'); d.accept(); });
    await row(made[0]).getByTestId('job-remove').click();
    await expect(row(made[0])).toHaveCount(0);

    // the other two ticked → Remove 2
    await row(made[1]).getByTestId('queue-select').check();
    await row(made[2]).getByTestId('queue-select').check();
    await expect(page.getByTestId('queue-selected')).toHaveText('2 selected');
    page.once('dialog', (d) => d.accept());
    await page.getByTestId('queue-remove-selected').click();
    await expect(row(made[1])).toHaveCount(0);
    await expect(row(made[2])).toHaveCount(0);
    expect((await overview()).jobs.some((j) => made.includes(j.id))).toBe(false);

    // printing right now: kept
    await stopAgent();
    await admin.post(`/api/admin/print/printers/${deskId}/reconnect`);
    await admin.post('/api/admin/print/test', { data: { template: 'calibration', printerId: deskId } });
    const key = fs.readFileSync(KEY_FILE, 'utf8').trim();
    const agentApi = await pwRequest.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: `Bearer ${key}` } });
    const c = await (await agentApi.post('/api/agent/claim', { data: { printerId: deskId } })).json();
    const r = await (await admin.post('/api/admin/print/jobs/remove', { data: { ids: [c.job.id] } })).json();
    expect(r).toMatchObject({ removed: 0, kept: 1 });
    await agentApi.post(`/api/agent/jobs/${c.job.id}/result`, { data: { leaseId: c.job.leaseId, ok: true } });
    await agentApi.dispose();
    expect((await vol.post('/api/admin/print/jobs/remove', { data: { ids: [c.job.id] } })).status()).toBe(403);
  } finally {
    await admin.post(`/api/admin/print/printers/${deskId}/reconnect`);
    if (!agent) startAgent();
  }
});

test('number under the barcode: its size can be set (standard layout and template)', async ({ page }) => {
  const prev = async (layout: object) => (await admin.get(`/api/admin/print/preview?template=entry&layout=${encodeURIComponent(JSON.stringify(layout))}`)).body();
  const auto = await prev({ barcodeTextPt: 0 });
  const big = await prev({ barcodeTextPt: 20 });
  expect(Buffer.compare(auto, big)).not.toBe(0); // the label changes
  try {
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await page.getByTestId('goto-paper').click();
    await page.getByTestId('layout-barcodeTextPt').fill('18');
    await page.getByTestId('layout-save').click();
    await expect(page.getByTestId('layout-msg')).toContainText('Saved');
    expect((await overview()).settings.layout.barcodeTextPt).toBe(18);

    await page.getByTestId('goto-template').click();
    await page.getByTestId('open-finetune').click();
    const bar = page.locator('[data-testid="template-field"][data-kind="barcode"]');
    await bar.getByTestId('field-text-size').fill('40');
    await page.getByTestId('template-save').click();
    await expect(page.getByTestId('template-msg')).toContainText('Template saved');
    expect((await overview()).template.elements.find((e) => e.kind === 'barcode')!.textPt).toBe(40);
  } finally {
    await admin.put('/api/admin/print/settings', { data: { layout: { barcodeTextPt: 0 } } });
  }
});

test('barcode height goes down to 0.1 in, and inch values stay as typed', async ({ page }) => {
  try {
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await page.getByTestId('goto-paper').click();
    await page.getByTestId('unit-in').click();
    await page.getByTestId('layout-barcodeHeightMm').fill('0.1');
    await page.getByTestId('layout-save').click();
    await expect(page.getByTestId('layout-msg')).toContainText('Saved');
    expect((await overview()).settings.layout.barcodeHeightMm).toBe(2.54);
    await page.reload();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await page.getByTestId('goto-paper').click();
    await expect(page.getByTestId('layout-barcodeHeightMm')).toHaveValue('0.1');
    await page.getByTestId('layout-barcodeHeightMm').fill('0.05'); // 1.27 mm – too small
    await expect(page.getByTestId('layout-save')).toBeDisabled();
  } finally {
    await admin.put('/api/admin/print/settings', { data: { layout: { unit: 'mm', barcodeHeightMm: 12 } } });
  }
});

test('template fields can be turned 90 / 180 / 270 degrees', async ({ page }) => {
  const tplPreview = async (rotate: number) => {
    const t = (await overview()).template;
    const tpl = { ...t, enabled: true, elements: t.elements.map((e) => (e.kind === 'name' ? { ...e, enabled: true, rotate } : e)) };
    return (await admin.get(`/api/admin/print/preview?template=entry&tpl=${encodeURIComponent(JSON.stringify(tpl))}`)).body();
  };
  expect(Buffer.compare(await tplPreview(0), await tplPreview(90))).not.toBe(0);
  try {
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await page.getByTestId('goto-template').click();
    await page.getByTestId('open-finetune').click();
    const name = page.locator('[data-testid="template-field"][data-kind="name"]');
    await name.getByTestId('field-rotate').selectOption('90');
    await page.getByTestId('template-save').click();
    await expect(page.getByTestId('template-msg')).toContainText('Template saved');
    const els = (await overview()).template.elements;
    expect(els.find((e) => e.kind === 'name')!.rotate).toBe(90);
    expect(els.find((e) => e.kind === 'barcode')!.rotate ?? 0).toBe(0);
    await page.reload();
    await page.getByTestId('open-finetune').click();
    await expect(page.locator('[data-testid="template-field"][data-kind="name"]').getByTestId('field-rotate')).toHaveValue('90');
  } finally {
    const t = (await overview()).template;
    await admin.put('/api/admin/print/template', { data: { elements: t.elements.map((e) => ({ ...e, rotate: 0 })) } });
  }
});

test('Label template tab has its own page & alignment block (not the whole Paper & alignment card)', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Printer', exact: true }).click();
  await page.getByTestId('goto-template').click();
    await page.getByTestId('open-finetune').click();
  const section = page.getByTestId('section-template');
  await expect(section.getByTestId('template-drop')).toBeVisible();
  await expect(section.getByTestId('template-alignment')).toBeVisible();
  await expect(section.getByTestId('layout-marginLeftMm')).toHaveCount(0); // the full card is on its own tab only
  // margins / shift / units are saved with the template
  await section.getByTestId('tpl-unit-mm').click();
  await section.getByTestId('tpl-margin-l').fill('6');
  await section.getByTestId('tpl-offset-x').fill('1.5');
  await page.getByTestId('template-save').click();
  await expect(page.getByTestId('template-msg')).toContainText('Template saved');
  const l = (await overview()).settings.layout;
  expect(l).toMatchObject({ marginLeftMm: 6, offsetXMm: 1.5 });
  await admin.put('/api/admin/print/settings', { data: { layout: { marginLeftMm: 2, offsetXMm: 0 } } });
});

test('template barcode: bars and the number under them switch on / off separately; barcodes are never rotated', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Printer', exact: true }).click();
  await page.getByTestId('goto-template').click();
    await page.getByTestId('open-finetune').click();
  const bar = page.locator('[data-testid="template-field"][data-kind="barcode"]');
  await expect(bar.getByTestId('field-rotate')).toHaveCount(0);
  await expect(page.locator('[data-testid="template-field"][data-kind="name"]').getByTestId('field-rotate')).toBeVisible();
  try {
    if ((await bar.getByTestId('field-bars').getAttribute('aria-checked')) !== 'true') await bar.getByTestId('field-bars').click();
    if ((await bar.getByTestId('field-number').getAttribute('aria-checked')) !== 'true') await bar.getByTestId('field-number').click();
    await bar.getByTestId('field-bars').click(); // bars off, number stays
    await expect(bar.getByTestId('field-bars')).toHaveAttribute('aria-checked', 'false');
    await expect(bar.getByTestId('field-number')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('template-save').click();
    await expect(page.getByTestId('template-msg')).toContainText('Template saved');
    let b = (await overview()).template.elements.find((e) => e.kind === 'barcode')!;
    expect(b).toMatchObject({ enabled: true, showBars: false, showText: true });
    await bar.getByTestId('field-number').click(); // both off → nothing of the barcode prints
    await page.getByTestId('template-save').click();
    await expect.poll(async () => (await overview()).template.elements.find((e) => e.kind === 'barcode')!.enabled).toBe(false);
    await bar.getByTestId('field-bars').click(); // bars back on, number off
    await page.getByTestId('template-save').click();
    await expect.poll(async () => (await overview()).template.elements.find((e) => e.kind === 'barcode')!.showBars).toBe(true);
    b = (await overview()).template.elements.find((e) => e.kind === 'barcode')!;
    expect(b).toMatchObject({ enabled: true, showBars: true, showText: false });
  } finally {
    const t = (await overview()).template;
    await admin.put('/api/admin/print/template', { data: { elements: t.elements.map((e) => (e.kind === 'barcode' ? { ...e, enabled: true, showBars: true, showText: true } : e)) } });
  }
});

test('entry and exit labels have their own fields; the panel follows the Entry / Exit preview', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Printer', exact: true }).click();
  await page.getByTestId('goto-template').click();
    await page.getByTestId('open-finetune').click();
  const name = () => page.locator('[data-testid="template-field"][data-kind="name"]');
  const before = (await overview()).template;
  try {
    await page.getByTestId('edit-entry').click();
    await expect(page.getByTestId('fields-for')).toContainText('Entry label');
    await name().getByTestId('field-size').fill('41');
    // the preview tab switches the panel too
    await page.getByTestId('template-preview-exit').click();
    await expect(page.getByTestId('fields-for')).toContainText('Exit label');
    await expect(page.getByTestId('edit-exit')).toHaveAttribute('aria-current', 'page');
    await expect(name().getByTestId('field-size')).not.toHaveValue('41'); // the exit label's own name size
    await expect(page.locator('[data-testid="template-field"][data-kind="phone"]')).toHaveCount(0); // not allowed on exit labels
    await name().getByTestId('field-size').fill('23');
    await page.getByTestId('template-save').click();
    await expect(page.getByTestId('template-msg')).toContainText('Template saved');
    const t = (await overview()).template;
    expect(t.elements.find((e) => e.kind === 'name')!.fontPt).toBe(41);
    expect(t.exitElements!.find((e) => e.kind === 'name')!.fontPt).toBe(23);
    // and back: the entry panel still shows 41
    await page.getByTestId('edit-entry').click();
    await expect(name().getByTestId('field-size')).toHaveValue('41');
    await expect(page.getByTestId('template-preview-entry')).toHaveAttribute('aria-current', 'page');
    expect((await admin.put('/api/admin/print/template', { data: { exitElements: [{ id: 'x', kind: 'phone', enabled: true }] } })).status()).toBe(400);
  } finally {
    await admin.put('/api/admin/print/template', { data: { elements: before.elements, exitElements: before.exitElements } });
  }
});

test('bib & certificate: one click → check-in prints the bib (scannable number), check-out prints the certificate', async ({ page }) => {
  const before = (await overview()).settings;
  const beforeTpl = (await overview()).template;
  const cert = fs.mkdtempSync('data/e2e-cert-');
  const { PNG } = await import('pngjs');
  const art = new PNG({ width: 1600, height: 800 });
  for (let i = 0; i < art.data.length; i += 4) { art.data[i] = 250; art.data[i + 1] = 240; art.data[i + 2] = 200; art.data[i + 3] = 255; }
  fs.writeFileSync(`${cert}/certificate.png`, PNG.sync.write(art));
  try {
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await page.getByTestId('goto-template').click();
    await expect(page.getByTestId('goto-template')).toContainText('Bib & certificate');
    // off at first: standard labels print, the cards are faded, no setup box yet
    await expect(page.getByTestId('bib-enabled')).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('bib-ready')).toContainText('Off – standard labels print');
    await expect(page.getByTestId('bib-cards')).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByTestId('bib-setup')).toHaveCount(0);
    // on → it isn't set up yet, so the setup box appears
    await page.getByTestId('bib-enabled').click();
    await expect(page.getByTestId('bib-enabled')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('bib-ready')).toContainText('Not set up');
    expect((await overview()).template).toMatchObject({ enabled: true, useForEntry: true, useForExit: true });
    // thermal label sizes, so the test printer (ESC/POS) prints both
    await page.getByTestId('setup-bib-paper').selectOption('label60x40');
    await page.getByTestId('setup-cert-paper').selectOption('label100x50');
    await page.getByTestId('bib-setup-go').click();
    await expect(page.getByTestId('bib-ready')).toContainText('Ready');
    const o = await overview();
    expect(o.settings.numbering).toMatchObject({ enabled: true, entryCode: 'number' });
    expect(o.settings.layout).toMatchObject({ paperWidthMm: 60, paperHeightMm: 40 });
    expect(o.settings.exitLayout).toMatchObject({ paperWidthMm: 100, paperHeightMm: 50 });
    expect(o.template.elements.filter((e) => e.enabled).map((e) => e.kind).sort()).toEqual(['barcode', 'name', 'number']);
    expect(o.template.exitElements!.filter((e) => e.enabled).map((e) => e.kind).sort()).toEqual(['name', 'time']);
    for (const k of ['entry', 'exit']) {
      const img = page.getByTestId(`bib-preview-${k}`);
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(100);
    }

    // the certificate design goes to the certificate only
    await page.getByTestId('exit-design-file').setInputFiles(`${cert}/certificate.png`);
    await expect(page.getByTestId('exit-design-name')).toHaveText('certificate.png');
    const t = (await overview()).template;
    expect(t.exitImage?.widthPx).toBe(1600);
    expect(t.image?.file).not.toBe(t.exitImage?.file);

    // simple switches
    await page.getByTestId('exit-show-number').click();
    await expect(page.getByTestId('exit-show-number')).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await overview()).settings.numbering.exitShows).toBe('name-number');

    // a runner: check-in prints the 60 × 40 bib with their number barcode, check-out the 100 × 50 certificate
    const p = await registerRunner('Bib');
    const start = printer.prints.length;
    expect(await scan('tshirt', p.barcode)).toMatchObject({ color: 'green' }); // check-in gives the bib number
    const num = String((await (await admin.get('/api/admin/participants')).json()).find((x: { barcode: string }) => x.barcode === p.barcode).printNumber);
    expect(num).toMatch(/^\d+$/);
    expect(await scan('certificate', num)).toMatchObject({ color: 'green' }); // the bib number scans
    const jobs = await waitJobs(p.id, (j) => j.length === 2 && j.every((x) => x.status === 'PRINTED'));
    expect(jobs.find((j) => j.event === 'ENTRY')!.data).toMatchObject({ barcode: num, number: num });
    expect(jobs.find((j) => j.event === 'EXIT')!.data).toMatchObject({ name: p.name, number: num });
    const widths = printer.prints.slice(start).map((b) => { const i = b.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0x00])); return b[i + 4] + b[i + 5] * 256; });
    expect(widths.sort((a, b) => a - b)).toEqual([60, 100]); // bytes per row: 60 mm → 480 dots, 100 mm → 800 dots

    // off → scans print the standard label again; the bib and certificate designs are kept
    await page.getByTestId('bib-enabled').click();
    await expect(page.getByTestId('bib-ready')).toContainText('Off');
    await expect(page.getByTestId('goto-template')).not.toContainText('on');
    const off = await registerRunner('Plain');
    const start2 = printer.prints.length;
    expect(await scan('tshirt', off.barcode)).toMatchObject({ color: 'green' });
    await waitJobs(off.id, (j) => j.length === 1 && j[0].status === 'PRINTED'); // still prints – the standard label
    expect(printer.prints.length).toBeGreaterThan(start2);
    const offTpl = (await overview()).template;
    expect(offTpl.enabled).toBe(false); // the printer uses the bib / certificate design only when this is on
    expect(offTpl.exitImage?.widthPx).toBe(1600); // design kept
    expect(offTpl.elements.filter((e) => e.enabled).map((e) => e.kind).sort()).toEqual(['barcode', 'name', 'number']); // fields kept
    // on again → straight back to Ready, nothing to set up again
    await page.getByTestId('bib-enabled').click();
    await expect(page.getByTestId('bib-ready')).toContainText('Ready');

    // advanced editor opens on the right label
    await page.getByTestId('exit-finetune').click();
    await expect(page.getByTestId('fields-for')).toContainText('Exit label');
    // while Fine-tune is open, the inline canvas for that label is read-only (single writer —
    // two live editors saving the same fields made values jump around)
    await expect(page.getByTestId('drag-exit-name')).toBeHidden();
  } finally {
    await admin.put('/api/admin/print/settings', { data: { layout: before.layout, exitLayout: null, numbering: before.numbering } });
    await admin.put('/api/admin/print/template', { data: { enabled: false, elements: beforeTpl.elements, exitElements: beforeTpl.exitElements } });
    await admin.delete('/api/admin/print/template/image?for=exit');
    fs.rmSync(cert, { recursive: true, force: true });
  }
});

/** Where a field is on the preview once it stays there: after a change its handles are gone until the new picture has loaded. */
async function settledBox(field: Locator) {
  let last = 'null', same = 0;
  await expect.poll(async () => {
    const now = JSON.stringify(await field.boundingBox());
    same = now !== 'null' && now === last ? same + 1 : 0;
    last = now;
    return same;
  }, { intervals: [150] }).toBeGreaterThanOrEqual(3);
  return JSON.parse(last) as { x: number; y: number; width: number; height: number };
}

test('bib & certificate: drag fields freely on the preview, resize from the corner, type a custom paper size', async ({ page }) => {
  const before = (await overview()).settings;
  const beforeTpl = (await overview()).template;
  try {
    await admin.post('/api/admin/print/quick-setup', { data: { bibPaper: 'a6', certificatePaper: 'a4' } });
    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await page.goto('/admin?tab=printer&p=template');
    const name = () => overview().then((o) => o.template.elements.find((e) => e.kind === 'name')!);
    const start = await name();
    const handle = page.getByTestId('drag-entry-name');
    await expect(handle).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.getByTestId('bib-canvas-entry').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, 150));

    const box = (await handle.boundingBox())!;
    const img = (await page.getByTestId('bib-preview-entry').boundingBox())!;
    const mmPerPx = (await overview()).settings.layout.paperWidthMm / img.width;

    // corner handle first (while the name is still at the top, clear of the bib-number field
    // below it whose handle would otherwise cover the corner): bigger
    await handle.hover();
    const corner = (await page.getByTestId('size-entry-name').boundingBox())!;
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.mouse.move(corner.x + 40, corner.y + 20, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await name()).fontPt).toBeGreaterThan(start.fontPt);
    const resizedPt = (await name()).fontPt;

    // drag the name 6 px right and 80 px down: it moves by the same distance on the paper
    const box2 = await settledBox(handle);
    await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
    await page.mouse.down();
    await page.mouse.move(box2.x + box2.width / 2 + 3, box2.y + box2.height / 2 + 40, { steps: 4 });
    await page.mouse.move(box2.x + box2.width / 2 + 6, box2.y + box2.height / 2 + 80, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await name()).yMm).toBeGreaterThan(start.yMm + 80 * mmPerPx - 1);
    const moved = await name();
    // (a field never leaves the paper: far right stops at the edge)
    expect(moved.xMm).toBeCloseTo(Math.min(start.xMm + 6 * mmPerPx, moved.xMm), 0);
    expect(moved.xMm).toBeGreaterThanOrEqual(start.xMm);
    expect(moved.fontPt).toBe(resizedPt);
    await expect(page.getByTestId('pos-entry')).toContainText(`${moved.xMm.toFixed(1)} × ${moved.yMm.toFixed(1)} mm`);

    // keyboard: arrow nudges 0.5 mm; exact size can be typed; Centre button
    const y0 = (await name()).yMm;
    await page.getByTestId('drag-entry-name').focus();
    await page.keyboard.press('ArrowUp');
    await expect.poll(async () => (await name()).yMm).toBeCloseTo(y0 - 0.5, 2);
    await page.getByTestId('size-field-entry').fill('30');
    await page.getByTestId('size-field-entry').press('Enter');
    await expect.poll(async () => (await name()).fontPt).toBe(30);
    await page.getByTestId('centre-entry').click();
    await expect.poll(async () => (await name()).xMm).toBe(74); // the bib is A6 landscape: 148 / 2

    // a tap (press + release, no move) selects but must NOT move/save the field —
    // touch scroll attempts starting on the canvas used to drag fields by accident
    const tapY = (await name()).yMm;
    const tapBox = await settledBox(handle);
    await page.mouse.move(tapBox.x + tapBox.width / 2, tapBox.y + tapBox.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(900);
    expect((await name()).yMm).toBe(tapY);

    // barcode: corner makes it bigger too (width and height), and it stays unrotated
    const bar = () => overview().then((o) => o.template.elements.find((e) => e.kind === 'barcode')!);
    const b0 = await bar();
    await page.getByTestId('drag-entry-barcode').hover();
    const bc = (await page.getByTestId('size-entry-barcode').boundingBox())!;
    await page.mouse.move(bc.x + bc.width / 2, bc.y + bc.height / 2);
    await page.mouse.down();
    await page.mouse.move(bc.x + 20, bc.y + 20, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await bar()).heightMm).toBeGreaterThan(b0.heightMm || 0);

    // custom paper: type 20 × 12.5 cm
    await page.getByTestId('entry-paper').selectOption('custom');
    await page.getByTestId('entry-custom-unit-cm').click();
    await page.getByTestId('entry-custom-w').fill('20');
    await page.getByTestId('entry-custom-h').fill('12.5');
    await expect(page.getByTestId('entry-custom-paper')).toContainText('= 200 × 125 mm');
    await page.getByTestId('entry-custom-apply').click();
    await expect.poll(async () => (await overview()).settings.layout).toMatchObject({ paperPreset: 'custom', paperWidthMm: 200, paperHeightMm: 125, unit: 'cm' });
    const prev = page.getByTestId('bib-preview-entry');
    await expect.poll(() => prev.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth / el.naturalHeight)).toBeCloseTo(1.6, 1);
    // out of range is refused on the page
    await page.getByTestId('entry-custom-w').fill('0.5');
    await expect(page.getByTestId('entry-custom-apply')).toBeDisabled();
    await expect(page.getByTestId('entry-custom-paper')).toContainText('Width 2–45 cm');
    // the certificate keeps its own A4
    expect((await overview()).settings.exitLayout).toMatchObject({ paperWidthMm: 297, paperHeightMm: 210 });
  } finally {
    await admin.put('/api/admin/print/settings', { data: { layout: before.layout, exitLayout: null, numbering: before.numbering } });
    await admin.put('/api/admin/print/template', { data: { enabled: false, elements: beforeTpl.elements, exitElements: beforeTpl.exitElements } });
  }
});

test('certificate editing: an oversized resize clamps to the server font limit instead of failing to save', async ({ page }) => {
  test.setTimeout(90_000);
  const before = (await overview()).settings;
  const beforeTpl = (await overview()).template;
  try {
    await admin.post('/api/admin/print/quick-setup', { data: { bibPaper: 'a6', certificatePaper: 'a4' } });
    // Name at 250pt: one generous corner-drag produces >300pt. The client used to allow 400pt
    // while the server rejects >300pt, so the save failed and the field snapped back.
    const o = await overview();
    const exitElements = o.template.exitElements!.map((e) => (e.kind === 'name' ? { ...e, fontPt: 250 } : e));
    expect((await admin.put('/api/admin/print/template', { data: { exitElements } })).ok()).toBe(true);
    const rev0 = (await overview()).rev;
    expect(typeof rev0).toBe('number');

    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await page.goto('/admin?tab=printer&p=template');
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.getByTestId('bib-canvas-exit').scrollIntoViewIfNeeded();
    await page.getByTestId('drag-exit-name').hover(); // the corner handle shows on hover/select
    const corner = (await page.getByTestId('size-exit-name').boundingBox())!;
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.mouse.move(corner.x + 160, corner.y + 80, { steps: 8 });
    await page.mouse.up();
    // clamped to the server limit AND saved (not snapped back to 250, no error banner)
    await expect.poll(async () => (await overview()).template.exitElements!.find((e) => e.kind === 'name')!.fontPt).toBe(300);
    await expect(page.getByTestId('print-error')).toBeHidden();
    expect((await overview()).rev).toBeGreaterThan(rev0!);

    // typed size clamps the same way
    await page.getByTestId('size-field-exit').fill('999');
    await page.getByTestId('size-field-exit').press('Enter');
    await page.waitForTimeout(800);
    expect((await overview()).template.exitElements!.find((e) => e.kind === 'name')!.fontPt).toBe(300);
    await expect(page.getByTestId('print-error')).toBeHidden();
  } finally {
    await admin.put('/api/admin/print/settings', { data: { layout: before.layout, exitLayout: null, numbering: before.numbering } });
    await admin.put('/api/admin/print/template', { data: { enabled: false, elements: beforeTpl.elements, exitElements: beforeTpl.exitElements } });
  }
});

test('certificate paper rotation carries the fields onto the new sheet (scaled + clamped, stays landscape)', async ({ page }) => {
  test.setTimeout(90_000);
  const before = (await overview()).settings;
  const beforeTpl = (await overview()).template;
  try {
    await admin.post('/api/admin/print/quick-setup', { data: { bibPaper: 'a6', certificatePaper: 'a4' } });
    // quick-setup makes the certificate landscape; force it back to portrait A4 for this test
    const o0 = await overview();
    const portrait = { ...o0.settings.exitLayout!, paperWidthMm: 210, paperHeightMm: 297, printableWidthMm: 210 };
    expect((await admin.put('/api/admin/print/settings', { data: { exitLayout: portrait } })).ok()).toBe(true);
    // park the name near the right edge of the portrait sheet
    const o = await overview();
    const exitElements = o.template.exitElements!.map((e) => (e.kind === 'name' ? { ...e, enabled: true, xMm: 200 } : e));
    expect((await admin.put('/api/admin/print/template', { data: { exitElements } })).ok()).toBe(true);

    await page.goto('/admin');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill('admin123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await page.goto('/admin?tab=printer&p=template');
    await page.getByTestId('exit-landscape').click();
    // landscape sticks (no flip back after poll cycles) and the name field scaled onto the sheet
    await expect.poll(async () => (await overview()).settings.exitLayout?.paperWidthMm).toBe(297);
    await page.waitForTimeout(4500); // several 2s overview polls
    const after = await overview();
    expect(after.settings.exitLayout).toMatchObject({ paperWidthMm: 297, paperHeightMm: 210 });
    const nm = after.template.exitElements!.find((e) => e.kind === 'name')!;
    expect(nm.xMm).toBeLessThanOrEqual(297);
    expect(nm.xMm).toBeGreaterThan(200); // carried rightwards by the rotation scale, then clamped on-paper
    await expect(page.getByTestId('exit-landscape')).toHaveAttribute('aria-checked', 'true');
  } finally {
    await admin.put('/api/admin/print/settings', { data: { layout: before.layout, exitLayout: null, numbering: before.numbering } });
    await admin.put('/api/admin/print/template', { data: { enabled: false, elements: beforeTpl.elements, exitElements: beforeTpl.exitElements } });
  }
});

test('bib numbers: removed registrations do not push the numbers up – the next runner gets the next free number', async () => {
  const before = (await overview()).settings.numbering;
  try {
    await admin.put('/api/admin/print/settings', { data: { numbering: { enabled: true, from: 1001, to: 9999 } } });
    const num = async (id: string) => (await (await admin.get('/api/admin/participants')).json()).find((p: { id: string }) => p.id === id).printNumber as number;
    const a = await registerRunner('NumA');
    const b = await registerRunner('NumB');
    const c = await registerRunner('NumC');
    for (const r of [a, b, c]) await scan('tshirt', r.barcode); // numbers are given at check-in
    const na = await num(a.id);
    expect(await num(b.id)).toBe(na + 1);
    expect(await num(c.id)).toBe(na + 2);
    // remove the last two: their numbers are free again
    expect((await admin.post('/api/admin/participants/remove', { data: { ids: [b.id, c.id] } })).ok()).toBe(true);
    expect((await overview()).numbering.next).toBe(na + 1);
    const d = await registerRunner('NumD');
    expect(await num(d.id)).toBeUndefined();
    await scan('tshirt', d.barcode);
    expect(await num(d.id)).toBe(na + 1);
    await admin.post('/api/admin/participants/remove', { data: { ids: [a.id, d.id] } });
  } finally {
    await admin.put('/api/admin/print/settings', { data: { numbering: before } });
  }
});
