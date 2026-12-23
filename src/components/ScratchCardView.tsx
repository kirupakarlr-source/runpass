import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { data } from '../data/index.ts';
import type { ScratchView } from '../../shared/types.ts';

/** Deterministic PRNG (mulberry32) seeded from the card id — the foil's speckle pattern is stable per card. */
function seededRandom(seedText: string) {
  let a = 0;
  for (const ch of seedText) a = (a * 31 + ch.charCodeAt(0)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Gentle repeating vibration pulse while `active` — used to draw the runner's attention first to
 * the un-scratched foil, then to the Display Products button. Pulses stop the moment `active`
 * flips false (and any in-flight pattern is cancelled). No-ops where the Vibration API or user
 * activation is unavailable, on hidden tabs, and for reduced-motion preferences.
 */
function usePulseVibration(active: boolean) {
  useEffect(() => {
    if (!active) return;
    if (typeof navigator === 'undefined' || !('vibrate' in navigator)) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const pulse = () => { if (!document.hidden) { try { navigator.vibrate?.([90, 170, 90]); } catch { /* not allowed yet */ } } };
    pulse();
    const t = window.setInterval(pulse, 1300);
    return () => { window.clearInterval(t); try { navigator.vibrate?.(0); } catch { /* already stopped */ } };
  }, [active]);
}

/** Paints realistic silver scratch foil: brushed-metal gradient, speckle, streaks and repeated lettering. */
function paintFoil(ctx: CanvasRenderingContext2D, w: number, h: number, seed: string) {
  const rnd = seededRandom(seed);
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#c9ced6'); g.addColorStop(0.35, '#9aa3ad'); g.addColorStop(0.55, '#c3c9d1');
  g.addColorStop(0.75, '#8d97a1'); g.addColorStop(1, '#b9c0c9');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // light brush streaks
  for (let i = 0; i < 90; i++) {
    ctx.strokeStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.07)' : 'rgba(40,48,58,0.06)';
    ctx.lineWidth = 1 + rnd() * 2;
    const y = rnd() * h;
    ctx.beginPath(); ctx.moveTo(rnd() * w * 0.3, y); ctx.lineTo(w * (0.5 + rnd() * 0.5), y + (rnd() - 0.5) * 8); ctx.stroke();
  }
  // speckle
  for (let i = 0; i < 3200; i++) {
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.16)' : 'rgba(35,42,52,0.14)';
    ctx.beginPath(); ctx.arc(rnd() * w, rnd() * h, 0.6 + rnd() * 1.8, 0, Math.PI * 2); ctx.fill();
  }
  // repeated lettering pressed into the foil
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-0.1);
  ctx.fillStyle = 'rgba(52,62,74,0.30)';
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.textAlign = 'center';
  for (let row = -2; row <= 2; row++) ctx.fillText('SCRATCH HERE  •  SCRATCH HERE  •  SCRATCH HERE', 0, row * 44);
  ctx.restore();
}

/**
 * The runner's scratch card on /me (just below the steps bar): a silver foil the runner
 * scratches away with finger/mouse/stylus to reveal the backend-set display message + phone.
 * Revealing persists server-side, so the card stays revealed on every later visit.
 */
export function ScratchCardView({ scratch, onRevealed, slot = 'first' }: { scratch: ScratchView; onRevealed: () => void; slot?: 'first' | 'finish' }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const lastPos = useRef<{ x: number; y: number } | null>(null);
  const clearedRef = useRef(0);
  const lastSample = useRef(0);
  const doneRef = useRef(false);
  const [fading, setFading] = useState(false);
  const [gone, setGone] = useState(scratch.revealed);
  const [showProducts, setShowProducts] = useState(false);
  const [productsOpenedOnce, setProductsOpenedOnce] = useState(false); // Display Products pulse stops for good once tapped
  const products = (scratch.products ?? []).slice(0, 3);
  const productsId = `scratch-products-${scratch.cardId}`;

  // Cash on Delivery: ordering a product sends it to the vendor linked to that product (Admin → Scratch cards).
  const [ordering, setOrdering] = useState<Set<number>>(new Set());
  const [placed, setPlaced] = useState<Set<number>>(new Set());
  const [orderError, setOrderError] = useState('');
  const orderedNow = (i: number) => placed.has(i) || Boolean(scratch.ordered?.[i]);
  async function placeOrder(i: number) {
    if (ordering.has(i) || orderedNow(i)) return;
    setOrdering((prev) => new Set(prev).add(i));
    setOrderError('');
    try {
      await data.placeOrder({ cardId: scratch.cardId, product: i });
      setPlaced((prev) => new Set(prev).add(i));
    } catch (e) {
      setOrderError((e as Error).message);
    } finally {
      setOrdering((prev) => { const next = new Set(prev); next.delete(i); return next; });
    }
  }
  const orderButton = (i: number, dark = false) => {
    const done = orderedNow(i);
    return (
      <button type="button" data-testid={dark ? 'product-viewer-cod' : 'scratch-order-cod'} disabled={ordering.has(i) || done}
        aria-label={done ? `Product ${i + 1} ordered` : `Order product ${i + 1} with Cash on Delivery`}
        onClick={() => placeOrder(i)}
        className={dark
          ? `inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border bg-transparent px-5 py-2 text-center text-sm font-semibold leading-tight backdrop-blur-xl backdrop-saturate-150 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${done ? 'border-emerald-300/50 text-emerald-200' : 'border-white/50 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] hover:bg-white/10'} disabled:opacity-70`
          : `inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full border bg-transparent px-2 py-1.5 text-center text-[12px] font-semibold leading-tight backdrop-blur-xl backdrop-saturate-150 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 [text-shadow:0_1px_0_rgba(255,255,255,0.55)] sm:text-[13px] ${done ? 'border-brand-500/40 text-brand-700' : 'border-white/60 text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.65),inset_0_-1px_0_rgba(15,23,42,0.05)] hover:bg-white/10'} disabled:opacity-70`}>
        {ordering.has(i) ? 'Placing…' : done ? 'Ordered ✓' : 'Cash on Delivery'}
      </button>
    );
  };

  // ---- full-screen product viewer (tap a product → zoomable view, top-right close zooms back out) ----
  const [viewer, setViewer] = useState<number | null>(null);
  const [entered, setEntered] = useState(false);
  const [closing, setClosing] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewerImgRef = useRef<HTMLImageElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const thumbRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const panRef = useRef<{ id: number; sx: number; sy: number; x: number; y: number } | null>(null);
  const pinchRef = useRef<{ d0: number; s0: number; x0: number; y0: number; cx0: number; cy0: number } | null>(null);
  const downRef = useRef<{ x: number; y: number; t: number; onImage: boolean } | null>(null);
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null);
  const closingRef = useRef(false);
  const closeTimer = useRef<number | null>(null);

  const clampView = useCallback((s: number, x: number, y: number) => {
    const img = viewerImgRef.current;
    const maxX = img ? Math.max(0, (img.clientWidth * s - window.innerWidth) / 2) : 0;
    const maxY = img ? Math.max(0, (img.clientHeight * s - window.innerHeight) / 2) : 0;
    return { scale: s, x: Math.min(maxX, Math.max(-maxX, x)), y: Math.min(maxY, Math.max(-maxY, y)) };
  }, []);

  /** Zoom keeping the tapped / pinched point under the finger (transform origin is the stage centre). */
  const zoomAt = useCallback((px: number, py: number, target: number) => {
    setView((prev) => {
      const s = Math.min(4, Math.max(1, target));
      if (s <= 1) return { scale: 1, x: 0, y: 0 };
      const dx = px - window.innerWidth / 2, dy = py - window.innerHeight / 2, r = s / prev.scale;
      return clampView(s, dx - (dx - prev.x) * r, dy - (dy - prev.y) * r);
    });
  }, [clampView]);

  const openViewer = (i: number) => {
    setView({ scale: 1, x: 0, y: 0 });
    setEntered(false);
    setClosing(false);
    closingRef.current = false;
    setViewer(i);
  };

  const closeViewer = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true); // the image scales back down as the overlay fades
    closeTimer.current = window.setTimeout(() => { setViewer(null); setClosing(false); closingRef.current = false; }, 230);
  }, []);

  useEffect(() => () => { if (closeTimer.current) window.clearTimeout(closeTimer.current); }, []);

  useEffect(() => {
    if (viewer === null) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => { raf2 = requestAnimationFrame(() => setEntered(true)); });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeViewer();
      else if (e.key === '+' || e.key === '=') zoomAt(window.innerWidth / 2, window.innerHeight / 2, viewRef.current.scale * 1.4);
      else if (e.key === '-') zoomAt(window.innerWidth / 2, window.innerHeight / 2, viewRef.current.scale / 1.4);
      else if (e.key === '0') setView({ scale: 1, x: 0, y: 0 });
    };
    document.addEventListener('keydown', onKey);
    const stage = stageRef.current;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, viewRef.current.scale * Math.exp(-e.deltaY * 0.0015));
    };
    stage?.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      document.removeEventListener('keydown', onKey);
      stage?.removeEventListener('wheel', onWheel);
      document.body.style.overflow = prevOverflow;
      thumbRefs.current[viewer]?.focus();
    };
  }, [viewer, closeViewer, zoomAt]);

  const onViewerPointerDown = (e: React.PointerEvent) => {
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic pointers in tests */ }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setInteracting(true);
    if (pointersRef.current.size === 1) {
      downRef.current = { x: e.clientX, y: e.clientY, t: Date.now(), onImage: viewerImgRef.current ? e.target === viewerImgRef.current : false };
      panRef.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: viewRef.current.x, y: viewRef.current.y };
    } else if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: viewRef.current.scale, x0: viewRef.current.x, y0: viewRef.current.y, cx0: (a.x + b.x) / 2 - window.innerWidth / 2, cy0: (a.y + b.y) / 2 - window.innerHeight / 2 };
      panRef.current = null;
      downRef.current = null;
      lastTapRef.current = null;
    }
  };

  const onViewerPointerMove = (e: React.PointerEvent) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pinch = pinchRef.current;
    if (pinch && pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      const s = Math.min(4, Math.max(1, pinch.s0 * (Math.hypot(a.x - b.x, a.y - b.y) || 1) / pinch.d0));
      if (s <= 1) { setView({ scale: 1, x: 0, y: 0 }); return; }
      const cx = (a.x + b.x) / 2 - window.innerWidth / 2, cy = (a.y + b.y) / 2 - window.innerHeight / 2, r = s / pinch.s0;
      setView(clampView(s, cx - (pinch.cx0 - pinch.x0) * r, cy - (pinch.cy0 - pinch.y0) * r));
      return;
    }
    const pan = panRef.current;
    if (pan && pan.id === e.pointerId && viewRef.current.scale > 1) {
      setView(clampView(viewRef.current.scale, pan.x + (e.clientX - pan.sx), pan.y + (e.clientY - pan.sy)));
    }
  };

  const onViewerPointerEnd = (e: React.PointerEvent, allowTap = true) => {
    const wasSingle = pointersRef.current.size === 1 && pointersRef.current.has(e.pointerId);
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (panRef.current?.id === e.pointerId) panRef.current = null;
    if (pointersRef.current.size === 0) setInteracting(false);
    if (!wasSingle || !allowTap) return;
    const down = downRef.current;
    downRef.current = null;
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10 || Date.now() - down.t > 400) { lastTapRef.current = null; return; }
    const now = Date.now(), lt = lastTapRef.current;
    if (lt && now - lt.t < 350 && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 48) {
      lastTapRef.current = null;
      zoomAt(e.clientX, e.clientY, viewRef.current.scale > 1.05 ? 1 : 2.5); // double-tap toggles the zoom
      return;
    }
    lastTapRef.current = { t: now, x: e.clientX, y: e.clientY };
    if (!down.onImage && viewRef.current.scale <= 1.05) closeViewer(); // tap outside the picture closes it
  };

  useEffect(() => { if (scratch.revealed) setGone(true); }, [scratch.revealed]);

  const reveal = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    setFading(true);
    window.setTimeout(() => setGone(true), 480);
    data.scratchCard(slot).then(() => onRevealed(), () => onRevealed());
  };

  // Paint (and repaint on resize while barely scratched) the foil.
  useEffect(() => {
    if (gone) return;
    const wrap = wrapRef.current, canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const paint = () => {
      const w = wrap.clientWidth, h = wrap.clientHeight;
      if (!w || !h) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintFoil(ctx, w, h, scratch.cardId);
    };
    paint();
    const ro = new ResizeObserver(() => { if (clearedRef.current < 0.05) paint(); });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [gone, scratch.cardId]);

  const posOf = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const scratchAt = (x: number, y: number) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineWidth = 46;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
    ctx.beginPath();
    if (lastPos.current) { ctx.moveTo(lastPos.current.x, lastPos.current.y); ctx.lineTo(x, y); }
    else { ctx.moveTo(x, y); ctx.lineTo(x + 0.01, y + 0.01); }
    ctx.stroke();
    lastPos.current = { x, y };
    sampleCleared();
  };
  const sampleCleared = () => {
    const now = Date.now();
    if (now - lastSample.current < 140) return;
    lastSample.current = now;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const w = canvas.width, h = canvas.height;
    const img = ctx.getImageData(0, 0, w, h).data;
    const step = Math.max(4, Math.round(w / 120));
    let clear = 0, total = 0;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        total++;
        if (img[(y * w + x) * 4 + 3] < 128) clear++;
      }
    }
    clearedRef.current = total ? clear / total : 0;
    if (clearedRef.current >= 0.45) reveal();
  };

  const revealedShown = gone || fading;
  // Attention pulses: vibrate while the foil is still unscratched, then (after the reveal)
  // keep vibrating until Display Products has been tapped once to show the items.
  usePulseVibration(!revealedShown);
  usePulseVibration(revealedShown && products.length > 0 && !productsOpenedOnce);
  const phoneLink = scratch.phone ? (
    <a href={`tel:${scratch.phone.replace(/[^+\d]/g, '')}`} className="inline-flex items-center gap-1.5 rounded-full border border-white/70 bg-white/60 py-1.5 pl-3 pr-3.5 font-mono text-[15px] font-semibold tabular-nums text-brand-700 shadow-[0_4px_14px_rgba(15,23,42,0.10)] backdrop-blur-xl transition-opacity duration-500 hover:bg-white/80" data-testid="scratch-phone">
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
      </svg>
      {scratch.phone}
    </a>
  ) : null;

  return (
    <section className={`glass overflow-hidden !rounded-2xl p-2.5 opacity-[0.85] sm:p-3${!revealedShown ? ' scratch-glow' : ''}`} data-testid="scratch-card" aria-label="Scratch card">
      <div className="relative h-40 w-full overflow-hidden rounded-[1.15rem] shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] sm:h-44" ref={wrapRef}
        style={{ background: 'linear-gradient(120deg, #ecfdf3 0%, #d1fadf 35%, #e0f2fe 70%, #ede9fe 100%)' }}>
        <div aria-hidden={!revealedShown} className="absolute inset-0">
          {scratch.imageUrl ? (
            <img src={scratch.imageUrl} alt={scratch.display || 'Scratch prize'} data-testid="scratch-image" className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <div className="flex h-full items-center justify-center px-6 text-center">
              <p className="break-words text-xl font-bold leading-snug text-slate-900 sm:text-2xl" data-testid="scratch-display">{scratch.display}</p>
            </div>
          )}
        </div>
        {!gone && (
          <canvas ref={canvasRef} data-testid="scratch-canvas" role="img"
            aria-label="Scratch card. Scratch with your finger, mouse or stylus to reveal your message."
            className={`absolute inset-0 h-full w-full cursor-crosshair touch-none transition-opacity duration-500 ${fading ? 'pointer-events-none opacity-0' : ''}`}
            onPointerDown={(e) => { if (doneRef.current) return; e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; lastPos.current = null; const p = posOf(e); scratchAt(p.x, p.y); }}
            onPointerMove={(e) => { if (drawing.current && !doneRef.current) { const p = posOf(e); scratchAt(p.x, p.y); } }}
            onPointerUp={() => { drawing.current = false; lastPos.current = null; sampleCleared(); }}
            onPointerCancel={() => { drawing.current = false; lastPos.current = null; }}
          />
        )}
        {!gone && (
          <>
            {/* attention: a light band sweeps the foil + sparkles twinkle (never intercepts touch) */}
            <span aria-hidden className="scratch-shimmer-band pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/40 to-transparent" />
            <span aria-hidden className="scratch-sparkle pointer-events-none absolute left-[10%] top-[16%] text-xl text-white drop-shadow-[0_0_6px_rgba(255,255,255,0.9)]">✦</span>
            <span aria-hidden className="scratch-sparkle pointer-events-none absolute right-[14%] top-[30%] text-base text-white drop-shadow-[0_0_6px_rgba(255,255,255,0.9)]" style={{ animationDelay: '0.6s' }}>✦</span>
            <span aria-hidden className="scratch-sparkle pointer-events-none absolute bottom-[18%] left-[38%] text-sm text-white drop-shadow-[0_0_6px_rgba(255,255,255,0.9)]" style={{ animationDelay: '1.2s' }}>✦</span>
          </>
        )}
        {/* liquid-glass light over the media area (above the foil, never intercepts touch) */}
        <span aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/25 via-transparent to-black/[0.08]" />
        <span aria-hidden className="pointer-events-none absolute inset-0" style={{ background: 'linear-gradient(115deg, transparent 32%, rgba(255,255,255,0.16) 48%, transparent 62%)' }} />
      </div>
      {revealedShown && products.length > 0 && (
        <div className="flex justify-center pt-2.5">
          <button type="button" data-testid="scratch-display-products" aria-expanded={showProducts} aria-controls={productsId}
            onClick={() => { setShowProducts((v) => !v); setProductsOpenedOnce(true); }}
            className={`inline-flex h-11 items-center gap-2 rounded-full border border-white/60 bg-transparent px-5 text-sm font-semibold text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.65),inset_0_-1px_0_rgba(15,23,42,0.05)] backdrop-blur-xl backdrop-saturate-150 transition-colors [text-shadow:0_1px_0_rgba(255,255,255,0.55)] hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600${!productsOpenedOnce ? ' scratch-btn-pulse' : ''}`}>
            Display Products
            <svg viewBox="0 0 24 24" aria-hidden className={`h-4 w-4 transition-transform duration-300 ${showProducts ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </div>
      )}
      {revealedShown && showProducts && products.length > 0 && (
        <>
        <div id={productsId} data-testid="scratch-products" className={`grid gap-2.5 pt-2.5 sm:gap-3 ${products.length === 1 ? 'grid-cols-1' : products.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
          {products.map((src, i) => (
            <div key={src} className={`min-w-0 ${products.length === 1 ? 'mx-auto w-full max-w-44' : ''}`}>
              <button ref={(el) => { thumbRefs.current[i] = el; }} type="button" data-testid="scratch-product-open"
                aria-label={`View product ${i + 1} full screen`} onClick={() => openViewer(i)}
                className="group relative block aspect-[4/3] w-full cursor-zoom-in overflow-hidden rounded-2xl border border-white/60 bg-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_6px_16px_-10px_rgba(15,23,42,0.35)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600">
                <img src={src} alt={`Product ${i + 1}`} data-testid="scratch-product-image" loading="lazy" draggable={false} className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03] motion-reduce:transform-none" />
                <span aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/20 via-transparent to-black/[0.06]" />
                <span aria-hidden className="absolute bottom-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-full bg-slate-900/35 text-white backdrop-blur-sm">
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" /></svg>
                </span>
              </button>
              <div className="mt-2">{orderButton(i)}</div>
            </div>
          ))}
        </div>
        {orderError && <p role="alert" data-testid="scratch-order-error" className="pt-2 text-center text-xs font-medium text-red-600">{orderError}</p>}
        </>
      )}
      <div className="flex h-11 items-center justify-center px-2 pt-2.5">
        {revealedShown ? phoneLink : (
          <span className="scratch-hint-bob pointer-events-none inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3.5 py-1.5 text-xs font-bold tracking-wide text-white shadow-lg" data-testid="scratch-hint">👆 Scratch here to reveal</span>
        )}
      </div>

      {viewer !== null && products[viewer] && createPortal(
        <div data-testid="product-viewer" role="dialog" aria-modal="true" aria-label={`Product ${viewer + 1} of ${products.length}`}
          className="fixed inset-0 z-50"
          style={{ background: 'rgba(2,6,23,0.85)', backdropFilter: 'blur(10px) saturate(1.4)', WebkitBackdropFilter: 'blur(10px) saturate(1.4)', opacity: closing ? 0 : 1, transition: 'opacity 220ms ease' }}>
          <span className="pill absolute left-4 z-10 border border-white/40 bg-slate-950/45 tabular-nums text-white backdrop-blur-xl" data-testid="product-viewer-counter"
            style={{ top: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}>{viewer + 1} / {products.length}</span>
          <button ref={closeBtnRef} type="button" data-testid="product-viewer-close" aria-label="Close product view" onClick={closeViewer}
            className="absolute right-4 z-10 grid h-11 w-11 place-items-center rounded-full border border-white/50 bg-slate-950/45 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_8px_20px_-8px_rgba(0,0,0,0.6)] backdrop-blur-xl backdrop-saturate-150 transition hover:bg-slate-950/65 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            style={{ top: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
          <div ref={stageRef} data-testid="product-viewer-stage" className="absolute inset-0 flex items-center justify-center overflow-hidden"
            style={{ touchAction: 'none', cursor: view.scale > 1 ? (interacting ? 'grabbing' : 'grab') : 'zoom-in' }}
            onPointerDown={onViewerPointerDown} onPointerMove={onViewerPointerMove}
            onPointerUp={(e) => onViewerPointerEnd(e)} onPointerCancel={(e) => onViewerPointerEnd(e, false)}>
            <img ref={viewerImgRef} src={products[viewer]} alt={`Product ${viewer + 1}`} data-testid="product-viewer-image" draggable={false}
              className="max-h-full max-w-full select-none object-contain"
              style={{
                transform: `translate(${view.x}px, ${view.y}px) scale(${closing ? view.scale * 0.85 : entered ? view.scale : view.scale * 0.92})`,
                opacity: entered && !closing ? 1 : 0,
                transition: interacting ? 'none' : 'transform 220ms ease, opacity 220ms ease',
              }} />
          </div>
          <div className="absolute inset-x-0 z-10 flex flex-col items-center gap-2 px-4" style={{ bottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))' }}>
            {orderButton(viewer, true)}
            {orderError && <p role="alert" data-testid="product-viewer-order-error" className="pill border border-red-300/40 bg-red-950/60 text-red-100 backdrop-blur-xl">{orderError}</p>}
            {view.scale <= 1.05 && (
              <p data-testid="product-viewer-hint" className="pill max-w-[92vw] whitespace-normal border border-white/40 bg-slate-950/45 text-center text-white backdrop-blur-xl">Pinch or double-tap to zoom · drag to look around · tap outside to close</p>
            )}
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}
