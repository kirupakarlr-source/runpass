import { useEffect, type ReactNode } from 'react';

/** The app simply follows the phone's own Light/Dark setting (system preference) – there is no in-app theme option.
    <html data-theme> holds the resolved palette; a route may pin it temporarily (the print poster is always light). */
export type ResolvedTheme = 'light' | 'dark';

const systemResolved = (): ResolvedTheme =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

/** Point <html data-theme> (and the browser chrome theme-color) at the resolved palette. */
export function applyResolved(resolved: ResolvedTheme) {
  document.documentElement.dataset.theme = resolved;
  document.getElementById('theme-color')?.setAttribute('content', resolved === 'dark' ? '#171e5c' : '#222f8a');
}

/** A route can pin the palette (the print poster is always light); releasing it returns to the phone setting. */
let forcedTheme: ResolvedTheme | null = null;
export function setForcedTheme(t: ResolvedTheme | null) {
  forcedTheme = t;
  applyResolved(t ?? systemResolved());
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    applyResolved(forcedTheme ?? systemResolved());
    try { localStorage.removeItem('runpass-theme'); } catch { /* older saved preference: superseded by the phone setting */ }
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    const onSystem = () => { if (!forcedTheme) applyResolved(systemResolved()); };
    mq?.addEventListener('change', onSystem);
    return () => { mq?.removeEventListener('change', onSystem); };
  }, []);
  return <>{children}</>;
}
