import { useEffect, useRef, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { data } from '../data/index.ts';
import type { AccountWarnings, ShareStatus } from '../../shared/types.ts';
import { Button, Card, Input, Notice, SectionTitle, fmtDateTime } from '../components/ui.tsx';

type Share = ShareStatus & { warnings: AccountWarnings };

const LINKS = [
  { key: 'volunteer', title: 'Volunteers', path: '/volunteer/login', note: 'For the T-shirt and certificate desks (scanner).' },
  { key: 'registration', title: 'Registration', path: '/register', note: 'The public form for runners. Share it or print the QR poster.' },
  { key: 'admin', title: 'Admin', path: '/admin', note: 'This dashboard. Needs the admin password.' },
];

export function ShareLink() {
  const [s, setS] = useState<Share | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = () => data.getShare().then(setS, (e) => setErr(e.message));
  useEffect(() => {
    load();
    const t = setInterval(load, 5000); // notices if the link drops (Mac asleep / offline)
    return () => clearInterval(t);
  }, []);

  async function act(fn: () => Promise<Share>) {
    setBusy(true);
    setErr('');
    try {
      setS(await fn());
    } catch (e) {
      setErr((e as Error).message);
      load();
    } finally {
      setBusy(false);
    }
  }

  if (!s) return <Card>{err || 'Loading…'}</Card>;
  const starting = false;
  const blocked = s.warnings.adminDefaultPassword;
  const up = true; // the Vercel domain is always live (no tunnel to start/stop)

  const dot = 'bg-brand-500 shadow-[0_0_0_5px_rgb(18_183_106/0.18)]';
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <span className={`dot !h-3 !w-3 ${dot}`} />
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] font-semibold" data-testid="share-state">
              Link is live
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              RunPass is hosted on Vercel – phones and laptops open it from <b className="font-semibold text-slate-700">any network</b>, Wi-Fi or mobile data. This address never changes.
            </p>
          </div>
        </div>
        {up && s.url && (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <p className="glass-inset min-w-0 flex-1 truncate px-3.5 py-2.5 font-mono text-[13px] text-slate-700" data-testid="share-url" title={s.url}>{s.url}</p>
              <span className="pill pill-on" data-testid="share-mode">
                Permanent address – same QR every time
              </span>
            </div>
            <LinkTimes s={s} />
            {s.urlChangedAt && (
              <div className="mt-3"><Notice tone="warn" data-testid="share-url-changed">
                The address changed on {fmtDateTime(s.urlChangedAt)} – share the new QR codes below.
              </Notice></div>
            )}
          </>
        )}
        {blocked && <div className="mt-4"><Notice tone="info">Change the admin password (below) now that RunPass is on the public internet.</Notice></div>}
        {err && <div className="mt-4"><Notice tone="error" data-testid="share-error">{err}</Notice></div>}
      </Card>

      {blocked && <ChangeAdminPassword onDone={load} />}
      {s.warnings.volunteersWithDefaultPassword.length > 0 && (
        <Notice tone="warn" data-testid="share-volunteer-warning">
          <span>
            ⚠️ These volunteer accounts still use the default password <code>volunteer123</code>: <b>{s.warnings.volunteersWithDefaultPassword.join(', ')}</b>.
            Once the link is public, anyone who guesses it can log in as a volunteer. In the <b>Volunteers</b> tab, disable them and create accounts with your own passwords.
          </span>
        </Notice>
      )}

      {up && s.url && (
        // Volunteers on the left, Registration in the centre, Admin on the right
        <div className="grid gap-4 md:grid-cols-3">
          {LINKS.map((l) => (
            <div key={l.key}>
              <LinkCard title={l.title} note={l.note} url={s.url + l.path} poster={l.key === 'registration'} />
            </div>
          ))}
        </div>
      )}


      <Card className="text-sm text-slate-600">
        <SectionTitle title="Good to know" />
        <ul className="grid gap-3 sm:grid-cols-2">
          {[
            ['🖥️', <>Hosted on <b>Vercel</b> with Neon Postgres – it stays up <b>24×7</b>, no Mac needs to be on.</>],
            ['⏱️', <>Unlimited sharing – no expiry. The address <b>never changes</b> – print the QR codes once.</>],
            ['🔁', <>Set <code>PUBLIC_BASE_URL</code> in Vercel env to use your own domain instead of the *.vercel.app address.</>],
            ['🔒', <>Admin and volunteer pages need their passwords. Anyone with the link can open the registration page.</>],
            ['📷', <>Phones open it with no security warning, and the scanner camera works.</>],
          ].map(([icon, t], i) => (
            <li key={i} className="flex gap-3"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-white/70 text-base shadow-sm">{icon}</span><span className="pt-1">{t}</span></li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

/** Live since – ticking clock. Shows that the link never expires. */
function LinkTimes({ s }: { s: Share }) {
  const skew = useRef(0); // server clock − this device's clock
  useEffect(() => { if (s.now) skew.current = Date.parse(s.now) - Date.now(); }, [s.now]);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const now = Date.now() + skew.current;
  const full = (iso: string | number) => new Date(iso).toLocaleString([], { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="mt-4" data-testid="share-times">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-2">
        {([
          ['Now', <span data-testid="share-now">{full(now)}<span className="text-slate-400">:{String(new Date(now).getSeconds()).padStart(2, '0')}</span></span>],
          ['Live since', <span data-testid="share-since">{s.startedAt ? full(s.startedAt) : '—'}</span>],
          ['Expires', <span data-testid="share-expires" className="text-brand-700 font-medium">Never (unlimited)</span>],
          ['Time left', <span data-testid="share-left" className="text-brand-700 font-medium">Unlimited</span>],
        ] as const).map(([k, v]) => (
          <div key={k} className="glass-inset min-w-0 rounded-xl px-3 py-2">
            <p className="eyebrow">{k}</p>
            <p className="mt-0.5 text-[13px] font-medium leading-snug text-slate-800">{v}</p>
          </div>
        ))}
      </div>
      {!!s.reconnects && (
        <p className="mt-2 text-xs text-slate-500" data-testid="share-reconnects">Came back by itself {s.reconnects}× (last {fmtDateTime(s.lastReconnectAt)}).</p>
      )}
    </div>
  );
}

function LinkCard({ title, note, url, poster }: { title: string; note: string; url: string; poster?: boolean }) {
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => { QRCode.toDataURL(url, { margin: 1, width: 360 }).then(setQr); }, [url]);
  const wa = `https://wa.me/?text=${encodeURIComponent(`RunPass – ${title}: ${url}`)}`;
  return (
    <Card className="h-full">
      <div className="flex h-full flex-col" data-testid={`share-link-${title.toLowerCase()}`}>
        <h3 className="text-[17px] font-semibold">{title}</h3>
        <p className="mt-0.5 text-sm text-slate-500">{note}</p>
        <div className="mx-auto mt-4 rounded-2xl bg-white p-3 shadow-[0_0_0_1px_rgb(15_23_42/0.06),0_8px_24px_-10px_rgb(15_23_42/0.25)]">
          {qr ? <img src={qr} alt={`QR code for ${title} link`} className="h-44 w-44" /> : <div className="h-44 w-44" />}
        </div>
        <p className="glass-inset mt-4 truncate px-3 py-2 font-mono text-xs text-slate-700" data-testid="share-link-url" title={url}>{url}</p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button variant="glass" className="!px-3 !text-[13px]" onClick={async () => { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
            {copied ? 'Copied!' : 'Copy link'}
          </Button>
          <a className="btn btn-brand !px-3 !text-[13px]" href={wa} target="_blank" rel="noreferrer">Share on WhatsApp</a>
        </div>
        {poster && (
          <a className="btn btn-glass mt-2 !text-[13px]" href={`/admin/poster?url=${encodeURIComponent(url)}`} target="_blank" rel="noreferrer" data-testid="share-poster">Print QR poster</a>
        )}
      </div>
    </Card>
  );
}

function ChangeAdminPassword({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ current: '', next: '', again: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (f.next !== f.again) return setMsg({ ok: false, text: 'The new passwords do not match' });
    try {
      await data.changePassword(f.current, f.next);
      setMsg({ ok: true, text: 'Admin password changed. Use it next time you log in.' });
      setF({ current: '', next: '', again: '' });
      onDone();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  }
  return (
    <Card className="!border-red-200/80">
      <SectionTitle title={<span className="text-red-700">First, change the admin password</span>}
        sub="The admin account still uses admin123. Once RunPass is on the internet anyone could try it, so the link stays off until it's changed." />
      <form onSubmit={submit} className="grid gap-4 md:grid-cols-3">
        <Input label="Current password" type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required />
        <Input label="New password (8+ characters)" type="password" autoComplete="new-password" minLength={8} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required />
        <Input label="New password again" type="password" autoComplete="new-password" minLength={8} value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} required />
        <div className="flex flex-wrap items-center gap-3 md:col-span-3">
          <Button>Change password</Button>
          {msg && <span className={`text-sm ${msg.ok ? 'text-brand-700' : 'text-red-600'}`} data-testid="password-msg">{msg.text}</span>}
        </div>
      </form>
    </Card>
  );
}
