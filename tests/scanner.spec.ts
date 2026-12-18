import { formFields } from './form.ts';
import { test, expect, chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import bwipjs from 'bwip-js/node';
import { Resvg } from '@resvg/resvg-js';

// The camera scanner, fed a fake camera video of a printed QR code held at awkward angles.
const W = 640, H = 480;

/** A Y4M video (what Chrome's fake camera plays) of the QR code turned `angle` degrees. */
function cameraVideo(code: string | string[], angle: number, file: string) {
  const codes = Array.isArray(code) ? code : [code];
  let passes = '';
  codes.forEach((c, i) => {
    const bar = bwipjs.toSVG({ bcid: 'qrcode', text: c, scale: 2, includetext: true }) as string;
    const inner = bar.replace(/^[\s\S]*?<svg[^>]*>/, '<g>').replace(/<\/svg>\s*$/, '</g>');
    const [, , bw, bh] = (bar.match(/viewBox="([^"]+)"/)![1]).split(/\s+/).map(Number);
    const s = (codes.length > 1 ? 180 : 230) / bw; // QRs are square: keep the rotated code inside the frame
    const cx = codes.length > 1 ? (W / codes.length) * (i + 0.5) : W / 2; // passes held side by side
    const cy = H / 2;
    passes += `<g transform="translate(${cx} ${cy}) rotate(${angle}) scale(${s}) translate(${-bw / 2} ${-bh / 2})">
      <rect x="-10" y="-10" width="${bw + 20}" height="${bh + 20}" fill="#fff"/>${inner}</g>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#9a8f80"/>${passes}</svg>`;
  const rgba = new Resvg(svg).render().pixels;
  const y = Buffer.alloc(W * H), u = Buffer.alloc((W / 2) * (H / 2)), v = Buffer.alloc((W / 2) * (H / 2));
  for (let i = 0; i < W * H; i++) {
    const [r, g, b] = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]];
    y[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  for (let j = 0; j < H / 2; j++) for (let i = 0; i < W / 2; i++) {
    const p = (j * 2 * W + i * 2) * 4;
    const [r, g, b] = [rgba[p], rgba[p + 1], rgba[p + 2]];
    u[j * (W / 2) + i] = Math.round(128 - 0.168736 * r - 0.331264 * g + 0.5 * b);
    v[j * (W / 2) + i] = Math.round(128 + 0.5 * r - 0.418688 * g - 0.081312 * b);
  }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, u, v]);
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), ...Array(10).fill(frame)]));
}

for (const [angle, engine] of [[35, 'zxing'], [180, 'zxing'], [-60, 'zxing'], [-12, 'zxing'], [100, 'zxing'], [90, 'auto']] as const) {
  test(`camera reads a QR code turned ${angle}° (${engine})`, async ({ request }) => {
    const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const reg = await request.post('/api/register', { data: { name: `Cam ${id}`, phone: `8${id.slice(-9)}`, tshirtSize: 'M', ...formFields(`8${id.slice(-9)}`) } });
    const regJson = await reg.json();
    const { barcode } = regJson.participant ?? regJson;
    expect(barcode).toMatch(/^[A-Z0-9]+-/);

    mkdirSync('data', { recursive: true });
    const file = resolve(`data/e2e-camera-${angle}.y4m`);
    cameraVideo(barcode, angle, file);
    const browser = await chromium.launch({
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`],
    });
    try {
      const ctx = await browser.newContext({ baseURL: 'http://localhost:5180', permissions: ['camera'] });
      const page = await ctx.newPage();
      // zxing = the reader every phone gets (iPhone has no built-in one)
      if (engine === 'zxing') await page.addInitScript(() => { delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector; });
      await page.goto('/volunteer/login');
      await page.getByLabel('Username').fill('volunteer1');
      await page.getByLabel('Password').fill('volunteer123');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
      const started = Date.now();
      const result = page.getByTestId('scan-result');
      await expect(result).toHaveAttribute('data-color', 'green', { timeout: 10_000 });
      await expect(result).toContainText(`Cam ${id}`);
      console.log(`  ${angle}° read in ${Date.now() - started} ms via ${await page.getByTestId('scanner').getAttribute('data-engine')}`);
    } finally {
      await browser.close();
    }
  });
}

test('camera: three passes in one picture are all checked in at once; the camera keeps running', async ({ request }) => {
  const runners: { id: string; barcode: string }[] = [];
  for (let i = 0; i < 3; i++) {
    const id = `${Date.now()}${i}${Math.floor(Math.random() * 100)}`;
    const reg = await request.post('/api/register', { data: { name: `Multi ${id}`, phone: `7${id.slice(-9)}`, tshirtSize: 'S', ...formFields(`7${id.slice(-9)}`) } });
    const j = await reg.json();
    runners.push({ id, barcode: (j.participant ?? j).barcode });
  }
  const file = resolve('data/e2e-camera-multi.y4m');
  cameraVideo(runners.map((r) => r.barcode), 0, file);
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`] });
  try {
    const page = await (await browser.newContext({ baseURL: 'http://localhost:5180', permissions: ['camera'] })).newPage();
    await page.addInitScript(() => { delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector; });
    await page.goto('/volunteer/login');
    await page.getByLabel('Username').fill('volunteer1');
    await page.getByLabel('Password').fill('volunteer123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
    // results stack at the top – no full-screen pause – one per runner, each only once
    for (const r of runners) await expect(page.locator(`[data-code="${r.barcode}"]`)).toHaveAttribute('data-color', 'green', { timeout: 10_000 });
    await expect(page.getByTestId('scan-count')).toContainText('3 ✓');
    await page.waitForTimeout(1500); // still in view: not scanned again
    await expect(page.getByTestId('scan-count')).toContainText('3 ✓');
    await expect(page.getByTestId('scan-count')).not.toContainText('!');
    await expect(page.locator('video')).toBeVisible();
  } finally {
    await browser.close();
  }
});

/** A full-HD fake camera showing a grid of passes. */
function gridVideo(codes: string[], file: string, w = 1920, h = 1080, cols = 3) {
  const rows = Math.ceil(codes.length / cols);
  let passes = '';
  codes.forEach((c, i) => {
    const bar = bwipjs.toSVG({ bcid: 'qrcode', text: c, scale: 2, includetext: true }) as string;
    const inner = bar.replace(/^[\s\S]*?<svg[^>]*>/, '<g>').replace(/<\/svg>\s*$/, '</g>');
    const [, , bw, bh] = (bar.match(/viewBox="([^"]+)"/)![1]).split(/\s+/).map(Number);
    const s = (Math.min(w / cols, h / rows) - 60) / (bw + 48); // QRs are square: fit the cell both ways, with margin
    const cx = (w / cols) * ((i % cols) + 0.5), cy = (h / rows) * (Math.floor(i / cols) + 0.5);
    passes += `<g transform="translate(${cx} ${cy}) scale(${s}) translate(${-bw / 2} ${-bh / 2})"><rect x="-24" y="-6" width="${bw + 48}" height="${bh + 12}" fill="#fff"/>${inner}</g>`;
  });
  const rgba = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#8a8070"/>${passes}</svg>`).render().pixels;
  const y = Buffer.alloc(w * h), u = Buffer.alloc((w / 2) * (h / 2)), v = Buffer.alloc((w / 2) * (h / 2));
  for (let i = 0; i < w * h; i++) y[i] = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
  u.fill(128); v.fill(128); // grey picture
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, u, v]);
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${h} F30:1 Ip A1:1 C420jpeg\n`), ...Array(3).fill(frame)]));
}

test('camera speed: 18 passes in one full-HD picture are all checked in within a few seconds', async ({ request }) => {
  test.setTimeout(60_000);
  const runners: string[] = [];
  for (let i = 0; i < 18; i++) {
    const id = `${Date.now()}${i}${Math.floor(Math.random() * 100)}`;
    const j = await (await request.post('/api/register', { data: { name: `Speed ${id}`, phone: `6${id.slice(-9)}`, ...formFields(`6${id.slice(-9)}`), tshirtSize: 'L' } })).json();
    runners.push((j.participant ?? j).barcode);
  }
  const file = resolve('data/e2e-camera-grid.y4m');
  gridVideo(runners, file);
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`] });
  try {
    const page = await (await browser.newContext({ baseURL: 'http://localhost:5180', permissions: ['camera'] })).newPage();
    await page.addInitScript(() => { delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector; });
    await page.goto('/volunteer/login');
    await page.getByLabel('Username').fill('volunteer1');
    await page.getByLabel('Password').fill('volunteer123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    // record, in the page, when each check-in lands
    await page.addInitScript(() => {
      const w = window as unknown as { __marks: number[] };
      w.__marks = [];
      new MutationObserver(() => {
        const n = Number(document.querySelector('[data-testid="scan-count"] b')?.textContent ?? 0);
        while (w.__marks.length < n) w.__marks.push(performance.now());
      }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    await page.getByRole('link', { name: 'Issue T-Shirt' }).click();
    await page.reload(); // so the recorder above is on this page
    await expect(page.getByTestId('scan-count')).toContainText('18 ✓', { timeout: 10_000 });
    const marks = await page.evaluate(() => (window as unknown as { __marks: number[] }).__marks);
    const ms = Math.round(marks[17] - marks[0]);
    expect(ms).toBeLessThan(1500);
    await expect(page.getByTestId('scan-marks').locator('polygon').first()).toBeAttached();
    await page.waitForTimeout(2500); // steady speed, all codes still in view (each is checked in only once)
    console.log(`  18 passes: first to last check-in ${ms} ms · ${await page.getByTestId('scanner-status').textContent()}`);
    await expect(page.getByTestId('scan-count')).toContainText('18 ✓');
    await expect(page.getByTestId('scan-count')).not.toContainText('!');
  } finally {
    await browser.close();
  }
});
