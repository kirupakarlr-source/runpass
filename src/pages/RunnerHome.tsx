import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { data } from '../data/index.ts';
import type { RunnerView } from '../../shared/types.ts';
import { Barcode } from '../components/Barcode.tsx';
import { FormattedText, Logo, MESSAGE_TEXT_SIZE_CLASS, Notice, fmtDateTime } from '../components/ui.tsx';
import { ScratchCardView } from '../components/ScratchCardView.tsx';
import { AdvertisementBar } from '../components/AdvertisementBar.tsx';
import { useRunnerManifest } from '../components/runner.tsx';
import { LanguageButton, useLanguage } from '../i18n.tsx';

type Note = RunnerView['notifications'][number];

/** The runner's personal page: barcode → bib number (after check-in) → certificate (after check-out). Updates live. */
export default function RunnerHome() {
  useRunnerManifest();
  const nav = useNavigate();
  const { lang } = useLanguage();
  const [me, setMe] = useState<RunnerView | null | undefined>(undefined);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState<Note | null>(null);
  const [showAllNotes, setShowAllNotes] = useState(false);
  const seen = useRef<Set<string> | null>(null);

  const load = useCallback(() => {
    data.runnerMe().then((m) => {
      setErr('');
      if (!m) { nav('/login', { replace: true }); return; }
      // a notification that arrived while the page is open → shown at the top
      if (seen.current) {
        const fresh = m.notifications.find((n) => !seen.current!.has(n.id));
        if (fresh) setToast(fresh);
      }
      seen.current = new Set(m.notifications.map((n) => n.id));
      setMe(m);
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
    return <main className="grid min-h-dvh place-items-center px-4">{err ? <Notice tone="error">{err}</Notice> : <p className="text-slate-500">Loading…</p>}</main>;
  }
  /** Each milestone message is displayed only below its item: registration below the barcode,
      check-in below the bib number, check-out below the certificate (see MessagePanel placements below).
      The Messages list therefore only carries duplicate-entry messages. */
  const visibleNotes = me.notifications.filter((n) => n.kind === 'duplicate');
  const unread = visibleNotes.filter((n) => !n.read).length;
  const msgTextClass = MESSAGE_TEXT_SIZE_CLASS[me.messageTextSize ?? 'm'] ?? MESSAGE_TEXT_SIZE_CLASS.m;
  const regNote = me.notifications.find((n) => n.kind === 'registered');
  const checkinNote = me.notifications.find((n) => n.kind === 'checkin');
  const checkoutNote = me.notifications.find((n) => n.kind === 'checkout');
  /** The bell jumps to the Messages section and marks everything seen. */
  async function openMessages() {
    const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    document.getElementById('messages')?.scrollIntoView({ behavior, block: 'start' });
    if (unread) { await data.markNotificationsRead().catch(() => {}); load(); }
  }
  /** Liquid-glass surface shared by the toast and the Messages section (same recipe as the ad banner rim). */
  const glassStyle = {
    background: 'linear-gradient(135deg, var(--glass-hi) 0%, var(--glass-lo) 42%, var(--glass-hi-2) 100%)',
    backdropFilter: 'blur(14px) saturate(1.6)',
    WebkitBackdropFilter: 'blur(14px) saturate(1.6)',
    boxShadow: 'var(--shadow-card)',
  } as const;

  /** Duplicate-entry messages: above the greeting before check-in, below the bib card (and its check-in message) after it. */
  const messagesSection = visibleNotes.length > 0 ? (
    <section id="messages" data-testid="messages" aria-label="Messages" className="relative scroll-mt-4 overflow-hidden rounded-[1.25rem] border border-white/60 p-3 opacity-[0.85] sm:p-3.5" style={glassStyle}>
      <span aria-hidden className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(120% 180% at 15% 0%, rgba(255,255,255,0.18), transparent 55%), linear-gradient(115deg, transparent 35%, rgba(255,255,255,0.06) 50%, transparent 65%)' }} />
      <div className="relative">
        <div className="mb-2.5 flex items-center gap-2 px-1">
          <h2 className="text-[17px] font-semibold text-slate-900">Messages</h2>
          {unread > 0 && <span className="pill pill-on" data-testid="unread-count">{unread} new</span>}
        </div>
        <ul className="space-y-2.5">
          {(showAllNotes ? visibleNotes : visibleNotes.slice(0, 3)).map((n) => (
            <li key={n.id} data-testid="notification" data-kind={n.kind} data-read={n.read ? 'true' : 'false'}
              className={`flex gap-3 rounded-2xl border p-3 backdrop-blur-xl backdrop-saturate-150 ${n.read
                ? 'border-white/50 bg-white/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]'
                : 'border-white/70 bg-white/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_6px_16px_-10px_rgba(15,23,42,0.25)]'}`}>
              <NoteIcon kind={n.kind} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 font-semibold text-slate-900">{n.title}{!n.read && <span className="dot bg-brand-500" role="img" aria-label="Unread" />}</p>
                <p className={`notranslate mt-0.5 whitespace-pre-wrap break-words ${msgTextClass} text-slate-700`}><FormattedText text={n.body} /></p>
                <p className="mt-1 text-xs tabular-nums text-slate-500">{fmtDateTime(n.at)}</p>
              </div>
            </li>
          ))}
        </ul>
        {visibleNotes.length > 3 && (
          <div className="mt-3 flex justify-center">
            <button type="button" data-testid="messages-toggle" aria-expanded={showAllNotes} onClick={() => setShowAllNotes((v) => !v)}
              className="liquid !h-11 px-4 !text-[13px]">
              {showAllNotes ? 'Show less' : `Show all ${visibleNotes.length} messages`}
              <svg viewBox="0 0 24 24" aria-hidden className={`h-4 w-4 transition-transform duration-300 ${showAllNotes ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </section>
  ) : null;

  return (
    <main id="main-content" tabIndex={-1} className="flex min-h-dvh flex-col items-center px-4 focus:outline-none" style={{ paddingTop: 'calc(1.25rem + env(safe-area-inset-top, 0px))', paddingBottom: 'calc(2rem + env(safe-area-inset-bottom, 0px))', paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))', paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))' }}>
      <div className="w-full max-w-[560px] space-y-4">
        <header className="glass app-header">
          <Logo />
          <span className="ml-auto" />
          <LanguageButton />
          {visibleNotes.length > 0 && (
            <button type="button" onClick={openMessages} aria-label={`Messages${unread ? ` (${unread} new)` : ''}`} data-testid="bell"
              className="liquid relative !h-10 !w-10 justify-center !px-0">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" />
              </svg>
              {unread > 0 && <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1 text-[11px] font-bold text-white" data-testid="unread">{unread}</span>}
            </button>
          )}
          <button type="button" className="btn btn-glass btn-sm" onClick={async () => { await data.runnerLogout(); nav('/login'); }}>Log out</button>
        </header>

        {me.scratch && !me.scratchFinish && <ScratchCardView scratch={me.scratch} onRevealed={load} />}

        {toast && (
          <div className="relative flex items-start gap-3 overflow-hidden rounded-[1.25rem] border border-white/70 p-3.5 opacity-[0.92]" role="status" data-testid="toast" style={{ ...glassStyle, animation: 'slidein .25s ease-out' }}>
            <NoteIcon kind={toast.kind} />
            <div className="min-w-0 flex-1"><p className="font-semibold text-slate-900">{toast.title}</p><p className={`notranslate mt-0.5 whitespace-pre-wrap ${msgTextClass} text-slate-700`}><FormattedText text={toast.body} /></p></div>
            <button type="button" className="btn btn-ghost !h-9 !w-9 shrink-0 !px-0" aria-label="Close" onClick={() => setToast(null)}>✕</button>
          </div>
        )}

        {/* Before check-in the Messages sit here, above the greeting; after check-in they move below the bib card (see below). */}
        {!me.checkedInAt && !me.checkedOutAt && messagesSection}

        <section className="px-1">
          <p className="eyebrow">{me.eventName}</p>
          <h1 className="mt-1 break-words text-[clamp(1.375rem,5vw,1.75rem)] font-semibold leading-tight" data-testid="runner-greeting">Hi, {me.name.trim().replace(/\s+/g, ' ')}</h1>
          <Steps me={me} />
        </section>

        {me.scratchFinish && <ScratchCardView scratch={me.scratchFinish} slot="finish" onRevealed={load} />}

        {me.checkedOutAt && <Certificate me={me} />}
        {checkoutNote && <MessagePanel note={checkoutNote} label="Check-out message" testid="below-certificate-message" textClass={msgTextClass} />}
        {me.checkedOutAt && !me.checkedInAt && messagesSection}
        {me.checkedInAt && me.bibOn !== false && <Bib me={me} />}
        {checkinNote && <MessagePanel note={checkinNote} label="Check-in message" testid="below-bib-message" textClass={msgTextClass} />}
        {me.checkedInAt && messagesSection}

        <AdvertisementBar />

        <section className="glass overflow-hidden text-center" data-testid="my-barcode">
          <div className="px-6 pb-4 pt-6">
            <p className="eyebrow">Race pass</p>
            <p className="mt-1 text-sm text-slate-600">{me.checkedInAt ? 'Show this barcode again at the finish to get your certificate.' : 'Show this barcode at check-in to get your bib number.'}</p>
          </div>
          <div className="px-4 pb-6">
            <div className="mx-auto flex max-w-full justify-center overflow-hidden rounded-2xl bg-white p-4 shadow-[inset_0_0_0_1px_rgb(15_23_42/0.06)] [&_svg]:h-auto [&_svg]:max-w-full">
              <Barcode value={me.barcode} name={me.name} height={110} width={2.4} fontSize={18} />
            </div>
            <a className="btn btn-glass btn-block mt-3" href="/api/runner/barcode.png?download=1" download data-testid="save-barcode-picture">Save barcode picture</a>
            {regNote && <MessagePanel note={regNote} label="Registration message" testid="below-barcode-message" className="mt-3" textClass={msgTextClass} />}
            <p className="mt-3 text-xs text-slate-500">Tip: turn your screen brightness up for a quick scan.</p>
          </div>
        </section>

        <PushCard me={me} onDone={load} />
        <p className="text-center text-xs text-slate-500">Signed in as <span className="font-mono">{me.username}</span></p>
      </div>
    </main>
  );
}

function Steps({ me }: { me: RunnerView }) {
  const steps = [
    { label: 'Registered', done: true },
    { label: me.bib ? `Bib ${me.bib}` : 'Check-in', done: !!me.checkedInAt },
    { label: 'Certificate', done: !!me.checkedOutAt },
  ];
  return (
    <ol className="mt-4 grid grid-cols-3 gap-2" data-testid="steps">
      {steps.map((s, i) => (
        <li key={i} className={`glass-inset flex flex-col items-center gap-1 px-2 py-2.5 text-center text-xs font-semibold ${s.done ? '!border-brand-500/30 !bg-brand-50/80 text-brand-700' : 'text-slate-500'}`} data-done={s.done}>
          <span className={`grid h-6 w-6 place-items-center rounded-full text-[12px] ${s.done ? 'bg-brand-600 text-white' : 'bg-slate-900/[0.06]'}`}>{s.done ? '✓' : i + 1}</span>
          {s.label}
        </li>
      ))}
    </ol>
  );
}

function Bib({ me }: { me: RunnerView }) {
  return (
    <section className="glass overflow-hidden" data-testid="bib-card">
      <div className="flex items-baseline justify-between gap-3 px-5 pt-5">
        <div>
          <p className="eyebrow !text-brand-700">Your bib number</p>
          <p className="text-[40px] font-bold leading-none tracking-tight tabular-nums" data-testid="bib-number">{me.bib ?? '—'}</p>
        </div>
        <span className="pill pill-on">Checked in · {fmtDateTime(me.checkedInAt)}</span>
      </div>
      <p className="px-5 pt-1 text-sm text-slate-600">Kindly collect your bib at the bib counter.</p>
      {me.bib && <img src={`/api/runner/bib.png?n=${me.bib}`} alt={`Bib number ${me.bib}`} loading="lazy" decoding="async" data-testid="bib-image" className="mx-auto mt-4 block w-[calc(100%-2.5rem)] max-w-[360px] rounded-2xl shadow-[0_12px_32px_-16px_rgb(3_152_85/0.6)]" />}
      <div className="h-5" />
    </section>
  );
}

function Certificate({ me }: { me: RunnerView }) {
  const v = encodeURIComponent(me.checkedOutAt ?? '');
  return (
    <section className="glass overflow-hidden" data-testid="certificate-card">
      <div className="px-5 pt-5">
        <p className="eyebrow !text-brand-700">🏅 Congratulations!</p>
        <h2 className="mt-1 text-xl font-semibold">Your certificate</h2>
        <p className="mt-0.5 text-sm text-slate-600">Download it and keep it as a memento of your run.</p>
      </div>
      <a href={`/api/runner/certificate.png?v=${v}`} target="_blank" rel="noreferrer" className="mx-5 mt-4 block overflow-hidden rounded-xl shadow-[0_12px_32px_-14px_rgb(15_23_42/0.45)]">
        <CertificateView v={v} />
      </a>
      <div className="grid grid-cols-2 gap-2.5 p-5">
        <a className="btn btn-brand btn-lg" href="/api/runner/certificate.png?download=1" download data-testid="download-png">Download (4K)</a>
        <a className="btn btn-glass btn-lg" href="/api/runner/certificate.pdf?download=1" download data-testid="download-pdf">Download PDF</a>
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
  if (!view) return <div className="aspect-[1.414] w-full animate-pulse bg-slate-100" data-testid="certificate-image" aria-label="Your certificate (loading)" />;
  const pc = (n: number, of: number) => `${(n / of) * 100}%`;
  return (
    <div role="img" aria-label="Your certificate" data-testid="certificate-image" className="relative block w-full" style={{ aspectRatio: `${view.width} / ${view.height}` }}>
      <img src={view.background} alt="" className="absolute inset-0 h-full w-full" data-testid="certificate-bg" />
      <img src={view.top} alt="" className="absolute" data-testid="certificate-top"
        style={{ left: pc(view.box.x, view.width), top: pc(view.box.y, view.height), width: pc(view.box.w, view.width), height: pc(view.box.h, view.height) }} />
    </div>
  );
}

/** A milestone message shown below the item it belongs to (barcode / bib number / certificate), liquid glass. */
function MessagePanel({ note, label, testid, className = '', textClass = 'text-sm leading-relaxed' }: { note: Note; label: string; testid: string; className?: string; textClass?: string }) {
  return (
    <div className={`relative overflow-hidden rounded-2xl border border-white/60 bg-white/40 p-3.5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.65),0_8px_20px_-12px_rgba(15,23,42,0.25)] backdrop-blur-xl backdrop-saturate-150 ${className}`} data-testid={testid}>
      <span aria-hidden className="pointer-events-none absolute inset-0" style={{ background: 'linear-gradient(115deg, transparent 30%, rgba(255,255,255,0.35) 48%, transparent 62%)' }} />
      <p className="relative mb-1 text-[11px] font-semibold uppercase tracking-wider text-brand-700">{label}</p>
      <p className={`notranslate relative whitespace-pre-wrap break-words ${textClass} text-slate-800`}><FormattedText text={note.body} /></p>
    </div>
  );
}

const NoteIcon = ({ kind }: { kind: Note['kind'] }) => (
  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/70 bg-white/45 text-[17px] text-brand-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_4px_10px_-6px_rgba(15,23,42,0.3)] backdrop-blur-xl" aria-hidden>
    {kind === 'registered' ? '✓' : kind === 'checkin' ? '#' : kind === 'duplicate' ? '↩' : '🏅'}
  </span>
);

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
    return <div className="glass-inset flex items-center gap-2 px-4 py-3 text-sm text-brand-700" data-testid="push-on"><span className="dot bg-brand-500" />Notifications are on for this phone.</div>;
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
    <section className="glass p-5" data-testid="push-card">
      <h2 className="text-[17px] font-semibold">Get notified on this phone</h2>
      <p className="mt-0.5 text-sm text-slate-600">We'll let you know the moment your bib number and certificate are ready.</p>
      {!supported ? (
        <p className="mt-3 text-sm text-slate-600">
          {isIos() && !installed()
            ? <>On iPhone: tap <b>Share</b> → <b>Add to Home Screen</b>, open RunPass from your home screen and log in, then turn notifications on there. Until then, this page updates by itself while it is open.</>
            : 'This browser cannot show notifications. This page still updates by itself while it is open.'}
        </p>
      ) : state === 'denied' ? (
        <p className="mt-3 text-sm text-amber-700">Notifications are blocked for this site. Allow them in your browser's site settings, then try again.</p>
      ) : (
        <button type="button" className="liquid liquid-brand mt-4 !h-11 w-full justify-center !rounded-[var(--radius-control)] !text-[15px]" disabled={state === 'busy'} onClick={enable} data-testid="push-enable">
          {state === 'busy' ? 'Turning on…' : 'Turn on notifications'}
        </button>
      )}
      {state === 'error' && <p className="mt-2 text-xs text-red-600">Couldn't turn them on: {msg}</p>}
    </section>
  );
}
