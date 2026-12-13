/// <reference lib="webworker" />
// One of several background readers. It gets a camera frame (an ImageBitmap – no pixel copying on the page),
// draws the view it was asked for, decodes it with zxing-cpp and answers with the codes and where they are.
import { decode, drawView, geometry, warmUp, type View } from './scanDecode.ts';

let ctx: OffscreenCanvasRenderingContext2D | null = null;
warmUp().then(() => self.postMessage({ type: 'ready', offscreen: typeof OffscreenCanvas !== 'undefined' }), (e) => self.postMessage({ type: 'ready', error: String(e) }));

type Job = { frame?: ImageBitmap; image?: ImageData; vw: number; vh: number; view: View; maxSide: number };
self.onmessage = async (e: MessageEvent<Job>) => {
  const { frame, image, vw, vh, view, maxSide } = e.data;
  try {
    const g = geometry(vw, vh, view, maxSide);
    let pixels = image;
    if (frame) {
      ctx ??= new OffscreenCanvas(g.cw, g.ch).getContext('2d', { willReadFrequently: true })!;
      pixels = drawView(ctx, frame, g);
      frame.close();
    }
    const r = await decode(pixels!, !!view.deep, g.back);
    self.postMessage({ type: 'result', ...r });
  } catch (err) {
    frame?.close();
    self.postMessage({ type: 'result', hits: [], ms: 0, error: String(err) });
  }
};
