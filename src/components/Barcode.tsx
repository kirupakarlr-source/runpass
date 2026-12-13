import { useEffect, useRef } from 'react';
import JsBarcode from 'jsbarcode';

const OPTS = { format: 'CODE128', displayValue: true, margin: 10, font: 'monospace' };
const NAME_FONT = '"Helvetica Neue", Helvetica, Arial, "Noto Sans Tamil", "Noto Sans", sans-serif';

/** Code 128 barcode, with the runner's name in bold on top (same look as the downloadable barcode picture). */
export function Barcode({ value, name, height = 60, width = 2, fontSize = 16 }: { value: string; name?: string; height?: number; width?: number; fontSize?: number }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (ref.current) JsBarcode(ref.current, value, { ...OPTS, height, width, fontSize });
  }, [value, height, width, fontSize]);
  const clean = name?.trim().replace(/\s+/g, ' ');
  if (!clean) return <svg ref={ref} data-barcode={value} aria-label={`Barcode ${value}`} />;
  return (
    <span className="inline-flex flex-col items-center" data-testid="barcode-with-name">
      {/* w-0 min-w-full: as wide as the bars, never wider – a long name is shortened with … */}
      <span className="block w-0 min-w-full truncate px-1 text-center font-bold leading-tight text-slate-900" data-testid="barcode-name"
        style={{ fontSize: Math.round(fontSize * 1.25), fontFamily: NAME_FONT }} title={clean}>{clean}</span>
      <svg ref={ref} data-barcode={value} aria-label={`Barcode ${value} for ${clean}`} />
    </span>
  );
}

/** Downloads the barcode as a PNG, with the name on top (shrunk, then shortened with …, to fit). */
export function downloadBarcodePng(value: string, name = '') {
  const bars = document.createElement('canvas');
  JsBarcode(bars, value, { ...OPTS, height: 120, width: 3, fontSize: 24, background: '#ffffff' });
  const clean = name.trim().replace(/\s+/g, ' ');
  let out = bars;
  if (clean) {
    const strip = 64;
    out = document.createElement('canvas');
    out.width = bars.width;
    out.height = bars.height + strip;
    const ctx = out.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    const maxW = out.width - 40;
    let size = 40;
    ctx.font = `bold ${size}px ${NAME_FONT}`;
    while (size > 26 && ctx.measureText(clean).width > maxW) ctx.font = `bold ${--size}px ${NAME_FONT}`;
    const letters = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(clean)].map((g) => g.segment);
    let text = clean;
    for (let n = letters.length; n > 1 && ctx.measureText(text).width > maxW; n--) text = letters.slice(0, n - 1).join('').trimEnd() + '…';
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, out.width / 2, strip - 10);
    ctx.drawImage(bars, 0, strip);
  }
  const a = document.createElement('a');
  a.href = out.toDataURL('image/png');
  a.download = `${value}.png`;
  a.click();
}
