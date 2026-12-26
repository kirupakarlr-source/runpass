import { useMemo } from 'react';
import QRCode from 'qrcode';

const NAME_FONT = '"Anek Latin Variable", "Anek Tamil Variable", "Anek Devanagari Variable", "Helvetica Neue", Helvetica, Arial, "Noto Sans Tamil", "Noto Sans", sans-serif';
const QUIET = 2; // quiet-zone modules around the QR (scanners need the margin)

/** The QR modules for a code (synchronous, from the qrcode lib). */
function qrPath(value: string): { n: number; path: string } {
  const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const n = modules.size;
  let path = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (modules.data[y * n + x]) path += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
  return { n, path };
}

/** The QR code alone, as SVG text (for the pass kept on the phone, see offlinePass.ts). */
export const qrSvg = (value: string): string => {
  const { n, path } = qrPath(value);
  const view = n + QUIET * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view} ${view}" width="100%" style="display:block;max-width:300px;margin:auto"><rect width="${view}" height="${view}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
};

/**
 * QR code for a runner's code (e.g. RUN-7K3QX9MP), with the runner's name in bold on top and the
 * code text underneath — the QR successor to the old Code 128 barcode. `height` keeps its historic
 * meaning from the barcode days (half the rendered QR size). `width` is accepted for compatibility
 * and ignored: a QR is square.
 */
export function QrCode({ value, name, height = 60, fontSize = 16 }: { value: string; name?: string; height?: number; width?: number; fontSize?: number }) {
  const size = Math.max(72, Math.round(height * 2));
  const { n, path } = useMemo(() => qrPath(value), [value]);
  const view = n + QUIET * 2;
  const clean = name?.trim().replace(/\s+/g, ' ');
  const svg = (
    <svg data-barcode={value} data-qr={value} width={size} height={size} viewBox={`0 0 ${view} ${view}`} role="img"
      aria-label={clean ? `QR code ${value} for ${clean}` : `QR code ${value}`} className="block max-w-full">
      <rect width={view} height={view} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
  const code = (
    <span className="block text-center font-mono leading-tight text-black" style={{ fontSize }}>{value}</span>
  );
  if (!clean) return <span className="inline-flex flex-col items-center">{svg}{code}</span>;
  return (
    <span className="inline-flex flex-col items-center" data-testid="qr-with-name">
      {/* w-0 min-w-full: as wide as the QR, never wider – a long name is shortened with … */}
      <span className="block w-0 min-w-full truncate px-1 text-center font-bold leading-tight text-black" data-testid="qr-name"
        style={{ fontSize: Math.round(fontSize * 1.25), fontFamily: NAME_FONT }} title={clean}>{clean}</span>
      {svg}
      {code}
    </span>
  );
}

/** The QR code as a picture, with the name on top and the code below (name shrunk/shortened to fit). */
async function qrCanvas(value: string, name = ''): Promise<HTMLCanvasElement> {
  const qr = document.createElement('canvas');
  await QRCode.toCanvas(qr, value, { margin: QUIET, width: 560, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  const clean = name.trim().replace(/\s+/g, ' ');
  const strip = clean ? 84 : 0;
  const codeH = 48;
  const out = document.createElement('canvas');
  out.width = qr.width + 80;
  out.height = strip + qr.height + codeH;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  if (clean) {
    const maxW = out.width - 40;
    let size = 44;
    ctx.font = `bold ${size}px ${NAME_FONT}`;
    while (size > 26 && ctx.measureText(clean).width > maxW) ctx.font = `bold ${--size}px ${NAME_FONT}`;
    const letters = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(clean)].map((g) => g.segment);
    let text = clean;
    for (let n = letters.length; n > 1 && ctx.measureText(text).width > maxW; n--) text = letters.slice(0, n - 1).join('').trimEnd() + '…';
    ctx.fillStyle = '#000000'; // pure black name on the saved picture
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, out.width / 2, strip - 12);
  }
  ctx.drawImage(qr, 40, strip);
  ctx.font = '600 30px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.fillText(value, out.width / 2, strip + qr.height + 38);
  return out;
}

/** The same picture as a file (to share it). */
export const qrPng = async (value: string, name = '') =>
  new Promise<Blob>((resolve, reject) => { qrCanvas(value, name).then((c) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the picture'))), 'image/png'), reject); });

/** Downloads the QR code as a PNG named after the runner. */
export async function downloadQrPng(value: string, name = '') {
  const a = document.createElement('a');
  a.href = (await qrCanvas(value, name)).toDataURL('image/png');
  const safeName = name.trim().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
  a.download = safeName ? `${safeName}-${value}.png` : `${value}-qr.png`;
  a.click();
}
