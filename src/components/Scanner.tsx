import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import { decode, drawView, geometry, type Point, type View } from './scanDecode.ts';

/**
 * Full-size rear-camera scanner (QR codes; legacy Code 128 passes still read), built to be quick and forgiving:
 * – zxing-cpp (WebAssembly) in several background readers at the same time (one per spare CPU core), ~20 ms a look
 * – the phone's own QR reader (Android Chrome) runs alongside; whichever reads first wins
 * – a yellow outline appears on every code the moment it is read, like the phone's camera app
 * – reads the whole picture at full camera detail, no box to aim at; many passes in one picture are all read
 * – any angle: frames are also tried turned in 15° steps; a zoomed-in look at the middle for far-away codes
 * – camera zoom and torch buttons when the phone has them; a small status line shows the reader is working
 * Calls onScan for every code it sees, on every frame, while `active` (the page decides what is new).
 */
export function Scanner({ active, onScan }: { active: boolean; onScan: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const cb = useRef(onScan);
  const activeRef = useRef(active);
  useEffect(() => { cb.current = onScan; activeRef.current = active; });
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0); // "Try again" after the camera was blocked or busy
  const [torch, setTorch] = useState<{ on: boolean; set: (on: boolean) => void } | null>(null);
  const [zoom, setZoom] = useState<{ value: number; steps: number[]; set: (z: number) => void } | null>(null);
  const [status, setStatus] = useState<Status>({ state: 'starting', engine: '', readers: 0, looksPerSec: 0, msPerLook: 0, codesPerSec: 0, size: '' });
  // yellow outlines around every code seen in the last moment (like the phone's own camera)
  const [marks, setMarks] = useState<{ key: string; corners: Point[]; at: number }[]>([]);
  const [dims, setDims] = useState({ w: 16, h: 9 });

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    const v = video.current!;
    let pendingMarks: { key: string; corners: Point[]; at: number }[] = [];
    let markTimer: ReturnType<typeof setTimeout> | null = null;
    const found = (hits: Seen[]) => {
      if (stopped || !activeRef.current) return;
      const now = performance.now();
      for (const h of hits) {
        cb.current(h.text);
        if (h.corners.length === 4) pendingMarks.push({ key: h.text, corners: thicken(h.corners), at: now });
      }
      // draw outlines at most ~20 times a second
      markTimer ??= setTimeout(() => {
        markTimer = null;
        const t = performance.now();
        setMarks((m) => {
          const keep = new Map(m.filter((x) => t - x.at < 500).map((x) => [x.key, x]));
          for (const x of pendingMarks) keep.set(x.key, x);
          pendingMarks = [];
          return [...keep.values()];
        });
      }, 50);
    };
    const fade = setInterval(() => setMarks((m) => (m.length && m.some((x) => performance.now() - x.at > 500) ? m.filter((x) => performance.now() - x.at <= 500) : m)), 250);
    const pool = new ReaderPool((r) => setStatus((s) => ({ ...s, state: r.error ? 'error' : 'reading', ...r })));
    pool.prepare(found);

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
        });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        const track = stream.getVideoTracks()[0];
        const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { focusMode?: string[]; torch?: boolean; zoom?: { min: number; max: number } };
        // keep refocusing (codes held close, then far)
        if (caps.focusMode?.includes('continuous'))
          track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {});
        if (caps.torch) {
          const set = (on: boolean) =>
            track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }).then(() => setTorch({ on, set }), () => {});
          setTorch({ on: false, set });
        }
        if (caps.zoom && caps.zoom.max > caps.zoom.min) {
          const steps = [1, 1.5, 2, 3, 4].filter((z) => z >= caps.zoom!.min && z <= caps.zoom!.max);
          const set = (z: number) =>
            track.applyConstraints({ advanced: [{ zoom: z } as MediaTrackConstraintSet] }).then(() => setZoom({ value: z, steps, set }), () => {});
          if (steps.length > 1) setZoom({ value: steps[0], steps, set });
        }
        v.srcObject = stream;
        await v.play().catch(() => {});
        await new Promise<void>((r) => (v.videoWidth ? r() : v.addEventListener('loadedmetadata', () => r(), { once: true })));
        if (stopped) return;
        setStatus((s) => ({ ...s, size: `${v.videoWidth}×${v.videoHeight}` }));
        setDims({ w: v.videoWidth, h: v.videoHeight });

        pool.start(v, found, () => stopped || !activeRef.current, () => stopped);
        const native = await nativeDetector();
        if (native && !stopped) {
          pool.nativeOn = true;
          // the phone's own reader (Android) is the fastest: leave it the CPU, keep 2 zxing readers for tilted / small codes
          if (PHONE) pool.limit(2);
          startNative(v, native, found, () => stopped || !activeRef.current, () => stopped);
        }
      } catch (e) {
        if (stopped) return;
        const name = (e as Error)?.name;
        setError(name === 'NotAllowedError' ? 'The camera is blocked. Allow it for this site in your browser, then try again.'
          : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'No camera was found on this device.'
          : name === 'NotReadableError' ? 'Another app is using the camera. Close it, then try again.'
          : !navigator.mediaDevices ? 'The camera needs a secure address (https). Open the https link instead.'
          : String((e as Error)?.message ?? e));
      }
    })();

    return () => {
      stopped = true;
      clearInterval(fade);
      if (markTimer) clearTimeout(markTimer);
      pool.stop();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [attempt]);

  const corner = 'absolute h-8 w-8 border-white/90';
  return (
    <div className="relative h-full w-full overflow-hidden bg-black" data-testid="scanner" data-engine={status.engine} data-state={status.state}>
      <video ref={video} muted playsInline autoPlay className="h-full w-full object-cover" />
      {/* same framing as the video (object-cover = slice), so outlines sit exactly on the codes */}
      <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${dims.w} ${dims.h}`} preserveAspectRatio="xMidYMid slice" aria-hidden data-testid="scan-marks">
        {marks.map((m) => (
          <polygon key={m.key} points={m.corners.map((c) => `${c.x},${c.y}`).join(' ')} fill="rgb(250 204 21 / 0.18)" stroke="#facc15"
            strokeWidth={3} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      {!error && (
        // aiming help only – the whole picture is read
        <div className="pointer-events-none absolute inset-[14%_8%]" aria-hidden>
          <span className={`${corner} left-0 top-0 rounded-tl-2xl border-l-[3px] border-t-[3px]`} />
          <span className={`${corner} right-0 top-0 rounded-tr-2xl border-r-[3px] border-t-[3px]`} />
          <span className={`${corner} bottom-0 left-0 rounded-bl-2xl border-b-[3px] border-l-[3px]`} />
          <span className={`${corner} bottom-0 right-0 rounded-br-2xl border-b-[3px] border-r-[3px]`} />
        </div>
      )}
      <div className="absolute bottom-14 right-3 flex flex-col gap-2">
        {torch && (
          <button type="button" onClick={() => torch.set(!torch.on)} aria-pressed={torch.on} aria-label={torch.on ? 'Torch off' : 'Torch on'}
            className={`grid h-14 w-14 place-items-center rounded-full ${torch.on ? 'bg-[#ffc342] text-[#141a3c]' : 'bg-[#0b0f2a]/75 text-white'}`}><Icon name="torch" className="h-7 w-7" /></button>
        )}
        {zoom && (
          <button type="button" data-testid="camera-zoom" aria-label="Camera zoom"
            onClick={() => zoom.set(zoom.steps[(zoom.steps.indexOf(zoom.value) + 1) % zoom.steps.length])}
            className="grid h-14 w-14 place-items-center rounded-full bg-[#0b0f2a]/75 text-lg font-bold text-white">{zoom.value}×</button>
        )}
      </div>
      {!error && status.state !== 'reading' && (
        <p className="pointer-events-none absolute inset-0 grid place-items-center px-6 text-center text-lg font-semibold">{status.state === 'error' ? `Reader problem: ${status.error}` : 'Starting camera…'}</p>
      )}
      {/* how well the reader is doing – for whoever sets the phones up, not for the volunteers */}
      <span className="sr-only" aria-hidden translate="no" data-testid="scanner-status">{`${status.engine} · ${status.readers} readers · ${status.looksPerSec} looks/s · ${status.msPerLook} ms/look · ${status.codesPerSec} codes/s · ${status.size}`}</span>
      {error && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center">
          <Icon name="camera" className="h-14 w-14 text-[#9ba4d2]" />
          <p className="max-w-[32ch] text-lg font-semibold">{error}</p>
          <button type="button" className="btn btn-mango" onClick={() => { setError(''); setAttempt((n) => n + 1); }}>Try again</button>
          <p className="max-w-[32ch] text-base text-[#bcc4ea]">You can also type the code, bib or phone number below.</p>
        </div>
      )}
    </div>
  );
}

/** A 1D barcode is reported as a thin line along its bars – widen it into a box so the outline is visible. */
function thicken(c: Point[]): Point[] {
  const [tl, tr, br, bl] = c;
  const len = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const tall = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  if (!len || tall > len * 0.2) return c;
  const nx = -(tr.y - tl.y) / len, ny = (tr.x - tl.x) / len; // perpendicular to the code
  const d = (len * 0.2 - tall) / 2;
  return [
    { x: tl.x - nx * d, y: tl.y - ny * d }, { x: tr.x - nx * d, y: tr.y - ny * d },
    { x: br.x + nx * d, y: br.y + ny * d }, { x: bl.x + nx * d, y: bl.y + ny * d },
  ];
}

type Status = { state: 'starting' | 'reading' | 'error'; engine: string; readers: number; looksPerSec: number; msPerLook: number; codesPerSec: number; size: string; error?: string };
type Found = (hits: Seen[]) => void;
type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string; cornerPoints?: Point[] }[]> };

/** The phone's built-in reader (Android Chrome, some desktops) – very fast and reads at any angle. */
async function nativeDetector(): Promise<Detector | null> {
  const BD = (globalThis as unknown as { BarcodeDetector?: { new (o: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> } }).BarcodeDetector;
  if (!BD) return null;
  try {
    const formats = (await BD.getSupportedFormats()).filter((f) => f === 'code_128' || f === 'qr_code');
    return formats.includes('code_128') ? new BD({ formats }) : null;
  } catch {
    return null;
  }
}

function startNative(v: HTMLVideoElement, d: Detector, found: Found, paused: () => boolean, stopped: () => boolean) {
  const tick = async () => {
    if (stopped()) return;
    if (!paused() && v.readyState >= 2) {
      try { const r = await d.detect(v); if (r.length) found(r.filter((x) => x.rawValue).map((x) => ({ text: x.rawValue, corners: x.cornerPoints ?? [] }))); } catch { /* frame not ready */ }
    }
    nextFrame(v, tick);
  };
  tick();
}

/**
 * Each look uses a different view of the newest frame. A straight 1D barcode reads within about ±12° of level, so the
 * views are 15° apart all the way round (every angle is within 7.5° of one); straight and sideways come round most
 * often – that is how passes are usually held. Zoomed views read far-away codes; a deep look now and then catches
 * inverted / damaged codes.
 */
const PASSES: View[] = [
  { angle: 0, zoom: 1 }, { angle: 90, zoom: 1 }, { angle: 45, zoom: 1 }, { angle: 0, zoom: 2 },
  { angle: 135, zoom: 1 }, { angle: 15, zoom: 1 }, { angle: 105, zoom: 1 }, { angle: 0, zoom: 1 },
  { angle: 30, zoom: 1 }, { angle: 120, zoom: 1 }, { angle: 90, zoom: 2 }, { angle: 60, zoom: 1 },
  { angle: 150, zoom: 1 }, { angle: 75, zoom: 1 }, { angle: 165, zoom: 1 }, { angle: 0, zoom: 1, deep: true },
];
const MAX_SIDE = 1920; // full HD: small codes keep their detail
// Phones have a few fast cores and several slow ones: too many readers fight the camera and the phone's own
// reader for them, and every look gets slower. Phones use fewer readers and smaller tilted looks.
const PHONE = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
/** iOS Safari silently yields blank frames from createImageBitmap(<video>) — never use that path there. */
const IOS = typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
/** Straight / sideways looks at full detail; tilted looks smaller (turning a picture blurs it anyway) – faster. */
const sideFor = (v: View) => (v.angle % 90 === 0 ? MAX_SIDE : PHONE ? 1080 : 1440);

type Reader = { w: Worker; busy: boolean; sentAt: number; ready: boolean; offscreen: boolean; view?: View };
export type Seen = { text: string; corners: Point[] };

/**
 * Several background readers (Web Workers) decoding at the same time, each always busy with the newest frame.
 * Frames go to them as ImageBitmaps (no pixel copying on the page); old browsers get the pixels instead.
 * Self-healing: a reader that stops answering is replaced; if workers can't run at all, reading moves onto the page.
 */
class ReaderPool {
  private workers: Reader[] = [];
  private pass = 0;
  private looks = 0;
  private codes = 0;
  private msSum = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private inline = false;
  private inlineBusy = false;
  private ctx: CanvasRenderingContext2D | null = null;
  private failures = 0;
  private bitmaps = typeof createImageBitmap === 'function' && !IOS;
  nativeOn = false;
  private report: (r: { engine: string; looksPerSec: number; msPerLook: number; codesPerSec: number; readers: number; error?: string }) => void;
  constructor(report: ReaderPool['report']) { this.report = report; }

  private found: (hits: Seen[]) => void = () => {};
  /** Start the readers (and load zxing-cpp) straight away – while the camera is still opening. */
  prepare(found: (hits: Seen[]) => void) {
    this.found = found;
    const cores = navigator.hardwareConcurrency || 4;
    const n = PHONE ? Math.max(2, Math.min(3, cores - 2)) : Math.max(2, Math.min(6, cores - 1));
    for (let i = 0; i < n; i++) this.add((h) => this.found(h));
  }

  start(v: HTMLVideoElement, found: (hits: Seen[]) => void, paused: () => boolean, stopped: () => boolean) {
    this.found = found;
    if (!this.workers.length && !this.inline) this.prepare(found);
    let last = performance.now();
    this.timer = setInterval(() => {
      const now = performance.now(), secs = (now - last) / 1000;
      this.report({
        engine: (this.nativeOn ? 'phone + ' : '') + 'zxing-cpp' + (this.inline ? ' (on page)' : ''),
        looksPerSec: Math.round(this.looks / secs), msPerLook: this.looks ? Math.round(this.msSum / this.looks) : 0,
        codesPerSec: Math.round(this.codes / secs), readers: this.inline ? 1 : this.workers.length,
      });
      this.looks = 0; this.codes = 0; this.msSum = 0; last = now;
    }, 1000);
    const tick = () => {
      if (stopped()) return;
      if (!paused() && v.readyState >= 2 && v.videoWidth) {
        if (this.inline) this.inlineLook(v, found);
        else for (const r of [...this.workers]) {
          if (r.busy && performance.now() - r.sentAt > 4000) { this.replace(r, found); continue; } // stuck → fresh reader
          if (!r.busy && r.ready) this.send(r, v);
        }
      }
      nextFrame(v, tick);
    };
    tick();
  }

  private add(found: (hits: Seen[]) => void) {
    let w: Worker;
    try {
      w = new Worker(new URL('./scanWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      this.inline = true;
      return;
    }
    const r: Reader = { w, busy: false, sentAt: 0, ready: false, offscreen: false };
    w.onmessage = (e: MessageEvent<{ type: string; hits?: Seen[]; ms?: number; offscreen?: boolean; error?: string }>) => {
      if (e.data.type === 'ready') {
        if (e.data.error) return this.fail();
        r.ready = true;
        r.offscreen = !!e.data.offscreen;
        return;
      }
      r.busy = false;
      this.looks++;
      this.msSum += e.data.ms ?? 0;
      if (e.data.hits?.length) { this.codes += e.data.hits.length; if (r.view) this.heat(r.view); found(e.data.hits); }
    };
    w.onerror = () => { r.busy = false; this.fail(); };
    this.workers.push(r);
  }

  /** Workers not allowed / failed to load (old phone browser): read on the page instead. */
  private fail() {
    if (++this.failures < 2) return;
    this.inline = true;
    this.workers.forEach((x) => x.w.terminate());
    this.workers = [];
  }

  private replace(r: Reader, found: (hits: Seen[]) => void) {
    r.w.terminate();
    this.workers = this.workers.filter((x) => x !== r);
    this.add(found);
  }

  private hot: { view: View; until: number } | null = null; // the view that just found codes
  private flip = false;
  private nextView() {
    // codes found at some angle → the next runners are likely held the same way: use that view every other look
    this.flip = !this.flip;
    if (this.hot && this.flip && performance.now() < this.hot.until) return this.hot.view;
    const view = PASSES[this.pass];
    this.pass = (this.pass + 1) % PASSES.length;
    return view;
  }
  private heat(view: View) {
    if (!view.deep) this.hot = { view, until: performance.now() + 3000 };
  }

  private async send(r: Reader, v: HTMLVideoElement) {
    const view = this.nextView();
    r.view = view;
    const vw = v.videoWidth, vh = v.videoHeight;
    const maxSide = sideFor(view);
    r.busy = true;
    r.sentAt = performance.now();
    if (r.offscreen && this.bitmaps) {
      try {
        const frame = await createImageBitmap(v);
        r.w.postMessage({ frame, vw, vh, view, maxSide }, [frame]);
        return;
      } catch {
        this.bitmaps = false; // this browser can't – send pixels instead
      }
    }
    this.ctx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const image = drawView(this.ctx, v, geometry(vw, vh, view, maxSide));
    r.w.postMessage({ image, vw, vh, view, maxSide }, [image.data.buffer]);
  }

  private async inlineLook(v: HTMLVideoElement, found: (hits: Seen[]) => void) {
    if (this.inlineBusy) return;
    this.inlineBusy = true;
    try {
      const view = this.nextView();
      const g = geometry(v.videoWidth, v.videoHeight, view, sideFor(view));
      this.ctx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const r = await decode(drawView(this.ctx, v, g), !!view.deep, g.back);
      this.looks++;
      this.msSum += r.ms;
      if (r.hits.length) { this.codes += r.hits.length; this.heat(view); found(r.hits); }
    } catch (e) {
      this.report({ engine: 'none', looksPerSec: 0, msPerLook: 0, codesPerSec: 0, readers: 0, error: String(e) });
    } finally {
      this.inlineBusy = false;
    }
  }

  /** Fewer readers (the phone's own reader took over most of the work). */
  limit(n: number) {
    while (this.workers.length > n) this.workers.pop()!.w.terminate();
  }

  stop() {
    clearInterval(this.timer);
    this.workers.forEach((r) => r.w.terminate());
    this.workers = [];
  }
}

function nextFrame(v: HTMLVideoElement, fn: () => void) {
  const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
  if (rvfc && !v.paused) rvfc.call(v, fn);
  else requestAnimationFrame(fn);
}
