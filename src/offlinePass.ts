import { currentLanguage, translateText } from './i18nRuntime.ts';
import { qrSvg } from './components/QrCode.tsx';

/**
 * The runner's own pass, kept on their phone as one small ready-made page. Thousands of phones at one ground often
 * means no internet for anyone: then /me opens this page instead of "not reachable" (public/sw.js), and the QR code
 * still scans. Only the pass is kept – never the app, never anyone else's details – and logging out removes it.
 */
const CACHE = 'runpass-pass', KEY = '/saved-pass';
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const t = (en: string) => esc(translateText(en) ?? en);

let goodbyes = 0; // a pass that was asked for before "Log out" must not be written after it
export async function savePass(p: { name: string; barcode: string; bib?: number; eventName: string }): Promise<void> {
  if (!('caches' in window)) return; // plain http: no storage for this, the live page works as always
  const before = goodbyes;
  const html = `<!doctype html><html lang="${currentLanguage()}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RunPass</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#222f8a;color:#141a3c;font:600 18px/1.45 system-ui,sans-serif;text-align:center">
<main style="background:#fff;border-radius:18px;padding:24px 20px;margin:16px;width:min(340px,calc(100vw - 72px))">
<p style="margin:0;color:#2c3ca6">${esc(p.eventName)}</p><h1 style="margin:4px 0 0;font-size:28px;line-height:1.2">${esc(p.name)}</h1>
${p.bib ? `<p style="margin:6px 0 0;font-size:44px;font-weight:800;line-height:1">${p.bib}</p>` : ''}
<div style="margin:12px auto">${qrSvg(p.barcode)}</div><p style="margin:0;font-family:monospace;font-size:18px">${esc(p.barcode)}</p>
<p style="margin:16px 0 0;font-weight:500;color:#474e75">${t('No internet right now – this is the pass saved on your phone. It scans as usual.')}</p>
</main></body></html>`;
  try {
    await (await caches.open(CACHE)).put(KEY, new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    if (before !== goodbyes) await caches.delete(CACHE);
  } catch { /* storage full: nothing lost */ }
}
export async function forgetPass(): Promise<void> {
  goodbyes++;
  try { if ('caches' in window) await caches.delete(CACHE); } catch { /* nothing saved */ }
}
