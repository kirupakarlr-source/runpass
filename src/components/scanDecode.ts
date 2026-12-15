// The QR engine: zxing-cpp (github.com/zxing-cpp/zxing-cpp) compiled to WebAssembly (the zxing-wasm package,
// built from zxing-cpp v3.2.0). Bundled with RunPass, so it works with no internet at the venue.
// Reads RunPass QR codes (payload = the runner's RUN-… code); Code128 stays enabled only so
// already-printed legacy barcode passes still scan during the changeover.
//
// Speed: a normal look uses only "try harder" (≈20 ms for a full-HD frame with many codes on a laptop); turning the
// picture is done by the scanner itself (views 15° apart), and every few looks a deep look switches on everything.
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import zxingWasm from 'zxing-wasm/reader/zxing_reader.wasm?url';

const ready = prepareZXingModule({
  overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? zxingWasm : prefix + path) },
  fireImmediately: true,
});

const BASE: ReaderOptions = { formats: ['Code128', 'QRCode'], maxNumberOfSymbols: 255 };
const FAST: ReaderOptions = { ...BASE, tryHarder: true, tryRotate: false, tryInvert: false, tryDownscale: false, tryDenoise: false };
// rare look: upside-down-colour codes, very big / close codes, damaged prints
const DEEP: ReaderOptions = { ...BASE, tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, tryDenoise: true };

export type View = { angle: number; zoom: number; deep?: boolean };
export type Point = { x: number; y: number };
export type Hit = { text: string; corners: Point[] }; // corners in camera-picture pixels
export type DecodeResult = { hits: Hit[]; ms: number };

/** Where a view's pixels come from (crop + scale + turn) – and how to map found codes back onto the camera picture. */
export function geometry(vw: number, vh: number, { angle, zoom }: View, maxSide: number) {
  const sw = vw / zoom, sh = vh / zoom;
  const sx = (vw - sw) / 2, sy = (vh - sh) / 2;
  // zoomed looks are also enlarged (up to 2×), so small / far-away codes get thick enough bars to read
  const scale = Math.min(zoom > 1 ? 2 : 1, maxSide / Math.max(sw, sh));
  const w = sw * scale, h = sh * scale;
  const rad = (angle * Math.PI) / 180;
  const cw = Math.round(Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad)));
  const ch = Math.round(Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad)));
  const back = (p: Point): Point => {
    const x = p.x - cw / 2, y = p.y - ch / 2;
    const c = Math.cos(-rad), s = Math.sin(-rad);
    return { x: (x * c - y * s + w / 2) / scale + sx, y: (x * s + y * c + h / 2) / scale + sy };
  };
  return { sx, sy, sw, sh, w, h, rad, cw, ch, back };
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** Draws one view of a camera frame (video element or ImageBitmap) onto a canvas and returns its pixels. */
export function drawView(ctx: Ctx, src: CanvasImageSource, g: ReturnType<typeof geometry>): ImageData {
  const c = ctx.canvas;
  if (c.width !== g.cw || c.height !== g.ch) { c.width = g.cw; c.height = g.ch; }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, g.cw, g.ch);
  ctx.translate(g.cw / 2, g.ch / 2);
  ctx.rotate(g.rad);
  ctx.drawImage(src, g.sx, g.sy, g.sw, g.sh, -g.w / 2, -g.h / 2, g.w, g.h);
  return ctx.getImageData(0, 0, g.cw, g.ch);
}

/** Every RunPass code in the picture, with where it is (deduplicated). */
export async function decode(image: ImageData, deep: boolean, back: (p: Point) => Point): Promise<DecodeResult> {
  const t0 = performance.now();
  await ready;
  const seen = new Set<string>();
  const hits: Hit[] = [];
  for (const r of await readBarcodes(image, deep ? DEEP : FAST)) {
    const text = r.text?.trim();
    if (!r.isValid || !text || seen.has(text)) continue;
    seen.add(text);
    const p = r.position;
    hits.push({ text, corners: [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft].map(back) });
  }
  return { hits, ms: Math.round(performance.now() - t0) };
}

export const warmUp = () => ready;
