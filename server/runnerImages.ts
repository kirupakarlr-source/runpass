import { drawOnThread, type Font } from './renderPool.ts';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { LATIN_RENDER_FONT, shapedText, svgText } from './barcodeImage.ts';

type Text = Parameters<typeof shapedText>[1];
/** Text as outlines (every script), else as SVG text. */
const text = (t: string, o: Text) => shapedText(t, o) ?? svgText(t, o);
/** Drawn on a drawing thread (never holds up check-ins). */
const render = async (svg: string) => (await drawOnThread({ op: 'svg', svg, width: Number(/width="(\d+)"/.exec(svg)?.[1] ?? 1200), font: LATIN_RENDER_FONT as Font, format: 'png' })).buf;

/** The bib card on the runner's page: big number, name, event – 1200 × 1500 px. */
/** Top line of the bib: the event name without a trailing "Run" ("5 km Run" → "5 KM"); the line below is the sub-heading. */
export const bibTitle = (eventName: string) => eventName.trim().replace(/\s+run$/i, '').toUpperCase() || 'RUN';

export function bibPicture(o: { bib: number; name: string; eventName: string; subHeading?: string }): Promise<Buffer> {
  const W = 1200, H = 1500;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ecfdf3"/><stop offset="1" stop-color="#d1fadf"/></linearGradient>
  <linearGradient id="band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#039855"/><stop offset="1" stop-color="#027a48"/></linearGradient>
</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>
<rect x="60" y="60" width="${W - 120}" height="${H - 120}" rx="64" fill="#ffffff"/>
<rect x="60" y="60" width="${W - 120}" height="300" rx="64" fill="url(#band)"/>
<rect x="60" y="300" width="${W - 120}" height="60" fill="url(#band)"/>
${text(bibTitle(o.eventName), { x: W / 2, y: 200, size: 80, anchor: 'middle', fill: '#ffffff', maxWidth: W - 240 })}
${text(o.subHeading?.trim().toUpperCase() || 'RUN FOR SWADESHI', { x: W / 2, y: 296, size: 52, anchor: 'middle', fill: '#ffffff', maxWidth: W - 240 })}
${text('BIB NUMBER', { x: W / 2, y: 500, size: 56, anchor: 'middle', fill: '#027a48' })}
${text(String(o.bib), { x: W / 2, y: 900, size: 400, anchor: 'middle', fill: '#0f172a', maxWidth: W - 220 })}
<rect x="200" y="990" width="${W - 400}" height="6" rx="3" fill="#d0d5dd"/>
${text(o.name || 'Runner', { x: W / 2, y: 1120, size: 84, anchor: 'middle', fill: '#0f172a', maxWidth: W - 240 })}
${text('Please collect your bib at the bib counter', { x: W / 2, y: 1300, size: 44, anchor: 'middle', fill: '#475467', bold: false, maxWidth: W - 240 })}
</svg>`;
  return render(svg);
}

/** Width and height from a JPEG's header (no decoding). */
export function jpegSize(b: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}
export const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8;
/** A one-page PDF holding the picture (as a high-quality JPEG), page sized to the picture. Takes a PNG or a JPEG. */
export function pdfFromPng(png: Buffer, title: string): Buffer {
  let jpg: Buffer;
  let img: { width: number; height: number };
  if (isJpeg(png)) {
    jpg = png;
    img = jpegSize(png) ?? jpeg.decode(png, { useTArray: true });
  } else {
    const raw = PNG.sync.read(png);
    img = raw;
    jpg = Buffer.from(jpeg.encode({ data: raw.data, width: raw.width, height: raw.height }, 92).data);
  }
  const pw = 842, ph = Math.round((842 * img.height) / img.width); // A4-wide landscape, in points
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
  const parts: (string | Buffer)[] = [];
  const offsets: number[] = [];
  let len = 0;
  const add = (x: string | Buffer) => { parts.push(x); len += typeof x === 'string' ? Buffer.byteLength(x, 'latin1') : x.length; };
  const obj = (n: number, body: (string | Buffer)[]) => { offsets[n] = len; add(`${n} 0 obj\n`); body.forEach(add); add('\nendobj\n'); };
  add('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  obj(2, ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>']);
  obj(3, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`]);
  obj(4, [`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream']);
  obj(5, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
  obj(6, [`<< /Title (${title.replace(/[^\x20-\x7e]/g, '').replace(/[()\\]/g, '')}) /Producer (RunPass) >>`]);
  const xref = len;
  add(`xref\n0 7\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  add(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts.map((x) => (typeof x === 'string' ? Buffer.from(x, 'latin1') : x)));
}
