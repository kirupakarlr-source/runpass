import { useEffect, useState, type FormEvent } from 'react';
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
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(s.url);
  const blocked = s.warnings.adminDefaultPassword;
  const up = true; // the Vercel domain is always live (no tunnel to start/stop)

  const dot = 'bg-ok';
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <span className={`dot !h-3 !w-3 ${dot}`} />
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold" data-testid="share-state">
              Link is live
            </h2>
            <p className="mt-0.5 text-sm text-ink-2">
              {local ? 'RunPass runs on this computer: these links open here only. Phones on the same Wi-Fi use the phone link shown in the terminal.' : 'Phones and laptops open it from any network, Wi-Fi or mobile data. This address never changes.'}
            </p>
          </div>
        </div>
        {up && s.url && (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <p className="inset min-w-0 flex-1 truncate px-3.5 py-2.5 font-mono text-sm text-ink" data-testid="share-url" title={s.url}>{s.url}</p>
              <span className="pill pill-on" data-testid="share-mode">
                Permanent address – same QR every time
              </span>
            </div>
            {s.urlChangedAt && (
              <div className="mt-3"><Notice tone="warn" data-testid="share-url-changed">
                The address changed on {fmtDateTime(s.urlChangedAt)} – share the new QR codes below.
              </Notice></div>
            )}
          </>
        )}
        {err && <div className="mt-4"><Notice tone="error" data-testid="share-error">{err}</Notice></div>}
      </Card>

      {blocked && <ChangeAdminPassword onDone={load} />}
      {([['volunteersWithDefaultPassword', 'volunteer', 'Volunteers'], ['vendorsWithDefaultPassword', 'vendor', 'Vendors']] as const).map(([key, role, page]) => s.warnings[key]?.length > 0 && (
        <Notice key={key} tone="warn" data-testid={`share-${role}-warning`}>
          <b>{s.warnings[key].join(', ')}</b> still {s.warnings[key].length === 1 ? 'uses' : 'use'} the default {role} password, which is public. Anyone who has the link could sign in.
          Give {s.warnings[key].length === 1 ? 'this account' : 'these accounts'} a new password in <b>{page}</b> before you share it.
        </Notice>
      ))}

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


      <Card>
        <SectionTitle title="Good to know" />
        <ul className="list-disc space-y-1.5 pl-5 text-base text-ink-2">
          <li>Print the QR codes once: the address stays the same.</li>
          <li>Anyone with the link can open the registration page. Admin, volunteer and vendor pages need their passwords.</li>
          <li>The scanner’s camera works only on a secure (https) address.</li>
          <li>To use your own domain, set <code>PUBLIC_BASE_URL</code> where RunPass is hosted.</li>
        </ul>
      </Card>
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
        <h3 className="text-lg font-semibold">{title}</h3>
        <p className="mt-0.5 text-sm text-ink-2">{note}</p>
        <div className="mx-auto mt-4 rounded-2xl bg-white p-3">
          {qr ? <img src={qr} alt={`QR code for ${title} link`} className="h-44 w-44" /> : <div className="h-44 w-44" />}
        </div>
        <p className="inset mt-4 truncate px-3 py-2 font-mono text-xs text-ink" data-testid="share-link-url" title={url}>{url}</p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button variant="outline" className="!px-3 !text-sm" onClick={async () => { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
            {copied ? 'Copied!' : 'Copy link'}
          </Button>
          <a className="btn btn-brand !px-3 !text-sm" href={wa} target="_blank" rel="noreferrer">Share on WhatsApp</a>
        </div>
        {poster && (
          <a className="btn btn-outline mt-2 !text-sm" href={`/admin/poster?url=${encodeURIComponent(url)}`} target="_blank" rel="noreferrer" data-testid="share-poster">Print QR poster</a>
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
    <Card className="!border-bad">
      <SectionTitle title={<span className="text-bad">First, change the admin password</span>}
        sub="The admin account still uses admin123. Once RunPass is on the internet anyone could try it, so change it before you share the link." />
      <form onSubmit={submit} className="grid gap-4 md:grid-cols-3">
        <Input label="Current password" type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required />
        <Input label="New password (8+ characters)" type="password" autoComplete="new-password" minLength={8} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required />
        <Input label="New password again" type="password" autoComplete="new-password" minLength={8} value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} required />
        <div className="flex flex-wrap items-center gap-3 md:col-span-3">
          <Button>Change password</Button>
          {msg && <span className={`text-sm ${msg.ok ? 'text-brand' : 'text-bad'}`} data-testid="password-msg">{msg.text}</span>}
        </div>
      </form>
    </Card>
  );
}
