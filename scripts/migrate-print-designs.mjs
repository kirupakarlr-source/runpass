#!/usr/bin/env node
/**
 * One-time migration: copy the LOCAL Printer bib/certificate designs (images + paper +
 * field placements from data/db.json + data/templates/) to the HOSTED app via its admin API.
 *
 * Why: the hosted (Supabase) database started fresh, so it had no template images — hosted
 * certificates rendered blank. This uploads both design images (they land in Vercel Blob
 * with content-hash pathnames, so re-runs are idempotent), copies the local paper sizes,
 * and copies the field layout with widths/positions clamped to the paper.
 *
 * Usage:
 *   ADMIN_USERNAME=… ADMIN_PASSWORD=… RUNPASS_BASE_URL=https://swadeshisalemrunpass.vercel.app \
 *     npm run migrate-designs [-- --dry-run]
 *
 * Credentials come from the environment only — never hard-code them here.
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.env.RUNPASS_BASE_URL || 'https://swadeshisalemrunpass.vercel.app').replace(/\/$/, '');
const dryRun = process.argv.includes('--dry-run');
const username = process.env.ADMIN_USERNAME || process.env.ADMIN_USER || '';
const password = process.env.ADMIN_PASSWORD || process.env.ADMIN_PASS || process.env.ADMIN_PWD || '';

const db = JSON.parse(readFileSync(path.join(ROOT, 'data', 'db.json'), 'utf8'));
const print = db.print ?? {};
const tpl = print.template ?? {};
const settings = print.settings ?? {};
const layout = settings.layout;
const exitLayout = settings.exitLayout ?? layout;
if (!layout || !tpl.image || !tpl.exitImage) {
  console.error('Local data/db.json is missing the print layout or template images — nothing to migrate.');
  process.exit(1);
}
const TEMPLATES = path.join(ROOT, 'data', 'templates');
const entryFile = path.join(TEMPLATES, tpl.image.file);
const exitFile = path.join(TEMPLATES, tpl.exitImage.file);
for (const f of [entryFile, exitFile]) {
  if (!existsSync(f)) {
    console.error(`Template image missing on disk: ${f}`);
    process.exit(1);
  }
}

/** Clamp field geometry to the paper it will be drawn on (widths that exceed the paper
 *  historically collapsed the fit-shrink and made names invisible). */
const clampEls = (els, paper) =>
  (els ?? []).map((e) => ({
    ...e,
    xMm: Math.min(Math.max(0, e.xMm ?? 0), paper.paperWidthMm),
    yMm: Math.min(Math.max(0, e.yMm ?? 0), paper.paperHeightMm),
    widthMm: Math.min(Math.max(0, e.widthMm ?? 0), paper.paperWidthMm),
    heightMm: Math.min(Math.max(0, e.heightMm ?? 0), paper.paperHeightMm),
  }));

const templateBody = {
  enabled: tpl.enabled !== false,
  useForEntry: tpl.useForEntry !== false,
  useForExit: tpl.useForExit !== false,
  ...(tpl.fit ? { fit: tpl.fit } : {}),
  ...(tpl.exitFit ? { exitFit: tpl.exitFit } : {}),
  elements: clampEls(tpl.elements, layout),
  exitElements: clampEls(tpl.exitElements, exitLayout),
};

console.log(`Source: bib=${tpl.image.name} (${tpl.image.file}), certificate=${tpl.exitImage.name} (${tpl.exitImage.file})`);
console.log(`Paper: entry ${layout.paperWidthMm}x${layout.paperHeightMm}mm, certificate ${exitLayout.paperWidthMm}x${exitLayout.paperHeightMm}mm`);
if (dryRun) {
  console.log('Dry run — no changes made. Would upload both images, PUT settings (layout/exitLayout), PUT template.');
  process.exit(0);
}
if (!username || !password) {
  console.error('Set ADMIN_USERNAME and ADMIN_PASSWORD (the hosted admin account) in the environment.');
  process.exit(1);
}

let cookie = '';
async function call(method, urlPath, { body, headers = {} } = {}) {
  const res = await fetch(BASE + urlPath, {
    method,
    headers: { cookie, ...headers },
    body,
    redirect: 'follow',
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* image endpoints return JSON or binary */ }
  if (!res.ok) throw new Error(`${method} ${urlPath} → HTTP ${res.status}: ${text.slice(0, 300)}`);
  return json;
}

// 1) Sign in as admin (portal=admin sets the runpass_session cookie).
await call('POST', '/api/auth/login', {
  body: JSON.stringify({ username, password, portal: 'admin' }),
  headers: { 'content-type': 'application/json' },
});
console.log('Signed in as', username);

// 2) Upload both design images (raw bytes; the server stores them in Blob when hosted).
for (const [file, img, q] of [
  [entryFile, tpl.image, ''],
  [exitFile, tpl.exitImage, '?for=exit'],
]) {
  const bytes = readFileSync(file);
  await call('POST', `/api/admin/print/template/image${q}`, {
    body: bytes,
    headers: { 'content-type': img.mime || 'image/png', 'x-file-name': encodeURIComponent(img.name || path.basename(file)) },
  });
  console.log(`Uploaded ${q ? 'certificate' : 'bib'} design: ${img.name} (${bytes.length} bytes)`);
}

// 3) Copy the paper sizes the designs were placed for.
await call('PUT', '/api/admin/print/settings', {
  body: JSON.stringify({ layout, exitLayout }),
  headers: { 'content-type': 'application/json' },
});
console.log('Copied paper layouts.');

// 4) Copy the field placements (clamped to the paper).
await call('PUT', '/api/admin/print/template', {
  body: JSON.stringify(templateBody),
  headers: { 'content-type': 'application/json' },
});
console.log('Copied template fields.');

// 5) Verify.
const overview = await call('GET', '/api/admin/print');
const t = overview.template ?? {};
const has = (k) => Boolean(t[k]?.url || t[k]?.file);
console.log(`Verify: bib image=${has('image') ? 'present' : 'MISSING'}, certificate image=${has('exitImage') ? 'present' : 'MISSING'}`);
console.log(`Verify: certificate name field widthMm=${(t.exitElements ?? []).find((e) => e.kind === 'name')?.widthMm}`);
if (!has('image') || !has('exitImage')) process.exit(1);
console.log('Done — hosted bib/certificate designs migrated.');
