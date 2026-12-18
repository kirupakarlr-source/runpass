import { useMemo } from 'react';
import QRCode from 'qrcode';

const NAME_FONT = '"Helvetica Neue", Helvetica, Arial, "Noto Sans Tamil", "Noto Sans", sans-serif';
const QUIET = 2; // quiet-zone modules around the QR (scanners need the margin)

/** The QR modules for a code (synchronous, from the qrcode lib). */
function qrPath(value: string): { n: number; path: string } {
  const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const n = modules.size;
  let path = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (modules.data[y * n + x]) path += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
  return { n, path };
}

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

/** Backwards-compatible alias (older imports/callers). */
export const Barcode = QrCode;

/** Downloads the QR code as a PNG, with the name on top and the code below (name shrunk/shortened to fit). */
export async function downloadQrPng(value: string, name = '') {
  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, value, { margin: QUIET, width: 560, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  const clean = name.trim().replace(/\s+/g, ' ');
  const strip = clean ? 84 : 0;
  const codeH = 48;
  const out = document.createElement('canvas');
  out.width = qrCanvas.width + 80;
  out.height = strip + qrCanvas.height + codeH;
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
  ctx.drawImage(qrCanvas, 40, strip);
  ctx.font = '600 30px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.fillText(value, out.width / 2, strip + qrCanvas.height + 38);
  const a = document.createElement('a');
  a.href = out.toDataURL('image/png');
  const safeName = clean.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
  a.download = safeName ? `${safeName}-${value}.png` : `${value}-qr.png`;
  a.click();
}

/** Backwards-compatible alias. */
export const downloadBarcodePng = downloadQrPng;
