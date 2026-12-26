import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { pointTitle, useScanPoints } from '../scanPoints.ts';
import { data } from '../data/index.ts';
import { ApiError } from '../data/MockDataService.ts';
import { useSession } from '../useSession.ts';
import type { BatchScanItem, ScanResult } from '../../shared/types.ts';
import { Scanner } from '../components/Scanner.tsx';
import { Icon } from '../components/icons.tsx';
import { Splash, fmtTime } from '../components/ui.tsx';


/** Which scan point: 'tshirt', 'certificate' (the built-in two) or one the admin added. */
type Mode = string;
/** What the volunteer reads at arm's length: one headline, who it is, and what to do or hand over. */
type Flash = { color: 'green' | 'amber' | 'red'; title: string; name?: string; note?: string; size?: string; time?: string };
type Shown = Flash & { id: number; code: string };
const SHOW_MS = 3500; // how long a result stays in the list at the top
const MAX_SHOWN = 4;
const BULK_CHUNK = 1000; // codes per batch request (server accepts up to 100000; chunking keeps each request snappy)
// The camera sees a pass on every frame; it counts as a new scan only after it has been out of view this long.
const SAME_CODE_GAP_MS = 4000;
const RETRY_MS = 2500; // a code that could not be saved is sent again after this long, while it is still in view

function toFlash(mode: Mode, r: ScanResult, title: string): Flash {
  const name = r.name || undefined;
  if (r.color === 'red') {
    if (r.reason === 'blocked') return { color: 'red', title: 'Blocked', name, note: 'Do not admit – see the organiser' };
    if (r.reason === 'needs') return { color: 'red', title: `${r.needs} not done yet`, name, note: `Scan at ${r.needs} first` };
    if (r.reason === 'removed') return { color: 'red', title: 'Scan point removed', note: 'Go back and choose another' };
    if (r.reason === 'entry-not-made') return { color: 'red', title: 'Entry Not Made', name, note: 'Scan at check-in first' };
    return { color: 'red', title: 'Invalid QR code', note: 'No QR code? Type their phone number below.' };
  }
  if (r.color === 'amber') return { color: 'amber', title: mode === 'tshirt' ? `Already issued at ${fmtTime(r.time)}` : mode === 'certificate' ? `Certificate already issued at ${fmtTime(r.time)}` : `Already scanned here at ${fmtTime(r.time)}`, name };
  const who = r.name || '(no name given)', time = fmtTime(r.time);
  if (r.kind === 'tshirt') return { color: 'green', title: 'Entry Made', name: who, size: `T-Shirt: ${r.tshirtSize || 'size not given'}`, time };
  if (r.kind === 'point') return { color: 'green', title: `${title} ✓`, name: who, time };
  return { color: 'green', title: 'Finished 5 Kms', name: who, note: 'Issue Certificate', time };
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
  const unanswered = useRef(new Map<string, number>()); // codes sent without getting an answer → when (weak signal)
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
    show(code, { color: 'red', title: 'Session ended', note: 'Sign in again to keep scanning' });
  }, [show]);

  const flush = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      while (queue.current.length) {
        const batch = queue.current.splice(0, BULK_CHUNK);
        let items: BatchScanItem[];
        const now = Date.now();
        const again = Object.fromEntries(batch.filter((c) => unanswered.current.has(c)).map((c) => [c, now - unanswered.current.get(c)!]));
        try {
          items = await data.scanBatch(mode, batch, again);
        } catch (e) {
          for (const code of batch) {
            queued.current.delete(code);
            if (!unanswered.current.has(code)) unanswered.current.set(code, now);
          }
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
            sessionLost(batch[0] ?? '');
            return; // banner + sign-in link stay on this page; queued codes can be re-scanned after sign-in
          }
          for (const code of batch) show(code, { color: 'red', title: 'Not saved', note: (e as Error).message });
          // still held in front of the camera: it is tried again by itself
          const t = setTimeout(() => { timers.current.delete(t); for (const code of batch) seen.current.delete(code); }, RETRY_MS);
          timers.current.add(t);
          feedback('red');
          continue;
        }
        const answered = new Set<string>();
        for (const { barcode, result } of items) {
          const code = barcode.trim().toUpperCase();
          answered.add(code);
          queued.current.delete(code);
          unanswered.current.delete(code);
          show(code || barcode, toFlash(mode, result, titleRef.current));
        }
        // Defensive: any code the server did not answer must still get a visible outcome
        // (and must not stay "queued" forever, which would silence later scans of it).
        for (const code of batch) {
          if (answered.has(code)) continue;
          queued.current.delete(code);
          show(code, { color: 'red', title: 'No result from server', note: 'Scan this code again' });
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

  if (user === undefined) return <Splash />;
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
    if (!codes.length) { setBulkMsg('Paste or upload the codes first, one per line.'); return; }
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
      setBulkMsg(bulkStop.current ? `Stopped after ${done} of ${codes.length}.` : 'All codes scanned.');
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

  const look = {
    green: { box: 'bg-[#0b7440] text-white', icon: 'check' },
    amber: { box: 'bg-[#ffc342] text-[#141a3c]', icon: 'info' },
    red: { box: 'bg-[#b8231c] text-white', icon: 'x' },
  } as const;
  return (
    <div className="on-camera fixed inset-0 flex flex-col">
      <header className="flex items-center gap-2 px-3 pb-2" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top, 0px))' }}>
        <Link to="/volunteer" className="btn btn-cloth !px-3">← Back</Link>
        <h1 className="min-w-0 flex-1 truncate text-center text-xl font-bold">{title}</h1>
        <span className="min-w-[4.5rem] whitespace-nowrap text-right text-lg tabular-nums" data-testid="scan-count" title="Scanned on this phone since opening this page">
          <b className="text-2xl text-[#66dd9f]">{count.ok}</b> ✓{count.all > count.ok ? ` · ${count.all - count.ok} !` : ''}
        </span>
      </header>
      {sessionEnded && (
        <div className="mx-3 mb-2 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] bg-[#b8231c] px-4 py-3" role="alert" data-testid="session-ended">
          <p className="min-w-0 flex-1 text-lg font-semibold">Session ended — scans can't be saved until you sign in again.</p>
          <Link to="/volunteer/login" className="btn bg-white text-[#b8231c]">Sign in again</Link>
        </div>
      )}
      {viewMode === 'camera' ? (
        <>
          <main className="relative mx-3 min-h-0 flex-1 overflow-hidden rounded-[var(--radius-panel)] bg-black">
            {/* the camera never stops – results appear at the top, the next runner can be scanned straight away */}
            <Scanner active onScan={(t) => handle(t, true)} />
            <div className="pointer-events-none absolute inset-x-2 top-2 flex flex-col gap-2" aria-live="assertive">
              {shown.map((x, i) => (
                <div key={x.id} data-testid={i === 0 ? 'scan-result' : 'scan-result-old'} data-color={x.color} data-code={x.code}
                  className={`flex items-start gap-3 rounded-[var(--radius-control)] ${look[x.color].box} ${i === 0 ? 'p-4' : 'px-4 py-2.5'}`} style={{ animation: 'slidein .16s ease-out' }}>
                  <Icon name={look[x.color].icon} className={i === 0 ? 'mt-0.5 h-10 w-10' : 'h-6 w-6'} />
                  <div className="min-w-0 flex-1">
                    <p className={`break-words font-extrabold leading-tight ${i === 0 ? 'text-3xl' : 'text-lg'}`}>{x.title}</p>
                    {x.name && <p translate="no" className={`break-words font-bold leading-tight ${i === 0 ? 'mt-1 text-2xl' : 'text-base'}`}>{x.name}</p>}
                    {x.note && <p className={i === 0 ? 'mt-1 text-lg' : 'text-base'}>{x.note}</p>}
                    {x.time && i === 0 && <p className="text-base tabular-nums opacity-90">{x.time}</p>}
                    {x.size && <p className={`mt-1.5 inline-block rounded-lg bg-white px-3 font-extrabold text-[#141a3c] ${i === 0 ? 'py-1 text-3xl' : 'text-base'}`}>{x.size}</p>}
                  </div>
                </div>
              ))}
            </div>
            {!shown.length && <p className="pointer-events-none absolute inset-x-4 bottom-4 text-center text-lg font-semibold [text-shadow:0_1px_4px_rgb(0_0_0/0.9)]">Point the camera at the QR codes – several at once is fine</p>}
          </main>
          <form onSubmit={submitManual} className="flex gap-2 px-3 pt-3">
            <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Code, bib or phone number"
              autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} aria-label="Manual code, bib or phone number"
              className="h-14 min-w-0 flex-1 rounded-[var(--radius-control)] border-2 border-[#7b86c6] bg-[#161b42] px-4 text-lg text-white placeholder:text-[#bcc4ea] focus:border-[#ffc342] focus:outline-none" />
            <button className="btn btn-mango h-14 px-5 text-lg">Submit</button>
          </form>
        </>
      ) : (
        <main className="mx-3 flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
          <label className="text-lg font-semibold" htmlFor="bulk-text">QR codes, one per line</label>
          <textarea id="bulk-text" value={bulkText} onChange={(e) => setBulkText(e.target.value)} data-testid="bulk-text"
            placeholder={'RUN-XXXXXXXX\nRUN-YYYYYYYY\n…'}
            className="min-h-[7.5rem] w-full flex-1 resize-none rounded-[var(--radius-control)] border-2 border-[#7b86c6] bg-[#161b42] px-4 py-3 font-mono text-lg text-white placeholder:text-[#9ba4d2] focus:border-[#ffc342] focus:outline-none" />
          <div className="flex flex-wrap items-center gap-2">
            <label className="btn btn-cloth cursor-pointer focus-within:border-[#ffc342]">
              Upload .txt / .csv
              <input type="file" accept=".txt,.csv,text/plain,text/csv" className="sr-only" onChange={onBulkFile} data-testid="bulk-file" aria-label="Upload QR code list file" />
            </label>
            {bulkBusy ? (
              <button type="button" className="btn btn-danger flex-1" onClick={() => { bulkStop.current = true; }} data-testid="bulk-stop">Stop</button>
            ) : (
              <button type="button" className="btn btn-mango flex-1" onClick={runBulk} data-testid="bulk-run">Scan all</button>
            )}
          </div>
          {bulkProg.total > 0 && (
            <>
              <div className="h-3 overflow-hidden rounded-full bg-white/20" role="progressbar" aria-valuemin={0} aria-valuemax={bulkProg.total} aria-valuenow={bulkProg.done} aria-label="Bulk scan progress" data-testid="bulk-progress">
                <div className="h-full rounded-full bg-[#66dd9f] transition-all duration-300" style={{ width: `${Math.round((bulkProg.done / bulkProg.total) * 100)}%` }} />
              </div>
              <p className="text-base" aria-live="polite" data-testid="bulk-summary">{`${bulkProg.done} of ${bulkProg.total} scanned · ${bulkProg.ok} done now · ${bulkProg.amber} already done · ${bulkProg.red} problems`}</p>
            </>
          )}
          {bulkMsg && <p className="text-lg font-semibold" role="status">{bulkMsg}</p>}
          {bulkFails.length > 0 && (
            <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius-control)] bg-black/40 p-3" data-testid="bulk-fails">
              <p className="mb-1.5 text-base font-bold text-[#ff9d95]">Problems (latest)</p>
              {bulkFails.map((f, i) => <p key={i} className="break-words font-mono text-sm">{f}</p>)}
            </div>
          )}
        </main>
      )}
      <div className="flex justify-center px-3 pt-2" role="group" aria-label="Scan mode" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}>
        {viewMode === 'camera'
          ? <button type="button" onClick={() => setViewMode('bulk')} data-testid="scan-mode-bulk" className="inline-flex min-h-11 items-center gap-2 px-3 text-base font-semibold text-[#bcc4ea] underline underline-offset-4"><Icon name="list" />Scan a list of codes instead</button>
          : <button type="button" onClick={() => setViewMode('camera')} data-testid="scan-mode-camera" className="btn btn-cloth"><Icon name="camera" />Use the camera</button>}
      </div>
    </div>
  );
}
