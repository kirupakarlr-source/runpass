import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { data } from '../data/index.ts';
import { Button, Card, Notice, SectionTitle, fmtDateTime } from '../components/ui.tsx';
import { LabelTemplate } from './AdminTemplate.tsx';
import { BibCertificate } from './AdminBib.tsx';
import {
  DEFAULT_LAYOUT, LAYOUT_LIMITS, PAPER_PRESETS, applyPreset, UNIT_STEP, fromUnit, toUnit, type LengthUnit,
  type PaperLayout, type PrintJob, type PrintJobStatus, type PrintOverview, type PrinterInfo, type PrinterRole, type PrinterState, type PrinterTransport,
} from '../../shared/print.ts';

/** Admin → Printer: automatic entry / exit labels, printer connection, paper alignment, queue. */
export function Printer() {
  const [params, setParams] = useSearchParams();
  const section: Section = (SECTIONS.some((x) => x.id === params.get('p')) ? params.get('p') : 'printers') as Section;
  const setSection = (p: Section) => {
    const next = new URLSearchParams(params);
    if (p === 'printers') next.delete('p');
    else next.set('p', p);
    setParams(next);
  };
  const [o, setO] = useState<PrintOverview | null>(null);
  const [fine, setFine] = useState<'entry' | 'exit' | null>(null); // advanced field editor, for which label
  const [err, setErr] = useState(''); // from an action – stays until the next action
  const [loadErr, setLoadErr] = useState(''); // from the 2 s refresh
  // Monotonic guard: a poll that started before a save can return AFTER the save's response
  // (hosted latency) — never let an older snapshot overwrite a fresher one, or edits made in
  // the certificate/bib editors appear to snap back. Equal-rev snapshots still apply (they
  // carry fresher in-memory printer/agent status).
  const appliedRev = useRef(-1);
  const applyOverview = (r: PrintOverview) => {
    const rv = r.rev ?? 0;
    if (rv < appliedRev.current) return;
    appliedRev.current = rv;
    setO(r);
  };
  const load = () => { if (document.hidden) return; data.getPrint().then((r) => { applyOverview(r); setLoadErr(''); }, (e) => setLoadErr(e.message)); };
  useEffect(() => {
    load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, []);
  /** Runs an action; the server answers with the whole new overview. */
  async function run(fn: () => Promise<PrintOverview>) {
    try {
      applyOverview(await fn());
      setErr('');
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  }
  if (!o) return <Card>{loadErr || err || 'Loading…'}</Card>;
  return (
    <div className="space-y-5">
      <PrintControl o={o} run={run} />
      <PrintDashboard o={o} />
      <PrinterSections o={o} section={section} onSection={setSection} />
      {(err || loadErr) && <Notice tone="error" data-testid="print-error">{err || `Live update failed: ${loadErr}`}</Notice>}
      {/* one part at a time – picked in the bar above */}
      {section === 'printers' && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" data-testid="section-printers">
          <AutoSwitches o={o} run={run} />
          <Printers o={o} run={run} />
        </div>
      )}
      {section === 'template' && (
        <div className="space-y-5" data-testid="section-template">
          <BibCertificate o={o} run={run} fineLabel={fine} onFineTune={(v) => { setFine(v); setTimeout(() => document.getElementById('fine-tune')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }} />
          <div id="fine-tune" className="scroll-mt-20">
            {fine
              ? <LabelTemplate key={fine} o={o} run={run} initialView={fine} />
              : <button type="button" className="glass w-full px-5 py-4 text-left text-sm font-medium text-slate-700 hover:bg-white/80" data-testid="open-finetune" onClick={() => setFine('entry')}>
                  Fine-tune positions, fonts and colours <span className="text-slate-400">(advanced)</span> →
                </button>}
          </div>
        </div>
      )}
      {section === 'numbers' && <div data-testid="section-numbers"><PrintNumbers o={o} run={run} /></div>}
      {section === 'paper' && <div data-testid="section-paper"><Paper o={o} run={run} /></div>}
      {section === 'queue' && <div data-testid="section-queue"><Queue o={o} run={run} /></div>}
      {section === 'activity' && <div data-testid="section-activity"><ActivityLog o={o} /></div>}
    </div>
  );
}

type Section = 'printers' | 'template' | 'numbers' | 'paper' | 'queue' | 'activity';
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'printers', label: 'Printers' },
  { id: 'template', label: 'Bib & certificate' },
  { id: 'numbers', label: 'Print numbers' },
  { id: 'paper', label: 'Paper & alignment' },
  { id: 'queue', label: 'Print queue' },
  { id: 'activity', label: 'Activity' },
];
/** Tabs inside the Printer tab: each part of printing on its own page. */
function PrinterSections({ o, section, onSection }: { o: PrintOverview; section: Section; onSection: (s: Section) => void }) {
  const badge: Partial<Record<Section, string>> = {
    printers: `${o.status.printers.length}`,
    template: o.template.enabled ? 'on' : undefined,
    numbers: o.settings.numbering.enabled ? 'on' : undefined,
    queue: o.stats.pending + o.stats.failed + o.stats.held ? `${o.stats.pending + o.stats.failed + o.stats.held}` : undefined,
  };
  return (
    <nav aria-label="Printer sections" className="segmented sticky top-2 z-30 flex !max-w-full" data-testid="printer-sections">
      {SECTIONS.map((x) => (
        <button key={x.id} type="button" className="segment !normal-case" aria-current={section === x.id ? 'page' : undefined} data-testid={`goto-${x.id}`} onClick={() => onSection(x.id)}>
          {x.label}
          {badge[x.id] && <span className="rounded-full bg-slate-900/[0.07] px-1.5 text-[11px] font-semibold tabular-nums text-slate-600">{badge[x.id]}</span>}
        </button>
      ))}
    </nav>
  );
}

type Run = (fn: () => Promise<PrintOverview>) => Promise<boolean>;

// ---------------- dashboard ----------------
const STATE_TEXT: Record<PrinterState, string> = {
  online: 'Online', standby: 'Ready', offline: 'Offline', error: 'Error', disconnected: 'Disconnected', 'not-set-up': 'Not set up', 'no-agent': 'Agent not running',
};
const stateTone = (s: PrinterState) => (s === 'online' || s === 'standby' ? 'brand' : s === 'offline' || s === 'error' || s === 'no-agent' ? 'red' : 'slate');

function PrinterPill({ state }: { state: PrinterState }) {
  const t = stateTone(state);
  return (
    <span data-testid="printer-state" data-state={state}
      title={state === 'standby' ? 'Connected. Prints as soon as a bib or certificate is waiting.' : undefined}
      className={`pill ${t === 'brand' ? 'pill-on' : t === 'red' ? 'bg-red-100/80 text-red-700' : 'pill-off'}`}>
      <span className={`dot !h-2 !w-2 ${t === 'brand' ? 'bg-brand-500' : t === 'red' ? 'bg-red-500' : 'bg-slate-400'}`} />
      {STATE_TEXT[state]}
    </span>
  );
}

function Tile({ label, value, sub, testid, tone = 'slate' }: { label: string; value: ReactNode; sub?: ReactNode; testid: string; tone?: 'slate' | 'brand' | 'red' | 'amber' }) {
  const color = { slate: 'text-slate-900', brand: 'text-brand-700', red: 'text-red-700', amber: 'text-amber-700' }[tone];
  return (
    <div className="glass min-w-0 px-4 py-3" data-testid={testid}>
      <p className="eyebrow truncate">{label}</p>
      <div className={`mt-1 truncate text-2xl font-semibold tabular-nums tracking-tight ${color}`} data-testid={`${testid}-value`}>{value}</div>
      {sub && <p className="mt-0.5 truncate text-xs text-slate-500">{sub}</p>}
    </div>
  );
}

/** Start / stop printing for every printer, and whether labels wait for Print – always at the top of the page. */
function PrintControl({ o, run }: { o: PrintOverview; run: Run }) {
  const s = o.settings;
  const paused = !!s.paused;
  const held = o.stats.held;
  const waiting = o.stats.pending;
  return (
    <div data-testid="print-control" data-paused={paused ? 'true' : 'false'}
      className={`glass flex flex-wrap items-center gap-3 px-4 py-3 ${paused ? 'ring-2 ring-red-400/60' : ''}`}>
      <span className={`dot !h-3 !w-3 ${paused ? 'bg-red-500' : 'bg-brand-500'}`} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-slate-900" data-testid="print-control-state">
          {paused ? 'Printing stopped' : 'Printing on'}
          {s.askFirst && <span className="ml-2 pill pill-off !py-0 text-[11px]">asks before printing</span>}
        </p>
        <p className="text-xs text-slate-500">
          {paused
            ? `Nothing is sent to the printer. ${waiting ? `${waiting} bib / certificate label${waiting === 1 ? '' : 's'} in the queue – they print when you press Start printing.` : 'Bibs and certificates wait in the queue until you press Start printing.'}`
            : s.askFirst
              ? held ? `${held} label${held === 1 ? '' : 's'} waiting for you to press Print.` : 'Labels wait in the queue until you press Print.'
              : waiting || o.stats.printing
                ? `Printing the queue – ${waiting + o.stats.printing} left. Each runner gets one bib and one certificate.`
                : 'Queue empty – the printer is left alone (no signals) until a bib or certificate arrives.'}
        </p>
      </div>
      {s.askFirst && held > 0 && (
        <Button variant="glass" size="sm" data-testid="print-held-all"
          onClick={() => { if (confirm(`Print all ${held} waiting label${held === 1 ? '' : 's'} now?`)) run(() => data.releasePrintJobs()); }}>Print all {held}</Button>
      )}
      <Button variant={paused ? 'brand' : 'danger'} data-testid="print-startstop"
        onClick={() => run(() => data.savePrintSettings({ paused: !paused }))}>{paused ? '▶ Start printing' : '■ Stop printing'}</Button>
    </div>
  );
}

function PrintDashboard({ o }: { o: PrintOverview }) {
  const s = o.stats;
  const st = o.status.state;
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3" data-testid="print-dashboard">
      <Tile label="Successful entries" value={s.entries} testid="stat-entries" />
      <Tile label="Successful exits" value={s.exits} testid="stat-exits" />
      <Tile label="Print jobs" value={s.jobs} testid="stat-jobs" />
      <Tile label="Printed" value={s.printed} testid="stat-printed" tone="brand" />
      <Tile label="Failed" value={s.failed} testid="stat-failed" tone={s.failed ? 'red' : 'slate'} sub={s.failed ? 'See the queue below' : undefined} />
      <Tile label={o.status.printers.length > 1 ? 'Printers' : 'Printer'} value={<PrinterPill state={st} />} testid="stat-printer"
        sub={!o.status.printers.length ? 'No printer yet'
          : o.status.printers.length === 1 ? (o.status.printers[0].error && o.status.printers[0].state === 'error' ? <span className="text-red-600" title={o.status.printers[0].error}>{o.status.printers[0].error}</span> : o.status.printers[0].name)
          : `${o.status.printers.filter((p) => p.state === 'online' || p.state === 'standby').length} of ${o.status.printers.length} ready`} />
      <Tile label="Last printed" value={<span className="text-base">{s.lastPrinted?.name ?? '—'}</span>} testid="stat-last"
        sub={s.lastPrinted ? `${s.lastPrinted.event} · ${fmtDateTime(s.lastPrinted.at)}` : 'Nothing printed yet'} />
      <Tile label="Queue" value={s.pending + s.printing + s.held} testid="stat-queue" tone={s.pending + s.held ? 'amber' : 'slate'}
        sub={s.printing ? 'Printing now…' : o.settings.paused && s.pending ? 'printing stopped' : s.pending ? `waiting${st !== 'online' && st !== 'standby' ? ' for the printer' : ''}` : s.held ? `${s.held} waiting for Print` : 'Empty'} />
    </div>
  );
}

// ---------------- switches ----------------
export function Toggle({ on, onChange, label, sub, testid, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; sub?: string; testid: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} data-testid={testid} disabled={disabled} onClick={() => onChange(!on)}
      className="flex w-full items-center gap-3 rounded-xl px-1 py-2 text-left transition hover:bg-white/40 disabled:opacity-45">
      <span className={`relative inline-block h-6 w-10 shrink-0 rounded-full transition-colors ${on ? 'bg-brand-500' : 'bg-slate-300'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[1.125rem]' : 'left-0.5'}`} />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-900">{label}</span>
        {sub && <span className="block text-xs leading-snug text-slate-500">{sub}</span>}
      </span>
    </button>
  );
}

function AutoSwitches({ o, run }: { o: PrintOverview; run: Run }) {
  const s = o.settings;
  const set = (patch: Record<string, boolean>) => run(() => data.savePrintSettings(patch));
  return (
    <Card>
      <SectionTitle title="Automatic printing" sub={s.askFirst ? 'A label is made after every successful (green) scan and waits for you to press Print.' : 'A label prints by itself after every successful (green) scan.'} />
      <div className="space-y-1">
        <Toggle testid="print-auto" on={s.auto} onChange={(v) => set({ auto: v })} label={`Automatic printing ${s.auto ? 'on' : 'off'}`} sub="Master switch for entry and exit labels" />
        <Toggle testid="print-askfirst" on={!!s.askFirst} disabled={!s.auto} onChange={(v) => set({ askFirst: v })} label={`Ask before printing ${s.askFirst ? 'on' : 'off'}`}
          sub={s.askFirst ? 'Labels wait in the queue – nothing prints until you press Print' : 'Off: labels print straight away after each scan'} />
        <div className="ml-4 border-l divider pl-3">
          <Toggle testid="print-entry" on={s.entry} disabled={!s.auto} onChange={(v) => set({ entry: v })} label="Entry label" sub="Issue T-Shirt scan: name + QR code" />
          <Toggle testid="print-exit" on={s.exit} disabled={!s.auto} onChange={(v) => set({ exit: v })} label="Exit label" sub="Issue Certificate scan: name only" />
          <Toggle testid="print-regid" on={s.includeRegistrationId} onChange={(v) => set({ includeRegistrationId: v })} label="Registration ID on entry label" sub="Adds “Reg ID: XXXXXXXX” under the QR code" />
        </div>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-slate-500">Amber (already done) and red (invalid) scans never print. Each scan prints once – use Reprint in the queue for another copy.</p>
    </Card>
  );
}

// ---------------- print numbers ----------------
/** A little drawn QR code for the examples (not scannable – just shows "a QR code goes here"). */
const FakeQr = ({ label }: { label: string }) => (
  <span className="inline-flex flex-col items-center">
    <span className="grid h-8 w-8 grid-cols-7 gap-px" aria-hidden>
      {Array.from({ length: 49 }, (_, i) => {
        const x = i % 7, y = Math.floor(i / 7);
        const finder = (x < 3 && y < 3) || (x > 3 && y < 3) || (x < 3 && y > 3);
        const on = finder ? (x % 3 !== 1 || y % 3 !== 1) : (x * 3 + y * 5 + x * y) % 3 !== 0;
        return <span key={i} className={on ? 'bg-slate-900' : 'bg-transparent'} />;
      })}
    </span>
    <span className="mt-0.5 font-mono text-[11px] leading-none text-slate-700">{label}</span>
  </span>
);

function Choice({ on, onClick, title, sub, testid, children }: { on: boolean; onClick: () => void; title: string; sub: string; testid: string; children: ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={on} data-testid={testid} onClick={onClick}
      className={`flex min-w-0 flex-1 basis-40 flex-col items-center gap-2 rounded-2xl border p-3 text-center transition ${on ? 'border-brand-500 bg-brand-50/70 shadow-[0_0_0_3px_rgb(18_183_106/0.15)]' : 'border-slate-900/10 bg-white/55 hover:bg-white/80'}`}>
      <span className="grid h-[4.5rem] w-full place-items-center rounded-xl bg-white shadow-[inset_0_0_0_1px_rgb(15_23_42/0.06)]">{children}</span>
      <span className="text-sm font-semibold text-slate-900">{title}</span>
      <span className="-mt-1.5 text-xs leading-snug text-slate-500">{sub}</span>
    </button>
  );
}

/** Print numbers (1001, 1002 …) – explained in three plain steps, with a picture of each choice. */
function PrintNumbers({ o, run }: { o: PrintOverview; run: Run }) {
  const n = o.settings.numbering;
  const st = o.numbering;
  const [from, setFrom] = useState(String(n.from));
  const [to, setTo] = useState(String(n.to));
  useEffect(() => { setFrom(String(n.from)); setTo(String(n.to)); }, [n.from, n.to]);
  const save = (patch: Partial<typeof n>) => run(() => data.savePrintSettings({ numbering: patch }));
  const rangeDirty = from !== String(n.from) || to !== String(n.to);
  const badRange = from === '' || to === '' || Number(from) > Number(to);
  const example = String(st.next ?? st.highest ?? n.from);
  const name = 'Sasi Kumar';
  const step = (k: number, title: string, sub?: string) => (
    <div className="mb-3 flex items-start gap-2.5">
      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-slate-900 text-xs font-semibold text-white">{k}</span>
      <div className="min-w-0"><p className="text-sm font-semibold text-slate-900">{title}</p>{sub && <p className="text-xs leading-snug text-slate-500">{sub}</p>}</div>
    </div>
  );
  return (
    <Card>
      <SectionTitle
        title="Print numbers"
        sub="Print a short number like 1001 on labels instead of the long code (RUN-5N8TMQQQ) – easy to read and call out."
        right={<Toggle testid="numbering-enabled" on={n.enabled} onChange={(v) => save({ enabled: v })} label={n.enabled ? 'Numbers on' : 'Numbers off'} />}
      />

      <ul className="mb-5 grid gap-2 text-xs text-slate-600 sm:grid-cols-3">
        <li className="glass-inset px-3 py-2"><b className="block text-slate-800">Only on printed labels</b>The runner's page and pass keep the long code. Nobody is sent the number.</li>
        <li className="glass-inset px-3 py-2"><b className="block text-slate-800">Scan either one</b>Volunteers can scan the number or the long code – both check the person in or out.</li>
        <li className="glass-inset px-3 py-2"><b className="block text-slate-800">Never reused</b>Each number belongs to one person. Removed people's numbers aren't given to anyone else.</li>
      </ul>

      <div className={`grid gap-6 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] ${n.enabled ? '' : 'pointer-events-none opacity-50'}`} aria-disabled={!n.enabled}>
        <div>
          {step(1, 'Which numbers?', 'Runners get one when they check in, in check-in order.')}
          <div className="flex flex-wrap items-end gap-2">
            <label className="block w-28">
              <span className="field-label">First number</span>
              <input type="number" min={0} step={1} className="field tabular-nums" data-testid="numbering-from" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <span className="pb-3 text-slate-400">to</span>
            <label className="block w-28">
              <span className="field-label">Last number</span>
              <input type="number" min={0} step={1} className="field tabular-nums" data-testid="numbering-to" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
            {rangeDirty && (
              <Button variant="brand" className="!h-11" data-testid="numbering-save" disabled={badRange} onClick={() => save({ from: Number(from), to: Number(to) })}>Save</Button>
            )}
          </div>
          {badRange && from !== '' && to !== '' && <p className="mt-1 text-xs text-red-600">The first number must be smaller than the last.</p>}
          <div className="mt-3 rounded-xl bg-white/55 px-3 py-2 text-sm text-slate-700" data-testid="numbering-stats">
            {n.enabled ? (
              <>
                <b className="tabular-nums">{st.assigned}</b> {st.assigned === 1 ? 'person has' : 'people have'} a number
                {st.lowest !== null && <span className="text-slate-500"> ({st.lowest}–{st.highest})</span>}
                {st.next !== null
                  ? <span className="block text-xs text-slate-500">Next check-in gets <b className="tabular-nums text-slate-800">{st.next}</b></span>
                  : <span className="block text-xs text-slate-500">No numbers left in this range</span>}
                {st.waiting > 0 && <span className="mt-1 block text-xs text-amber-700">range full – {st.waiting} without a number (they print the long code). Raise the last number to give them one.</span>}
              </>
            ) : 'Switch on (top right) to give everyone a number.'}
          </div>
          {n.enabled && (
            <button type="button" className="mt-2 text-xs font-medium text-slate-500 underline hover:text-slate-800" data-testid="numbering-renumber"
              onClick={() => { if (confirm(`Give everyone a new number, starting again from ${n.from}?\n\nLabels already printed will no longer match their people.`)) run(() => data.renumber()); }}>
              Start again from {n.from} (renumber everyone)
            </button>
          )}
        </div>

        <div className="space-y-5">
          <div>
            {step(2, 'At check-in, the label shows…', 'Printed when the volunteer scans at Issue T-Shirt.')}
            <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label="Check-in label">
              <Choice testid="entry-code-number" on={n.entryCode === 'number'} onClick={() => save({ entryCode: 'number' })} title="Number QR code" sub={`Easy to read: ${example}`}>
                <span className="flex flex-col items-center gap-1"><b className="text-[13px]">{name}</b><FakeQr label={example} /></span>
              </Choice>
              <Choice testid="entry-code-barcode" on={n.entryCode === 'barcode'} onClick={() => save({ entryCode: 'barcode' })} title="QR code" sub="Same as the runner's pass">
                <span className="flex flex-col items-center gap-1"><b className="text-[13px]">{name}</b><FakeQr label="RUN-5N8TMQQQ" /></span>
              </Choice>
            </div>
          </div>
          <div>
            {step(3, 'At check-out, the label shows…', 'Printed when the volunteer scans at Issue Certificate.')}
            <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label="Check-out label">
              <Choice testid="exit-shows-name" on={n.exitShows === 'name'} onClick={() => save({ exitShows: 'name' })} title="Name only" sub="Just the name">
                <b className="text-[13px]">{name}</b>
              </Choice>
              <Choice testid="exit-shows-name-number" on={n.exitShows === 'name-number'} onClick={() => save({ exitShows: 'name-number' })} title="Name + number" sub="Number as text">
                <span className="flex flex-col items-center leading-tight"><b className="text-[13px]">{name}</b><span className="text-[13px] font-semibold text-slate-700">No. {example}</span></span>
              </Choice>
              <Choice testid="exit-shows-name-number-barcode" on={n.exitShows === 'name-number-barcode'} onClick={() => save({ exitShows: 'name-number-barcode' })} title="Name + number QR" sub="Can be scanned again">
                <span className="flex flex-col items-center gap-1"><b className="text-[13px]">{name}</b><FakeQr label={example} /></span>
              </Choice>
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}

// ---------------- connection ----------------
const TRANSPORTS: { id: PrinterTransport; label: string }[] = [
  { id: 'wifi', label: 'Wi-Fi / network' },
  { id: 'bluetooth', label: 'Bluetooth' },
  { id: 'usb', label: 'USB / macOS printers' },
];

const ROLES: { id: PrinterRole; label: string; short: string }[] = [
  { id: 'both', label: 'Entry + exit labels', short: 'Entry + exit' },
  { id: 'entry', label: 'Entry labels only', short: 'Entry only' },
  { id: 'exit', label: 'Exit labels only', short: 'Exit only' },
];

/** All printers: add any number, each connected by Wi-Fi, Bluetooth or USB, each with the labels it takes. */
function Printers({ o, run }: { o: PrintOverview; run: Run }) {
  const list = o.status.printers;
  const [form, setForm] = useState<'new' | string | null>(null); // 'new' = adding, else the id being edited
  useEffect(() => { if (!list.length && form === null) setForm('new'); }, [list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const editing = form && form !== 'new' ? list.find((p) => p.id === form) : undefined;
  return (
    <Card>
      <SectionTitle
        title={<>Printers <span className="text-slate-400">({list.length})</span></>}
        sub={list.length > 1 ? 'Each label goes to the first free printer that takes it – so several desks print at the same time.' : 'ESC/POS thermal & label printers, or office printers added in macOS.'}
        right={<>
          <PrinterPill state={o.status.state} />
          <Button variant="brand" size="sm" data-testid="printer-add" disabled={form === 'new'} onClick={() => setForm('new')}>＋ Add printer</Button>
        </>}
      />
      {o.status.uncovered.length > 0 && (
        <div className="mb-3"><Notice tone="warn" data-testid="printer-uncovered">
          No connected printer takes {o.status.uncovered.map((e) => (e === 'ENTRY' ? 'entry' : 'exit')).join(' or ')} labels – they will wait in the queue.
        </Notice></div>
      )}
      {o.status.state === 'no-agent' && list.length > 0 && <div className="mb-3"><Notice tone="warn">{o.status.error}</Notice></div>}

      {form === 'new' && (
        <PrinterForm o={o} title={list.length ? `Add printer ${list.length + 1}` : 'Add your first printer'} submit="Add printer"
          onCancel={list.length ? () => setForm(null) : undefined}
          onSave={async (v) => { if (await run(() => data.addPrinter(v))) setForm(null); }} />
      )}

      <ul className="space-y-2" data-testid="printer-list">
        {list.map((p, i) => editing?.id === p.id ? (
          <li key={p.id}>
            <PrinterForm o={o} initial={p} title={`Edit ${p.name}`} submit="Save printer" onCancel={() => setForm(null)}
              onSave={async (v) => { if (await run(() => data.updatePrinter(p.id, v))) setForm(null); }} />
          </li>
        ) : (
          <PrinterRow key={p.id} p={p} n={i + 1} run={run} onEdit={() => setForm(p.id)} jobs={o.jobs} paused={!!o.settings.paused} />
        ))}
      </ul>
      <AgentInfo o={o} />
    </Card>
  );
}

function PrinterRow({ p, n, run, onEdit, jobs, paused }: { p: PrinterInfo; n: number; run: Run; onEdit: () => void; jobs: PrintJob[]; paused: boolean }) {
  const t = stateTone(p.state);
  const [testedAt, setTestedAt] = useState('');
  const test = testedAt ? jobs.find((j) => j.event === 'TEST' && j.targetPrinterId === p.id && j.createdAt >= testedAt) : undefined;
  async function sendTest() {
    const at = new Date(Date.now() - 2000).toISOString(); // a little slack for clock differences
    if (await run(() => data.testPrint('entry', p.id))) setTestedAt(at);
  }
  return (
    <li className="glass-inset flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5" data-testid="printer-row" data-id={p.id} data-name={p.name} data-state={p.state}>
      <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg text-xs font-semibold tabular-nums ${t === 'brand' ? 'bg-brand-100 text-brand-700' : t === 'red' ? 'bg-red-100 text-red-700' : 'bg-slate-900/[0.06] text-slate-500'}`}>{n}</span>
      <div className="min-w-0 flex-1 basis-48">
        <b className="block truncate text-sm font-semibold text-slate-900" data-testid="printer-name" title={p.name}>{p.name}</b>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
          <PrinterPill state={p.state} />
          <span className="truncate text-xs text-slate-500" title={`${p.transport} ${p.address}`}>
            {TRANSPORTS.find((x) => x.id === p.transport)?.label} · <span className="font-mono">{p.address}</span>
            {p.agentHost ? ` · via ${p.agentHost.replace(/\.local$/, '')}` : ''}
          </span>
        </div>
        {p.error && p.state !== 'online' && p.state !== 'no-agent' && <p className="truncate text-xs text-red-600" data-testid="printer-error" title={p.error}>{p.error}</p>}
        {p.printing && <p className="truncate text-xs text-sky-700">Printing: {p.printing}</p>}
        {test && <TestStatus job={test} printer={p} paused={paused} onClose={() => setTestedAt('')} />}
      </div>
      <select className="field !h-8 !w-auto !rounded-[0.625rem] !py-0 !pl-2.5 !pr-8 !text-[13px]" aria-label={`Labels for ${p.name}`} data-testid="printer-role"
        value={p.role} onChange={(e) => run(() => data.updatePrinter(p.id, { role: e.target.value as PrinterRole }))}>
        {ROLES.map((r) => <option key={r.id} value={r.id}>{r.short}</option>)}
      </select>
      <span className="w-16 text-right text-xs tabular-nums text-slate-500" title="Labels printed by this printer">{p.printed} printed</span>
      <div className="flex shrink-0 items-center gap-1">
        <Button size="sm" variant="glass" data-testid="printer-test" disabled={!p.enabled} onClick={sendTest}>Test page</Button>
        {p.enabled
          ? <Button size="sm" variant="ghost" data-testid="printer-disconnect" onClick={() => run(() => data.printerAction(p.id, 'disconnect'))}>Disconnect</Button>
          : <Button size="sm" variant="soft-brand" data-testid="printer-reconnect" onClick={() => run(() => data.printerAction(p.id, 'reconnect'))}>Reconnect</Button>}
        <Button size="sm" variant="ghost" data-testid="printer-edit" onClick={onEdit}>Edit</Button>
        <Button size="sm" variant="ghost" className="!text-red-600 hover:!bg-red-50" data-testid="printer-remove"
          onClick={() => { if (confirm(`Remove ${p.name}?\n\nIts waiting labels go to the other printers (or wait for a new one).`)) run(() => data.removePrinter(p.id)); }}>Remove</Button>
      </div>
    </li>
  );
}

function PaperOption({ on, onClick, title, sub, testid }: { on: boolean; onClick: () => void; title: string; sub: string; testid: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} data-testid={testid} onClick={onClick}
      className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${on ? 'border-brand-500 bg-brand-50/70' : 'border-slate-900/10 bg-white/55 hover:bg-white/80'}`}>
      <span className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border-2 ${on ? 'border-brand-500' : 'border-slate-300'}`}>{on && <span className="h-2 w-2 rounded-full bg-brand-500" />}</span>
      <span className="min-w-0"><span className="block text-sm font-semibold text-slate-900">{title}</span><span className="block text-xs leading-snug text-slate-500">{sub}</span></span>
    </button>
  );
}

/** What happened to the Test page, live: waiting → printing → printed (or why not). */
function TestStatus({ job, printer, paused, onClose }: { job: PrintJob; printer: PrinterInfo; paused: boolean; onClose: () => void }) {
  const waitingWhy = printer.state === 'error' || printer.state === 'offline' ? `the printer has a problem: ${printer.error ?? printer.state}`
    : printer.state === 'no-agent' ? 'the print agent is not running – restart RunPass'
    : !printer.enabled ? 'this printer is disconnected – press Reconnect' : '';
  const [tone, text] =
    job.status === 'PRINTED' ? ['ok', '✓ Test page printed – check the printer'] as const
    : job.status === 'FAILED' ? ['bad', `✗ Test page not printed: ${job.error ?? 'printer error'}`] as const
    : job.status === 'PRINTING' ? ['busy', 'Printing the test page… (waiting for it to come out)'] as const
    : ['busy', waitingWhy ? `Test page waiting – ${waitingWhy}` : `Sending the test page…${paused ? ' (test pages print even while printing is stopped)' : ''}`] as const;
  return (
    <p data-testid="printer-test-status" data-status={job.status}
      className={`mt-1 flex items-start gap-2 rounded-lg px-2 py-1 text-xs ${tone === 'ok' ? 'bg-brand-50 text-brand-800' : tone === 'bad' || waitingWhy ? 'bg-red-50 text-red-700' : 'bg-sky-50 text-sky-800'}`}>
      {tone === 'busy' && !waitingWhy && <span className="mt-0.5 inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />}
      <span className="min-w-0 flex-1">{text}</span>
      {(tone !== 'busy') && <button type="button" aria-label="Hide" className="shrink-0 opacity-60 hover:opacity-100" onClick={onClose}>✕</button>}
    </p>
  );
}

/** Add / edit one printer: how it is connected (Wi-Fi / Bluetooth / USB), its name, and which labels it takes. */
function PrinterForm({ o, initial, title, submit, onSave, onCancel }: {
  o: PrintOverview; initial?: PrinterInfo; title: string; submit: string;
  onSave: (v: { transport: PrinterTransport; address: string; name: string; role: PrinterRole }) => Promise<void>; onCancel?: () => void;
}) {
  const [transport, setTransport] = useState<PrinterTransport>(initial?.transport ?? 'wifi');
  const [address, setAddress] = useState(initial?.address ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [role, setRole] = useState<PrinterRole>(initial?.role ?? 'both');
  const [busy, setBusy] = useState(false);
  const dev = o.status.devices;
  const taken = new Set(o.status.printers.filter((p) => p.id !== initial?.id).map((p) => `${p.transport}:${p.address}`));
  const options = useMemo(() => {
    if (!dev) return [];
    const all = transport === 'bluetooth'
      ? dev.serial.filter((d) => d.kind === 'bluetooth').map((d) => ({ value: d.path, label: d.path.replace('/dev/cu.', '') }))
      : transport === 'usb'
        ? [
          ...dev.cups.filter((c) => c.usb).map((c) => ({ value: c.name, label: `${c.name} (USB)` })),
          ...dev.serial.filter((d) => d.kind === 'usb').map((d) => ({ value: d.path, label: `${d.path.replace('/dev/', '')} (USB serial)` })),
          ...dev.cups.filter((c) => !c.usb).map((c) => ({ value: c.name, label: `${c.name} (other printer in macOS)` })),
        ]
        : [];
    return all.map((x) => ({ ...x, used: taken.has(`${transport}:${x.value}`) }));
  }, [dev, transport]); // eslint-disable-line react-hooks/exhaustive-deps
  const agentOnline = o.status.agents.some((a) => a.online);
  async function save() {
    setBusy(true);
    await onSave({ transport, address: address.trim(), name: name.trim() || address.trim(), role });
    setBusy(false);
  }
  return (
    <div className="mb-3 rounded-2xl border border-brand-500/25 bg-white/60 p-4 shadow-[inset_0_1px_0_rgb(255_255_255/0.9)] backdrop-blur-xl" data-testid="printer-form">
      <p className="mb-3 text-sm font-semibold text-slate-900">{title}</p>
      <MacPrinters o={o} taken={taken} chosen={transport === 'usb' ? address : ''} onPick={(c) => {
        setTransport('usb');
        setAddress(c.value);
        setName((n) => (n && n !== address ? n : c.label).slice(0, 60));
      }} />
      <div className="segmented mb-3" role="tablist" aria-label="Connection type">
        {TRANSPORTS.map((t) => (
          <button key={t.id} type="button" className="segment !normal-case" data-testid={`transport-${t.id}`} aria-current={transport === t.id ? 'page' : undefined}
            onClick={() => { setTransport(t.id); if (t.id !== initial?.transport) setAddress(''); }}>{t.label}</button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {transport === 'wifi' ? (
          <label className="block min-w-0">
            <span className="field-label">Printer IP address</span>
            <input className="field font-mono" data-testid="printer-address" placeholder="192.168.1.50" value={address} onChange={(e) => setAddress(e.target.value)} />
            <span className="mt-1.5 block text-xs text-slate-500">For Wi-Fi <b>thermal / label</b> printers (raw, port 9100 unless you add one: …:9100). The printer's self-test page shows its IP. An office printer (Brother, HP, Canon…) already added on this Mac? Pick it in <b>Printers on this Mac</b> above instead.</span>
          </label>
        ) : (
          <label className="block min-w-0">
            <span className="field-label">{transport === 'bluetooth' ? 'Paired Bluetooth printer' : 'USB / macOS printer'}</span>
            <select className="field" data-testid="printer-device" value={address} onChange={(e) => { setAddress(e.target.value); if (!name) setName(e.target.selectedOptions[0]?.text.replace(/ \(.*\)$/, '') ?? ''); }}>
              <option value="">{options.length ? 'Choose…' : agentOnline ? 'None found' : 'Print agent not running'}</option>
              {options.map((x) => <option key={x.value} value={x.value} disabled={x.used}>{x.label}{x.used ? ' – already added' : ''}</option>)}
              {address && !options.some((x) => x.value === address) && <option value={address}>{address}</option>}
            </select>
            <span className="mt-1.5 block text-xs text-slate-500">
              {transport === 'bluetooth'
                ? 'Pair it first in System Settings → Bluetooth (PIN is usually 0000 or 1234). It appears here within 10 s.'
                : 'Plug it in. Printers added in System Settings → Printers (USB or network) appear here, and so do USB serial printers.'}
            </span>
          </label>
        )}
        <div className="grid gap-3">
          <label className="block min-w-0">
            <span className="field-label">Name shown in RunPass</span>
            <input className="field" data-testid="printer-label" placeholder={`Desk ${o.status.printers.length + (initial ? 0 : 1)}`} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="field-label">Prints</span>
            <select className="field" data-testid="printer-form-role" value={role} onChange={(e) => setRole(e.target.value as PrinterRole)}>
              {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="brand" data-testid="printer-save" disabled={busy || !address.trim()} onClick={save}>{submit}</Button>
        {onCancel && <Button variant="ghost" onClick={onCancel}>Cancel</Button>}
      </div>
    </div>
  );
}

const LABEL_PRINTER = /thermal|label|receipt|pos[- ]?\d|zebra|tsc|xprinter|rongta|munbyn|dymo|brother ql|epson tm|star tsp|citizen/i;

/** Every printer this Mac knows about (added in System Settings → Printers, or plugged in by USB) – one tap fills the form. */
function MacPrinters({ o, taken, chosen, onPick }: {
  o: PrintOverview; taken: Set<string>; chosen: string; onPick: (c: { value: string; label: string }) => void;
}) {
  const dev = o.status.devices;
  const agentOnline = o.status.agents.some((a) => a.online);
  const [looking, setLooking] = useState(false);
  const list = [
    ...(dev?.cups ?? []).map((c) => ({
      value: c.name,
      label: c.description || c.name.replace(/_/g, ' '),
      detail: c.usb ? 'USB' : /^(dnssd|ipp|ipps|lpd|socket|http)/.test(c.uri) ? 'Network / Wi-Fi' : c.uri.split(':')[0],
      ready: c.ready !== false,
      office: !LABEL_PRINTER.test(`${c.name} ${c.description ?? ''}`),
    })),
    ...(dev?.serial ?? []).filter((d) => d.kind === 'usb').map((d) => ({ value: d.path, label: d.path.replace('/dev/', ''), detail: 'USB serial', ready: true, office: false })),
  ];
  const picked = list.find((x) => x.value === chosen);
  const officeHint = picked?.office && o.settings.layout.commandSet !== 'driver';
  return (
    <div className="mb-4 rounded-xl bg-white/50 p-3" data-testid="mac-printers">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="field-label !mb-0 flex-1">Printers on this Mac</span>
        <Button size="sm" variant="ghost" data-testid="mac-printers-refresh" disabled={looking}
          onClick={() => { setLooking(true); setTimeout(() => setLooking(false), 4000); }}>{looking ? 'Looking…' : 'Scan again'}</Button>
      </div>
      {!agentOnline ? (
        <p className="text-xs text-slate-500" data-testid="mac-printers-empty">The print agent is not running, so this Mac's printers can't be listed. <b>runpass</b> starts it.</p>
      ) : list.length === 0 ? (
        <p className="text-xs text-slate-500" data-testid="mac-printers-empty">No printers found on {o.status.agent?.host ?? 'this Mac'}. Add one in System Settings → Printers &amp; Scanners (or plug it in by USB) – it shows up here within a few seconds.</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {list.map((x) => {
            const used = taken.has(`usb:${x.value}`);
            const on = chosen === x.value;
            return (
              <li key={x.value}>
                <button type="button" data-testid="mac-printer" data-name={x.value} disabled={used} onClick={() => onPick(x)}
                  className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm transition ${on ? 'border-brand-500 bg-brand-500/10' : 'border-slate-200 bg-white/70 hover:border-brand-500/50'} ${used ? 'cursor-not-allowed opacity-50' : ''}`}>
                  <span className={`dot !h-2 !w-2 ${x.ready ? 'bg-brand-500' : 'bg-amber-500'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-800">{x.label}</span>
                    <span className="block truncate text-xs text-slate-500">{x.detail}{x.ready ? '' : ' · paused in macOS'}{used ? ' · already added' : on ? ' · selected' : ''}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {officeHint && (
        <p className="mt-2 text-xs text-amber-700" data-testid="mac-printer-office-hint">
          {picked!.label} looks like an office (sheet) printer: after adding it, set <b>Printer type → Office printer</b> and the paper (A4, A5, A6…) under Paper below.
        </p>
      )}
    </div>
  );
}

function AgentInfo({ o }: { o: PrintOverview }) {
  const a = o.status.agent;
  const others = o.status.agents.filter((x) => x.online && x.host !== a?.host);
  const [key, setKey] = useState('');
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-5 border-t divider pt-4 text-sm" data-testid="agent-info">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`dot !h-2 !w-2 ${a?.online ? 'bg-brand-500' : 'bg-red-500'}`} />
        <span className="min-w-0 flex-1 leading-snug text-slate-600">
          {a?.online ? <>Print agent running on <b className="font-semibold text-slate-800">{a.host}</b> (v{a.version}){others.length ? <> and {others.map((x) => x.host).join(', ')}</> : null}</> : <>Print agent not running{a ? ` – last seen ${fmtDateTime(a.lastSeenAt)}` : ''}. <b>runpass</b> starts it on this Mac.</>}
        </span>
        <Button variant="ghost" size="sm" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Printer on another computer?'}</Button>
      </div>
      {open && (
        <div className="mt-3 space-y-2 rounded-xl bg-white/40 p-3 text-[13px] leading-relaxed text-slate-600">
          <p>Copy the <b>runpass</b> folder to that computer (Node.js needed), then run:</p>
          <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-100">{`RUNPASS_URL=<this Mac's link> RUNPASS_AGENT_KEY=${key || '<agent key>'} node print-agent/agent.mjs`}</pre>
          <div className="flex flex-wrap items-center gap-2">
            <span>Agent key: <code data-testid="agent-key">{key || `••••${o.agentKeyHint}`}</code></span>
            {!key && <Button variant="glass" size="sm" onClick={() => data.getAgentKey().then((r) => setKey(r.key))}>Show</Button>}
            <Button variant="ghost" size="sm" onClick={() => { if (confirm('Make a new agent key? Agents on other computers stop until they get the new key (this Mac updates by itself).')) data.regenerateAgentKey().then((r) => setKey(r.key)); }}>New key</Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------- paper & alignment ----------------
type NumKey = keyof typeof LAYOUT_LIMITS & keyof PaperLayout;
/** len = a length (shown in the chosen unit, stored in mm); otherwise shown as is. */
type FieldDef = { k: NumKey; label: string; len?: true; unit?: string; step?: number };
const NUM_FIELDS: FieldDef[][] = [
  [
    { k: 'paperWidthMm', label: 'Paper width', len: true },
    { k: 'paperHeightMm', label: 'Paper height', len: true },
    { k: 'printableWidthMm', label: 'Print head width', len: true },
  ],
  [
    { k: 'marginLeftMm', label: 'Left margin', len: true },
    { k: 'marginRightMm', label: 'Right margin', len: true },
    { k: 'marginTopMm', label: 'Top margin', len: true },
    { k: 'marginBottomMm', label: 'Bottom margin', len: true },
  ],
  [
    { k: 'barcodeWidthMm', label: 'QR width', len: true },
    { k: 'barcodeHeightMm', label: 'QR height', len: true },
    { k: 'nameFontPt', label: 'Name font size', unit: 'pt', step: 1 },
    { k: 'barcodeTextPt', label: 'Number under QR code (0 = auto)', unit: 'pt', step: 1 },
    { k: 'gapMm', label: 'Line spacing', len: true },
  ],
  [
    { k: 'offsetXMm', label: 'Calibration X (+ right)', len: true },
    { k: 'offsetYMm', label: 'Calibration Y (+ down)', len: true },
    { k: 'darkness', label: 'Print density', unit: '1–8', step: 1 },
    { k: 'feedMm', label: 'Paper feed after', len: true },
  ],
];
const UNITS: LengthUnit[] = ['mm', 'cm', 'in', 'm'];
const fmtLen = (mm: number, u: LengthUnit) => `${toUnit(mm, u)}`;

/** Number field that shows a length in the chosen unit; typing never gets reformatted under the cursor. */
function NumField({ def, mm, unit, onChange }: { def: FieldDef; mm: number; unit: LengthUnit; onChange: (mm: number | '') => void }) {
  const [min, max] = LAYOUT_LIMITS[def.k];
  const show = (v: number | '') => (v === '' || !Number.isFinite(v) ? '' : def.len ? fmtLen(v, unit) : String(v));
  const [text, setText] = useState(show(mm));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(show(mm)); }, [mm, unit]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = Number(mm);
  const bad = text === '' || !Number.isFinite(n) || n < min || n > max;
  const u = def.len ? unit : def.unit!;
  return (
    <label className="block min-w-0">
      <span className="field-label truncate" title={def.label}>{def.label}</span>
      <span className="relative block">
        <input type="number" inputMode="decimal" step={def.len ? UNIT_STEP[unit] : def.step} data-testid={`layout-${def.k}`}
          className={`field pr-12 tabular-nums ${bad ? '!border-red-400 !ring-red-500/15' : ''}`}
          value={text}
          onFocus={() => (focused.current = true)}
          onBlur={() => { focused.current = false; setText(show(mm)); }}
          onChange={(e) => {
            setText(e.target.value);
            const v = e.target.value === '' ? '' : Number(e.target.value);
            onChange(v === '' || !Number.isFinite(v) ? '' : def.len ? Math.round(fromUnit(v, unit) * 1000) / 1000 : v);
          }} />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-slate-400">{u}</span>
      </span>
      {bad && <span className="mt-1 block text-xs text-red-600">{def.len ? `${fmtLen(min, unit)}–${fmtLen(max, unit)} ${unit}` : `${min}–${max}`}</span>}
    </label>
  );
}

function Paper({ o, run }: { o: PrintOverview; run: Run }) {
  const saved = o.settings.layout;
  const [draft, setDraft] = useState<PaperLayout>(saved);
  const [view, setView] = useState<'entry' | 'exit' | 'calibration'>('entry');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const lastSaved = useRef(JSON.stringify(saved));
  useEffect(() => { // someone else saved → follow, unless we're editing
    const s = JSON.stringify(saved);
    if (s !== lastSaved.current) {
      const clean = JSON.stringify(draft) === lastSaved.current; // no unsaved edits → take the server's version
      lastSaved.current = s;
      if (clean) setDraft(saved);
    }
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps

  // Preview follows the fields after a short pause (it's rendered by the server exactly as it prints).
  const [previewLayout, setPreviewLayout] = useState(draft);
  const invalid = NUM_FIELDS.flat().find(({ k }) => {
    const n = Number(draft[k]);
    const [min, max] = LAYOUT_LIMITS[k];
    return (draft[k] as unknown) === '' || !Number.isFinite(n) || n < min || n > max;
  });
  useEffect(() => { if (invalid) return; const t = setTimeout(() => setPreviewLayout(draft), 250); return () => clearTimeout(t); }, [draft, invalid]);
  const set = <K extends keyof PaperLayout>(k: K, v: PaperLayout[K]) => { setDraft((d) => ({ ...d, [k]: v })); setMsg(null); };
  const unit = draft.unit ?? 'mm';

  /** Typing a paper size by hand makes it "Custom" (unless it happens to match a listed size). */
  function setLen(k: NumKey, mm: number | '') {
    setDraft((d) => {
      const next = { ...d, [k]: mm } as PaperLayout;
      if (k === 'paperWidthMm' || k === 'paperHeightMm') {
        next.paperPreset = PAPER_PRESETS.find((p) => (p.widthMm === next.paperWidthMm && p.heightMm === next.paperHeightMm) || (p.widthMm === next.paperHeightMm && p.heightMm === next.paperWidthMm))?.id ?? 'custom';
        if (k === 'paperWidthMm' && typeof mm === 'number' && next.commandSet === 'driver') next.printableWidthMm = mm; // office printers print the full sheet
      }
      return next;
    });
    setMsg(null);
  }
  function choosePreset(id: string) {
    setDraft((d) => applyPreset(d, id));
    setMsg(null);
  }
  function swap() {
    setDraft((d) => {
      const w = d.paperHeightMm;
      const h = d.paperWidthMm;
      const match = PAPER_PRESETS.find((p) => (p.widthMm === w && p.heightMm === h) || (p.widthMm === h && p.heightMm === w));
      return { ...d, paperWidthMm: w, paperHeightMm: h, printableWidthMm: d.commandSet === 'driver' ? w : Math.min(d.printableWidthMm, w), paperPreset: match?.id ?? 'custom' };
    });
  }

  async function save() {
    const ok = await run(() => data.savePrintSettings({ layout: draft }));
    lastSaved.current = JSON.stringify(draft);
    setMsg(ok ? { ok: true, text: 'Saved. New labels use these measurements.' } : null);
  }
  async function calibrate() {
    if (dirty && !(await run(() => data.savePrintSettings({ layout: draft })))) return;
    lastSaved.current = JSON.stringify(draft);
    if (await run(() => data.testPrint('calibration'))) setMsg({ ok: true, text: 'Calibration page sent. Measure it: the 10 mm square should be 10 mm, the box should sit on the margins. Adjust Calibration X / Y and print again.' });
  }

  const sheet = draft.commandSet === 'driver';
  const pvW = previewLayout.paperWidthMm;
  const sel = 'field';
  return (
    <Card>
      <SectionTitle
        title="Paper & alignment"
        sub={`Pick a paper size or type your own, in ${unit === 'in' ? 'inches' : unit === 'm' ? 'metres' : unit === 'cm' ? 'centimetres' : 'millimetres'}. The preview is the exact image sent to the printer (grey = outside the print head, blue = margins).`}
        right={<>
          <Button variant="glass" data-testid="calibration-print" disabled={!o.status.printers.length || !!invalid} onClick={calibrate}>Calibration print</Button>
          <Button variant="ghost" disabled={!dirty} onClick={() => { setDraft(saved); setMsg(null); }}>Undo changes</Button>
          <Button variant="brand" data-testid="layout-save" disabled={!dirty || !!invalid} onClick={save}>Save</Button>
        </>}
      />
      {msg && <div className="mb-4"><Notice tone={msg.ok ? 'ok' : 'error'} data-testid="layout-msg">{msg.text}</Notice></div>}

      <div className="mb-5 flex flex-wrap items-end gap-3 rounded-2xl border border-white/70 bg-white/45 p-3 shadow-[inset_0_1px_0_rgb(255_255_255/0.9)] backdrop-blur-xl">
        <label className="block min-w-[220px] flex-1">
          <span className="field-label">Paper size</span>
          <select className={sel} data-testid="paper-preset" value={draft.paperPreset ?? 'custom'} onChange={(e) => choosePreset(e.target.value)}>
            <optgroup label="Thermal rolls">{PAPER_PRESETS.filter((p) => p.kind === 'thermal').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
            <optgroup label="Labels">{PAPER_PRESETS.filter((p) => p.kind === 'label').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
            <optgroup label="Sheets (office printer)">{PAPER_PRESETS.filter((p) => p.kind === 'sheet').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
            <option value="custom">Custom size…</option>
          </select>
        </label>
        <div>
          <span className="field-label">Units</span>
          <div className="segmented !p-0.5" role="radiogroup" aria-label="Units">
            {UNITS.map((u) => (
              <button key={u} type="button" role="radio" aria-checked={unit === u} aria-current={unit === u ? 'page' : undefined} data-testid={`unit-${u}`}
                className="segment !h-10 !px-3.5 !normal-case" onClick={() => set('unit', u)}>{u}</button>
            ))}
          </div>
        </div>
        <Button variant="glass" className="!h-11" data-testid="paper-swap" title="Swap width and height (portrait ↔ landscape)" onClick={swap}>⇄ Rotate</Button>
        <p className="w-full text-xs text-slate-500" data-testid="paper-size-text">
          {toUnit(draft.paperWidthMm || 0, unit)} × {toUnit(draft.paperHeightMm || 0, unit)} {unit}
          {unit !== 'mm' && <> · {draft.paperWidthMm} × {draft.paperHeightMm} mm</>}
          {sheet ? ' · office printer' : ` · print head ${toUnit(draft.printableWidthMm || 0, unit)} ${unit}`}
        </p>
        {sheet && (
          <div className="w-full" data-testid="office-paper">
            <p className="mb-1.5 text-xs font-medium text-slate-600">Which paper does the printer use?</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <PaperOption testid="office-paper-tray" on={(o.settings.officePaper ?? 'tray') === 'tray'} onClick={() => run(() => data.savePrintSettings({ officePaper: 'tray' }))}
                title="The paper already in the tray (recommended)" sub="E.g. A4 – the label prints at its real size in the top-left corner; cut it out. Never gets stuck waiting for paper." />
              <PaperOption testid="office-paper-exact" on={o.settings.officePaper === 'exact'} onClick={() => run(() => data.savePrintSettings({ officePaper: 'exact' }))}
                title="Paper of exactly this size" sub="Load it in the printer first (manual slot) – otherwise the printer stops and waits for it." />
            </div>
          </div>
        )}
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className="space-y-4">
          {NUM_FIELDS.map((row, i) => (
            <div key={i} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {row.map((def) => (
                <NumField key={def.k} def={def} unit={unit} mm={draft[def.k] as number}
                  onChange={(v) => (def.len ? setLen(def.k, v) : set(def.k, v as never))} />
              ))}
            </div>
          ))}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="block min-w-0"><span className="field-label">Horizontal</span>
              <select className={sel} data-testid="layout-hAlign" value={draft.hAlign} onChange={(e) => set('hAlign', e.target.value as PaperLayout['hAlign'])}>
                <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
              </select></label>
            <label className="block min-w-0"><span className="field-label">Vertical</span>
              <select className={sel} data-testid="layout-vAlign" value={draft.vAlign} onChange={(e) => set('vAlign', e.target.value as PaperLayout['vAlign'])}>
                <option value="top">Top</option><option value="middle">Middle</option><option value="bottom">Bottom</option>
              </select></label>
            <label className="block min-w-0"><span className="field-label">QR position</span>
              <select className={sel} data-testid="layout-barcodePosition" value={draft.barcodePosition} onChange={(e) => set('barcodePosition', e.target.value as PaperLayout['barcodePosition'])}>
                <option value="below-name">Below name</option><option value="above-name">Above name</option>
              </select></label>
            <label className="block min-w-0"><span className="field-label">Font</span>
              <select className={sel} data-testid="layout-fontFamily" value={draft.fontFamily} onChange={(e) => set('fontFamily', e.target.value as PaperLayout['fontFamily'])}>
                <option value="sans">Sans</option><option value="serif">Serif</option><option value="mono">Mono</option><option value="cursive">Cursive</option>
              </select></label>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="block min-w-0"><span className="field-label">Resolution</span>
              <select className={sel} data-testid="layout-dpi" value={draft.dpi} onChange={(e) => set('dpi', Number(e.target.value))}>
                <option value={203}>203 dpi</option><option value={300}>300 dpi</option><option value={600}>600 dpi</option>
              </select></label>
            <label className="block min-w-0"><span className="field-label">Printer type</span>
              <select className={sel} data-testid="layout-commandSet" value={draft.commandSet} onChange={(e) => {
                const v = e.target.value as PaperLayout['commandSet'];
                setDraft((d) => ({ ...d, commandSet: v, ...(v === 'driver' ? { printableWidthMm: d.paperWidthMm, cut: false, feedMm: 0 } : {}) }));
              }}>
                <option value="generic">Thermal / label</option><option value="epson">Epson thermal</option><option value="driver">Office printer</option>
              </select></label>
            <div className="col-span-2 grid grid-cols-3 items-end gap-2">
              <Toggle testid="layout-nameBold" on={draft.nameBold} onChange={(v) => set('nameBold', v)} label="Bold name" />
              <Toggle testid="layout-barcodeText" on={draft.barcodeText} onChange={(v) => set('barcodeText', v)} label="Code text" />
              <Toggle testid="layout-cut" on={draft.cut} disabled={sheet} onChange={(v) => set('cut', v)} label="Cut" />
            </div>
          </div>
          <p className="text-xs leading-relaxed text-slate-500">
            {sheet
              ? 'Office printer: choose the printer on the USB / macOS printers tab above (any printer added in System Settings → Printers, USB or network). Print density and feed are set by the printer itself.'
              : '58 mm roll → head 48 mm · 80 mm roll → head 72 mm. Labels on a roll: set the label size as paper width × height.'}
            <button type="button" className="ml-1 underline" onClick={() => setDraft({ ...DEFAULT_LAYOUT, unit })}>Reset to 58 × 40 mm defaults</button>
          </p>
        </div>

        <div className="min-w-0">
          <div className="segmented mb-3" role="tablist" aria-label="Preview">
            {(['entry', 'exit', 'calibration'] as const).map((v) => (
              <button key={v} type="button" className="segment" data-testid={`preview-${v}`} aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)}>
                {v === 'entry' ? 'Entry label' : v === 'exit' ? 'Exit label' : 'Calibration'}
              </button>
            ))}
          </div>
          <div className="glass-inset grid max-h-[640px] place-items-center overflow-auto p-4">
            {invalid ? <p className="py-10 text-sm text-red-600">Fix the red field to see the preview.</p> : (
              <img data-testid="print-preview" alt={`${view} label preview`} src={data.printPreviewUrl(view, previewLayout, o.settings.includeRegistrationId)}
                style={{ width: pvW <= 120 ? pvW * 6 : '100%', maxWidth: '100%' }}
                className={`rounded-sm bg-white shadow-[0_0_0_1px_rgb(15_23_42/0.08),0_6px_18px_-6px_rgb(15_23_42/0.25)] ${pvW <= 120 ? '[image-rendering:pixelated]' : ''}`} />
            )}
          </div>
          <p className="mt-2 text-center text-xs text-slate-500" data-testid="preview-size">
            {toUnit(previewLayout.paperWidthMm, unit)} × {toUnit(previewLayout.paperHeightMm, unit)} {unit}{view === 'exit' ? ' · name only' : ''}
            {(previewLayout.offsetXMm || previewLayout.offsetYMm) ? ` · calibration X ${toUnit(previewLayout.offsetXMm, unit)} / Y ${toUnit(previewLayout.offsetYMm, unit)} ${unit} is added when printing` : ''}
          </p>
          <div className="mt-3 flex justify-center gap-2">
            <Button variant="glass" size="sm" disabled={!o.status.printers.length} onClick={() => run(() => data.testPrint(view))}>Print this {view === 'calibration' ? 'page' : 'sample'}</Button>
          </div>
        </div>
      </div>
    </Card>
  );
}

// ---------------- queue ----------------
const STATUS_TONE: Record<PrintJobStatus, string> = {
  HELD: 'bg-violet-100/80 text-violet-800',
  PENDING: 'bg-amber-100/80 text-amber-800',
  PRINTING: 'bg-sky-100/80 text-sky-800',
  PRINTED: 'pill-on',
  FAILED: 'bg-red-100/80 text-red-700',
};

function Queue({ o, run }: { o: PrintOverview; run: Run }) {
  const [filter, setFilter] = useState<'open' | 'all' | PrintJobStatus>('open');
  const rows = o.jobs.filter((j) => (filter === 'all' ? true : filter === 'open' ? j.status !== 'PRINTED' : j.status === filter));
  const counts = { open: o.jobs.filter((j) => j.status !== 'PRINTED').length, all: o.jobs.length };
  const act = (j: PrintJob, a: 'retry' | 'reprint' | 'cancel' | 'print') => run(() => data.printJobAction(j.id, a));
  // Removing: one by one (✕ on the row) or ticked ones together. Jobs printing right now can't be removed.
  const [sel, setSel] = useState<Set<string>>(new Set());
  const removable = rows.filter((j) => j.status !== 'PRINTING');
  const picked = removable.filter((j) => sel.has(j.id));
  const allPicked = removable.length > 0 && picked.length === removable.length;
  const tick = (id: string, on: boolean) => setSel((x) => { const n = new Set(x); if (on) n.add(id); else n.delete(id); return n; });
  async function remove(ids: string[], what: string) {
    if (!ids.length || !confirm(`Remove ${what} from the queue?\n\nThe check-in / check-out itself stays recorded – only the print job goes.`)) return;
    if (await run(() => data.removePrintJobs(ids))) setSel((x) => new Set([...x].filter((id) => !ids.includes(id))));
  }
  const box = 'h-4 w-4 cursor-pointer rounded accent-brand-600';
  return (
    <Card flush>
      <div className="flex flex-wrap items-center gap-3 px-5 pb-3 pt-5 sm:px-6">
        <div className="mr-auto min-w-0">
          <h2 className="text-[17px] font-semibold leading-6">Print queue</h2>
          <p className="text-sm text-slate-500">Printed one at a time. A job is “Printed” only after the print agent confirms it.</p>
        </div>
        <div className="segmented" role="tablist" aria-label="Filter jobs">
          {([['open', `Waiting & failed (${counts.open})`], ...(o.stats.held ? [['HELD', `Waiting for Print (${o.stats.held})`] as const] : []), ['FAILED', 'Failed'], ['PRINTED', 'Printed'], ['all', `All (${counts.all})`]] as const).map(([k, label]) => (
            <button key={k} type="button" className="segment !h-8 !text-[13px]" aria-current={filter === k ? 'page' : undefined} data-testid={`queue-filter-${k}`} onClick={() => setFilter(k)}>{label}</button>
          ))}
        </div>
        <Button variant="glass" size="sm" data-testid="retry-failed" disabled={!o.stats.failed} onClick={() => run(() => data.retryFailedPrints())}>Retry failed</Button>
      </div>
      {picked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t divider bg-white/60 px-5 py-2.5 backdrop-blur-xl sm:px-6" data-testid="queue-selection">
          <span className="pill pill-on tabular-nums" data-testid="queue-selected">{picked.length} selected</span>
          {picked.some((j) => j.status === 'HELD') && (
            <Button size="sm" variant="brand" data-testid="queue-print-selected"
              onClick={async () => { const ids = picked.filter((j) => j.status === 'HELD').map((j) => j.id); if (await run(() => data.releasePrintJobs(ids))) setSel(new Set()); }}>
              Print {picked.filter((j) => j.status === 'HELD').length}</Button>
          )}
          <Button size="sm" variant="danger" data-testid="queue-remove-selected" onClick={() => remove(picked.map((j) => j.id), picked.length === 1 ? '1 job' : `${picked.length} jobs`)}>Remove {picked.length}</Button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSel(new Set())}>Clear</Button>
        </div>
      )}
      <div className="max-h-[520px] overflow-auto border-t divider">
        <table className="table">
          <thead><tr>
            <th className="w-10 !pr-0"><input type="checkbox" className={box} aria-label="Select all jobs shown" data-testid="queue-select-all" checked={allPicked} disabled={!removable.length}
              ref={(el) => { if (el) el.indeterminate = picked.length > 0 && !allPicked; }}
              onChange={(e) => setSel(e.target.checked ? new Set(removable.map((j) => j.id)) : new Set())} /></th>
            <th>Job</th><th>Participant</th><th>Event</th><th>Created</th><th>Printer</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
          <tbody>
            {rows.map((j) => (
              <tr key={j.id} data-testid="print-job" data-id={j.id} data-status={j.status} data-event={j.event} data-name={j.data.name} className={sel.has(j.id) ? '!bg-brand-50/60' : ''}>
                <td className="!pr-0">{j.status !== 'PRINTING' && <input type="checkbox" className={box} aria-label={`Select job ${j.id.slice(3, 11)}`} data-testid="queue-select" checked={sel.has(j.id)} onChange={(e) => tick(j.id, e.target.checked)} />}</td>
                <td className="font-mono text-xs text-slate-500" title={`${j.id}\ntransaction ${j.transactionId}`}>{j.id.slice(3, 11)}{j.reprintOf && <span className="pill pill-off ml-1 !px-1.5">reprint</span>}</td>
                <td className="max-w-[200px]"><p className="truncate font-medium">{j.template === 'calibration' ? 'Calibration page' : j.data.name || '—'}</p>
                  <p className="truncate font-mono text-xs text-slate-500">{j.registrationId ? `Reg ${j.registrationId.replace(/-/g, '').slice(0, 8).toUpperCase()}` : j.event === 'TEST' ? 'test print' : ''}</p></td>
                <td><span className="pill pill-off">{j.event === 'TEST' ? `TEST · ${j.template}` : j.event}</span></td>
                <td className="whitespace-nowrap text-slate-600">{fmtDateTime(j.createdAt)}<p className="text-xs text-slate-400">by {j.createdBy}</p></td>
                <td className="max-w-[160px] truncate text-xs text-slate-500" title={j.printerId} data-testid="job-printer">
                  {j.printerId
                    ? o.status.printers.find((p) => p.id === j.printerId)?.name ?? (j.printerId.startsWith('PR-') ? 'Removed printer' : j.printerId)
                    : j.targetPrinterId ? `→ ${o.status.printers.find((p) => p.id === j.targetPrinterId)?.name ?? 'removed printer'}` : '—'}
                </td>
                <td className="max-w-[260px]">
                  <span className={`pill ${STATUS_TONE[j.status]}`} data-testid="job-status">{j.status === 'HELD' ? 'WAITING FOR PRINT' : j.status}</span>
                  {j.attempts > 1 && <span className="ml-1 text-xs text-slate-400">try {j.attempts}</span>}
                  {j.status === 'PRINTED' && j.printedAt && <p className="text-xs text-slate-500">{fmtDateTime(j.printedAt)}</p>}
                  {j.error && j.status !== 'PRINTED' && <p className="mt-0.5 line-clamp-2 text-xs text-red-700" title={j.error}>{j.error}</p>}
                </td>
                <td className="whitespace-nowrap text-right">
                  {j.status === 'FAILED' && <Button size="sm" variant="brand" data-testid="job-retry" onClick={() => act(j, 'retry')}>Retry</Button>}
                  {j.status === 'HELD' && <Button size="sm" variant="brand" data-testid="job-print" onClick={() => act(j, 'print')}>Print</Button>}
                  {(j.status === 'PENDING' || j.status === 'HELD') && <Button size="sm" variant="ghost" className="ml-1" data-testid="job-cancel" onClick={() => act(j, 'cancel')}>Cancel</Button>}
                  {j.status !== 'PENDING' && j.status !== 'HELD' && j.status !== 'PRINTING' && (
                    <Button size="sm" variant="glass" className="ml-1" data-testid="job-reprint"
                      onClick={() => { if (j.status !== 'PRINTED' || confirm(`Print another copy for ${j.data.name || 'this job'}?`)) act(j, 'reprint'); }}>Reprint</Button>
                  )}
                  {j.status !== 'PRINTING' && (
                    <button type="button" className="btn btn-ghost btn-sm ml-1 !w-8 !px-0 !text-red-600 hover:!bg-red-50" aria-label="Remove this job" title="Remove from the queue" data-testid="job-remove"
                      onClick={() => remove([j.id], `this job (${j.template === 'calibration' ? 'calibration page' : j.data.name || j.event})`)}>✕</button>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={8} className="py-10 text-center text-slate-500">{filter === 'open' ? 'Nothing waiting – all caught up.' : 'No jobs.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function ActivityLog({ o }: { o: PrintOverview }) {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <SectionTitle title="Printing activity" sub="Every job, printer and settings change (latest 100)." right={<Button variant="ghost" size="sm" data-testid="log-toggle" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</Button>} />
      {open && (
        <ul className="max-h-80 space-y-1 overflow-auto font-mono text-xs" data-testid="print-log">
          {o.log.map((l, i) => (
            <li key={i} className={l.level === 'error' ? 'text-red-700' : l.level === 'warn' ? 'text-amber-700' : 'text-slate-600'}>
              <span className="text-slate-400">{fmtDateTime(l.at)}</span> {l.msg}{l.jobId ? <span className="text-slate-400"> · {l.jobId.slice(3, 11)}</span> : ''}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
