import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { pointTitle, useScanPoints } from '../scanPoints.ts';
import { data } from '../data/index.ts';
import { ApiError } from '../data/MockDataService.ts';
import { useSession } from '../useSession.ts';
import type { BatchScanItem, ScanResult } from '../../shared/types.ts';
import { Scanner } from '../components/Scanner.tsx';
import { fmtTime } from '../components/ui.tsx';
import { LanguageButton } from '../i18n.tsx';


/** Which scan point: 'tshirt', 'certificate' (the built-in two) or one the admin added. */
type Mode = string;
type Flash = { color: 'green' | 'amber' | 'red'; lines: string[] };
type Shown = Flash & { id: number; code: string };
const SHOW_MS = 3500; // how long a result stays in the list at the top
const MAX_SHOWN = 4;
const BULK_CHUNK = 1000; // codes per batch request (server accepts up to 100000; chunking keeps each request snappy)
// The camera sees a pass on every frame; it counts as a new scan only after it has been out of view this long.
const SAME_CODE_GAP_MS = 4000;

function toFlash(mode: Mode, r: ScanResult, title: string): Flash {
  const name = r.name || '';
  if (r.color === 'red') {
    if (r.reason === 'blocked') return { color: 'red', lines: ['Blocked', ...(name ? [name] : []), 'Do not admit – see the organiser'] };
    if (r.reason === 'needs') return { color: 'red', lines: [`${r.needs} not done yet`, ...(name ? [name] : []), `Scan at ${r.needs} first`] };
    if (r.reason === 'removed') return { color: 'red', lines: ['Scan point removed', 'Go back and choose another'] };
    if (r.reason === 'entry-not-made') return { color: 'red', lines: ['Entry Not Made', ...(name ? [name] : []), 'Scan at check-in first'] };
    return { color: 'red', lines: ['Invalid QR code'] };
  }
  if (r.color === 'amber')
    return { color: 'amber', lines: [mode === 'tshirt' ? `Already issued at ${fmtTime(r.time)}` : mode === 'certificate' ? `Certificate already issued at ${fmtTime(r.time)}` : `Already scanned here at ${fmtTime(r.time)}`, ...(name ? [name] : [])] };
  if (r.kind === 'tshirt') return { color: 'green', lines: ['Entry Made', fmtTime(r.time), r.name || '(no name given)', `T-Shirt: ${r.tshirtSize || 'size not given'}`] };
  if (r.kind === 'point') return { color: 'green', lines: [`${title} ✓`, fmtTime(r.time), r.name || '(no name given)'] };
  return { color: 'green', lines: ['Finished 5 Kms', fmtTime(r.time), r.name || '(no name given)', 'Issue Certificate'] };
}

let audio: AudioContext | null = null;
/** Browsers start AudioContext suspended until a user gesture — unlock it on the first
 *  tap/keypress so camera-scan beeps (no gesture involved) are actually heard. */
function unlockAudio() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
  } catch { /* audio not available */ }
}
function feedback(color: Flash['color']) {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
    const tones = color === 'green' ? [880] : color === 'amber' ? [520, 520] : [220, 220, 220];
    tones.forEach((f, i) => {
      const o = audio!.createOscillator();
      const g = audio!.createGain();
      o.frequency.value = f;
      o.type = color === 'red' ? 'square' : 'sine';
      g.gain.value = 0.25;
      o.connect(g).connect(audio!.destination);
      const t = audio!.currentTime + i * 0.18;
      o.start(t);
      o.stop(t + 0.14);
    });
  } catch { /* audio not available */ }
  navigator.vibrate?.(color === 'green' ? 150 : color === 'amber' ? [100, 80, 100] : [300, 100, 300]);
}

export default function VolunteerScan({ mode }: { mode: Mode }) {
  const [points] = useScanPoints();
  const pt = points?.find((x) => x.id === mode);
  const title = pt ? pointTitle(pt) : mode === 'tshirt' ? 'Issue T-Shirt' : mode === 'certificate' ? 'Issue Certificate' : 'Scan';
  const titleRef = useRef(title);
  titleRef.current = title;
  const [user] = useSession('volunteer');
  const [sessionEnded, setSessionEnded] = useState(false);
  // Unlock audio on first interaction (see unlockAudio) — camera scans have no gesture.
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);
  const [shown, setShown] = useState<Shown[]>([]);
  const [count, setCount] = useState({ ok: 0, all: 0 });
  const [manual, setManual] = useState('');
  const [viewMode, setViewMode] = useState<'camera' | 'bulk'>('camera');
  const [bulkText, setBulkText] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMsg, setBulkMsg] = useState('');
  const [bulkProg, setBulkProg] = useState({ total: 0, done: 0, ok: 0, amber: 0, red: 0 });
  const [bulkFails, setBulkFails] = useState<string[]>([]);
  const bulkStop = useRef(false);
  const seen = useRef(new Map<string, number>()); // code → last time the camera saw it
  const queue = useRef<string[]>([]); // codes waiting for the next batch request (one frame's burst = one request)
  const queued = useRef(new Set<string>());
  const flushing = useRef(false);
  const seq = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const show = useCallback((code: string, f: Flash) => {
    const item: Shown = { ...f, id: ++seq.current, code };
    setShown((list) => [item, ...list].slice(0, MAX_SHOWN));
    setCount((c) => ({ ok: c.ok + (f.color === 'green' ? 1 : 0), all: c.all + 1 }));
    const t = setTimeout(() => {
      timers.current.delete(t);
      setShown((list) => list.filter((x) => x.id !== item.id));
    }, SHOW_MS);
    timers.current.add(t);
  }, []);

  /** Session died mid-scan (401/403): never swallow scans silently — say so, beep, and
   *  offer the sign-in again instead of an unexplained redirect. */
  const sessionLost = useCallback((code: string) => {
    setSessionEnded(true);
    feedback('red');
    show(code, { color: 'red', lines: ['Session ended', 'Sign in again to keep scanning'] });
  }, [show]);

  const flush = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      while (queue.current.length) {
        const batch = queue.current.splice(0, BULK_CHUNK);
        let items: BatchScanItem[];
        try {
          items = await data.scanBatch(mode, batch);
        } catch (e) {
          for (const code of batch) queued.current.delete(code);
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
            sessionLost(batch[0] ?? '');
            return; // banner + sign-in link stay on this page; queued codes can be re-scanned after sign-in
          }
          for (const code of batch) show(code, { color: 'red', lines: ['Error', (e as Error).message] });
          feedback('red');
          continue;
        }
        const answered = new Set<string>();
        for (const { barcode, result } of items) {
          const code = barcode.trim().toUpperCase();
          answered.add(code);
          queued.current.delete(code);
          show(code || barcode, toFlash(mode, result, titleRef.current));
        }
        // Defensive: any code the server did not answer must still get a visible outcome
        // (and must not stay "queued" forever, which would silence later scans of it).
        for (const code of batch) {
          if (answered.has(code)) continue;
          queued.current.delete(code);
          show(code, { color: 'red', lines: ['No result from server', 'Scan this code again'] });
        }
        if (items.length < batch.length) feedback('red');
        // one beep per batch (worst colour wins) instead of a beep per code
        feedback(items.some((i) => i.result.color === 'red') ? 'red' : items.some((i) => i.result.color === 'amber') ? 'amber' : 'green');
      }
    } finally {
      flushing.current = false;
    }
  }, [mode, show, sessionLost]);
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const scheduled = useRef(false);
  const scheduleFlush = useCallback(() => {
    if (scheduled.current) return;
    scheduled.current = true;
    queueMicrotask(() => { scheduled.current = false; void flushRef.current(); });
  }, []);

  /**
   * Every new code joins the next batch request (all codes seen in one camera frame go in ONE
   * request and are scanned in order on the server); the camera never waits for the results.
   */
  const handle = useCallback((raw: string, fromCamera: boolean) => {
    const code = raw.trim().toUpperCase();
    if (!code) return;
    if (fromCamera) {
      const now = Date.now();
      const last = seen.current.get(code);
      seen.current.set(code, now); // still in view → keep it quiet
      if (last !== undefined && now - last < SAME_CODE_GAP_MS) return;
      if (seen.current.size > 5000) for (const [k, t] of seen.current) if (now - t > SAME_CODE_GAP_MS) seen.current.delete(k);
    }
    if (queued.current.has(code)) return;
    queued.current.add(code);
    queue.current.push(code);
    scheduleFlush();
  }, [scheduleFlush]);

  if (user === undefined) return null;
  if (user?.role !== 'volunteer') return <Navigate to="/volunteer/login" replace />;

  function submitManual(e: FormEvent) {
    e.preventDefault();
    handle(manual, false);
    setManual('');
  }

  // ---------- bulk list mode (paste / upload up to 100000 codes, scanned in chunks) ----------

  async function onBulkFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const text = await f.text().catch(() => '');
    setBulkText((t) => (t ? `${t}\n${text}` : text));
  }

  async function runBulk() {
    const codes = [...new Set(bulkText.toUpperCase().split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))];
    if (!codes.length) { setBulkMsg('Paste or upload codes first — one per line.'); return; }
    bulkStop.current = false;
    setBulkBusy(true); setBulkMsg(''); setBulkFails([]);
    setBulkProg({ total: codes.length, done: 0, ok: 0, amber: 0, red: 0 });
    let done = 0, ok = 0, amber = 0, red = 0;
    try {
      for (let i = 0; i < codes.length && !bulkStop.current; i += BULK_CHUNK) {
        const chunk = codes.slice(i, i + BULK_CHUNK);
        const items = await data.scanBatch(mode, chunk);
        const fails: string[] = [];
        for (const { barcode, result } of items) {
          done++;
          if (result.color === 'green') ok++;
          else if (result.color === 'amber') amber++;
          else { red++; fails.push(`${barcode} — ${result.color === 'red' ? (result.reason === 'blocked' ? 'Blocked' : result.reason === 'needs' ? `Needs ${result.needs} first` : result.reason === 'invalid' ? 'Invalid QR code' : result.reason === 'entry-not-made' ? 'Entry not made' : 'Removed') : ''}`); }
        }
        if (fails.length) setBulkFails((all) => [...all, ...fails].slice(-100));
        setBulkProg({ total: codes.length, done, ok, amber, red });
        setCount((c) => ({ ok: c.ok + items.filter((x) => x.result.color === 'green').length, all: c.all + items.length }));
      }
      setBulkMsg(bulkStop.current ? `Stopped — ${done} of ${codes.length} scanned.` : `Done — ${done} scanned: ${ok} ✓, ${amber} already done, ${red} problems.`);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        setBulkMsg(`Session ended after ${done} of ${codes.length} — sign in again (banner above), then run the remaining codes.`);
        setSessionEnded(true);
        feedback('red');
        return;
      }
      setBulkMsg(`Stopped after ${done} of ${codes.length}: ${(e as Error).message}`);
    } finally {
      setBulkBusy(false);
    }
  }

  const tone = {
    green: 'bg-emerald-600/95 ring-emerald-300/40',
    amber: 'bg-amber-500/95 ring-amber-200/40',
    red: 'bg-red-600/95 ring-red-300/40',
  };
  return (
    <div className="vol-root vol-bg fixed inset-0 flex flex-col">
      <header className="glass-dark z-10 m-3 mb-0 grid grid-cols-[auto_1fr_auto] items-center gap-2 rounded-2xl px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <Link to="/volunteer" className="btn btn-sm text-slate-200 hover:bg-white/10">← Back</Link>
        <h1 className="truncate text-center text-base font-semibold">{title}</h1>
        <div className="flex items-center gap-1.5 justify-end">
          <LanguageButton variant="plain" />
          <span className="min-w-[68px] text-right text-xs tabular-nums text-white/70" data-testid="scan-count" title="Scanned on this phone since opening this page">
            <b className="text-sm text-emerald-300">{count.ok}</b> ✓{count.all > count.ok ? ` · ${count.all - count.ok} !` : ''}
          </span>
        </div>
      </header>
      {sessionEnded && (
        <div className="mx-3 mt-2 flex items-center justify-between gap-3 rounded-2xl bg-red-700 px-4 py-3 text-white shadow-lg" role="alert" data-testid="session-ended">
          <p className="text-sm font-semibold">Session ended — scans can't be saved until you sign in again.</p>
          <Link to="/volunteer/login" className="btn btn-sm shrink-0 bg-white font-bold text-red-800 hover:bg-red-50">Sign in again</Link>
        </div>
      )}
      <div className="mx-3 mt-2 flex gap-2" role="group" aria-label="Scan mode">
        <button type="button" aria-pressed={viewMode === 'camera'} onClick={() => setViewMode('camera')} data-testid="scan-mode-camera"
          className={`btn min-h-11 flex-1 ${viewMode === 'camera' ? 'btn-brand' : 'btn-glass'}`}>📷 Camera — many at once</button>
        <button type="button" aria-pressed={viewMode === 'bulk'} onClick={() => setViewMode('bulk')} data-testid="scan-mode-bulk"
          className={`btn min-h-11 flex-1 ${viewMode === 'bulk' ? 'btn-brand' : 'btn-glass'}`}>Bulk list — up to 100k</button>
      </div>
      {viewMode === 'camera' ? (
        <>
          <main className="vol-camera relative m-3 flex-1 overflow-hidden rounded-[1.75rem] border border-white/10 bg-black shadow-[0_20px_50px_-20px_rgb(0_0_0/0.8)]">
            {/* the camera never stops – results appear at the top, the next runner can be scanned straight away */}
            <Scanner active onScan={(t) => handle(t, true)} />
            <div className="pointer-events-none absolute inset-x-2 top-2 flex flex-col gap-1.5" aria-live="polite">
              {shown.map((x, i) => (
                <div key={x.id} data-testid={i === 0 ? 'scan-result' : 'scan-result-old'} data-color={x.color} data-code={x.code}
                  className={`animate-[slidein_160ms_ease-out] rounded-2xl px-4 py-2.5 shadow-lg ring-1 backdrop-blur ${tone[x.color]} ${i === 0 ? '' : 'opacity-80'}`}>
                  <div className="flex items-baseline justify-between gap-3">
                    <p className={`min-w-0 truncate font-extrabold tracking-tight ${i === 0 ? 'text-2xl' : 'text-base'}`}>{x.lines[0]}</p>
                    <span className="shrink-0 font-mono text-[11px] text-white/80">{x.code}</span>
                  </div>
                  {x.lines.length > 1 && (
                    <p className={`truncate font-semibold text-white/95 ${i === 0 ? 'text-lg' : 'text-sm'}`}>{x.lines.slice(x.color === 'green' && mode === 'tshirt' ? 2 : 1).join(' · ')}{x.color === 'green' && mode === 'tshirt' ? <span className="ml-1.5 text-sm font-normal text-white/75">{x.lines[1]}</span> : null}</p>
                  )}
                </div>
              ))}
            </div>
            {!shown.length && <div className="vol-on-dark pointer-events-none absolute inset-x-0 bottom-4 text-center text-sm text-white/70">Point the camera at the QR codes – several at once is fine</div>}
          </main>
          <form onSubmit={submitManual} className="glass-dark mx-3 mb-[max(0.75rem,env(safe-area-inset-bottom))] flex gap-2 rounded-2xl p-2">
            <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Type a code"
              autoCapitalize="characters" autoCorrect="off" aria-label="Manual code"
              className="h-12 min-w-0 flex-1 rounded-xl border border-white/10 bg-white/10 px-4 font-mono text-base text-white placeholder:text-white/40 focus:border-emerald-400/60 focus:outline-none focus:ring-4 focus:ring-emerald-400/20" />
            <button className="btn btn-brand h-12 px-5 text-base">Submit</button>
          </form>
        </>
      ) : (
        <main className="glass-dark m-3 flex flex-1 flex-col gap-3 overflow-hidden rounded-[1.75rem] p-3">
          <label className="sr-only" htmlFor="bulk-text">Codes, one per line</label>
          <textarea id="bulk-text" value={bulkText} onChange={(e) => setBulkText(e.target.value)} data-testid="bulk-text"
            placeholder={'Paste codes here — one per line (up to 100,000)\nRUN-XXXXXXXX\nRUN-YYYYYYYY\n…'}
            className="min-h-[120px] w-full flex-1 resize-none rounded-xl border border-white/10 bg-white/10 px-4 py-3 font-mono text-base text-white placeholder:text-white/35 focus:border-emerald-400/60 focus:outline-none focus:ring-4 focus:ring-emerald-400/20" />
          <div className="flex flex-wrap items-center gap-2">
            <label className="btn btn-glass cursor-pointer">
              Upload .txt / .csv
              <input type="file" accept=".txt,.csv,text/plain,text/csv" className="sr-only" onChange={onBulkFile} data-testid="bulk-file" aria-label="Upload code list file" />
            </label>
            {bulkBusy ? (
              <button type="button" className="btn btn-danger min-h-11 flex-1" onClick={() => { bulkStop.current = true; }} data-testid="bulk-stop">Stop</button>
            ) : (
              <button type="button" className="btn btn-brand min-h-11 flex-1" onClick={runBulk} data-testid="bulk-run">Scan all</button>
            )}
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={bulkProg.total} aria-valuenow={bulkProg.done} aria-label="Bulk scan progress" data-testid="bulk-progress">
            <div className="h-full rounded-full bg-emerald-400 transition-all duration-300" style={{ width: `${bulkProg.total ? Math.round((bulkProg.done / bulkProg.total) * 100) : 0}%` }} />
          </div>
          <p className="text-sm text-slate-200" aria-live="polite" data-testid="bulk-summary">
            {bulkProg.total ? <>Processed <b className="tabular-nums">{bulkProg.done}</b> of <b className="tabular-nums">{bulkProg.total}</b> · <span className="text-emerald-300">✓ {bulkProg.ok}</span> · <span className="text-amber-300">! {bulkProg.amber} already done</span> · <span className="text-red-300">✕ {bulkProg.red} problems</span></> : 'No codes yet.'}
          </p>
          {bulkMsg && <p className="text-sm font-medium text-slate-100" role="status">{bulkMsg}</p>}
          {bulkFails.length > 0 && (
            <div className="min-h-0 flex-1 overflow-auto rounded-xl bg-black/30 p-3" data-testid="bulk-fails">
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-red-200">Problems (latest)</p>
              {bulkFails.map((f, i) => <p key={i} className="truncate font-mono text-xs text-red-100/90">{f}</p>)}
            </div>
          )}
        </main>
      )}
    </div>
  );
}
