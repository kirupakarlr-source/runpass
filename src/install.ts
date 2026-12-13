import { useEffect, useState } from 'react';

// Chrome on Android offers "Install app" through this event; we keep it so a button can open the install prompt.
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let pending: InstallEvent | null = null;
const subs = new Set<() => void>();
const changed = () => subs.forEach((f) => f());

export function listenForInstall() {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pending = e as InstallEvent; changed(); });
  window.addEventListener('appinstalled', () => { pending = null; changed(); });
}

/** null when the phone can't install right now (already installed, not supported, or not offered yet). */
export function useInstall(): (() => Promise<void>) | null {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  if (!pending) return null;
  return async () => {
    const e = pending!;
    await e.prompt();
    await e.userChoice.catch(() => null);
    pending = null;
    changed();
  };
}
