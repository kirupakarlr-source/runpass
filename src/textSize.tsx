import { useEffect, useState } from 'react';

/** The "A+" button: normal → large → largest → normal. Kept on this phone, applied before first paint (index.html). */
const KEY = 'runpass-text';
const SIZES = ['normal', 'large', 'largest'] as const;
type TextSize = (typeof SIZES)[number];
const LABEL: Record<TextSize, string> = { normal: 'Text size: normal. Tap for larger text', large: 'Text size: large. Tap for the largest text', largest: 'Text size: largest. Tap for normal text' };

const current = (): TextSize => {
  const v = document.documentElement.dataset.text;
  return v === 'large' || v === 'largest' ? v : 'normal';
};
const listeners = new Set<(s: TextSize) => void>();
function apply(size: TextSize) {
  if (size === 'normal') delete document.documentElement.dataset.text;
  else document.documentElement.dataset.text = size;
  try { if (size === 'normal') localStorage.removeItem(KEY); else localStorage.setItem(KEY, size); } catch { /* private mode: until the page is closed */ }
  listeners.forEach((f) => f(size));
}

export function TextSizeButton({ className = 'chip chip-cloth' }: { className?: string }) {
  const [size, setSize] = useState<TextSize>(current);
  useEffect(() => { listeners.add(setSize); return () => { listeners.delete(setSize); }; }, []);
  return (
    <button type="button" className={`${className} !gap-0.5 !px-3`} data-testid="text-size" data-size={size} aria-label={LABEL[size]} title={LABEL[size]}
      onClick={() => apply(SIZES[(SIZES.indexOf(size) + 1) % SIZES.length])}>
      <span aria-hidden translate="no" className="text-sm font-bold leading-none">A</span>
      <span aria-hidden translate="no" className="text-xl font-bold leading-none">A</span>
    </button>
  );
}
