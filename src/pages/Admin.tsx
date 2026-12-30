import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { data } from '../data/index.ts';
import { ApiError } from '../data/MockDataService.ts';
import { useSession } from '../useSession.ts';
import { DEFAULT_BOX_LABELS, type BoxLabels, type DuplicateLog, type Participant, type RunnerCredentials, type ScanPoint, type VolunteerActivity, type VolunteerUser } from '../../shared/types.ts';
import { LoginForm } from '../components/LoginForm.tsx';
const ScanPointsEditor = lazy(() => import('./AdminScanPoints.tsx').then((m) => ({ default: m.ScanPointsEditor })));
const ShareLink = lazy(() => import('./AdminShare.tsx').then((m) => ({ default: m.ShareLink })));
const Printer = lazy(() => import('./AdminPrinter.tsx').then((m) => ({ default: m.Printer })));
const Advertisements = lazy(() => import('./AdminAdvertisements.tsx'));
const AdminScratch = lazy(() => import('./AdminScratch.tsx'));
const AdminMessages = lazy(() => import('./AdminMessages.tsx'));
import { pointDoneAt } from '../scanPoints.ts';
import { RegForm } from './AdminRegForm.tsx';
const Credentials = lazy(() => import('../components/runner.tsx').then((m) => ({ default: m.Credentials })));
import { QrCode } from '../components/QrCode.tsx';
import { Button, Card, Input, Logo, Notice, SectionTitle, fmtDateTime } from '../components/ui.tsx';

/** 'all' = everyone; otherwise a scan point's id – the people scanned there ('tshirt', 'certificate', or an added point). */
type Filter = string;
const ALL_LABEL = 'All registrations';
type Tab = 'registrations' | 'duplicates' | 'reg form' | 'messages' | 'printer' | 'scan points' | 'volunteers' | 'vendors' | 'admin reg' | 'share link' | 'scratch cards' | 'advertisements';
const TABS: Tab[] = ['registrations', 'duplicates', 'reg form', 'messages', 'printer', 'scan points', 'volunteers', 'vendors', 'admin reg', 'share link', 'scratch cards', 'advertisements'];
const DEFAULT_POINTS: ScanPoint[] = [{ id: 'tshirt', name: DEFAULT_BOX_LABELS.tshirts }, { id: 'certificate', name: DEFAULT_BOX_LABELS.certificates, after: 'tshirt' }];
// the two built-in points keep their old list addresses (?list=tshirts / ?list=certificates)
const LIST_PARAM: Record<string, string> = { tshirt: 'tshirts', certificate: 'certificates' };
const passLink = (b: string) => `${location.origin}/pass/${b}`;

export default function Admin() {
  const [user, setUser] = useSession('admin');
  if (user === undefined) return null;
  if (!user || user.role !== 'admin') return (
    <LoginForm portal="admin" title="RunPass Admin" onDone={setUser}
      footer={(
        <div className="mt-6 border-t divider pt-5">
          <p className="text-center text-sm text-slate-500">Are you a volunteer or a vendor?</p>
          <div className="mt-3 grid gap-2.5">
            <Link to="/volunteer/login" data-testid="login-as-volunteer" className="btn btn-glass min-h-12 w-full !text-[15px]">
              Login as Volunteer <span aria-hidden>→</span>
            </Link>
            <Link to="/vendor/login" data-testid="login-as-vendor" className="btn btn-glass min-h-12 w-full !text-[15px]">
              Login as Vendor <span aria-hidden>→</span>
            </Link>
          </div>
        </div>
      )} />
  );
  return <Dashboard username={user.username} onLogout={async () => { await data.logout('admin'); setUser(null); }} />;
}

function Dashboard({ username, onLogout }: { username: string; onLogout: () => void }) {
  // The open tab and list live in the address, so each list is its own page (Back button, bookmarks, sharing):
  //   /admin                      everyone      /admin?list=tshirts       T-shirts issued
  //   /admin?list=certificates    finishers     /admin?tab=volunteers     other tabs
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'registrations';
  const [points, setPoints] = useState<ScanPoint[]>(DEFAULT_POINTS);
  const loadPoints = () => data.getScanPoints().then(setPoints, () => {});
  useEffect(() => {
    loadPoints();
    // Live: scan points renamed/added/removed in another Admin session appear here at once.
    return data.subscribePublicChanges(loadPoints);
  }, []);
  const listParam = params.get('list') ?? '';
  const filter: Filter = listParam === 'tshirts' ? 'tshirt' : listParam === 'certificates' ? 'certificate' : listParam && points.some((x) => x.id === listParam) ? listParam : 'all';
  const go = (t: Tab, f: Filter = 'all') => {
    const next = new URLSearchParams();
    if (t !== 'registrations') next.set('tab', t);
    else if (f !== 'all') next.set('list', LIST_PARAM[f] ?? f);
    setParams(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const setTab = (t: Tab) => go(t);
  // Clicking a total opens that list (clicking the open one again goes back to everyone)
  const openList = (f: Filter) => go('registrations', tab === 'registrations' && filter === f ? 'all' : f);
  const showFilter = tab === 'registrations' ? filter : null;
  const [labels, setLabels] = useState<BoxLabels>(DEFAULT_BOX_LABELS);
  useEffect(() => {
    data.getBoxLabels().then(setLabels, () => {});
    return data.subscribePublicChanges(() => { data.getBoxLabels().then(setLabels, () => {}); });
  }, []);
  // renaming a totals box renames its scan point (the same name everywhere)
  const rename = (id: string) => async (name: string) => {
    if (id === 'tshirt' || id === 'certificate') setLabels(await data.setBoxLabels({ [id === 'tshirt' ? 'tshirts' : 'certificates']: name }));
    else await data.saveScanPoints(points.map((x) => (x.id === id ? { ...x, name } : x)));
    await loadPoints();
  };
  const listLabel = (f: Filter) => (f === 'all' ? ALL_LABEL : points.find((x) => x.id === f)?.name ?? ALL_LABEL);
  const [rows, setRows] = useState<Participant[]>([]);
  const [dups, setDups] = useState<DuplicateLog[]>([]);
  const [err, setErr] = useState('');

  // Registrations + Duplicates: fetched with ETags (an unchanged list is a cheap 304), then
  // AUTO-refreshed every 5 s and the moment the revision feed reports a change — so t-shirt /
  // certificate issues by volunteers appear here within seconds during the marathon, without
  // re-downloading the whole list when nothing changed. The Refresh buttons force a full fetch.
  const [loadedAt, setLoadedAt] = useState<string>('');
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const rowsRef = useRef<Participant[]>([]);
  const dupsRef = useRef<DuplicateLog[]>([]);
  const loadStatic = useCallback(async (force = false) => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      const [r, d] = await Promise.all([data.getParticipants(force), data.getDuplicates(force)]);
      const changed = r !== rowsRef.current || d !== dupsRef.current; // conditional fetch returns the same array on 304
      if (changed) {
        rowsRef.current = r; dupsRef.current = d;
        setRows(r); setDups(d);
        setLoadedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      }
      setErr('');
    } catch (e) {
      // A 403 while another portal holds the shared staff cookie (e.g. the vendor tab was used
      // in this browser) must not plaster a scary banner over the already-loaded list; the
      // 5 s auto-refresh recovers silently when the session flips back.
      const transient403 = e instanceof ApiError && e.status === 403 && (rowsRef.current.length > 0 || dupsRef.current.length > 0);
      if (!transient403) setErr((e as Error).message);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, []);
  useEffect(() => { void loadStatic(); }, [loadStatic]);
  useEffect(() => {
    const tick = () => { if (!document.hidden) void loadStatic(false); };
    const iv = setInterval(tick, 5000); // marathon auto-refresh (ETag-cheap when unchanged)
    const off = data.subscribePublicChanges(tick); // ...and instantly when the feed reports a change
    return () => { clearInterval(iv); off(); };
  }, [loadStatic]);

  const done = useMemo(() => {
    const m = new Map<string, number>();
    for (const pt of points) m.set(pt.id, rows.reduce((n, r) => n + (pointDoneAt(r, pt.id) ? 1 : 0), 0));
    return m;
  }, [rows, points]);

  return (
    <div id="main-content" tabIndex={-1} className="mx-auto max-w-[1280px] px-4 pb-16 pt-5 focus:outline-none sm:px-6 lg:px-8" style={{ paddingTop: 'calc(1.25rem + env(safe-area-inset-top, 0px))', paddingBottom: 'calc(4rem + env(safe-area-inset-bottom, 0px))' }}>
      <header className="glass app-header mb-6">
        <Logo />
        <span className="hidden h-5 w-px bg-slate-900/10 sm:block" />
        <h1 className="text-[15px] font-medium text-slate-500">Admin</h1>
        <span className="ml-auto hidden truncate text-sm text-slate-500 sm:inline">Signed in as <b className="font-semibold text-slate-700">{username}</b></span>
        <span className="ml-auto sm:hidden" />
        <Button variant="glass" size="sm" onClick={onLogout}>Log out</Button>
      </header>

      {/* Registered + one box per scan point (a few: one row; many: they wrap) */}
      <div className={`mb-6 grid gap-2.5 sm:gap-4 ${points.length <= 2 ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))]'}`} data-testid="totals">
        <Stat label="Registered" value={rows.length} testid="total-registered" tone="slate" active={showFilter === 'all'} onClick={() => openList('all')} />
        {points.map((pt, i) => (
          <Stat key={pt.id} label={pt.name} value={done.get(pt.id) ?? 0} of={rows.length} active={showFilter === pt.id} onClick={() => openList(pt.id)} onRename={rename(pt.id)}
            testid={pt.id === 'tshirt' ? 'total-tshirts' : pt.id === 'certificate' ? 'total-certificates' : `total-point-${pt.id}`}
            tone={pt.id === 'tshirt' ? 'sky' : pt.id === 'certificate' ? 'brand' : EXTRA_TONES[i % EXTRA_TONES.length]} />
        ))}
      </div>
      {err && <div className="mb-4"><Notice tone="error">Refresh failed: {err}</Notice></div>}

      <nav className="segmented mb-5 flex w-full" aria-label="Admin sections">
        {TABS.map((t) => (
          <button key={t} aria-current={tab === t ? "page" : undefined} onClick={() => setTab(t)} className="segment">
            {t}{t === 'duplicates' ? ` (${dups.length})` : ''}
          </button>
        ))}
      </nav>

      {tab === 'registrations' && filter !== 'all' && (
        <h2 className="mb-3 flex items-center gap-2 text-xl font-semibold tracking-tight" data-testid="list-title">
          <button className="btn btn-ghost btn-sm -ml-2" onClick={() => go('registrations')} aria-label="Back to everyone">←</button>
          {listLabel(filter)}
        </h2>
      )}
      {tab === 'registrations' && <Registrations rows={rows} filter={filter} filterLabel={listLabel(filter)} labels={labels} points={points} onShowAll={() => go('registrations')} onRefresh={loadStatic} refreshing={refreshing} loadedAt={loadedAt} />}
      <Suspense fallback={<p className="py-10 text-center text-slate-500" role="status">Loading…</p>}>
        {tab === 'scan points' && <ScanPointsEditor points={points} done={done} onSaved={(l) => { setPoints(l); data.getBoxLabels().then(setLabels, () => {}); }} />}
        {tab === 'printer' && <Printer />}
        {tab === 'share link' && <ShareLink />}
        {tab === 'scratch cards' && <AdminScratch />}
        {tab === 'advertisements' && <Advertisements />}
        {tab === 'messages' && <AdminMessages />}
      </Suspense>
      {tab === 'duplicates' && <Duplicates rows={dups} onRefresh={loadStatic} refreshing={refreshing} loadedAt={loadedAt} />}
      {tab === 'volunteers' && <Volunteers />}
      {tab === 'vendors' && <Vendors />}
      {tab === 'admin reg' && <AdminReg />}
      {tab === 'reg form' && <RegForm rows={rows} />}
    </div>
  );
}

const TONES = { slate: 'from-slate-700 to-slate-900', sky: 'from-sky-500 to-sky-700', brand: 'from-brand-500 to-brand-700', violet: 'from-violet-500 to-violet-700', amber: 'from-amber-400 to-amber-600', rose: 'from-rose-400 to-rose-600' };
const RING = { slate: 'ring-slate-900/70', sky: 'ring-sky-500/80', brand: 'ring-brand-500/80', violet: 'ring-violet-500/80', amber: 'ring-amber-500/80', rose: 'ring-rose-500/80' };
const EXTRA_TONES = ['violet', 'amber', 'rose'] as const;
type StatProps = {
  label: string; value: number; testid: string; tone: keyof typeof TONES; of?: number; active: boolean; onClick: () => void;
  /** Only the T-shirts and Certificates boxes can be renamed. */
  onRename?: (name: string) => Promise<void>;
};
function Stat({ label, value, testid, tone, of, active, onClick, onRename }: StatProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(label);
  const [saving, setSaving] = useState(false);
  const start = () => { setDraft(label); setEditing(true); };
  async function save() {
    if (!onRename) return;
    setSaving(true);
    try {
      if (draft.trim() !== label) await onRename(draft);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className={`glass group relative transition hover:bg-white/75 ${active ? `ring-2 ${RING[tone]} !bg-white/80` : ''}`}>
      <div className="flex min-h-8 items-start justify-between gap-2 px-3.5 pt-3.5 sm:px-5 sm:pt-5">
        {editing ? (
          <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <input autoFocus value={draft} maxLength={30} onChange={(e) => setDraft(e.target.value)} aria-label={`Rename ${label}`}
              onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }} onFocus={(e) => e.target.select()}
              className="field !h-8 min-w-0 flex-1 !rounded-lg !px-2.5 !text-sm" data-testid={`${testid}-name-input`} />
            <button type="submit" disabled={saving} aria-label="Save name" className="btn btn-brand btn-sm !h-8 !w-8 !px-0">✓</button>
            <button type="button" onClick={() => setEditing(false)} aria-label="Cancel renaming" className="btn btn-glass btn-sm !h-8 !w-8 !px-0">✕</button>
          </form>
        ) : onRename ? (
          <button type="button" onClick={start} title="Click to rename" data-testid={`${testid}-name`}
            className="-mx-1.5 -my-1 flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-xs font-medium leading-tight text-slate-500 transition hover:bg-slate-900/5 hover:text-slate-800 sm:text-sm">
            <span className="min-w-0 break-words">{label}</span>
            <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 opacity-0 transition group-hover:opacity-60" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              <path d="M11.3 2.7a1.6 1.6 0 0 1 2.3 2.3L6 12.6 3 13.4l.8-3z" strokeLinejoin="round" />
            </svg>
          </button>
        ) : (
          <p className="text-xs font-medium leading-tight text-slate-500 sm:text-sm" data-testid={`${testid}-name`}>{label}</p>
        )}
        {!editing && <span className={`mt-1 hidden h-2 w-8 shrink-0 rounded-full bg-gradient-to-r sm:block ${TONES[tone]}`} />}
      </div>
      <button type="button" onClick={onClick} aria-pressed={active} data-testid={`${testid}-tile`} aria-label={`${label}: ${value}${of !== undefined ? ` of ${of}` : ''} – view list`}
        className="block w-full rounded-b-[var(--radius-panel)] px-3.5 pb-3.5 pt-2 text-left focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-500/25 sm:px-5 sm:pb-5">
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="text-[26px] font-semibold leading-none tracking-tight tabular-nums text-slate-900 sm:text-[34px]" data-testid={testid}>{value}</span>
          {of !== undefined && <span className="text-sm text-slate-400 tabular-nums">/ {of}</span>}
        </span>
        <span className={`mt-2 hidden text-xs font-medium sm:block ${active ? 'text-slate-700' : 'text-slate-400 group-hover:text-slate-600'}`}>
          {active ? 'Showing in the list ↓' : 'View list →'}
        </span>
      </button>
    </div>
  );
}

function Registrations({ rows: polled, filter, filterLabel, labels, points, onShowAll, onRefresh, refreshing, loadedAt }: { rows: Participant[]; filter: Filter; filterLabel: string; labels: BoxLabels; points: ScanPoint[]; onShowAll: () => void; onRefresh?: (force?: boolean) => void; refreshing?: boolean; loadedAt?: string }) {
  const extra = points.filter((x) => x.id !== 'tshirt' && x.id !== 'certificate');
  const has = (id: string) => points.some((x) => x.id === id);
  const [q, setQ] = useState('');
  // Block / remove / hand-scan show at once (optimistic overlays); the 5 s auto-refresh and the
  // revision feed reconcile with the server, and overlays are forgotten once the server row shows them.
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [blockedNow, setBlockedNow] = useState<Map<string, boolean>>(new Map());
  const [scannedNow, setScannedNow] = useState<Map<string, Partial<Participant>>>(new Map());
  const rows = useMemo(
    () => polled.filter((r) => !gone.has(r.id)).map((r) => {
      let out = r;
      if (blockedNow.has(r.id)) out = { ...out, blockedAt: blockedNow.get(r.id) ? out.blockedAt ?? new Date().toISOString() : undefined };
      const s = scannedNow.get(r.id);
      if (s) out = { ...out, ...s };
      return out;
    }),
    [polled, gone, blockedNow, scannedNow],
  );
  useEffect(() => { // forget local changes once a refresh shows them
    const ids = new Set(polled.map((r) => r.id));
    setGone((g) => (g.size && [...g].some((id) => !ids.has(id)) ? new Set([...g].filter((id) => ids.has(id))) : g));
    setBlockedNow((m) => {
      if (!m.size) return m;
      const next = new Map([...m].filter(([id, b]) => { const r = polled.find((x) => x.id === id); return r && !!r.blockedAt !== b; }));
      return next.size === m.size ? m : next;
    });
    setScannedNow((m) => {
      if (!m.size) return m;
      const caught = (id: string, v: Partial<Participant>) => {
        const r = polled.find((x) => x.id === id);
        if (!r) return false;
        if (v.tshirtIssuedAt && !r.tshirtIssuedAt) return false;
        if (v.certificateIssuedAt && !r.certificateIssuedAt) return false;
        return true;
      };
      const next = new Map([...m].filter(([id, v]) => !caught(id, v)));
      return next.size === m.size ? m : next;
    });
  }, [polled]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [actErr, setActErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [creds, setCreds] = useState<(RunnerCredentials & { name: string }) | null>(null);
  async function newLogin(r: Participant) {
    if (r.username && !confirm(`Give ${r.name || r.barcode} a new password?\n\nTheir old password stops working and they are signed out on their phone.`)) return;
    setActErr('');
    try {
      setCreds({ ...(await data.resetRunnerLogin(r.id)), name: r.name });
    } catch (e) {
      setActErr((e as Error).message);
    }
  }
  async function handScan(r: Participant, point: 'tshirt' | 'certificate') {
    const what = point === 'tshirt' ? labels.tshirts : labels.certificates;
    if (!confirm(`Mark ${r.name || r.barcode} as ${what} now?\n\nSame as a volunteer scanning their QR code${point === 'tshirt' ? ' – they get their bib number' : ' – they get their certificate'}.`)) return;
    setActErr('');
    try {
      const res = await data.adminScan(r.id, point);
      if (res.color === 'red') setActErr(res.reason === 'entry-not-made' ? `${r.name}: check them in first.` : res.reason === 'blocked' ? `${r.name} is blocked.` : `${r.name}: ${'needs' in res ? `scan ${res.needs} first` : 'not possible'}.`);
      else {
        const patch: Partial<Participant> = point === 'tshirt' ? { tshirtIssuedAt: res.time } : { certificateIssuedAt: res.time };
        setScannedNow((m) => new Map([...m, [r.id, patch]])); // badge flips instantly; auto-refresh reconciles
      }
    } catch (e) {
      setActErr((e as Error).message);
    }
  }
  async function act(ids: string[], what: 'block' | 'unblock' | 'remove') {
    setBusy(true);
    setActErr('');
    try {
      if (what === 'remove') {
        await data.removeParticipants(ids);
        setGone((g) => new Set([...g, ...ids]));
      } else {
        await data.blockParticipants(ids, what === 'block');
        setBlockedNow((m) => new Map([...m, ...ids.map((id) => [id, what === 'block'] as [string, boolean])]));
      }
      setSelected((sel) => new Set([...sel].filter((id) => !ids.includes(id))));
      onRefresh?.(); // static list: reload once so the table matches the server
    } catch (e) {
      setActErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function confirmRemove(ids: string[]) {
    const one = ids.length === 1 ? rows.find((r) => r.id === ids[0]) : null;
    const everyone = ids.length > 1 && ids.length === rows.length;
    const warn = 'Their QR codes stop working and they leave every list. This cannot be undone.';
    if (everyone) {
      const typed = prompt(`Remove ALL ${ids.length} participants?\n\n${warn}\n\nType REMOVE to confirm.`);
      if (typed?.trim().toUpperCase() !== 'REMOVE') return;
    } else if (!confirm(one
      ? `Remove ${one.name || one.barcode}?\n\nTheir QR code stops working and they leave every list. This cannot be undone.`
      : `Remove ${ids.length} participants?\n\n${warn}`)) return;
    act(ids, 'remove');
  }
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const digits = s.replace(/\D/g, '');
    // a scan point's list: only the people scanned there, most recent first
    const when = (r: Participant) => (filter === 'all' ? r.submittedAt : pointDoneAt(r, filter));
    const sorted = rows.filter((r) => filter === 'all' || when(r)).sort((a, b) => (when(b) ?? '').localeCompare(when(a) ?? ''));
    let matched = !s ? sorted : sorted.filter((r) => r.name.toLowerCase().includes(s) || r.email.includes(s) || r.barcode.toLowerCase().includes(s) || (r.username ?? '').includes(s) || (digits && r.phone.includes(digits)) || (/^\d+$/.test(s) && String(r.printNumber ?? '') === s));
    if (s) {
      // searching one member of a group shows the whole group (primary ± companions)
      const keep = new Set(matched.map((r) => r.id));
      for (const r of matched) {
        if (r.primaryId) keep.add(r.primaryId);
        for (const cid of r.companionIds ?? []) keep.add(cid);
      }
      matched = sorted.filter((r) => keep.has(r.id));
    }
    // Group companions directly under their primary (in a full-list view): primary first,
    // then its companions in registration order — the QR column shows each person's own QR.
    if (filter !== 'all') return matched;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const emitted = new Set<string>();
    const grouped: Participant[] = [];
    const pushRow = (r: Participant) => { if (!emitted.has(r.id)) { emitted.add(r.id); grouped.push(r); } };
    for (const r of matched) {
      if (r.primaryId) {
        const primary = byId.get(r.primaryId);
        if (primary && matched.includes(primary)) {
          if (!emitted.has(primary.id)) {
            pushRow(primary);
            for (const cid of primary.companionIds ?? []) { const c = byId.get(cid); if (c && matched.includes(c)) pushRow(c); }
          }
          pushRow(r);
        } else pushRow(r);
      } else {
        pushRow(r);
        for (const cid of r.companionIds ?? []) { const c = byId.get(cid); if (c && matched.includes(c)) pushRow(c); }
      }
    }
    return grouped;
  }, [rows, q, filter]);

  // Big lists (thousands of people) are shown in pages of 300 so the page stays fast.
  const PAGE = 300;
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [q, filter]);
  const visible = filtered.slice(0, shown);
  return (
    <Card flush>
      {creds && <CredentialsDialog creds={creds} onClose={() => setCreds(null)} />}
      {filter !== 'all' && (
        <div className={`flex flex-wrap items-center gap-3 border-b divider px-4 py-2.5 text-sm ${filter === 'tshirt' ? 'bg-sky-50/70' : 'bg-brand-50/70'}`} data-testid="list-filter">
          <span className={`dot ${filter === 'tshirt' ? 'bg-sky-500' : 'bg-brand-500'}`} />
          <span className="min-w-0 flex-1 truncate">
            Showing <b className="font-semibold">{filterLabel}</b> · <span className="tabular-nums">{filtered.length} of {rows.length}</span>, latest first
          </span>
          <Button variant="glass" size="sm" onClick={onShowAll}>Show everyone</Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-b divider p-3 sm:p-4">
        <div className="relative min-w-[220px] flex-1">
          <svg className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
            <circle cx="9" cy="9" r="6" /><path d="m14 14 4 4" strokeLinecap="round" />
          </svg>
          <input placeholder="Search name, phone, username or bib…" value={q} onChange={(e) => setQ(e.target.value)} className="field pl-10" aria-label="Search registrations" />
        </div>
        {onRefresh && (
          <>
            <Button variant="glass" onClick={() => onRefresh(true)} disabled={refreshing} data-testid="registrations-refresh">{refreshing ? 'Refreshing…' : '↻ Refresh'}</Button>
            {loadedAt && <span className="text-xs text-slate-500" data-testid="registrations-loaded-at">Loaded {loadedAt}</span>}
          </>
        )}
        <Button variant="glass" onClick={() => exportCsv(filter === 'all' ? rows : filtered, extra)} data-testid="export-csv">Export Excel / CSV</Button>
        <Button variant="primary" onClick={() => window.open('/admin/print', '_blank')}>Print all QR codes</Button>
      </div>
      {actErr && <div className="border-b divider px-4 py-2.5"><Notice tone="error">{actErr}</Notice></div>}
      {selected.size > 0 && (
        <SelectionBar count={selected.size} total={filtered.length} busy={busy}
          allBlocked={[...selected].every((id) => rows.find((r) => r.id === id)?.blockedAt)}
          onBlock={() => act([...selected], 'block')} onUnblock={() => act([...selected], 'unblock')}
          onRemove={() => confirmRemove([...selected])} onClear={() => setSelected(new Set())} />
      )}
      <div className="max-h-[70vh] overflow-auto">
        <table className="table min-w-[1150px] table-fixed">
          <colgroup>
            <col className="w-[48px]" /><col className="w-[22%]" /><col className="w-[136px]" /><col className="w-[224px]" /><col className="w-[272px]" /><col />
          </colgroup>
          <thead>
            <tr>
              <th className="!pr-0">
                <Check label={`Select all ${filtered.length} shown`} testid="select-all"
                  checked={filtered.length > 0 && filtered.every((r) => selected.has(r.id))}
                  mixed={filtered.some((r) => selected.has(r.id)) && !filtered.every((r) => selected.has(r.id))}
                  onChange={(on) => setSelected(on ? new Set(filtered.map((r) => r.id)) : new Set())} />
              </th>
              <th>Name</th>
              <th>Ph. Number</th>
              <th>QR code</th>
              <th>Runner login</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.id} data-testid="participant-row" data-barcode={r.barcode} data-blocked={!!r.blockedAt}
                className={`${selected.has(r.id) ? '!bg-brand-50/60' : ''} ${r.blockedAt ? '[&>td:nth-child(n+3)]:opacity-55' : ''}`}>
                <td className="!pr-0">
                  <Check label={`Select ${r.name || r.barcode}`} testid="select-row" checked={selected.has(r.id)}
                    onChange={(on) => setSelected((sel) => { const n = new Set(sel); if (on) n.add(r.id); else n.delete(r.id); return n; })} />
                </td>
                <td className={`relative ${r.primaryId ? 'pl-6' : ''}`}>
                  <div className="flex min-w-0 items-center gap-1.5 pr-8">
                    {r.primaryId && <span className="pill pill-on shrink-0 !px-2 !py-0 text-[11px]" title="Extra person registered with the row above">+1</span>}
                    <span className="truncate font-semibold text-slate-900" title={r.name}>{r.name || <Blank />}</span>
                    {r.printNumber && <span className="pill pill-off shrink-0 !px-2 !py-0 font-mono text-[11px] tabular-nums" data-testid="print-number" title="Print number (only printed on labels)">#{r.printNumber}</span>}
                    {r.blockedAt && <span className="pill shrink-0 bg-red-100/90 !px-2 !py-0 text-[11px] text-red-700" data-testid="blocked-pill" title={`Blocked ${fmtDateTime(r.blockedAt)}${r.blockedBy ? ` by ${r.blockedBy}` : ''}`}>Blocked</span>}
                  </div>
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 !opacity-100">
                    <RowMenu blocked={!!r.blockedAt} busy={busy} onBlock={() => act([r.id], r.blockedAt ? 'unblock' : 'block')} onRemove={() => confirmRemove([r.id])}
                      extra={[
                        ...(has('tshirt') && !r.tshirtIssuedAt && !r.blockedAt ? [{ label: `Mark ${labels.tshirts}`, testid: 'row-checkin', onClick: () => handScan(r, 'tshirt') }] : []),
                        ...(has('certificate') && r.tshirtIssuedAt && !r.certificateIssuedAt && !r.blockedAt ? [{ label: `Mark ${labels.certificates}`, testid: 'row-checkout', onClick: () => handScan(r, 'certificate') }] : []),
                      ]} />
                  </div>
                  <div className="mt-0.5 truncate text-xs text-slate-500" data-testid="row-details" title={[r.tshirtSize && `Size ${r.tshirtSize}`, r.age !== undefined && `Age ${r.age}`, r.gender, r.email].filter(Boolean).join(' · ')}>
                    {[r.tshirtSize && `Size ${r.tshirtSize}`, r.age !== undefined && `Age ${r.age}`, r.gender, !r.dob && r.email].filter(Boolean).join(' · ') || '—'}
                  </div>
                </td>
                <td className="whitespace-nowrap">
                  <div className="font-mono text-[13px] tabular-nums">{r.phone || <Blank />}</div>
                  {r.emergencyPhone && <div className="mt-0.5 truncate text-[11px] text-slate-500" title={`Emergency: ${r.emergencyName} ${r.emergencyPhone}`}>SOS: {r.emergencyName} · <span className="font-mono">{r.emergencyPhone}</span></div>}
                </td>
                <td>
                  <div className="inline-flex rounded-lg bg-white px-1.5 py-1 shadow-[inset_0_0_0_1px_rgb(15_23_42/0.06)] [&_svg]:block [&_svg]:h-[58px] [&_svg]:w-auto [&_svg]:max-w-[196px]">
                    <QrCode value={r.barcode} name={r.name} height={40} width={1.4} fontSize={12} />
                  </div>
                </td>
                <td data-testid="runner-login-cell">
                  {r.username ? <div className="truncate font-mono text-[13px] font-semibold text-slate-800" data-testid="row-username">{r.username}</div> : <div className="text-xs text-slate-400">No login yet</div>}
                  <button type="button" className={`liquid mt-1.5 !h-6 !px-2 !text-[11px] ${r.username ? '' : 'liquid-brand'}`} data-testid="row-new-login" onClick={() => newLogin(r)}>
                    {r.username ? 'New password' : 'Create login'}
                  </button>
                </td>
                <td>
                  <div className="flex min-w-0 flex-col items-start gap-1.5">
                    {has('tshirt') && (
                      <div className="flex max-w-full flex-wrap items-center gap-1.5">
                        <Badge kind="t-shirt" on={!!r.tshirtIssuedAt} label={labels.tshirts} at={r.tshirtIssuedAt} by={r.tshirtIssuedBy} />
                      </div>
                    )}
                    {has('certificate') && (
                      <div className="flex max-w-full flex-wrap items-center gap-1.5">
                        <Badge kind="certificate" on={!!r.certificateIssuedAt} label={labels.certificates} at={r.certificateIssuedAt} by={r.certificateIssuedBy} />
                      </div>
                    )}
                    {extra.map((pt) => (
                      <div key={pt.id} className="flex max-w-full flex-wrap items-center gap-1.5">
                        <Badge kind={`point-${pt.id}`} on={!!r.stamps?.[pt.id]} label={pt.name} at={r.stamps?.[pt.id]?.at} by={r.stamps?.[pt.id]?.by} />
                      </div>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length > shown && (
              <tr><td colSpan={6} className="!py-4 text-center">
                <Button variant="glass" size="sm" data-testid="show-more" onClick={() => setShown((n) => n + PAGE)}>
                  Show {Math.min(PAGE, filtered.length - shown)} more · {filtered.length - shown} not shown
                </Button>
                <span className="ml-2 text-xs text-slate-500">or search to find someone</span>
              </td></tr>
            )}
            {!filtered.length && <tr><td colSpan={6} className="!py-12 text-center text-slate-500">{q ? `No one matches “${q}”` : filter === 'tshirt' ? 'No T-shirts issued yet' : filter === 'certificate' ? 'No certificates issued yet' : filter !== 'all' ? `No one scanned at ${filterLabel} yet` : 'No registrations yet'}</td></tr>}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** A runner's new login, to read out or copy for them (help desk). */
function CredentialsDialog({ creds, onClose }: { creds: RunnerCredentials & { name: string }; onClose: () => void }) {
  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/30 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="glass w-full max-w-[400px] !bg-white/90 p-6" role="dialog" aria-label="New login" data-testid="credentials-dialog" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold">Login for {creds.name || 'this runner'}</h2>
        <p className="mb-4 mt-0.5 text-sm text-slate-500">Give these to the runner. The password is shown only now.</p>
        <Suspense fallback={<p className="py-6 text-center text-slate-500" role="status">Loading…</p>}><Credentials username={creds.username} password={creds.password} /></Suspense>
        <Button variant="glass" block className="mt-3" onClick={onClose}>Done</Button>
      </div>
    </div>,
    document.body,
  );
}

/** Round glass checkbox (supports the "some selected" state). */
function Check({ checked, mixed, onChange, label, testid }: { checked: boolean; mixed?: boolean; onChange: (on: boolean) => void; label: string; testid: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={mixed ? 'mixed' : checked} aria-label={label} title={label} data-testid={testid}
      onClick={() => onChange(mixed ? true : !checked)}
      className={`grid h-5 w-5 place-items-center rounded-md border transition focus-visible:ring-4 focus-visible:ring-brand-500/25 ${checked || mixed ? 'border-brand-600 bg-brand-600 text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.25)]' : 'border-slate-900/15 bg-white/80 hover:border-slate-900/30'}`}>
      {checked && !mixed && <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="m2.5 6.2 2.3 2.3 4.7-5" strokeLinecap="round" strokeLinejoin="round" /></svg>}
      {mixed && <span className="h-0.5 w-2.5 rounded bg-white" />}
    </button>
  );
}

/** Appears when rows are ticked: act on all of them at once. */
function SelectionBar({ count, total, busy, allBlocked, onBlock, onUnblock, onRemove, onClear }: {
  count: number; total: number; busy: boolean; allBlocked?: boolean; onBlock?: () => void; onUnblock?: () => void; onRemove: () => void; onClear: () => void;
}) {
  return (
    <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b divider bg-white/70 px-4 py-2.5 backdrop-blur-2xl" data-testid="selection-bar">
      <span className="pill pill-on tabular-nums" data-testid="selection-count">{count} selected</span>
      {count === total && total > 1 && <span className="text-xs text-slate-500">everyone shown</span>}
      <span className="mx-1 hidden h-5 w-px bg-slate-900/10 sm:block" />
      {onBlock && !allBlocked && <Button size="sm" variant="glass" disabled={busy} data-testid="bulk-block" onClick={onBlock}>Block</Button>}
      {onUnblock && <Button size="sm" variant="glass" disabled={busy} data-testid="bulk-unblock" onClick={onUnblock}>Unblock</Button>}
      <Button size="sm" variant="danger" disabled={busy} data-testid="bulk-remove" onClick={onRemove}>Remove{count > 1 ? ` ${count}` : ''}</Button>
      <Button size="sm" variant="ghost" className="ml-auto" onClick={onClear}>Clear</Button>
    </div>
  );
}

/** ⋯ menu on each row: Block / Unblock, Remove. */
type MenuItem = { label: string; testid: string; onClick: () => void };
function RowMenu({ blocked, busy, onBlock, onRemove, extra = [] }: { blocked?: boolean; busy: boolean; onBlock?: () => void; onRemove: () => void; extra?: MenuItem[] }) {
  // Fixed position next to the button, so the table's scroll area never cuts the menu off.
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const open = !!pos;
  const place = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return setPos(null);
    const h = (onBlock ? 96 : 52) + extra.length * 40;
    const up = window.innerHeight - r.bottom < h + 14;
    setPos({ top: up ? r.top - h : r.bottom + 4, right: window.innerWidth - r.right });
  };
  const setOpen = (v: boolean) => (v ? place() : setPos(null));
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : e.type !== 'mousedown' || !(ref.current?.contains(e.target as Node) || menuRef.current?.contains(e.target as Node))) setPos(null);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    window.addEventListener('scroll', place, true); // follow the button while scrolling
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);
  const item = 'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium transition hover:bg-slate-900/5 disabled:opacity-45';
  return (
    <div className="relative inline-block" ref={ref}>
      <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} data-testid="row-menu" onClick={() => setOpen(!open)}
        className="btn btn-ghost btn-sm !h-8 !w-8 !px-0 text-lg leading-none">⋯</button>
      {open && createPortal( // outside the glass card, which would otherwise clip it
        <div role="menu" ref={menuRef} style={{ position: 'fixed', top: pos!.top, right: pos!.right }} className="glass z-50 w-56 !rounded-xl p-1.5 text-left">
          {extra.map((it) => (
            <button key={it.testid} role="menuitem" type="button" disabled={busy} data-testid={it.testid} className={`${item} text-slate-700`}
              onClick={() => { setOpen(false); it.onClick(); }}>
              <span className="dot !h-2 !w-2 bg-sky-500" />{it.label}
            </button>
          ))}
          {onBlock && (
            <button role="menuitem" type="button" disabled={busy} data-testid={blocked ? 'row-unblock' : 'row-block'} className={`${item} text-slate-700`}
              onClick={() => { setOpen(false); onBlock(); }}>
              <span className={`dot !h-2 !w-2 ${blocked ? 'bg-brand-500' : 'bg-amber-500'}`} />{blocked ? 'Unblock' : 'Block'}
            </button>
          )}
          <button role="menuitem" type="button" disabled={busy} data-testid="row-remove" className={`${item} text-red-600 hover:!bg-red-50`}
            onClick={() => { setOpen(false); onRemove(); }}>
            <span className="dot !h-2 !w-2 bg-red-500" />Remove…
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}

const Blank = () => <span className="text-slate-400">—</span>;

/** Status pill – uses the box names from the totals (e.g. "Entry · 02 Dec, 05:30 · volunteer1"). Wraps instead of cutting off. */
function Badge({ kind, on, label, at, by }: { kind: string; on: boolean; label: string; at?: string; by?: string }) {
  return (
    <span className={`inline-flex max-w-full items-start gap-1.5 rounded-xl px-2.5 py-1 text-xs font-medium leading-snug ${on ? 'pill-on' : 'pill-off'}`}
      data-testid={`badge-${kind}`} data-on={on}>
      <span className={`dot mt-[5px] !h-1.5 !w-1.5 ${on ? 'bg-brand-500' : 'bg-slate-300'}`} />
      <span className="min-w-0 break-words">
        <b className="font-semibold">{label}</b>
        {on ? <> · <span className="tabular-nums">{fmtDateTime(at)}</span>{by ? ` · ${by}` : ''}</> : ' · not yet'}
      </span>
    </span>
  );
}

function Duplicates({ rows: polled, onRefresh, refreshing, loadedAt }: { rows: DuplicateLog[]; onRefresh?: (force?: boolean) => void; refreshing?: boolean; loadedAt?: string }) {
  // Removed entries disappear at once; Refresh reloads the static list.
  const [gone, setGone] = useState<Set<string>>(new Set());
  const rows = polled.filter((d) => !d.id || !gone.has(d.id));
  const sorted = [...rows].sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ids = sorted.map((d) => d.id).filter((x): x is string => !!x);
  async function remove(list: string[]) {
    const one = list.length === 1 ? sorted.find((d) => d.id === list[0]) : null;
    const note = 'Only the duplicate entry is removed – registrations stay as they are.';
    if (list.length > 1 && list.length === ids.length) {
      const typed = prompt(`Remove ALL ${list.length} duplicate entries?\n\n${note}\n\nType REMOVE to confirm.`);
      if (typed?.trim().toUpperCase() !== 'REMOVE') return;
    } else if (!confirm(one ? `Remove the duplicate entry for ${one.name || one.email || one.phone || 'this person'}?\n\n${note}` : `Remove ${list.length} duplicate entries?\n\n${note}`)) return;
    setBusy(true);
    setErr('');
    try {
      await data.removeDuplicates(list);
      setGone((g) => new Set([...g, ...list]));
      setSelected((sel) => new Set([...sel].filter((id) => !list.includes(id))));
      onRefresh?.();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card flush>
      <div className="border-b divider px-5 py-4">
        <SectionTitle title="Duplicate attempts" sub="Form entries ignored because the phone number was already registered – no second registration. They were told to log in or use Forgot password."
          right={onRefresh ? (<span className="flex items-center gap-2"><Button variant="glass" size="sm" onClick={() => onRefresh(true)} disabled={refreshing} data-testid="duplicates-refresh">{refreshing ? 'Refreshing…' : '↻ Refresh'}</Button>{loadedAt && <span className="text-xs text-slate-500" data-testid="duplicates-loaded-at">Loaded {loadedAt}</span>}</span>) : undefined} />
      </div>
      {err && <div className="border-b divider px-4 py-2.5"><Notice tone="error">{err}</Notice></div>}
      {selected.size > 0 && (
        <SelectionBar count={selected.size} total={ids.length} busy={busy} onRemove={() => remove([...selected])} onClear={() => setSelected(new Set())} />
      )}
      <div className="max-h-[70vh] overflow-auto">
        <table className="table min-w-[880px] table-fixed">
          <colgroup><col className="w-[48px]" /><col className="w-[30%]" /><col className="w-[26%]" /><col className="w-[140px]" /><col /></colgroup>
          <thead><tr>
            <th className="!pr-0">
              <Check label={`Select all ${ids.length} duplicate entries`} testid="dup-select-all"
                checked={ids.length > 0 && ids.every((id) => selected.has(id))}
                mixed={ids.some((id) => selected.has(id)) && !ids.every((id) => selected.has(id))}
                onChange={(on) => setSelected(on ? new Set(ids) : new Set())} />
            </th>
            <th>Name</th><th>Email</th><th>Phone</th><th>Attempted at</th>
          </tr></thead>
          <tbody>
            {sorted.map((d, i) => (
              <tr key={d.id ?? i} data-testid="duplicate-row" data-id={d.id} className={d.id && selected.has(d.id) ? '!bg-brand-50/60' : ''}>
                <td className="!pr-0">
                  {d.id && <Check label={`Select ${d.name || d.email || d.phone}`} testid="dup-select-row" checked={selected.has(d.id)}
                    onChange={(on) => setSelected((sel) => { const n = new Set(sel); if (on) n.add(d.id!); else n.delete(d.id!); return n; })} />}
                </td>
                <td className="relative">
                  <div className="truncate pr-8 font-medium">{d.name || <Blank />}</div>
                  {d.id && <div className="absolute right-2 top-1/2 -translate-y-1/2"><RowMenu busy={busy} onRemove={() => remove([d.id!])} /></div>}
                </td>
                <td className="truncate">{d.email || <Blank />}</td>
                <td className="whitespace-nowrap font-mono text-[13px] tabular-nums">{d.phone || <Blank />}</td>
                <td className="whitespace-nowrap tabular-nums text-slate-600">{fmtDateTime(d.attemptedAt)}</td>
              </tr>
            ))}
            {!sorted.length && <tr><td colSpan={5} className="!py-12 text-center text-slate-500">No duplicate attempts</td></tr>}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

type AccountApi = {
  list: () => Promise<VolunteerUser[]>;
  create: (u: string, p: string) => Promise<VolunteerUser>;
  setDisabled: (id: string, d: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

/** Shared by the Volunteers and Admin Reg tabs: list, create, enable/disable, and remove (disabled only). */
function Accounts({ kind, api, title, sub, createTitle, createSub, minPassword, testid, onChange }: {
  kind: string; api: AccountApi; title: string; sub: string; createTitle: string; createSub: string; minPassword: number; testid: string; onChange?: () => void;
}) {
  const [list, setList] = useState<VolunteerUser[]>([]);
  const [form, setForm] = useState({ username: '', password: '' });
  const [err, setErr] = useState('');
  const [rowErr, setRowErr] = useState<{ id: string; text: string } | null>(null);
  const load = () => api.list().then((l) => { setList(l); onChange?.(); }, (e) => setErr(e.message));
  useEffect(() => {
    load();
    // Live: accounts created/disabled/removed in any session appear here at once.
    return data.subscribePublicChanges(load);
  }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    setErr('');
    try {
      await api.create(form.username, form.password);
      setForm({ username: '', password: '' });
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  async function act(id: string, fn: () => Promise<void>, optimisticRemove = false) {
    setRowErr(null);
    const snapshot = list;
    if (optimisticRemove) setList((all) => all.filter((u) => u.id !== id)); // gone from the table instantly
    try {
      await fn();
    } catch (e) {
      if (optimisticRemove) setList(snapshot); // server refused: put the row back with the error
      setRowErr({ id, text: (e as Error).message });
    }
    load();
  }
  const active = list.filter((a) => !a.disabled).length;

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
      <Card flush>
        <div className="border-b divider px-5 py-4"><SectionTitle title={title} sub={sub} right={<span className="pill pill-off tabular-nums">{active} active · {list.length} total</span>} /></div>
        <table className="table">
          <colgroup><col /><col className="w-[120px]" /><col className="w-[200px]" /></colgroup>
          <thead><tr><th>Username</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
          <tbody>
            {list.map((u) => (
              <tr key={u.id} data-testid={`${testid}-row`} data-username={u.username}>
                <td>
                  <span className="font-mono text-[13px]">{u.username}</span>
                  {u.isYou && <span className="pill pill-off ml-2 !py-0 !text-[11px]">you</span>}
                  {rowErr?.id === u.id && <p className="mt-1 text-xs text-red-600" data-testid={`${testid}-error`}>{rowErr.text}</p>}
                </td>
                <td><span className={`pill ${u.disabled ? 'bg-red-50 text-red-700' : 'pill-on'}`}>{u.disabled ? 'Disabled' : 'Active'}</span></td>
                <td>
                  <div className="flex justify-end gap-1.5">
                    {u.disabled && !u.isYou && (
                      <Button variant="ghost" size="sm" className="!text-red-600 hover:!bg-red-50"
                        onClick={() => { if (confirm(`Remove ${kind} "${u.username}" for good?\n\nThey can never sign in with this account again. This can't be undone.`)) act(u.id, () => api.remove(u.id), true); }}>
                        Remove
                      </Button>
                    )}
                    {!u.isYou && (
                      <Button variant={u.disabled ? 'soft-brand' : 'glass'} size="sm" onClick={() => act(u.id, () => api.setDisabled(u.id, !u.disabled))}>
                        {u.disabled ? 'Enable' : 'Disable'}
                      </Button>
                    )}
                    {u.isYou && <span className="text-xs text-slate-400">signed in</span>}
                  </div>
                </td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={3} className="!py-10 text-center text-slate-500">No {kind} accounts yet</td></tr>}
          </tbody>
        </table>
      </Card>
      <Card>
        <SectionTitle title={createTitle} sub={createSub} />
        <form onSubmit={create} className="space-y-4">
          <Input label="Username" autoCapitalize="none" autoCorrect="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required />
          <Input label="Password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={minPassword} hint={`At least ${minPassword} characters.`} />
          {err && <Notice tone="error">{err}</Notice>}
          <Button block>Create</Button>
        </form>
      </Card>
    </div>
  );
}

function Vendors() {
  return (
    <Accounts kind="vendor" testid="vendor" minPassword={6}
      api={{ list: () => data.listVendors(), create: (u, p) => data.createVendor(u, p), setDisabled: (id, d) => data.setVendorDisabled(id, d), remove: (id) => data.removeVendor(id) }}
      title="Vendor accounts" sub="Only these accounts can sign in to the vendor page, to see Cash on Delivery orders for items linked to their username in Scratch cards."
      createTitle="Create vendor account" createSub="Share the username and password with the vendor. Then link their username to items in the Scratch cards tab." />
  );
}

function Volunteers() {
  const [version, setVersion] = useState(0); // an account was added / changed: refresh the activity at once
  return (
  <div className="space-y-4">
    <Accounts kind="volunteer" testid="volunteer" minPassword={6} onChange={() => setVersion((v) => v + 1)}
      api={{ list: () => data.listVolunteers(), create: (u, p) => data.createVolunteer(u, p), setDisabled: (id, d) => data.setVolunteerDisabled(id, d), remove: (id) => data.removeVolunteer(id) }}
      title="Volunteer accounts" sub="Only these accounts can sign in to the volunteer scanner. Volunteers never see the participant list."
      createTitle="Create volunteer account" createSub="Share the username and password with the volunteer." />
    <VolunteerActivityCard version={version} />
  </div>
  );
}

/** Bottom of the Volunteers tab: how many volunteers are present, and the check-ins / check-outs each one made. Live (revision feed + 5 s safety poll). */
function VolunteerActivityCard({ version }: { version: number }) {
  const [a, setA] = useState<VolunteerActivity | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(() => localStorage.getItem('runpass.volunteerActivity') !== 'closed');
  useEffect(() => {
    const load = () => data.getVolunteerActivity().then((r) => { setA(r); setErr(''); }, (e) => setErr(e.message));
    load();
    const off = data.subscribePublicChanges(load);
    const t = setInterval(load, 5000);
    return () => { off(); clearInterval(t); };
  }, [version]);
  const toggle = () => { localStorage.setItem('runpass.volunteerActivity', open ? 'closed' : 'open'); setOpen(!open); };
  const [busy, setBusy] = useState(false);
  async function clear(undo: boolean) {
    if (!undo && !confirm('Clear volunteer activity?\n\nThe counts start again from 0 now. Registrations, check-ins and the scan log are not changed – you can bring the old counts back with "Show all again".')) return;
    setBusy(true);
    try { setA(await data.clearVolunteerActivity(undo)); setErr(''); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const tiles = a && [
    { label: 'Volunteers present', value: a.present, of: a.total, testid: 'activity-present' },
    { label: 'Check-ins', value: a.checkins, testid: 'activity-checkins' },
    { label: 'Check-outs', value: a.checkouts, testid: 'activity-checkouts' },
    ...(a.others ? [{ label: 'Other scan points', value: a.others, testid: 'activity-others' }] : []),
  ];
  return (
    <Card flush data-testid="volunteer-activity">
      <button type="button" onClick={toggle} aria-expanded={open} data-testid="activity-toggle"
        className="flex w-full items-center gap-3 px-5 py-4 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-[17px] font-semibold text-slate-900">Volunteer activity</span>
          <span className="block text-sm text-slate-500">Who turned up, and how many check-ins and check-outs each volunteer made.</span>
        </span>
        {a && !open && <span className="pill pill-off tabular-nums">{a.present} present · {a.checkins} in · {a.checkouts} out</span>}
        <span className={`text-slate-400 transition ${open ? 'rotate-180' : ''}`}>▾</span>
      </button>
      {open && (
        <div className="border-t divider px-5 pb-5 pt-4">
          {err && <Notice tone="error">{err}</Notice>}
          {!a && !err && <p className="text-sm text-slate-500">Loading…</p>}
          {a && tiles && (
            <>
              <div className={`grid gap-3 ${tiles.length > 3 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
                {tiles.map((t) => (
                  <div key={t.label} className="rounded-2xl bg-slate-900/[0.035] px-4 py-3">
                    <div className="text-xs text-slate-500">{t.label}</div>
                    <div className="mt-0.5 text-2xl font-semibold tabular-nums text-slate-900" data-testid={t.testid}>
                      {t.value}{t.of !== undefined && <span className="text-base font-normal text-slate-400"> / {t.of}</span>}
                    </div>
                  </div>
                ))}
              </div>
              <table className="table mt-4">
                <thead><tr><th>Volunteer</th><th className="text-right">Check-ins</th><th className="text-right">Check-outs</th>{a.others > 0 && <th className="text-right">Other points</th>}<th className="hidden sm:table-cell">Last scan</th></tr></thead>
                <tbody>
                  {a.rows.map((r) => (
                    <tr key={r.username} data-testid="activity-row" data-username={r.username}>
                      <td>
                        <span className={`mr-2 inline-block h-2 w-2 rounded-full ${r.present ? 'bg-emerald-500' : 'bg-slate-300'}`} title={r.present ? 'Present' : 'Not seen yet'} />
                        <span className="font-mono text-[13px]">{r.username}</span>
                        {r.account !== 'volunteer' && <span className="pill pill-off ml-2 !py-0 !text-[11px]">{r.account}</span>}
                        {!r.present && <span className="ml-2 text-xs text-slate-400">not seen yet</span>}
                      </td>
                      <td className="text-right tabular-nums" data-testid="activity-row-in">{r.checkins}</td>
                      <td className="text-right tabular-nums" data-testid="activity-row-out">{r.checkouts}</td>
                      {a.others > 0 && <td className="text-right tabular-nums" data-testid="activity-row-others">{r.others ?? 0}</td>}
                      <td className="hidden text-sm text-slate-500 sm:table-cell">{r.lastScanAt ? fmtDateTime(r.lastScanAt) : '–'}</td>
                    </tr>
                  ))}
                  {!a.rows.length && <tr><td colSpan={4} className="!py-8 text-center text-slate-500">No volunteers yet</td></tr>}
                </tbody>
              </table>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                <p className="flex-1 text-xs text-slate-400" data-testid="activity-since">
                  {a.clearedAt ? <>Counting since <b className="font-medium text-slate-600">{fmtDateTime(a.clearedAt)}</b> (cleared). </> : null}
                  Present = signed in to the scanner or made a scan. Only successful (green) scans are counted.
                </p>
                {a.clearedAt && <Button variant="ghost" size="sm" disabled={busy} onClick={() => clear(true)} data-testid="activity-unclear">Show all again</Button>}
                <Button variant="glass" size="sm" disabled={busy} onClick={() => clear(false)} data-testid="activity-clear">Clear</Button>
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

const AdminReg = () => (
  <Accounts kind="admin" testid="admin" minPassword={8}
    api={{ list: () => data.listAdmins(), create: (u, p) => data.createAdmin(u, p), setDisabled: (id, d) => data.setAdminDisabled(id, d), remove: (id) => data.removeAdmin(id) }}
    title="Admin accounts" sub="Only these accounts can sign in to Admin. You can't disable or remove yourself or the last active admin."
    createTitle="Create admin account" createSub="Admins can see everything and change all settings." />
);

function exportCsv(rows: Participant[], extra: ScanPoint[] = []) {
  const cols = ['name', 'phone', 'dob', 'age', 'tshirtSize', 'gender', 'emergencyName', 'emergencyPhone', 'username', 'email', 'barcode', 'printNumber', 'link', 'submittedAt', 'tshirtIssuedAt', 'tshirtIssuedBy', 'certificateIssuedAt', 'certificateIssuedBy', 'backedUpAt'] as const;
  // one "at" and one "by" column for every added scan point
  const extraHead = extra.flatMap((pt) => [`${pt.name} at`, `${pt.name} by`]);
  const extraCells = (r: Participant) => extra.flatMap((pt) => [r.stamps?.[pt.id]?.at, r.stamps?.[pt.id]?.by]);
  const cell = (v: unknown) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // avoid spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  const head: Record<string, string> = { printNumber: 'bib', dob: 'dateOfBirth', backedUpAt: 'inGoogleSheetAt' };
  const lines = [[...cols.map((c) => head[c] ?? c), ...extraHead.map(cell)].join(','), ...rows.map((r) => [...cols.map((c) => cell(c === 'link' ? passLink(r.barcode) : r[c])), ...extraCells(r).map(cell)].join(','))];
  const url = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })); // BOM: Excel reads Tamil names right
  const a = document.createElement('a');
  a.href = url;
  a.download = `runpass-registrations-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
