import { test, expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { formFields } from './form.ts';
import { CERT_SAMPLES } from '../shared/certSamples.ts';
import { fillDetails, onPaper, parseCertificate, type CertificateDesign, type CertValues, type TextPart } from '../shared/certificate.ts';

/** Admin → Certificate: the samples, changing anything on them, and what runners then get. */
const BASE = 'http://localhost:5180';
let seq = 0;
const uid = () => `${Date.now()}${(seq++ % 100).toString().padStart(2, '0')}`;
const device = async (browser: Browser) => (await browser.newContext({ baseURL: BASE })).request;
async function staff(browser: Browser, portal: 'admin' | 'volunteer') {
  const r = await device(browser), [username, password] = portal === 'admin' ? ['admin', 'admin123'] : ['volunteer1', 'volunteer123'];
  expect((await r.post('/api/auth/login', { data: { username, password, portal } })).ok()).toBe(true);
  return r;
}
/** Someone who has registered, got the T-shirt and finished, with their own phone. */
async function finisher(browser: Browser, name: string) {
  const phone = `9${uid().slice(-9)}`, own = await device(browser), vol = await staff(browser, 'volunteer');
  const { username, password, barcode } = await (await own.post('/api/register', { data: { name, phone, tshirtSize: 'M', ...formFields(phone) } })).json();
  await own.post('/api/runner/login', { data: { username, password } });
  for (const point of ['tshirt', 'certificate']) expect((await (await vol.post(`/api/scan/${point}`, { data: { barcode } })).json()).color).toBe('green');
  return own;
}
const pictureOf = async (r: APIRequestContext) => PNG.sync.read(await (await r.get('/api/runner/certificate.png')).body());
async function openEditor(page: Page) {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('admin123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
  await page.goto('/admin?tab=certificate');
}
const part = (page: Page, id: string) => page.locator(`[data-testid="certificate-part"][data-part="${id}"]`);
/** Where a part is on the sheet (the page itself may have been scrolled in between). */
async function placeOf(page: Page, id: string) {
  const [p, s] = [(await part(page, id).boundingBox())!, (await page.getByTestId('certificate-sheet').boundingBox())!];
  return { x: p.x - s.x, y: p.y - s.y, width: p.width };
}
const sample = (id: string, w = 297, h = 210) => CERT_SAMPLES.find((s) => s.id === id)!.build(w, h);
/** How much two pictures of the same size differ, 0 … 1. */
function difference(a: PNG, b: PNG) {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let sum = 0;
  for (let i = 0; i < a.data.length; i += 4) sum += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
  return sum / ((a.data.length / 4) * 3 * 255);
}

test.afterEach(async ({ browser }) => { await (await staff(browser, 'admin')).put('/api/admin/certificate', { data: { design: null } }); });

test('choose a sample, change words, colour, size and place; undo and redo; saved → the runner gets exactly that', async ({ page, browser }) => {
  test.setTimeout(60_000);
  const runner = await finisher(browser, 'Anitha Raman');
  await openEditor(page);
  await expect(page.getByTestId('certificate-gallery').getByRole('listitem')).toHaveCount(CERT_SAMPLES.length + 2, { timeout: 20_000 }); // + own picture, white paper
  await page.getByTestId('sample-handloom').click();
  await expect(part(page, 'title')).toBeVisible();

  // words
  await part(page, 'motto').dblclick();
  await expect(page.getByTestId('part-words')).toBeFocused();
  await page.keyboard.type('Made in Salem');
  await expect(part(page, 'motto')).toHaveAttribute('aria-label', /Made in Salem/);
  // a detail of the runner is put in where the cursor is
  await page.keyboard.type(' – ');
  await page.getByTestId('detail-age').click();
  await expect(page.getByTestId('part-words')).toHaveValue('Made in Salem – {age}');
  // letters and size
  await page.getByTestId('font-poster').click();
  await page.getByRole('button', { name: 'Size: more' }).click();
  await expect(page.getByTestId('part-size')).toHaveValue('17 pt');
  // place: pulled down by 40 px, then moved with the keyboard
  await part(page, 'motto').scrollIntoViewIfNeeded();
  const box = (await part(page, 'motto').boundingBox())!, from = await placeOf(page, 'motto');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 20, { steps: 3 });
  await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 40, { steps: 3 });
  await page.mouse.up();
  const moved = await placeOf(page, 'motto');
  expect(moved.y - from.y).toBeGreaterThan(36);
  expect(Math.abs(moved.x - from.x)).toBeLessThan(1.5); // it clicked back into the middle
  await page.getByTestId('certificate-undo').click();
  expect(Math.abs((await placeOf(page, 'motto')).y - from.y)).toBeLessThan(1); // the whole pull is one step
  await page.getByTestId('certificate-redo').click();
  // bigger with the corner
  const before = await placeOf(page, 'motto'), grip = (await page.getByTestId('grip-corner').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 30, grip.y + 24, { steps: 4 });
  await page.mouse.up();
  expect((await placeOf(page, 'motto')).width).toBeGreaterThan(before.width * 1.15);
  await page.getByTestId('part-done').click();
  // one colour of the design changes everything drawn in it
  await page.getByTestId('palette-0').fill('#0a5c2e');

  await page.getByTestId('certificate-save').click();
  await expect(page.getByTestId('certificate-message')).toContainText('Saved');
  const design = (await (await page.request.get('/api/admin/certificate')).json()).design as CertificateDesign, motto = design.parts.find((p) => p.id === 'motto') as TextPart;
  expect(motto).toMatchObject({ text: 'Made in Salem – {age}', font: 'poster' });
  expect(motto.size).toBeGreaterThan(18);
  expect(design.palette[0]).toBe('#0a5c2e');

  // the runner: 4K, the new green in the woven border, and their own name on it
  const png = await pictureOf(runner);
  expect(Math.max(png.width, png.height)).toBe(3840);
  const at = (x: number, y: number) => [...png.data.subarray((Math.round(y * png.height) * png.width + Math.round(x * png.width)) * 4).subarray(0, 3)];
  expect(at(0.5, 0.017)).toEqual([0x0a, 0x5c, 0x2e]);
  const other = await pictureOf(await finisher(browser, 'Karthik Subramaniam'));
  expect(difference(png, other)).toBeGreaterThan(0.001); // another name, nothing else
  expect(difference(png, other)).toBeLessThan(0.03);
  // on their page it comes in two layers that belong together
  const view = await (await runner.get('/api/runner/certificate-view.json')).json();
  expect(view).toMatchObject({ layered: true, width: 1600 });
  expect(view.box.x + view.box.w).toBeLessThanOrEqual(view.width);
  expect((await runner.get('/api/runner/certificate.pdf')).headers()['content-type']).toContain('pdf');
});

test('the editor shows exactly what runners get (every sample, both ways round)', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await openEditor(page);
  await expect(page.getByTestId('certificate-gallery')).toBeVisible();
  for (const [i, s] of CERT_SAMPLES.entries()) {
    await page.getByTestId(`sample-${s.id}`).click();
    await page.getByRole('button', { name: i % 2 ? 'Portrait' : 'Landscape' }).click(); // (the list keeps the paper of the design before)
    const [w, h] = i % 2 ? [420, 594] : [594, 420], d = s.build(w / 2, h / 2); // two screen pixels to the millimetre
    await page.getByTestId('certificate-sheet').evaluate((e, [w, h]) => { e.style.cssText += `position:fixed;left:0;top:0;width:${w}px;height:${h}px;z-index:99;border-radius:0;box-shadow:none`; }, [w, h]);
    await page.waitForTimeout(400); // Tamil letters arrive
    const mine = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: w, height: h } }));
    const res = await page.request.post('/api/admin/certificate/sample', { data: { design: d, as: 'png' } });
    const theirs = PNG.sync.read(Buffer.from(await page.evaluate(async ([src, w, h]) => { // in the same size
      const img = new Image(); img.src = src as string; await img.decode();
      const c = document.createElement('canvas'); c.width = w as number; c.height = h as number;
      const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/png').split(',')[1];
    }, [`data:image/png;base64,${(await res.body()).toString('base64')}`, w, h]), 'base64'));
    for (const p of d.parts) if (p.type === 'picture') for (const png of [mine, theirs]) { // the editor marks where a signature goes
      for (let y = Math.floor(p.y * 2) - 2; y < (p.y + p.h) * 2 + 2; y++) for (let x = Math.floor(p.x * 2) - 2; x < (p.x + p.w) * 2 + 2; x++) png.data.fill(255, (y * w + x) * 4, (y * w + x) * 4 + 4);
    }
    expect(difference(mine, theirs), `${s.id}: editor and download differ`).toBeLessThan(0.012);
    await page.getByTestId('certificate-sheet').evaluate((e) => { for (const k of ['position', 'left', 'top', 'width', 'height', 'z-index']) (e as HTMLElement).style.removeProperty(k); });
    await page.getByTestId('certificate-samples').click();
  }
});

test('a signature is uploaded into its place and printed there; a picture that is no picture is refused', async ({ page, browser }) => {
  const runner = await finisher(browser, 'Selvi');
  await openEditor(page);
  await page.getByTestId('sample-classic').click();
  await part(page, 'left-picture').click();
  await page.getByTestId('part-picture').setInputFiles({ name: 'note.png', mimeType: 'image/png', buffer: Buffer.from('hello') });
  await expect(page.getByTestId('certificate-message')).toContainText('not a picture');
  const ink = new PNG({ width: 60, height: 20 }); // red, see-through on the left half
  for (let i = 0; i < 60 * 20; i++) ink.data.set(i % 60 < 30 ? [0, 0, 0, 0] : [220, 0, 0, 255], i * 4);
  await page.getByTestId('part-picture').setInputFiles({ name: 'signature.png', mimeType: 'image/png', buffer: PNG.sync.write(ink) });
  await expect(page.getByText('Another picture')).toBeVisible();
  await page.getByTestId('certificate-save').click();
  await expect(page.getByTestId('certificate-message')).toContainText('Saved');
  const d = (await (await page.request.get('/api/admin/certificate')).json()).design as CertificateDesign, p = d.parts.find((x) => x.id === 'left-picture') as Extract<CertificateDesign['parts'][number], { type: 'picture' }>;
  const png = await pictureOf(runner), px = (x: number, y: number) => [...png.data.subarray((Math.round((y / d.h) * png.height) * png.width + Math.round((x / d.w) * png.width)) * 4).subarray(0, 3)];
  expect(px(p.x + p.w * 0.7, p.y + p.h / 2)).toEqual([220, 0, 0]);
  expect(px(p.x + p.w * 0.3, p.y + p.h / 2)).toEqual([255, 255, 255]);
  // taken off the certificate, its file stays for "Undo" – and goes a day later
  const dir = process.env.PRINT_TEMPLATE_DIR ?? 'data/e2e-templates', file = path.join(dir, p.image!.file), old = new Date(Date.now() - 3 * 86_400_000);
  fs.utimesSync(file, old, old); // uploaded days ago, but on the certificate until now
  await page.request.put('/api/admin/certificate', { data: { design: d } });
  await page.request.put('/api/admin/certificate', { data: { design: sample('kolam') } });
  expect(fs.existsSync(file)).toBe(true);
  fs.utimesSync(file, old, old);
  await page.request.put('/api/admin/certificate', { data: { design: sample('kolam') } });
  expect(fs.existsSync(file)).toBe(false);
  await page.request.put('/api/admin/certificate', { data: { design: null } });
  // only our own files are handed out
  for (const file of ['../../.env', 'agent.key', 'cert-1234.png']) expect((await page.request.get(`/api/admin/certificate/picture?file=${encodeURIComponent(file)}`)).status()).toBe(404);
  expect((await runner.get(`/api/admin/certificate/picture?file=${p.image!.file}`)).status()).toBe(401);
});

test('on a phone: a tap chooses, also just beside a thin line; the page can be scrolled; the certificate stays in view', async ({ browser }) => {
  const c = await browser.newContext({ baseURL: BASE, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), page = await c.newPage();
  await openEditor(page).catch(async () => { await page.goto('/admin?tab=certificate'); }); // (on a phone "Log out" is inside the menu)
  await page.getByTestId('sample-handloom').tap();
  const line = (await part(page, 'left-line').boundingBox())!;
  await page.touchscreen.tap(line.x + 3, line.y - 4); // (its free end: no words and no signature there)
  await expect(page.getByTestId('part-title')).toHaveText('Line');
  await part(page, 'name').tap();
  await expect(page.getByTestId('part-title')).toHaveText('Words');
  await page.getByTestId('part-remove').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('certificate-sheet')).toBeInViewport({ ratio: 0.9 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await c.close();
});

test('work that was not saved is still there after looking at another page; "Discard" goes back', async ({ page, browser }) => {
  await (await staff(browser, 'admin')).put('/api/admin/certificate', { data: { design: sample('hills') } });
  await openEditor(page);
  await part(page, 'title').click();
  await page.getByTestId('part-words').fill('Well done');
  await expect(page.getByText('Not saved yet')).toBeVisible();
  await page.getByRole('button', { name: 'Messages' }).click();
  await expect(page.getByTestId('certificate-editor')).toHaveCount(0);
  await page.getByRole('button', { name: 'Certificate', exact: true }).click();
  await expect(page.getByTestId('certificate-message')).toContainText('not saved yet');
  await expect(part(page, 'title')).toHaveAttribute('aria-label', /Well done/);
  await page.getByTestId('certificate-discard').click();
  await expect(part(page, 'title')).toHaveAttribute('aria-label', /Finisher/);
  await expect(page.getByText('All changes saved')).toBeVisible();
});

test('a design made before in Printer can be taken over, picture and all – and stays when it is removed there', async ({ page, browser }) => {
  const admin = await staff(browser, 'admin'), before = (await (await admin.get('/api/admin/print')).json()).template;
  const blue = new PNG({ width: 297, height: 210 });
  for (let i = 0; i < 297 * 210; i++) blue.data.set([40, 90, 200, 255], i * 4);
  try {
    await admin.post('/api/admin/print/quick-setup', { data: { bibPaper: 'a6', certificatePaper: 'a4' } });
    expect((await admin.post('/api/admin/print/template/image?for=exit', { headers: { 'content-type': 'image/png' }, data: PNG.sync.write(blue) })).ok()).toBe(true);
    await openEditor(page);
    await page.getByTestId('sample-earlier').click();
    await expect(part(page, 'exit-name')).toBeVisible();
    await page.getByTestId('certificate-save').click();
    await expect(page.getByTestId('certificate-message')).toContainText('Saved');
    await admin.delete('/api/admin/print/template/image?for=exit');
    const png = await pictureOf(await finisher(browser, 'Blue Runner'));
    expect([...png.data.subarray(0, 3)]).toEqual([40, 90, 200]);
    // the Printer page shows it and leads to the editor
    await page.goto('/admin?tab=printer&p=template');
    await expect(page.getByTestId('exit-certificate')).toHaveText('Edit the certificate');
    await expect(page.getByTestId('exit-show-name')).toHaveCount(0);
  } finally {
    await admin.put('/api/admin/print/template', { data: { enabled: false, elements: before.elements, exitElements: before.exitElements } });
    await admin.put('/api/admin/print/settings', { data: { exitLayout: null, numbering: { enabled: false } } });
  }
});

test('the start time of the run is set later: the run time on certificates already looked at follows', async ({ browser }) => {
  const admin = await staff(browser, 'admin'), runner = await finisher(browser, 'Early Bird');
  await admin.put('/api/admin/certificate', { data: { design: sample('classic') } });
  const version = async () => (await runner.get('/api/runner/certificate.png')).headers().etag, before = await version();
  expect(await version()).toBe(before);
  try {
    await admin.put('/api/admin/runner-page', { data: { eventDate: '2027-01-12', eventTime: '06:00' } });
    const six = await version();
    expect(six).not.toBe(before);
    await admin.put('/api/admin/runner-page', { data: { eventTime: '06:30' } });
    expect(await version()).not.toBe(six);
  } finally {
    await admin.put('/api/admin/runner-page', { data: { eventDate: '', eventTime: '' } });
  }
});

test('details nobody knows leave their words out; nothing from outside gets into the drawing', async ({ browser }) => {
  const known: CertValues = { name: 'Asha', bib: '', runtime: '', finish: '6:42 am', age: '', gender: '', date: '', event: 'Swadeshi Run', distance: '5 km', place: '' };
  expect(fillDetails('Bib number\n{bib}', known)).toBeNull();
  expect(fillDetails('{bib} {finish}', known)).toBe(' 6:42 am');
  expect(fillDetails('Well done, {name}! {nonsense}', known)).toBe('Well done, Asha! {nonsense}');

  const evil = { v: 1, w: 297, h: 210, paper: '"/><script>', palette: ['red', '#112233'], parts: [
    { id: 'a"b', type: 'text', text: '<script>alert(1)</script>', x: 0, y: 0, w: 1e9, size: -5, font: 'constructor', colour: 'url(#x)', align: 'up' },
    { id: 'x', type: 'picture', x: 1, y: 1, w: 10, h: 10, image: { file: '../../../etc/passwd', mime: 'image/png' } }, { id: 'x', type: 'line', x: 0, y: 0, w: 5, thick: 'NaN' },
  ] };
  const r = parseCertificate(evil) as { design: CertificateDesign };
  expect(r.design.paper).toBe('#ffffff');
  expect(r.design.palette).toEqual(['#112233']);
  expect(r.design.parts[0]).toMatchObject({ id: 'part-0', font: 'classic', colour: '#000000', align: 'center', size: 4, w: 1200 });
  expect(r.design.parts[1]).not.toHaveProperty('image');
  expect(new Set(r.design.parts.map((p) => p.id)).size).toBe(3);
  for (const bad of [null, {}, { parts: [{ type: 'drawing', drawing: 'toString' }] }, { parts: [{ type: 'script' }] }, { parts: Array(81).fill({ type: 'line' }) }]) expect(parseCertificate(bad)).toHaveProperty('error');

  const admin = await staff(browser, 'admin');
  expect((await admin.put('/api/admin/certificate', { data: { design: { parts: 'x' } } })).status()).toBe(400);
  expect((await admin.put('/api/admin/certificate', { data: { design: evil } })).status()).toBe(200); // the harmless rest of it
  for (const who of [await device(browser), await staff(browser, 'volunteer')]) expect([401, 403]).toContain((await who.put('/api/admin/certificate', { data: { design: sample('kolam') } })).status());
});

test('hosted: the runner’s page is told the size of the whole sheet, so the name lands where it belongs', () => {
  const code = `import('./server/renderPool.ts').then(async ({ drawOnThread }) => {
    const fgSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 297 210"><rect x="100" y="90" width="50" height="10"/></svg>';
    const { w, h, box } = await drawOnThread({ op: 'overlay', fgSvg, width: 594, font: { loadSystemFonts: false, defaultFontFamily: '' } });
    console.log(JSON.stringify({ w, h, box })); process.exit(0);
  })`;
  for (const VERCEL of ['', '1']) {
    const r = spawnSync(process.execPath, ['--import', 'tsx', '-e', code], { encoding: 'utf8', env: { ...process.env, VERCEL } });
    expect(JSON.parse(r.stdout), r.stderr).toEqual({ w: 594, h: 420, box: { x: 200, y: 180, w: 100, h: 20 } });
  }
});

test('another paper: everything moves along; every sample stays on its sheet', async () => {
  for (const s of CERT_SAMPLES) for (const [w, h] of [[297, 210], [210, 297], [420, 297], [215.9, 279.4], [210, 148]]) {
    const d = s.build(w, h);
    expect([d.w, d.h]).toEqual([w, h]);
    for (const p of d.parts) { expect(p.x, `${s.id} ${p.id}`).toBeGreaterThanOrEqual(-0.1); expect(p.x + p.w, `${s.id} ${p.id}`).toBeLessThanOrEqual(w + 0.1); expect(p.y + ('h' in p ? p.h : 0), `${s.id} ${p.id}`).toBeLessThanOrEqual(h + 0.1); }
    expect(parseCertificate(JSON.parse(JSON.stringify(d)))).toEqual({ design: d }); // nothing is lost by saving
  }
  const a4 = sample('classic'), a3 = onPaper(a4, 420, 297), title = (d: CertificateDesign) => d.parts.find((p) => p.id === 'title') as TextPart;
  expect(title(a3).size / title(a4).size).toBeCloseTo(1.414, 2);
});
