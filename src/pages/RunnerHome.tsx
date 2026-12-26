import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { data } from '../data/index.ts';
import type { RunnerView } from '../../shared/types.ts';
import { QrCode } from '../components/QrCode.tsx';
import { Bib as BibPaper, FormattedText, MESSAGE_TEXT_SIZE_CLASS, Notice, Stitch, fmtDateTime } from '../components/ui.tsx';
import { Icon, type IconName } from '../components/icons.tsx';
import { ScratchCardView } from '../components/ScratchCardView.tsx';
import { AdvertisementBar } from '../components/AdvertisementBar.tsx';
import { RunnerShell, SharePass, WhenWhere, useRunnerManifest } from '../components/runner.tsx';
import { forgetPass, savePass } from '../offlinePass.ts';
import { useLanguage } from '../i18n.tsx';
import { translateText } from '../i18nRuntime.ts';

type Note = RunnerView['notifications'][number];

/**
 * The runner's own page. What they need next is always first: the QR code before check-in, the bib number (and the
 * QR code) during the run, the certificate after it. Everything else comes below. Updates by itself.
 */
export default function RunnerHome() {
  useRunnerManifest();
  const nav = useNavigate();
  const { lang } = useLanguage();
  const [me, setMe] = useState<RunnerView | null | undefined>(undefined);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState<Note | null>(null);
  const [showAllNotes, setShowAllNotes] = useState(false);
  const seen = useRef<Set<string> | null>(null);

  const leaving = useRef(false); // logging out: news arriving now must not put the pass back on this phone
  const load = useCallback(() => {
    data.runnerMe().then((m) => {
      if (leaving.current) return;
      setErr('');
      if (!m) { void forgetPass(); nav('/login', { replace: true }); return; }
      // a notification that arrived while the page is open → shown at the top
      if (seen.current) {
        const fresh = m.notifications.find((n) => !seen.current!.has(n.id));
        if (fresh) setToast(fresh);
      }
      seen.current = new Set(m.notifications.map((n) => n.id));
      setMe(m);
      void savePass(m); // opens without internet too, on this phone
    }, (e) => setErr((e as Error).message));
  }, [nav]);
  useEffect(() => {
    load();
    return data.subscribeRunner(load);
  }, [load]);
  // backend-generated messages are rendered by the server in the chosen language: refetch on switch
  useEffect(() => {
    if (seen.current) { setToast(null); load(); }
  }, [lang, load]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 12_000);
    return () => clearTimeout(t);
  }, [toast]);

  if (!me) {
    return (
      <RunnerShell staff={false} hero={<h1 className="text-3xl font-extrabold">Race pass</h1>}>
        <section className="card p-6">
          {err ? <><Notice tone="error">{err}</Notice><button type="button" className="btn btn-brand btn-block mt-4" onClick={load}>Try again</button></> : <p className="text-lg" role="status">Loading…</p>}
        </section>
      </RunnerShell>
    );
  }
  /** Each milestone message is displayed only below its item: registration below the QR code,
      check-in below the bib number, check-out below the certificate (see MessagePanel placements below).
      The Messages list therefore only carries duplicate-entry messages. */
  const visibleNotes = me.notifications.filter((n) => n.kind === 'duplicate');
  const unread = visibleNotes.filter((n) => !n.read).length;
  const msgTextClass = MESSAGE_TEXT_SIZE_CLASS[me.messageTextSize ?? 'm'] ?? MESSAGE_TEXT_SIZE_CLASS.m;
  const note = (kind: Note['kind']) => me.notifications.find((n) => n.kind === kind);
  /** The bell jumps to the Messages section and marks everything seen. */
  async function openMessages() {
    const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    document.getElementById('messages')?.scrollIntoView({ behavior, block: 'start' });
    if (unread) { await data.markNotificationsRead().catch(() => {}); load(); }
  }
  async function logOut() {
    const ask = 'Log out on this phone? You need your phone number (or username) and password to open your pass again.';
    if (!confirm(translateText(ask) ?? ask)) return; // the phone's own window: not part of the page, so translated here
    leaving.current = true;
    await forgetPass();
    await data.runnerLogout().catch(() => {});
    nav('/login');
  }

  const name = me.name.trim().replace(/\s+/g, ' ');
  const next = me.checkedOutAt ? 'You finished. Congratulations!' : me.checkedInAt ? 'Next: run, then show your code at the finish.' : 'Next: show your code at the T-shirt desk.';
  const checkinNote = note('checkin') && <MessagePanel note={note('checkin')!} icon="shirt" testid="below-bib-message" className="mt-4" textClass={msgTextClass} />;
  const bib = me.checkedInAt && <div>{me.bibOn !== false && <Bib me={me} />}{checkinNote}</div>;
  const pass = (
    <div data-testid="my-barcode">
      <BibPaper band={me.eventName} className="px-5 pb-7 text-center">
        <p className="text-base font-semibold text-ink-2">Race pass</p>
        <div className="mt-1 flex justify-center [&_svg]:h-auto [&_svg]:max-w-full"><QrCode value={me.barcode} name={me.name} height={125} fontSize={18} /></div>
        <p className="mx-auto mt-3 max-w-[30ch] text-base text-ink-2">{me.checkedInAt ? 'Show this QR code again at the finish to get your certificate.' : 'Show this QR code at check-in to get your bib number.'}</p>
        {me.tshirtSize && <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-brand-tint px-4 py-1 text-base font-bold text-brand"><Icon name="shirt" /><span>{`T-shirt ${me.tshirtSize}`}</span></p>}
      </BibPaper>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <a className="btn btn-outline" href="/api/runner/qr.png?download=1" download data-testid="save-qr-picture"><Icon name="download" />Save picture</a>
        <SharePass barcode={me.barcode} name={me.name} eventName={me.eventName} />
      </div>
      {note('registered') && <MessagePanel note={note('registered')!} icon="check" testid="below-barcode-message" className="mt-4" textClass={msgTextClass} />}
    </div>
  );

  return (
    <RunnerShell staff={false} hero={(
      <>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="break-words text-3xl font-extrabold" data-testid="runner-greeting">{`Hi, ${name}`}</h1>
            <p className="mt-1.5 text-lg text-on-cloth-2" data-testid="next-step">{next}</p>
          </div>
          {visibleNotes.length > 0 && (
            <button type="button" onClick={openMessages} aria-label={`Messages${unread ? ` (${unread} new)` : ''}`} data-testid="bell" className="chip chip-cloth relative !px-3">
              <Icon name="bell" />
              {unread > 0 && <span className="absolute -right-1.5 -top-1.5 grid h-6 min-w-6 place-items-center rounded-full bg-mango px-1 text-sm font-bold text-on-mango" data-testid="unread">{unread}</span>}
            </button>
          )}
        </div>
        <Track me={me} />
      </>
    )}>
      <div className="space-y-6">
        {toast && (
          <div className="card flex items-start gap-3 !border-ok bg-ok-tint p-4" role="status" data-testid="toast" style={{ animation: 'slidein .25s ease-out' }}>
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-ok text-paper"><Icon name={NOTE_ICON[toast.kind]} /></span>
            <div className="min-w-0 flex-1"><p className="text-lg font-bold">{toast.title}</p><p className={`notranslate mt-0.5 whitespace-pre-wrap ${msgTextClass}`}><FormattedText text={toast.body} /></p></div>
            <button type="button" className="btn btn-ghost !min-h-11 !px-3" aria-label="Close" onClick={() => setToast(null)}><Icon name="x" /></button>
          </div>
        )}

        {me.checkedOutAt && (
          <div>
            <Certificate me={me} />
            {note('checkout') && <MessagePanel note={note('checkout')!} icon="medal" testid="below-certificate-message" className="mt-4" textClass={msgTextClass} />}
          </div>
        )}
        {me.scratchFinish && <ScratchCardView scratch={me.scratchFinish} slot="finish" onRevealed={load} />}
        {me.checkedOutAt ? (
          <details className="card" data-testid="earlier">
            <summary className="flex min-h-14 items-center gap-3 px-5 text-lg font-semibold"><Icon name="qr" className="h-6 w-6 text-brand" /><span className="flex-1">My bib number and race pass</span><Icon name="down" /></summary>
            <div className="space-y-6 rounded-b-[var(--radius-panel)] bg-ground p-4">{bib}{pass}</div>
          </details>
        ) : <>{bib}{pass}</>}
        {me.scratch && !me.scratchFinish && <ScratchCardView scratch={me.scratch} onRevealed={load} />}

        {visibleNotes.length > 0 && (
          <section id="messages" data-testid="messages" aria-label="Messages" className="card scroll-mt-4 p-5">
            <div className="mb-3 flex items-center gap-2">
              <h2 className="text-xl font-bold">Messages</h2>
              {unread > 0 && <span className="pill pill-on" data-testid="unread-count">{`${unread} new`}</span>}
            </div>
            <ul className="divide-y divide-line">
              {(showAllNotes ? visibleNotes : visibleNotes.slice(0, 3)).map((n) => (
                <li key={n.id} data-testid="notification" data-kind={n.kind} data-read={n.read ? 'true' : 'false'} className="py-3">
                  <p className="flex items-center gap-2 text-lg font-bold">{n.title}{!n.read && <span className="dot bg-mango" role="img" aria-label="Unread" />}</p>
                  <p className={`notranslate mt-0.5 whitespace-pre-wrap break-words ${msgTextClass}`}><FormattedText text={n.body} /></p>
                  <p className="mt-1 text-sm text-ink-2">{fmtDateTime(n.at)}</p>
                </li>
              ))}
            </ul>
            {visibleNotes.length > 3 && (
              <button type="button" data-testid="messages-toggle" aria-expanded={showAllNotes} onClick={() => setShowAllNotes((v) => !v)} className="btn btn-outline btn-block mt-3">
                {showAllNotes ? 'Show less' : `Show all ${visibleNotes.length} messages`}
              </button>
            )}
          </section>
        )}

        {(me.eventDate || me.eventTime || me.venue) && !me.checkedOutAt && <section className="card p-5"><WhenWhere event={me} /></section>}
        <AdvertisementBar />
        {!me.checkedOutAt && <PushCard me={me} onDone={load} />}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <p className="text-base text-ink-2">Username: <b translate="no" className="font-semibold text-ink">{me.username}</b></p>
          <button type="button" className="btn btn-ghost" onClick={logOut}><Icon name="logout" />Log out</button>
        </div>
      </div>
    </RunnerShell>
  );
}

/** Registered → check-in → certificate, along the running stitch. */
function Track({ me }: { me: RunnerView }) {
  const stops: { icon: IconName; label: string; done: boolean }[] = [
    { icon: 'form', label: 'Registered', done: true },
    { icon: 'shirt', label: me.bib ? `Bib ${me.bib}` : 'Check-in', done: !!me.checkedInAt },
    { icon: 'medal', label: 'Certificate', done: !!me.checkedOutAt },
  ];
  return (
    <div className="relative mt-6">
      <Stitch done={me.checkedOutAt ? 2 : me.checkedInAt ? 1 : 0} of={2} className="absolute inset-x-[16.6%] top-[1.2rem]" />
      <ol className="relative grid grid-cols-3" data-testid="steps">
        {stops.map((s) => (
          <li key={s.icon} data-done={s.done} className="flex flex-col items-center gap-1.5 text-center">
            <span className={`grid h-11 w-11 place-items-center rounded-full border-[3px] border-cloth ${s.done ? 'bg-mango text-on-mango' : 'bg-[color-mix(in_srgb,#fff_22%,var(--cloth))] text-on-cloth'}`}><Icon name={s.done ? 'check' : s.icon} /></span>
            <span className={`text-base font-semibold leading-tight ${s.done ? '' : 'text-on-cloth-2'}`}>{s.label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Bib({ me }: { me: RunnerView }) {
  return (
    <div data-testid="bib-card">
      <BibPaper band="Your bib number" animate className="px-6 pb-7 text-center">
        <p translate="no" className="race-number text-[7.5rem]" data-testid="bib-number">{me.bib ?? '—'}</p>
        <p translate="no" className="mt-3 break-words text-2xl font-bold">{me.name}</p>
        <p className="mt-1 text-base text-ink-2">Kindly collect your bib at the bib counter.</p>
        <p className="mt-2 text-sm text-ink-2">{`Checked in ${fmtDateTime(me.checkedInAt)}`}</p>
        {me.bib && (
          <details className="mt-3 text-left">
            <summary className="mx-auto flex min-h-11 w-fit items-center font-semibold text-brand underline underline-offset-4">Show the bib picture</summary>
            <img src={`/api/runner/bib.png?n=${me.bib}`} alt={`Bib number ${me.bib}`} loading="lazy" decoding="async" data-testid="bib-image" className="mx-auto mt-2 block w-full max-w-[20rem] rounded-xl border border-line" />
          </details>
        )}
      </BibPaper>
    </div>
  );
}

function Certificate({ me }: { me: RunnerView }) {
  const v = encodeURIComponent(me.checkedOutAt ?? '');
  return (
    <section className="card overflow-hidden" data-testid="certificate-card">
      <div className="px-5 pt-5">
        <h2 className="text-2xl font-extrabold">Your certificate</h2>
        <p className="mt-0.5 text-base text-ink-2">Download it and keep it as a memento of your run.</p>
      </div>
      <a href={`/api/runner/certificate.png?v=${v}`} target="_blank" rel="noreferrer" className="mx-5 mt-4 block overflow-hidden rounded-xl border border-line">
        <CertificateView v={v} />
      </a>
      <div className="grid gap-3 p-5 min-[26rem]:grid-cols-2">
        <a className="btn btn-brand btn-lg" href="/api/runner/certificate.png?download=1" download data-testid="download-png"><Icon name="download" />Picture</a>
        <a className="btn btn-outline btn-lg" href="/api/runner/certificate.pdf?download=1" download data-testid="download-pdf"><Icon name="download" />PDF to print</a>
      </div>
    </section>
  );
}

type CertView =
  | { layered: true; width: number; height: number; box: { x: number; y: number; w: number; h: number }; background: string; top: string }
  | { layered: false; picture: string };
/**
 * The certificate on the page, as two stacked pictures: the design (the same for every runner, so the server draws it
 * once and the phone keeps it) and this runner's own strip (name …) placed exactly where it is printed.
 * Much quicker for the server when thousands finish at the same time. Falls back to one picture.
 */
function CertificateView({ v }: { v: string }) {
  const [view, setView] = useState<CertView | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`/api/runner/certificate-view.json?v=${v}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: CertView) => { if (live) setView(j); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [v]);
  if (failed || (view && !view.layered)) {
    const src = view && !view.layered ? view.picture : `/api/runner/certificate-view.jpg?v=${v}`;
    return <img src={src} alt="Your certificate" loading="lazy" decoding="async" data-testid="certificate-image" className="block w-full" />;
  }
  if (!view) return <div className="aspect-[1.414] w-full animate-pulse bg-well" data-testid="certificate-image" aria-label="Your certificate (loading)" />;
  const pc = (n: number, of: number) => `${(n / of) * 100}%`;
  return (
    <div role="img" aria-label="Your certificate" data-testid="certificate-image" className="relative block w-full" style={{ aspectRatio: `${view.width} / ${view.height}` }}>
      <img src={view.background} alt="" className="absolute inset-0 h-full w-full" data-testid="certificate-bg" />
      <img src={view.top} alt="" className="absolute" data-testid="certificate-top"
        style={{ left: pc(view.box.x, view.width), top: pc(view.box.y, view.height), width: pc(view.box.w, view.width), height: pc(view.box.h, view.height) }} />
    </div>
  );
}

/** A milestone message, shown below the thing it is about (QR code / bib number / certificate). */
function MessagePanel({ note, icon, testid, className = '', textClass }: { note: Note; icon: IconName; testid: string; className?: string; textClass: string }) {
  return (
    <div className={`flex items-start gap-3 rounded-[var(--radius-control)] bg-ok-tint p-4 text-left ${className}`} data-testid={testid}>
      <Icon name={icon} className="mt-0.5 h-6 w-6 text-ok" />
      <p className={`notranslate min-w-0 flex-1 whitespace-pre-wrap break-words ${textClass}`}><FormattedText text={note.body} /></p>
    </div>
  );
}

const NOTE_ICON: Record<Note['kind'], IconName> = { registered: 'check', checkin: 'shirt', checkout: 'medal', duplicate: 'user' };

const b64ToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
const installed = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** "Notify me on this phone": the browser's own notifications (also when the page is closed). */
function PushCard({ me, onDone }: { me: RunnerView; onDone: () => void }) {
  const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [state, setState] = useState<'idle' | 'busy' | 'on' | 'denied' | 'error'>(() =>
    supported && Notification.permission === 'denied' ? 'denied' : supported && Notification.permission === 'granted' && me.pushOn ? 'on' : 'idle');
  const [msg, setMsg] = useState('');
  if (state === 'on') {
    return <div className="flex items-center gap-2.5 text-base font-semibold text-ok" data-testid="push-on"><Icon name="bell" />Notifications are on for this phone.</div>;
  }
  async function enable() {
    setState('busy');
    setMsg('');
    try {
      if (await Notification.requestPermission() !== 'granted') { setState('denied'); return; }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(me.pushKey) }));
      await data.savePushSubscription(sub.toJSON());
      setState('on');
      onDone();
    } catch (e) {
      setState('error');
      setMsg((e as Error).message);
    }
  }
  return (
    <section className="card p-5" data-testid="push-card">
      <h2 className="text-xl font-bold">Get notified on this phone</h2>
      <p className="mt-0.5 text-base text-ink-2">We'll let you know the moment your bib number and certificate are ready.</p>
      {!supported ? (
        <p className="mt-3 text-base">
          {isIos() && !installed()
            ? <>On iPhone: tap <b>Share</b> → <b>Add to Home Screen</b>, open RunPass from your home screen and log in, then turn notifications on there. Until then, this page updates by itself while it is open.</>
            : 'This browser cannot show notifications. This page still updates by itself while it is open.'}
        </p>
      ) : state === 'denied' ? (
        <p className="mt-3 text-base text-warn">Notifications are blocked for this site. Allow them in your browser's site settings, then try again.</p>
      ) : (
        <button type="button" className="btn btn-soft btn-block mt-4" disabled={state === 'busy'} onClick={enable} data-testid="push-enable">
          <Icon name="bell" />{state === 'busy' ? 'Turning on…' : 'Turn on notifications'}
        </button>
      )}
      {state === 'error' && <p className="mt-2 text-base text-bad">Couldn't turn them on: {msg}</p>}
    </section>
  );
}
