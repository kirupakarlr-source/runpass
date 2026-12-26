import { useCallback, useEffect, useState } from 'react';
import { data } from '../data/index.ts';
import type { Advertisement } from '../../shared/types.ts';

/**
 * The sponsors' poster: one at a time, each for its own number of seconds, the next fading in over the last. A poster is
 * always shown whole (never cropped), at the full width of the page. The space takes the shape of the tallest poster,
 * so the page below never jumps when they change. Resting a finger or the mouse on it keeps it still.
 */
export function AdvertisementBar() {
  const [ads, setAds] = useState<Advertisement[]>([]);
  const [index, setIndex] = useState(0);
  const [held, setHeld] = useState(false);
  const [shapes, setShapes] = useState<Record<string, number>>({}); // width ÷ height of each poster, once loaded
  const current = ads.length ? ads[index % ads.length] : null;
  const [prev, setPrev] = useState<Advertisement | null>(null);
  const [seen, setSeen] = useState<Advertisement | null>(null);
  if (current && current.id !== seen?.id) { setPrev(seen); setSeen(current); } // during render: the last poster stays underneath from the first frame

  const load = useCallback(() => { data.getPublicAds().then(setAds, () => {}); }, []); // no connection: the page simply has no poster
  useEffect(() => { load(); return data.subscribePublicChanges(load); }, [load]);

  useEffect(() => {
    for (const ad of ads) {
      const img = new Image();
      img.onload = () => setShapes((s) => (s[ad.id] ? s : { ...s, [ad.id]: (img.naturalWidth || 4) / (img.naturalHeight || 3) }));
      img.src = ad.imageUrl;
    }
  }, [ads]);
  useEffect(() => {
    if (!current || ads.length < 2 || held) return;
    const t = window.setTimeout(() => setIndex((i) => (i + 1) % ads.length), Math.max(1, current.duration) * 1000);
    return () => window.clearTimeout(t);
  }, [current, ads.length, held]);

  if (!current) return null;
  const known = ads.map((a) => shapes[a.id]).filter(Boolean);
  const shape = known.length ? Math.min(3, Math.max(0.8, Math.min(...known))) : 4 / 3;
  return (
    <section data-testid="ad-bar" role="region" aria-label="Advertisement" className="w-full"
      onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <p className="mb-1.5 text-sm text-ink-2">Advertisement</p>
      <a href={/^https?:\/\//i.test(current.linkUrl) ? current.linkUrl : `https://${current.linkUrl}`} target="_blank" rel="noopener noreferrer sponsored" data-testid="ad-link"
        className="relative block w-full overflow-hidden rounded-[var(--radius-panel)] border border-line bg-paper" style={{ aspectRatio: shape }}>
        {prev && prev.id !== current.id && ads.some((a) => a.id === prev.id) && <img src={prev.imageUrl} alt="" aria-hidden draggable={false} className="absolute inset-0 h-full w-full object-contain" data-testid="ad-prev-img" />}
        <img key={current.id} src={current.imageUrl} alt="Advertisement" draggable={false} decoding="async" className={`absolute inset-0 h-full w-full bg-paper object-contain ${prev && prev.id !== current.id ? 'ad-enter' : ''}`} data-testid="ad-current-img" />
      </a>
    </section>
  );
}
