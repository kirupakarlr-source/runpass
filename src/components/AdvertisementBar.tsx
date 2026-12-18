import { useCallback, useEffect, useRef, useState } from 'react';
import { data } from '../data/index.ts';
import type { Advertisement } from '../../shared/types.ts';

/** The single advertisement banner, pasted in flow inside the registration form
    (below Gender, above Emergency contact) as a liquid-glass rounded rectangle:
    frosted translucent rim (backdrop blur), specular light and refraction edges —
    borderless. Auto-rotates ads by their set duration with a covered crossfade (the outgoing poster
    stays underneath while the next fades in, so there is never a blank/white flash);
    tap an ad to open its link. */
export function AdvertisementBar() {
  const [ads, setAds] = useState<Advertisement[]>([]);
  const [index, setIndex] = useState(0);
  const [err, setErr] = useState('');
  const timer = useRef<number | null>(null);
  const current = ads[index] ?? null;
  // The outgoing poster, kept underneath while the incoming one crossfades in over it.
  const [prev, setPrev] = useState<Advertisement | null>(null);
  const [seenId, setSeenId] = useState<string | null>(null);
  // Set the outgoing poster during render (not in an effect) so it is in the SAME commit as the
  // incoming one — an effect would paint one blank frame first (the white flash).
  if (current && current.id !== seenId) {
    if (seenId) { const old = ads.find((a) => a.id === seenId); if (old && old.id !== current.id) setPrev(old); }
    setSeenId(current.id);
  }

  const load = useCallback(() => {
    // /api/ads already returns active ads only
    data.getPublicAds().then((a) => { setAds(a); setErr(''); }, (e) => setErr(e.message));
  }, []);

  useEffect(() => {
    load();
    // Live: ads added/edited/removed in Admin appear here without a refresh.
    return data.subscribePublicChanges(load);
  }, [load]);

  // Preload every poster, so a rotation never paints a not-yet-loaded (blank) image.
  useEffect(() => {
    for (const ad of ads) { const img = new Image(); img.src = ad.imageUrl; }
  }, [ads]);

  // Auto-rotate: each ad shows for its own duration (seconds)
  useEffect(() => {
    if (ads.length && index >= ads.length) setIndex(0);
  }, [ads.length, index]);

  useEffect(() => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
    if (!current || ads.length <= 1) return;
    const ms = Math.max(1, current.duration) * 1000;
    timer.current = window.setInterval(() => setIndex((i) => (i + 1) % ads.length), ms);
    return () => { if (timer.current !== null) window.clearInterval(timer.current); timer.current = null; };
  }, [current, ads.length]);

  useEffect(() => {
    if (!prev) return;
    const t = window.setTimeout(() => setPrev((p) => (p?.id === prev.id ? null : p)), 620);
    return () => window.clearTimeout(t);
  }, [prev?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!current || ads.length === 0) return null;

  return (
    <section className="relative mx-auto w-full overflow-hidden rounded-[1.75rem] p-1.5 opacity-[0.85]" data-testid="ad-bar" role="region" aria-label="Advertisement"
      style={{
        background: 'linear-gradient(135deg, rgba(255,255,255,0.22) 0%, rgba(255,255,255,0.06) 42%, rgba(255,255,255,0.14) 100%)',
        backdropFilter: 'blur(14px) saturate(1.6)',
        WebkitBackdropFilter: 'blur(14px) saturate(1.6)',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.5), inset 0 -1px 0 rgba(15,23,42,0.04), 0 10px 28px -14px rgba(15,23,42,0.22), 0 4px 14px -6px rgba(3,152,85,0.15)',
      }}>
      <a href={current.linkUrl.startsWith('http') ? current.linkUrl : `https://${current.linkUrl}`} target="_blank" rel="noopener noreferrer" className="relative block h-[324px] w-full overflow-hidden rounded-[1.35rem] sm:h-[356px]" data-testid="ad-link">
        {prev && prev.id !== current.id && <img src={prev.imageUrl} alt="" aria-hidden draggable={false} className="ad-exit absolute inset-0 h-full w-full object-cover will-change-transform [backface-visibility:hidden]" data-testid="ad-prev-img" />}
        <img key={current.id} src={current.imageUrl} alt="Advertisement" draggable={false} decoding="async" className={`${prev && prev.id !== current.id ? 'ad-enter ' : ''}absolute inset-0 h-full w-full object-cover will-change-transform [backface-visibility:hidden]`} data-testid="ad-current-img" />
        {/* liquid-glass light (no border): specular top, diagonal sheen, soft refraction edge-light */}
        <span aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/15 via-transparent to-black/[0.06]" />
        <span aria-hidden className="pointer-events-none absolute inset-0" style={{ background: 'linear-gradient(115deg, transparent 32%, rgba(255,255,255,0.08) 48%, transparent 62%)' }} />
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[1.35rem] shadow-[inset_0_1px_0_rgba(255,255,255,0.35),inset_0_-1px_0_rgba(15,23,42,0.05),inset_0_0_16px_rgba(255,255,255,0.08)]" />
      </a>
      {/* glass light over the whole pill: faint radial glow top-left + soft diagonal sheen */}
      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[1.75rem]" style={{ background: 'radial-gradient(120% 180% at 15% 0%, rgba(255,255,255,0.18), transparent 55%), linear-gradient(115deg, transparent 35%, rgba(255,255,255,0.06) 50%, transparent 65%)' }} />
      {err && <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-xs text-red-600">{err}</div>}
    </section>
  );
}
