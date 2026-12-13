import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { data } from '../data/index.ts';
import { Logo } from './ui.tsx';
import { LanguageButton } from '../i18n.tsx';

/** The event's name (Admin → Reg form), for the runner pages. */
export function useEventName() {
  const [name, setName] = useState('');
  useEffect(() => { data.getEvent().then((e) => setName(e.eventName), () => {}); }, []);
  return name;
}

/** Runner pages install as their own app ("Add to Home Screen" opens My page – needed for notifications on iPhone). */
export function useRunnerManifest() {
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) return;
    const before = link.href;
    link.href = '/runner.webmanifest';
    return () => { link.href = before; };
  }, []);
}

/** Copies text – also on plain http (phones on the Wi-Fi link), where the clipboard API is missing. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

function CopyButton({ text, label, testid, big }: { text: string; label: string; testid: string; big?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" data-testid={testid} aria-label={label}
      onClick={async () => { if (await copyText(text)) { setDone(true); setTimeout(() => setDone(false), 1800); } }}
      className={`liquid ${done ? 'liquid-done' : 'liquid-brand'} ${big ? '!h-12 w-full justify-center !rounded-[var(--radius-control)] !text-[15px]' : '!h-10 !px-4 !text-sm'}`}>
      {done ? '✓ Copied' : big ? label : 'Copy'}
    </button>
  );
}

/** Username + password, each with Copy, and Copy both (to paste into notes). */
export function Credentials({ username, password }: { username: string; password: string }) {
  return (
    <div className="space-y-2.5" data-testid="credentials">
      {([['Username', username, 'username'], ['Password', password, 'password']] as const).map(([label, value, id]) => (
        <div key={id}>
          <span className="field-label">{label}</span>
          <div className="cred">
            <span className="min-w-0 flex-1 select-all truncate font-mono text-[19px] font-semibold tracking-wide text-slate-900" data-testid={`cred-${id}`}>{value}</span>
            <CopyButton text={value} label={`Copy ${label.toLowerCase()}`} testid={`copy-${id}`} />
          </div>
        </div>
      ))}
      <CopyButton big text={`RunPass login\nUsername: ${username}\nPassword: ${password}`} label="Copy both" testid="copy-both" />
    </div>
  );
}

/** Page frame for the runner pages: logo, event name, glass card. */
export function RunnerShell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <main id="main-content" tabIndex={-1} className="flex min-h-dvh flex-col items-center px-4 focus:outline-none" style={{ paddingTop: 'calc(1.25rem + env(safe-area-inset-top, 0px))', paddingBottom: 'calc(2rem + env(safe-area-inset-bottom, 0px))', paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))', paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))' }}>
      <div className={`relative w-full ${wide ? 'max-w-[560px]' : 'max-w-[440px]'}`}>
        <div className="mb-6 flex items-center gap-3">
          <Link to="/register" aria-label="RunPass" className="min-w-0 shrink"><Logo /></Link>
          <span className="ml-auto" />
          <LanguageButton />
        </div>
        {children}
      </div>
    </main>
  );
}

/** Round icon badge at the top of a card. */
export const Badge = ({ tone = 'brand', children }: { tone?: 'brand' | 'amber'; children: ReactNode }) => (
  <div className={`mb-4 grid h-12 w-12 place-items-center rounded-2xl text-2xl ${tone === 'brand' ? 'bg-brand-100 text-brand-700' : 'bg-amber-100 text-amber-700'}`}>{children}</div>
);
