import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { data } from '../data/index.ts';
import { ApiError } from '../data/MockDataService.ts';
import { useSession } from '../useSession.ts';
import { DEFAULT_BOX_LABELS, type BoxLabels, type DuplicateLog, type Participant, type RunnerCredentials, type ScanPoint, type VolunteerActivity, type VolunteerUser } from '../../shared/types.ts';
import { LoginForm } from '../components/LoginForm.tsx';
import { PasswordField } from '../components/fields.tsx';
const ScanPointsEditor = lazy(() => import('./AdminScanPoints.tsx').then((m) => ({ default: m.ScanPointsEditor })));
const ShareLink = lazy(() => import('./AdminShare.tsx').then((m) => ({ default: m.ShareLink })));
const Printer = lazy(() => import('./AdminPrinter.tsx').then((m) => ({ default: m.Printer })));
const Advertisements = lazy(() => import('./AdminAdvertisements.tsx'));
const AdminScratch = lazy(() => import('./AdminScratch.tsx'));
const AdminMessages = lazy(() => import('./AdminMessages.tsx'));
const AdminCertificate = lazy(() => import('./AdminCertificate.tsx'));
import { pointDoneAt } from '../scanPoints.ts';
import { RegForm } from './AdminRegForm.tsx';
const Credentials = lazy(() => import('../components/runner.tsx').then((m) => ({ default: m.Credentials })));
import { QrCode } from '../components/QrCode.tsx';
import { Icon, type IconName } from '../components/icons.tsx';
import { Button, Card, Input, Logo, LogoMark, Notice, SectionTitle, Splash, fmtClock, fmtDateTime, fmtDay } from '../components/ui.tsx';
import { fmtRunTime, runTime, type RunTime } from '../../shared/runTime.ts';

/** 'all' = everyone; otherwise a scan point's id – the people scanned there ('tshirt', 'certificate', or an added point). */
type Filter = string;
const ALL_LABEL = 'All registrations';
type Tab = 'registrations' | 'duplicates' | 'reg form' | 'certificate' | 'messages' | 'printer' | 'scan points' | 'volunteers' | 'vendors' | 'admin reg' | 'share link' | 'scratch cards' | 'advertisements';
/** The menu, grouped by what the organiser is doing. The ids are the page addresses (?tab=…) and stay as they always were. */
const MENU: { title: string; items: { id: Tab; label: string; icon: IconName }[] }[] = [
  { title: 'Runners', items: [{ id: 'registrations', label: 'Registrations', icon: 'users' }, { id: 'duplicates', label: 'Duplicates', icon: 'copy' }] },
  { title: 'Set up', items: [{ id: 'reg form', label: 'Registration form', icon: 'form' }, { id: 'certificate', label: 'Certificate', icon: 'medal' }, { id: 'messages', label: 'Messages', icon: 'message' }, { id: 'printer', label: 'Printer', icon: 'printer' }, { id: 'scan points', label: 'Scan points', icon: 'scan' }] },
  { title: 'People', items: [{ id: 'volunteers', label: 'Volunteers', icon: 'shirt' }, { id: 'vendors', label: 'Vendors', icon: 'store' }, { id: 'admin reg', label: 'Admins', icon: 'lock' }] },
  { title: 'Share', items: [{ id: 'share link', label: 'Share links', icon: 'link' }, { id: 'scratch cards', label: 'Scratch cards', icon: 'gift' }, { id: 'advertisements', label: 'Advertisements', icon: 'megaphone' }] },
];
const TABS: Tab[] = MENU.flatMap((g) => g.items.map((i) => i.id));
const DEFAULT_POINTS: ScanPoint[] = [{ id: 'tshirt', name: DEFAULT_BOX_LABELS.tshirts }, { id: 'certificate', name: DEFAULT_BOX_LABELS.certificates, after: 'tshirt' }];
// the two built-in points keep their old list addresses (?list=tshirts / ?list=certificates)
const LIST_PARAM: Record<string, string> = { tshirt: 'tshirts', certificate: 'certificates' };
const passLink = (b: string) => `${location.origin}/pass/${b}`;

export default function Admin() {
  const [user, setUser] = useSession('admin');
  if (user === undefined) return <Splash />;
  if (!user || user.role !== 'admin') return (
    <LoginForm portal="admin" title="RunPass Admin" onDone={setUser}
      footer={(
        <div className="text-center">
          <p className="text-base text-ink-2">Are you a volunteer or a vendor?</p>
          <div className="mt-2 grid gap-3">
            <Link to="/volunteer/login" data-testid="login-as-volunteer" className="btn btn-outline">Login as Volunteer</Link>
            <Link to="/vendor/login" data-testid="login-as-vendor" className="btn btn-outline">Login as Vendor</Link>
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
  const pointsSaved = useRef(0); // a list that was asked for before the last save is old news
  const loadPoints = () => { const n = pointsSaved.current; return data.getScanPoints().then((l) => { if (n === pointsSaved.current) setPoints(l); }, () => {}); };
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

  const [menu, setMenu] = useState(false); // the side menu on a phone
  const [account, setAccount] = useState(false);
  const label = MENU.flatMap((g) => g.items).find((i) => i.id === tab)!.label;

  return (
    <div className="dense lg:grid lg:min-h-dvh lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <header className="cloth sticky top-0 z-30 flex items-center gap-2 px-3 py-2 lg:hidden" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top, 0px))' }}>
        <button type="button" className="btn btn-cloth !px-3" aria-expanded={menu} aria-controls="admin-menu" onClick={() => setMenu(!menu)} data-testid="admin-menu-button"><Icon name={menu ? 'x' : 'menu'} />Menu</button>
        <p className="min-w-0 flex-1 truncate text-lg font-bold">{label}</p>
        <LogoMark />
      </header>
      {menu && <div className="fixed inset-0 z-30 bg-[#0b0f2a]/60 lg:hidden" onClick={() => setMenu(false)} aria-hidden />}
      <aside id="admin-menu" className={`${menu ? 'fixed inset-y-0 left-0 z-40 w-[min(19rem,85vw)] overflow-y-auto' : 'hidden'} border-r border-line bg-paper lg:sticky lg:top-0 lg:block lg:h-dvh lg:w-auto lg:overflow-y-auto`}>
        <div className="flex min-h-full flex-col px-3 pt-3">
          <div className="hidden px-2 pb-4 pt-2 lg:block"><Logo /></div>
          <nav aria-label="Admin sections" className="flex-1 space-y-3">
            {MENU.map((g) => (
              <div key={g.title}>
                <p className="px-3 pb-1 text-sm font-semibold text-ink-3">{g.title}</p>
                {g.items.map((i) => (
                  <button key={i.id} type="button" className="nav-item" aria-current={tab === i.id ? 'page' : undefined} onClick={() => { setTab(i.id); setMenu(false); }}>
                    <Icon name={i.icon} />{i.id === 'duplicates' && dups.length ? `${i.label} (${dups.length})` : i.label}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="sticky bottom-0 mt-3 border-t border-line bg-paper pb-3 pt-2">
            <p className="truncate px-3 pb-1 text-sm text-ink-2">Signed in as <b className="font-semibold text-ink">{username}</b></p>
            <button type="button" className="nav-item" onClick={() => { setAccount(true); setMenu(false); }} data-testid="my-password"><Icon name="lock" />Change my password</button>
            <button type="button" className="nav-item" onClick={onLogout}><Icon name="logout" />Log out</button>
          </div>
        </div>
      </aside>
      {account && <MyPassword onClose={() => setAccount(false)} />}

      <main id="main-content" tabIndex={-1} className="mx-auto w-full min-w-0 max-w-[80rem] px-3 pb-16 pt-4 focus:outline-none sm:px-6 lg:px-8 lg:pt-6">
      <h1 className="mb-4 hidden text-2xl font-bold lg:block">{label}</h1>
      {/* Registered + one box per scan point (a few: one row; many: they wrap) */}
      {tab !== 'certificate' && <div className={`mb-5 grid gap-2 sm:gap-3 ${points.length <= 2 ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]'}`} data-testid="totals">
        <Stat label="Registered" value={rows.length} testid="total-registered" active={showFilter === 'all'} onClick={() => openList('all')} />
        {points.map((pt) => (
          <Stat key={pt.id} label={pt.name} value={done.get(pt.id) ?? 0} of={rows.length} active={showFilter === pt.id} onClick={() => openList(pt.id)} onRename={rename(pt.id)}
            testid={pt.id === 'tshirt' ? 'total-tshirts' : pt.id === 'certificate' ? 'total-certificates' : `total-point-${pt.id}`} />
        ))}
      </div>}
      {err && <div className="mb-4"><Notice tone="error">Refresh failed: {err}</Notice></div>}

      {tab === 'registrations' && filter !== 'all' && (
        <h2 className="mb-3 flex items-center gap-2 text-xl font-bold" data-testid="list-title">
          <button className="btn btn-ghost btn-sm -ml-2" onClick={() => go('registrations')} aria-label="Back to everyone"><Icon name="left" /></button>
          {listLabel(filter)}
        </h2>
      )}
      {tab === 'registrations' && <Registrations rows={rows} filter={filter} filterLabel={listLabel(filter)} labels={labels} points={points} onShowAll={() => go('registrations')} onRefresh={loadStatic} refreshing={refreshing} loadedAt={loadedAt} onSetStart={() => go('reg form')} />}
      <Suspense fallback={<p className="py-10 text-center text-ink-2" role="status">Loading…</p>}>
        {tab === 'scan points' && <ScanPointsEditor points={points} done={done} onSaved={(l) => { pointsSaved.current++; setPoints(l); data.getBoxLabels().then(setLabels, () => {}); }} />}
        {tab === 'printer' && <Printer />}
        {tab === 'share link' && <ShareLink />}
        {tab === 'scratch cards' && <AdminScratch />}
        {tab === 'advertisements' && <Advertisements />}
        {tab === 'messages' && <AdminMessages />}
        {tab === 'certificate' && <AdminCertificate />}
      </Suspense>
      {tab === 'duplicates' && <Duplicates rows={dups} onRefresh={loadStatic} refreshing={refreshing} loadedAt={loadedAt} />}
      {tab === 'volunteers' && <Volunteers />}
      {tab === 'vendors' && <Vendors />}
      {tab === 'admin reg' && <AdminReg />}
      {tab === 'reg form' && <RegForm rows={rows} />}
      </main>
    </div>
  );
}

type StatProps = {
  label: string; value: number; testid: string; of?: number; active: boolean; onClick: () => void;
  /** The scan points' boxes can be renamed; Registered cannot. */
  onRename?: (name: string) => Promise<void>;
};
/** One total: tap the number for the list of those people, tap the name to rename it. */
function Stat({ label, value, testid, of, active, onClick, onRename }: StatProps) {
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
    <div className={`card flex flex-col ${active ? '!border-brand ring-2 ring-brand' : ''}`}>
      <div className="flex min-h-9 items-start px-3 pt-2.5 sm:px-4">
        {editing ? (
          <form className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <input autoFocus value={draft} maxLength={30} onChange={(e) => setDraft(e.target.value)} aria-label={`Rename ${label}`}
              onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }} onFocus={(e) => e.target.select()}
              className="field !h-9 min-w-0 flex-1 basis-24 !px-2 !text-base" data-testid={`${testid}-name-input`} />
            <button type="submit" disabled={saving} aria-label="Save name" className="btn btn-brand btn-sm !px-2"><Icon name="check" /></button>
            <button type="button" onClick={() => setEditing(false)} aria-label="Cancel renaming" className="btn btn-ghost btn-sm !px-2"><Icon name="x" /></button>
          </form>
        ) : onRename ? (
          <button type="button" onClick={start} title="Click to rename" data-testid={`${testid}-name`} className="-mx-1 flex min-w-0 items-center gap-1.5 rounded-lg px-1 py-0.5 text-left text-sm font-semibold leading-tight text-ink-2 hover:bg-brand-tint hover:text-ink">
            <span className="min-w-0 break-words">{label}</span><Icon name="edit" className="hidden h-4 w-4 opacity-60 sm:block" />
          </button>
        ) : <p className="py-0.5 text-sm font-semibold leading-tight text-ink-2" data-testid={`${testid}-name`}>{label}</p>}
      </div>
      <button type="button" onClick={onClick} aria-pressed={active} data-testid={`${testid}-tile`}
        className="flex-1 rounded-b-[var(--radius-panel)] px-3 pb-3 pt-1 text-left hover:text-brand sm:px-4">
        <span className="sr-only">{`${label}: `}</span>
        <span className="race-number text-[2.5rem] !leading-none sm:text-[3rem]" data-testid={testid}>{value}</span>
        {of !== undefined && <span className="ml-1.5 text-base tabular-nums text-ink-2">/ {of}</span>}
        <span className="sr-only"> – view list</span>
        {of !== undefined && <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-line" aria-hidden><span className="block h-full rounded-full bg-ok" style={{ width: `${of ? Math.min(100, (value / of) * 100) : 0}%` }} /></span>}
      </button>
    </div>
  );
}

type SortBy = 'name' | 'registered' | 'tshirt' | 'certificate' | 'time';
type Sort = { by: SortBy; up: boolean };
/** The first tap on a heading: names A–Z, the quickest first, everything else latest first. A second tap turns it round. */
const firstUp = (by: SortBy) => by === 'name' || by === 'time';

function Registrations({ rows: polled, filter, filterLabel, labels, points, onShowAll, onRefresh, refreshing, loadedAt, onSetStart }: { rows: Participant[]; filter: Filter; filterLabel: string; labels: BoxLabels; points: ScanPoint[]; onShowAll: () => void; onRefresh?: (force?: boolean) => void; refreshing?: boolean; loadedAt?: string; onSetStart: () => void }) {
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
  // run times: from the start of the run (or the T-shirt) to the certificate; for people on the way, the time so far
  const [startsAt, setStartsAt] = useState<string>();
  useEffect(() => {
    const load = () => { data.getEvent().then((e) => setStartsAt(e.startsAt), () => {}); };
    load();
    return data.subscribePublicChanges(load);
  }, []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 30_000); return () => clearInterval(t); }, []);
  const timed = has('tshirt') && has('certificate');
  const times = useMemo(() => {
    const m = new Map<string, RunTime>();
    if (timed) for (const r of rows) { const t = runTime(r, startsAt, Math.max(now, Date.parse(r.tshirtIssuedAt ?? '') || 0)); if (t) m.set(r.id, t); }
    return m;
  }, [rows, startsAt, now, timed]);
  const running = useMemo(() => rows.filter((r) => times.get(r.id)?.running && !r.blockedAt).length, [rows, times]);
  const [onlyRunning, setOnlyRunning] = useState(false);
  const [sort, setSort] = useState<Sort | null>(null); // null = the list's own order: latest first
  const sortBy = (by: SortBy) => setSort((s) => ({ by, up: s?.by === by ? !s.up : firstUp(by) }));

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const digits = s.replace(/\D/g, '');
    // a scan point's list: only the people scanned there, most recent first
    const when = (r: Participant) => (filter === 'all' ? r.submittedAt : pointDoneAt(r, filter));
    const value = (r: Participant): string | number | undefined => {
      if (sort?.by === 'time') { const t = times.get(r.id); return t && !t.running ? t.ms : undefined; }
      return sort?.by === 'name' ? r.name.trim().toLowerCase() || undefined : sort?.by === 'tshirt' ? r.tshirtIssuedAt : sort?.by === 'certificate' ? r.certificateIssuedAt : sort?.by === 'registered' ? r.submittedAt : when(r);
    };
    const up = sort?.up ? 1 : -1;
    const sorted = rows.filter((r) => (filter === 'all' || when(r)) && (!onlyRunning || times.get(r.id)?.running)).map((r) => ({ r, v: value(r) }))
      .sort((a, b) => (a.v === undefined || b.v === undefined ? Number(a.v === undefined) - Number(b.v === undefined) // nothing to compare: at the end
        : typeof a.v === 'number' ? (a.v - (b.v as number)) * up : a.v.localeCompare(b.v as string) * up)).map((x) => x.r);
    if (!s) return sorted;
    return sorted.filter((r) => r.name.toLowerCase().includes(s) || r.email.includes(s) || r.barcode.toLowerCase().includes(s) || (r.username ?? '').includes(s) || (digits && r.phone.includes(digits)) || (/^\d+$/.test(s) && String(r.printNumber ?? '') === s));
  }, [rows, q, filter, sort, onlyRunning, times]);
  useEffect(() => { if (onlyRunning && !running) setOnlyRunning(false); }, [onlyRunning, running]); // everyone is back

  // Big lists (thousands of people) are shown in pages of 300 so the page stays fast.
  const PAGE = 300;
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [q, filter, sort, onlyRunning]);
  const visible = filtered.slice(0, shown);
  const columns = 6 + Number(has('tshirt')) + Number(has('certificate')) + Number(extra.length > 0) + Number(timed);
  const heading = (by: SortBy, label: string) => <SortHeading by={by} label={label} sort={sort} onSort={sortBy} />;
  return (
    <Card flush>
      {creds && <CredentialsDialog creds={creds} onClose={() => setCreds(null)} />}
      {filter !== 'all' && (
        <div className="flex flex-wrap items-center gap-3 border-b divider bg-brand-tint px-4 py-2.5 text-base" data-testid="list-filter">
          <span className="min-w-0 flex-1 truncate">
            Showing <b className="font-semibold">{filterLabel}</b> · <span className="tabular-nums">{filtered.length} of {rows.length}</span>, latest first
          </span>
          <Button variant="outline" size="sm" onClick={onShowAll}>Show everyone</Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-b divider p-3 sm:p-4">
        <div className="relative min-w-[14rem] flex-1 basis-full md:basis-auto">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-3" />
          <input placeholder="Name, phone, username or bib" value={q} onChange={(e) => setQ(e.target.value)} className="field !pl-11" aria-label="Search registrations" type="search" />
        </div>
        {onRefresh && <Button variant="outline" onClick={() => onRefresh(true)} disabled={refreshing} data-testid="registrations-refresh"><Icon name="refresh" />{refreshing ? 'Refreshing…' : 'Refresh'}</Button>}
        <Button variant="outline" onClick={() => exportCsv(filter === 'all' && !sort && !onlyRunning ? rows : filtered, extra, times)} data-testid="export-csv"><Icon name="download" />Excel / CSV</Button>
        <Button variant="outline" onClick={() => window.open('/admin/print', '_blank')}><Icon name="printer" />Print QR codes</Button>
        <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-2">
          {running > 0 && (
            <button type="button" className={`chip ${onlyRunning ? 'chip-brand' : ''}`} aria-pressed={onlyRunning} data-testid="still-running" onClick={() => setOnlyRunning(!onlyRunning)}>
              <span className="dot bg-ok" aria-hidden />{`Still running (${running})`}
            </button>
          )}
          <label className="flex items-center gap-2 text-sm text-ink-2 md:hidden">Sort by
            <select className="field !h-10 !w-auto !py-0 !text-base" data-testid="sort-select" value={sort ? sort.by : ''} onChange={(e) => setSort(e.target.value ? { by: e.target.value as SortBy, up: firstUp(e.target.value as SortBy) } : null)}>
              <option value="">Latest first</option><option value="name">Name</option>
              {has('tshirt') && <option value="tshirt">{labels.tshirts}</option>}{has('certificate') && <option value="certificate">{labels.certificates}</option>}
              {timed && <option value="time">Run time</option>}
            </select>
          </label>
          {loadedAt && <p className="text-sm text-ink-2" data-testid="registrations-loaded-at">{`${filtered.length} shown · updates by itself · last change ${loadedAt}`}</p>}
        </div>
      </div>
      {actErr && <div className="border-b divider px-4 py-2.5"><Notice tone="error">{actErr}</Notice></div>}
      {selected.size > 0 && (
        <SelectionBar count={selected.size} total={filtered.length} busy={busy}
          allBlocked={[...selected].every((id) => rows.find((r) => r.id === id)?.blockedAt)}
          onBlock={() => act([...selected], 'block')} onUnblock={() => act([...selected], 'unblock')}
          onRemove={() => confirmRemove([...selected])} onClear={() => setSelected(new Set())} />
      )}
      <div className="overflow-auto md:max-h-[70vh]">
        <table className="table table-cards min-w-[65rem] md:table-fixed md:[&_td:not(:first-child)]:!px-2.5 md:[&_th:not(:first-child)]:!px-2.5">
          <colgroup>
            <col className="w-[2.9rem]" /><col /><col className="w-[7.7rem]" /><col className="w-[6.9rem]" /><col className="w-[8.7rem]" /><col className="w-[6.2rem]" />
            {has('tshirt') && <col className="w-[7rem]" />}{has('certificate') && <col className="w-[7.4rem]" />}{extra.length > 0 && <col className="w-[11rem]" />}{timed && <col className="w-[6.6rem]" />}
          </colgroup>
          <thead>
            <tr>
              <th className="!pr-0">
                <Check label={`Select all ${filtered.length} shown`} testid="select-all"
                  checked={filtered.length > 0 && filtered.every((r) => selected.has(r.id))}
                  mixed={filtered.some((r) => selected.has(r.id)) && !filtered.every((r) => selected.has(r.id))}
                  onChange={(on) => setSelected(on ? new Set(filtered.map((r) => r.id)) : new Set())} />
              </th>
              {heading('name', 'Name')}
              <th>Phone</th>
              <th>QR code</th>
              <th>Runner login</th>
              {heading('registered', 'Registered at')}
              {has('tshirt') && heading('tshirt', labels.tshirts)}
              {has('certificate') && heading('certificate', labels.certificates)}
              {extra.length > 0 && <th>Other scans</th>}
              {timed && heading('time', 'Run time')}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.id} data-testid="participant-row" data-barcode={r.barcode} data-blocked={!!r.blockedAt}
                className={`${selected.has(r.id) ? '!bg-brand-tint' : ''} ${r.blockedAt ? '[&>td:nth-child(n+3)]:opacity-55' : ''}`}>
                <td className="!pr-0">
                  <Check label={`Select ${r.name || r.barcode}`} testid="select-row" checked={selected.has(r.id)}
                    onChange={(on) => setSelected((sel) => { const n = new Set(sel); if (on) n.add(r.id); else n.delete(r.id); return n; })} />
                </td>
                <td className="relative">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 pr-8">
                    <span translate="no" className="line-clamp-2 break-words text-base font-bold leading-snug text-ink" title={r.name}>{r.name || <Blank />}</span>
                    {r.printNumber && <span className="pill pill-off shrink-0 !px-2 !py-0 font-mono text-xs tabular-nums" data-testid="print-number" title="Print number (only printed on labels)">#{r.printNumber}</span>}
                    {r.blockedAt && <span className="pill shrink-0 bg-bad-tint !px-2 !py-0 text-xs text-bad" data-testid="blocked-pill" title={`Blocked ${fmtDateTime(r.blockedAt)}${r.blockedBy ? ` by ${r.blockedBy}` : ''}`}>Blocked</span>}
                  </div>
                  <div className="absolute right-0 top-0 !opacity-100 md:right-2 md:top-1/2 md:-translate-y-1/2">
                    <RowMenu blocked={!!r.blockedAt} busy={busy} onBlock={() => act([r.id], r.blockedAt ? 'unblock' : 'block')} onRemove={() => confirmRemove([r.id])}
                      extra={[
                        { label: 'Open race pass', testid: 'row-pass', onClick: () => window.open(`/pass/${r.barcode}`, '_blank') },
                        ...(has('tshirt') && !r.tshirtIssuedAt && !r.blockedAt ? [{ label: `Mark ${labels.tshirts}`, testid: 'row-checkin', onClick: () => handScan(r, 'tshirt') }] : []),
                        ...(has('certificate') && r.tshirtIssuedAt && !r.certificateIssuedAt && !r.blockedAt ? [{ label: `Mark ${labels.certificates}`, testid: 'row-checkout', onClick: () => handScan(r, 'certificate') }] : []),
                      ]} />
                  </div>
                  <div className="mt-0.5 truncate text-xs text-ink-2" data-testid="row-details" title={[r.tshirtSize && `Size ${r.tshirtSize}`, r.age !== undefined && `Age ${r.age}`, r.gender, r.email].filter(Boolean).join(' · ')}>
                    {[r.tshirtSize && `Size ${r.tshirtSize}`, r.age !== undefined && `Age ${r.age}`, r.gender, !r.dob && r.email].filter(Boolean).join(' · ') || '—'}
                  </div>
                  {r.dob && <div className="truncate text-xs tabular-nums text-ink-2" data-testid="row-dob">{`Born ${fmtBirthday(r.dob)}`}</div>}
                </td>
                <td className="whitespace-nowrap">
                  <div className="text-base font-semibold tabular-nums">{r.phone || <Blank />}</div>
                  {r.emergencyPhone && <div className="mt-0.5 truncate text-sm text-ink-2" title={`Emergency: ${r.emergencyName} ${r.emergencyPhone}`}>{`Emergency: ${r.emergencyName} ${r.emergencyPhone}`}</div>}
                </td>
                <td className="max-md:!hidden">
                  <div className="inline-flex rounded-lg border border-line bg-white px-2 py-1.5 [&_svg]:block [&_svg]:h-[4.5rem] [&_svg]:w-auto">
                    <QrCode value={r.barcode} name={r.name} height={46} fontSize={12} />
                  </div>
                </td>
                <td data-testid="runner-login-cell">
                  {r.username ? <div translate="no" className="truncate text-base font-semibold" data-testid="row-username">{r.username}</div> : <div className="text-xs text-ink-3">No login yet</div>}
                  <button type="button" className={`chip mt-1.5 ${r.username ? '' : 'chip-brand'}`} data-testid="row-new-login" onClick={() => newLogin(r)}>
                    {r.username ? 'New password' : 'Create login'}
                  </button>
                </td>
                <td className="half-l" data-testid="cell-registered" title={fmtDateTime(r.submittedAt)}>
                  <p className="cell-label">Registered at</p>
                  <p className="font-semibold tabular-nums">{fmtDay(r.submittedAt)}</p>
                  <p className="text-xs tabular-nums text-ink-2">{fmtClock(r.submittedAt)}</p>
                </td>
                {has('tshirt') && <td className="half-r"><Scanned kind="t-shirt" label={labels.tshirts} at={r.tshirtIssuedAt} by={r.tshirtIssuedBy} /></td>}
                {has('certificate') && <td className="half-l"><Scanned kind="certificate" label={labels.certificates} at={r.certificateIssuedAt} by={r.certificateIssuedBy} /></td>}
                {extra.length > 0 && (
                  <td>
                    <div className="flex min-w-0 flex-col items-start gap-1.5">
                      {extra.map((pt) => <Badge key={pt.id} kind={`point-${pt.id}`} on={!!r.stamps?.[pt.id]} label={pt.name} at={r.stamps?.[pt.id]?.at} by={r.stamps?.[pt.id]?.by} />)}
                    </div>
                  </td>
                )}
                {timed && <td className="half-r"><Took t={times.get(r.id)} /></td>}
              </tr>
            ))}
            {filtered.length > shown && (
              <tr><td colSpan={columns} className="!py-4 text-center">
                <Button variant="outline" size="sm" data-testid="show-more" onClick={() => setShown((n) => n + PAGE)}>
                  Show {Math.min(PAGE, filtered.length - shown)} more · {filtered.length - shown} not shown
                </Button>
                <span className="ml-2 text-xs text-ink-2">or search to find someone</span>
              </td></tr>
            )}
            {!filtered.length && <tr><td colSpan={columns} className="!py-12 text-center text-ink-2">{q ? `No one matches “${q}”` : filter === 'tshirt' ? 'No T-shirts issued yet' : filter === 'certificate' ? 'No certificates issued yet' : filter !== 'all' ? `No one scanned at ${filterLabel} yet` : 'No registrations yet'}</td></tr>}
          </tbody>
        </table>
      </div>
      {timed && (
        <p className="border-t divider px-4 py-3 text-sm text-ink-2" data-testid="run-time-note">
          {startsAt
            ? `Run time counts from the start on ${fmtDateTime(startsAt)} to the certificate. Who gets the T-shirt later counts from then.`
            : <>Run time counts from the T-shirt to the certificate. For exact times, <button type="button" className="font-semibold text-brand underline underline-offset-4" onClick={onSetStart}>set the start time of the run</button>.</>}
        </p>
      )}
    </Card>
  );
}

/** "15 Jun 1990" – a birthday is a day on the calendar, not a moment. */
const fmtBirthday = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** A column heading that sorts the list. */
function SortHeading({ by, label, sort, onSort }: { by: SortBy; label: string; sort: Sort | null; onSort: (by: SortBy) => void }) {
  const on = sort?.by === by;
  return (
    <th className="!whitespace-normal" aria-sort={on ? (sort!.up ? 'ascending' : 'descending') : undefined}>
      <button type="button" className={`group inline-flex items-center gap-1 text-left font-semibold leading-tight hover:text-ink ${on ? 'text-ink' : ''}`} title="Sort the list by this" data-testid={`sort-${by}`} onClick={() => onSort(by)}>
        {label}
        <svg viewBox="0 0 10 14" className="h-3.5 w-2.5 shrink-0" fill="currentColor" aria-hidden><path d="M5 0 9 5H1Z" opacity={on && sort!.up ? 1 : 0.35} /><path d="M5 14 1 9h8Z" opacity={on && !sort!.up ? 1 : 0.35} /></svg>
      </button>
    </th>
  );
}

/** One of the two main scans: the time to read at a glance, the day and the volunteer below it. */
function Scanned({ kind, label, at, by }: { kind: string; label: string; at?: string; by?: string }) {
  return (
    <div className="min-w-0" data-testid={`badge-${kind}`} data-on={!!at} title={at ? `${label}: ${fmtDateTime(at)}${by ? ` · ${by}` : ''}` : undefined}>
      <p className="cell-label">{label}</p>
      {at ? (
        <>
          <p className="flex items-center gap-1 font-semibold tabular-nums text-ok"><Icon name="check" className="h-4 w-4" />{fmtClock(at)}</p>
          <p className="truncate text-xs tabular-nums text-ink-2">{[fmtDay(at), by].filter(Boolean).join(' · ')}</p>
        </>
      ) : <p className="text-ink-3">Not yet</p>}
    </div>
  );
}

/** How long the run took – or has taken so far. */
function Took({ t }: { t?: RunTime }) {
  return (
    <div data-testid="run-time" data-running={!!t?.running} title={t && `From ${t.official ? 'the start of the run' : 'the T-shirt'}, ${fmtDateTime(t.from)}`}>
      <p className="cell-label">Run time</p>
      {!t ? <Blank /> : (
        <>
          <p className={`font-bold tabular-nums ${t.running ? 'text-brand' : 'text-ink'}`}>{fmtRunTime(t.ms)}</p>
          {t.running && <p className="text-xs text-ink-2">so far</p>}
        </>
      )}
    </div>
  );
}

/** A runner's new login, to read out or copy for them (help desk). */
function CredentialsDialog({ creds, onClose }: { creds: RunnerCredentials & { name: string }; onClose: () => void }) {
  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#0b0f2a]/60 p-4" onClick={onClose}>
      <div className="card w-full max-w-[400px] p-6" role="dialog" aria-label="New login" data-testid="credentials-dialog" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold">Login for {creds.name || 'this runner'}</h2>
        <p className="mb-4 mt-0.5 text-sm text-ink-2">Give these to the runner. The password is shown only now.</p>
        <Suspense fallback={<p className="py-6 text-center text-ink-2" role="status">Loading…</p>}><Credentials username={creds.username} password={creds.password} /></Suspense>
        <Button variant="outline" block className="mt-3" onClick={onClose}>Done</Button>
      </div>
    </div>,
    document.body,
  );
}

/** Round card checkbox (supports the "some selected" state). */
function Check({ checked, mixed, onChange, label, testid }: { checked: boolean; mixed?: boolean; onChange: (on: boolean) => void; label: string; testid: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={mixed ? 'mixed' : checked} aria-label={label} title={label} data-testid={testid}
      onClick={() => onChange(mixed ? true : !checked)}
      className={`relative grid h-6 w-6 place-items-center rounded-md border-2 after:absolute after:-inset-2.5 ${checked || mixed ? 'border-brand bg-brand text-on-brand' : 'border-edge bg-paper hover:border-brand'}`}>
      {checked && !mixed && <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="m2.5 6.2 2.3 2.3 4.7-5" strokeLinecap="round" strokeLinejoin="round" /></svg>}
      {mixed && <span className="h-0.5 w-3 rounded bg-current" />}
    </button>
  );
}

/** Appears when rows are ticked: act on all of them at once. */
function SelectionBar({ count, total, busy, allBlocked, onBlock, onUnblock, onRemove, onClear }: {
  count: number; total: number; busy: boolean; allBlocked?: boolean; onBlock?: () => void; onUnblock?: () => void; onRemove: () => void; onClear: () => void;
}) {
  return (
    <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b divider bg-paper px-4 py-2.5" data-testid="selection-bar">
      <span className="pill pill-on tabular-nums" data-testid="selection-count">{count} selected</span>
      {count === total && total > 1 && <span className="text-xs text-ink-2">everyone shown</span>}
      <span className="mx-1 hidden h-5 w-px bg-well sm:block" />
      {onBlock && !allBlocked && <Button size="sm" variant="outline" disabled={busy} data-testid="bulk-block" onClick={onBlock}>Block</Button>}
      {onUnblock && <Button size="sm" variant="outline" disabled={busy} data-testid="bulk-unblock" onClick={onUnblock}>Unblock</Button>}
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
  const item = 'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium transition hover:bg-brand-tint disabled:opacity-45';
  return (
    <div className="relative inline-block" ref={ref}>
      <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} data-testid="row-menu" onClick={() => setOpen(!open)}
        className="btn btn-ghost btn-sm !px-2.5 text-xl leading-none">⋯</button>
      {open && createPortal( // outside the card, which would otherwise clip it
        <div role="menu" ref={menuRef} style={{ position: 'fixed', top: pos!.top, right: pos!.right }} className="card z-50 w-56 !rounded-xl p-1.5 text-left">
          {extra.map((it) => (
            <button key={it.testid} role="menuitem" type="button" disabled={busy} data-testid={it.testid} className={`${item} text-ink`}
              onClick={() => { setOpen(false); it.onClick(); }}>
              <span className="dot !h-2 !w-2 bg-brand" />{it.label}
            </button>
          ))}
          {onBlock && (
            <button role="menuitem" type="button" disabled={busy} data-testid={blocked ? 'row-unblock' : 'row-block'} className={`${item} text-ink`}
              onClick={() => { setOpen(false); onBlock(); }}>
              <span className={`dot !h-2 !w-2 ${blocked ? 'bg-ok' : 'bg-mango'}`} />{blocked ? 'Unblock' : 'Block'}
            </button>
          )}
          <button role="menuitem" type="button" disabled={busy} data-testid="row-remove" className={`${item} text-bad hover:!bg-bad-tint`}
            onClick={() => { setOpen(false); onRemove(); }}>
            <span className="dot !h-2 !w-2 bg-bad" />Remove…
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}

const Blank = () => <span className="text-ink-3">—</span>;

/** A scan point the organiser added: passed or not, when, and who scanned. */
function Badge({ kind, on, label, at, by }: { kind: string; on: boolean; label: string; at?: string; by?: string }) {
  return (
    <span className={`inline-flex max-w-full items-start gap-1.5 text-sm leading-snug ${on ? 'text-ok' : 'text-ink-3'}`} data-testid={`badge-${kind}`} data-on={on}>
      <Icon name={on ? 'check' : 'clock'} className="mt-0.5 h-4 w-4" />
      <span className="min-w-0 break-words"><b className="font-semibold">{label}</b>{on ? <> · <span className="tabular-nums">{fmtDateTime(at)}</span>{by ? ` · ${by}` : ''}</> : ' · not yet'}</span>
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
          right={onRefresh ? (<span className="flex items-center gap-2"><Button variant="outline" size="sm" onClick={() => onRefresh(true)} disabled={refreshing} data-testid="duplicates-refresh"><Icon name="refresh" />{refreshing ? 'Refreshing…' : 'Refresh'}</Button></span>) : undefined} />
      </div>
      {err && <div className="border-b divider px-4 py-2.5"><Notice tone="error">{err}</Notice></div>}
      {selected.size > 0 && (
        <SelectionBar count={selected.size} total={ids.length} busy={busy} onRemove={() => remove([...selected])} onClear={() => setSelected(new Set())} />
      )}
      <div className="max-h-[70vh] overflow-auto">
        <table className="table table-cards min-w-[55rem] md:table-fixed">
          <colgroup><col className="w-[3.25rem]" /><col className="w-[30%]" /><col className="w-[26%]" /><col className="w-[140px]" /><col /></colgroup>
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
              <tr key={d.id ?? i} data-testid="duplicate-row" data-id={d.id} className={d.id && selected.has(d.id) ? '!bg-brand-tint' : ''}>
                <td className="!pr-0">
                  {d.id && <Check label={`Select ${d.name || d.email || d.phone}`} testid="dup-select-row" checked={selected.has(d.id)}
                    onChange={(on) => setSelected((sel) => { const n = new Set(sel); if (on) n.add(d.id!); else n.delete(d.id!); return n; })} />}
                </td>
                <td className="relative">
                  <div className="truncate pr-8 font-medium">{d.name || <Blank />}</div>
                  {d.id && <div className="absolute right-0 top-0 md:right-2 md:top-1/2 md:-translate-y-1/2"><RowMenu busy={busy} onRemove={() => remove([d.id!])} /></div>}
                </td>
                <td className="truncate">{d.email || <Blank />}</td>
                <td className="whitespace-nowrap font-mono text-sm tabular-nums">{d.phone || <Blank />}</td>
                <td className="whitespace-nowrap tabular-nums text-ink-2">{fmtDateTime(d.attemptedAt)}</td>
              </tr>
            ))}
            {!sorted.length && <tr><td colSpan={5} className="!py-12 text-center text-ink-2">No duplicate attempts</td></tr>}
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
  const [reset, setReset] = useState<VolunteerUser | null>(null); // whose password is being replaced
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
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
      {reset && <PasswordDialog title={`New password for ${reset.username}`} note="They are signed out everywhere and use the new password from now on." min={minPassword} onClose={() => setReset(null)}
        onSave={(next) => data.setStaffPassword(`${kind}s` as 'volunteers' | 'vendors' | 'admins', reset.id, next)} />}
      <Card flush>
        <div className="border-b divider px-5 py-4"><SectionTitle title={title} sub={sub} right={<span className="pill pill-off tabular-nums">{active} active · {list.length} total</span>} /></div>
        <table className="table table-people">
          <thead><tr><th>Username</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
          <tbody>
            {list.map((u) => (
              <tr key={u.id} data-testid={`${testid}-row`} data-username={u.username}>
                <td>
                  <span translate="no" className="text-base font-semibold">{u.username}</span>
                  {u.isYou && <span className="pill pill-off ml-2 !py-0 !text-xs">you</span>}
                  {rowErr?.id === u.id && <p className="mt-1 text-xs text-bad" data-testid={`${testid}-error`}>{rowErr.text}</p>}
                </td>
                <td><span className={`pill ${u.disabled ? 'bg-bad-tint text-bad' : 'pill-on'}`}>{u.disabled ? 'Disabled' : 'Active'}</span></td>
                <td>
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {!u.isYou && !u.disabled && <Button variant="ghost" size="sm" data-testid={`${testid}-password`} onClick={() => setReset(u)}>New password</Button>}
                    {u.disabled && !u.isYou && (
                      <Button variant="ghost" size="sm" className="!text-bad hover:!bg-bad-tint"
                        onClick={() => { if (confirm(`Remove ${kind} "${u.username}" for good?\n\nThey can never sign in with this account again. This can't be undone.`)) act(u.id, () => api.remove(u.id), true); }}>
                        Remove
                      </Button>
                    )}
                    {!u.isYou && (
                      <Button variant={u.disabled ? 'soft' : 'outline'} size="sm" onClick={() => act(u.id, () => api.setDisabled(u.id, !u.disabled))}>
                        {u.disabled ? 'Enable' : 'Disable'}
                      </Button>
                    )}
                    {u.isYou && <span className="text-xs text-ink-3">signed in</span>}
                  </div>
                </td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={3} className="!py-10 text-center text-ink-2">No {kind} accounts yet</td></tr>}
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
          <span className="block text-lg font-semibold text-ink">Volunteer activity</span>
          <span className="block text-sm text-ink-2">Who turned up, and how many check-ins and check-outs each volunteer made.</span>
        </span>
        {a && !open && <span className="pill pill-off tabular-nums">{a.present} present · {a.checkins} in · {a.checkouts} out</span>}
        <span className={`text-ink-3 transition ${open ? 'rotate-180' : ''}`}>▾</span>
      </button>
      {open && (
        <div className="border-t divider px-5 pb-5 pt-4">
          {err && <Notice tone="error">{err}</Notice>}
          {!a && !err && <p className="text-sm text-ink-2">Loading…</p>}
          {a && tiles && (
            <>
              <div className={`grid gap-3 ${tiles.length > 3 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
                {tiles.map((t) => (
                  <div key={t.label} className="rounded-2xl bg-well px-4 py-3">
                    <div className="text-xs text-ink-2">{t.label}</div>
                    <div className="mt-0.5 text-2xl font-semibold tabular-nums text-ink" data-testid={t.testid}>
                      {t.value}{t.of !== undefined && <span className="text-base font-normal text-ink-3"> / {t.of}</span>}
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
                        <span className={`mr-2 inline-block h-2 w-2 rounded-full ${r.present ? 'bg-ok' : 'bg-edge'}`} title={r.present ? 'Present' : 'Not seen yet'} />
                        <span translate="no" className="font-semibold">{r.username}</span>
                        {r.account !== 'volunteer' && <span className="pill pill-off ml-2 !py-0 !text-xs">{r.account}</span>}
                        {!r.present && <span className="ml-2 text-xs text-ink-3">not seen yet</span>}
                      </td>
                      <td className="text-right tabular-nums" data-testid="activity-row-in">{r.checkins}</td>
                      <td className="text-right tabular-nums" data-testid="activity-row-out">{r.checkouts}</td>
                      {a.others > 0 && <td className="text-right tabular-nums" data-testid="activity-row-others">{r.others ?? 0}</td>}
                      <td className="hidden text-sm text-ink-2 sm:table-cell">{r.lastScanAt ? fmtDateTime(r.lastScanAt) : '–'}</td>
                    </tr>
                  ))}
                  {!a.rows.length && <tr><td colSpan={4} className="!py-8 text-center text-ink-2">No volunteers yet</td></tr>}
                </tbody>
              </table>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                <p className="flex-1 text-xs text-ink-3" data-testid="activity-since">
                  {a.clearedAt ? <>Counting since <b className="font-medium text-ink-2">{fmtDateTime(a.clearedAt)}</b> (cleared). </> : null}
                  Present = signed in to the scanner or made a scan. Only successful (green) scans are counted.
                </p>
                {a.clearedAt && <Button variant="ghost" size="sm" disabled={busy} onClick={() => clear(true)} data-testid="activity-unclear">Show all again</Button>}
                <Button variant="outline" size="sm" disabled={busy} onClick={() => clear(false)} data-testid="activity-clear">Clear</Button>
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

/** A small window to type a new password in – for yourself (with the current one) or for a colleague who forgot theirs. */
function PasswordDialog({ title, note, min, current, onSave, onClose }: { title: string; note: string; min: number; current?: boolean; onSave: (next: string, current: string) => Promise<void>; onClose: () => void }) {
  const [f, setF] = useState({ current: '', next: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    try { await onSave(f.next, f.current); setMsg({ ok: true, text: 'Password changed.' }); } catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
  }
  return createPortal(
    <div className="dense fixed inset-0 z-50 grid place-items-center bg-[#0b0f2a]/60 p-4" onClick={onClose}>
      <form className="card w-full max-w-[25rem] space-y-4 p-6" role="dialog" aria-modal="true" aria-label={title} data-testid="password-dialog" onSubmit={submit} onClick={(e) => e.stopPropagation()}>
        <div><h2 className="text-xl font-bold">{title}</h2><p className="mt-1 text-base text-ink-2">{note}</p></div>
        {!msg?.ok && current && <PasswordField label="Password now" autoComplete="current-password" autoFocus required value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} />}
        {!msg?.ok && <PasswordField label="New password" hint={`At least ${min} characters.`} autoComplete="new-password" autoFocus={!current} required minLength={min} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} />}
        {msg && <Notice tone={msg.ok ? 'ok' : 'error'} data-testid="password-dialog-msg">{msg.text}</Notice>}
        <div className="flex gap-3">
          <Button type="button" variant={msg?.ok ? 'primary' : 'ghost'} className="flex-1" onClick={onClose}>{msg?.ok ? 'Close' : 'Cancel'}</Button>
          {!msg?.ok && <Button className="flex-[2]">Save new password</Button>}
        </div>
      </form>
    </div>,
    document.body,
  );
}
const MyPassword = ({ onClose }: { onClose: () => void }) => (
  <PasswordDialog title="Change my password" note="Other phones and computers signed in with your account are signed out." min={8} current onClose={onClose} onSave={(next, now) => data.changePassword(now, next)} />
);

const AdminReg = () => (
  <Accounts kind="admin" testid="admin" minPassword={8}
    api={{ list: () => data.listAdmins(), create: (u, p) => data.createAdmin(u, p), setDisabled: (id, d) => data.setAdminDisabled(id, d), remove: (id) => data.removeAdmin(id) }}
    title="Admin accounts" sub="Only these accounts can sign in to Admin. You can't disable or remove yourself or the last active admin."
    createTitle="Create admin account" createSub="Admins can see everything and change all settings." />
);

function exportCsv(rows: Participant[], extra: ScanPoint[], times: Map<string, RunTime>) {
  const cols = ['name', 'phone', 'dob', 'age', 'tshirtSize', 'gender', 'emergencyName', 'emergencyPhone', 'username', 'email', 'barcode', 'printNumber', 'link', 'submittedAt', 'tshirtIssuedAt', 'tshirtIssuedBy', 'certificateIssuedAt', 'certificateIssuedBy', 'runMinutes', 'backedUpAt'] as const;
  const pad = (n: number) => String(n).padStart(2, '0');
  /** "2026-12-26 07:30:11", this computer's clock – Excel reads it as a date and can calculate with it. */
  const stamp = (iso?: string) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  const value = (r: Participant, c: (typeof cols)[number]) => {
    if (c === 'link') return passLink(r.barcode);
    if (c === 'runMinutes') { const t = times.get(r.id); return t && !t.running ? Math.floor(t.ms / 60_000) : ''; }
    return c === 'submittedAt' || c === 'tshirtIssuedAt' || c === 'certificateIssuedAt' || c === 'backedUpAt' ? stamp(r[c]) : r[c];
  };
  // one "at" and one "by" column for every added scan point
  const extraHead = extra.flatMap((pt) => [`${pt.name} at`, `${pt.name} by`]);
  const extraCells = (r: Participant) => extra.flatMap((pt) => [stamp(r.stamps?.[pt.id]?.at), r.stamps?.[pt.id]?.by]);
  const cell = (v: unknown) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // avoid spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  const head: Record<string, string> = { printNumber: 'bib', dob: 'dateOfBirth', submittedAt: 'registeredAt', runMinutes: 'runTimeMinutes', backedUpAt: 'inGoogleSheetAt' };
  const lines = [[...cols.map((c) => head[c] ?? c), ...extraHead.map(cell)].join(','), ...rows.map((r) => [...cols.map((c) => cell(value(r, c))), ...extraCells(r).map(cell)].join(','))];
  const url = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })); // BOM: Excel reads Tamil names right
  const a = document.createElement('a');
  a.href = url;
  a.download = `runpass-registrations-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
