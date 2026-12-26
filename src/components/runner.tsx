import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { data } from '../data/index.ts';
import type { EventInfo } from '../data/DataService.ts';
import { languageOf } from '../i18nRuntime.ts';
import { LanguageButton, useLanguage } from '../i18n.tsx';
import { TextSizeButton } from '../textSize.tsx';
import { Icon } from './icons.tsx';
import { qrPng } from './QrCode.tsx';
import { Logo } from './ui.tsx';
import { nameOfRun } from '../../shared/runTime.ts';

/** What the organiser set up about the run (Admin → Registration form); follows changes while the page is open. */
let known: EventInfo | null = null;
export function useEvent(): EventInfo | null {
  const [event, setEvent] = useState<EventInfo | null>(known);
  useEffect(() => {
    const load = () => { data.getEvent().then((e) => { known = e; setEvent(e); }, () => {}); };
    load();
    return data.subscribeEventConfig(load);
  }, []);
  return event;
}
export const useEventName = () => useEvent()?.eventName ?? '';
export const runName = (event: EventInfo | null) => nameOfRun(event?.heading);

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
      className={big ? `btn btn-block ${done ? 'btn-soft' : 'btn-outline'}` : `chip !min-h-11 !px-4 !text-base ${done ? 'chip-done' : ''}`}>
      {done ? '✓ Copied' : big ? label : 'Copy'}
    </button>
  );
}

/** Username + password, each with Copy, and Copy both (to paste into notes). */
export function Credentials({ username, password }: { username: string; password: string }) {
  return (
    <div className="space-y-3" data-testid="credentials">
      {([['Username', username, 'username'], ['Password', password, 'password']] as const).map(([label, value, id]) => (
        <div key={id}>
          <span className="field-label !mb-1">{label}</span>
          <div className="cred">
            <span translate="no" className="min-w-0 flex-1 select-all break-all text-xl font-bold tracking-wide text-ink" data-testid={`cred-${id}`}>{value}</span>
            <CopyButton text={value} label={`Copy ${label.toLowerCase()}`} testid={`copy-${id}`} />
          </div>
        </div>
      ))}
      <CopyButton big text={`RunPass login\nUsername: ${username}\nPassword: ${password}`} label="Copy both" testid="copy-both" />
    </div>
  );
}

/** Logo, text size and language – the same place on every page. */
export function TopBar({ home = '/', children }: { home?: string; children?: ReactNode }) {
  return (
    <header className="top-bar flex items-center gap-2">
      <Link to={home} aria-label="RunPass home" className="mr-auto rounded-lg text-on-cloth no-underline"><Logo /></Link>
      {children}
      <TextSizeButton />
      <LanguageButton />
    </header>
  );
}

const FRAME = 'mx-auto w-full max-w-[31rem]';
const SIDES = { paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))', paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))' };

/** Page frame for the public pages: indigo cloth with the title, the card lying over its edge, staff doors at the foot. */
export function RunnerShell({ hero, children, staff = true }: { hero?: ReactNode; children: ReactNode; staff?: boolean }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="cloth pb-[4.5rem]" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}>
        <div className={FRAME} style={SIDES}>
          <TopBar />
          {hero && <div className="pt-6">{hero}</div>}
        </div>
      </div>
      <main id="main-content" tabIndex={-1} className={`${FRAME} relative -mt-12 flex-1 pb-10 focus:outline-none`} style={SIDES}>{children}</main>
      {staff && <StaffDoors />}
    </div>
  );
}

/** For the people who work at the run. Small and last: runners never need it. */
export const StaffDoors = () => (
  <footer className="px-4 text-center text-sm text-ink-2" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom, 0px))' }}>
    <p>Working at the run?</p>
    <nav aria-label="Staff sign in" className="mt-1 flex flex-wrap justify-center gap-x-1">
      {([['/volunteer/login', 'Volunteer', 'staff-volunteer'], ['/vendor/login', 'Vendor', 'staff-vendor'], ['/admin', 'Organiser', 'staff-admin']] as const).map(([to, label, id]) => (
        <Link key={to} to={to} data-testid={id} className="inline-flex min-h-11 items-center px-3 font-semibold text-brand underline underline-offset-4">{label}</Link>
      ))}
    </nav>
  </footer>
);

const dayMs = 86_400_000;
/** Whole days from today to a YYYY-MM-DD date (0 = today, negative = over). */
export const daysUntil = (date: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${new Date().toLocaleDateString('en-CA')}T00:00:00Z`)) / dayMs);

/** When and where the run is, as far as the organiser filled it in. Nothing at all until then. */
export function WhenWhere({ event, className = '' }: { event: Pick<EventInfo, 'eventDate' | 'eventTime' | 'venue' | 'mapUrl'> | null; className?: string }) {
  const { lang } = useLanguage();
  if (!event || !(event.eventDate || event.eventTime || event.venue)) return null;
  const locale = languageOf(lang).locale;
  const date = event.eventDate ? new Date(`${event.eventDate}T00:00:00`).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const time = event.eventTime ? new Date(`2024-01-01T${event.eventTime}:00`).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }) : '';
  const left = event.eventDate ? daysUntil(event.eventDate) : -1;
  return (
    <dl className={`space-y-3 ${className}`} data-testid="when-where">
      {(date || time) && (
        <div className="flex gap-3">
          <dt className="mt-0.5"><Icon name="calendar" className="h-6 w-6 text-brand" /><span className="sr-only">When</span></dt>
          <dd className="min-w-0">
            <span translate="no" className="block text-lg font-semibold leading-snug">{[date, time].filter(Boolean).join(', ')}</span>
            {left >= 0 && <span className="block text-base text-ink-2">{left === 0 ? 'Today' : left === 1 ? 'Tomorrow' : `${left} days to go`}</span>}
          </dd>
        </div>
      )}
      {event.venue && (
        <div className="flex gap-3">
          <dt className="mt-0.5"><Icon name="pin" className="h-6 w-6 text-brand" /><span className="sr-only">Where</span></dt>
          <dd className="min-w-0">
            <span translate="no" className="block text-lg font-semibold leading-snug">{event.venue}</span>
            {event.mapUrl && <a href={event.mapUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center font-semibold text-brand underline underline-offset-4">Open the map</a>}
          </dd>
        </div>
      )}
    </dl>
  );
}

/**
 * Shares the pass: as a picture through the phone's own share sheet where that works (WhatsApp, Photos …),
 * otherwise as a WhatsApp message with the pass link. Handy when someone registers a parent or a child.
 */
export function SharePass({ barcode, name, eventName, className = 'btn btn-outline' }: { barcode: string; name: string; eventName: string; className?: string }) {
  const link = `${location.origin}/pass/${barcode}`;
  const text = `${name} – ${eventName || 'RunPass'}: ${link}`;
  const wa = `https://wa.me/?text=${encodeURIComponent(text)}`;
  return (
    <a className={className} href={wa} target="_blank" rel="noreferrer" data-testid="share-pass"
      onClick={async (e) => {
        if (!navigator.canShare) return; // the plain WhatsApp link
        e.preventDefault();
        try {
          const file = new File([await qrPng(barcode, name)], `${barcode}.png`, { type: 'image/png' });
          await navigator.share(navigator.canShare({ files: [file] }) ? { files: [file], text } : { text });
        } catch (err) {
          if ((err as Error).name !== 'AbortError') window.open(wa, '_blank', 'noreferrer'); // closed the sheet = done; anything else → WhatsApp
        }
      }}>
      <Icon name="share" />Share
    </a>
  );
}
