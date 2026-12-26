import { lazy, Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { data } from '../data/index.ts';
import type { RunnerPageAdmin } from '../data/DataService.ts';
import type { Participant, RunnerPageSettings } from '../../shared/types.ts';
import { Button, Card, Notice, SectionTitle } from '../components/ui.tsx';
import { Icon } from '../components/icons.tsx';
import { copyText } from '../components/runner.tsx';
import { Toggle } from './AdminPrinter.tsx';
import { Census } from './AdminCensus.tsx';
const RegFormQuestions = lazy(() => import('./AdminRegFormQuestions.tsx'));

/**
 * Admin → Reg form: the runner page's bib and certificate, the Google Sheet backup, the QR code prefix and the census.
 * (The public registration link + QR live in the Share link tab.)
 */
export function RegForm({ rows }: { rows: Participant[] }) {
  const [cfg, setCfg] = useState<RunnerPageAdmin | null>(null);
  const [err, setErr] = useState('');
  const [sub, setSub] = useState<'settings' | 'questions'>('settings');
  useEffect(() => { data.getRunnerPage().then(setCfg, (e) => setErr(e.message)); }, []);
  if (!cfg) return <Card>{err ? <Notice tone="error">{err}</Notice> : 'Loading…'}</Card>;
  return (
    <div className="space-y-4 pb-10">
      <div className="tabs" role="group" aria-label="Reg form sections">
        <button type="button" aria-current={sub === 'settings' ? 'page' : undefined} className="tab" data-testid="regform-tab-settings" onClick={() => setSub('settings')}>Settings</button>
        <button type="button" aria-current={sub === 'questions' ? 'page' : undefined} className="tab" data-testid="regform-tab-questions" onClick={() => setSub('questions')}>Questions</button>
      </div>
      {sub === 'settings' ? (
        <>
          <RunnerPage cfg={cfg} onSaved={setCfg} />
          <SheetBackup cfg={cfg} onSaved={(backup) => setCfg({ ...cfg, backup })} />
          <BarcodePrefix />
          <Census rows={rows} />
        </>
      ) : (
        <Suspense fallback={<Card>Loading…</Card>}><RegFormQuestions /></Suspense>
      )}
    </div>
  );
}

type Draft = {
  eventName: string; subHeading: string; bibOn: boolean; bibFrom: string; regHeading: string; regEyebrow: string; regEyebrowSize: number; regDescriptions: string[];
  eventDate: string; eventTime: string; venue: string; mapUrl: string;
};
const toDraft = (s: RunnerPageSettings): Draft => ({
  eventName: s.eventName, subHeading: s.subHeading ?? '', bibOn: s.bibOn !== false, bibFrom: String(s.bibFrom), regHeading: s.regHeading ?? '', regEyebrow: s.regEyebrow ?? '', regEyebrowSize: s.regEyebrowSize ?? 0,
  regDescriptions: s.regDescriptions?.length ? s.regDescriptions : [s.regDescription ?? ''],
  eventDate: s.eventDate ?? '', eventTime: s.eventTime ?? '', venue: s.venue ?? '', mapUrl: s.mapUrl ?? '',
});

/** What runners see: when and where, the registration page's titles, the bib number and the certificate. */
function RunnerPage({ cfg, onSaved }: { cfg: RunnerPageAdmin; onSaved: (c: RunnerPageAdmin) => void }) {
  const [d, setD] = useState<Draft>(toDraft(cfg.settings));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [v, setV] = useState(0); // refreshes the previews after saving
  const saved = toDraft(cfg.settings);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const patch = (p: Partial<Draft>) => { setD((cur) => ({ ...cur, ...p })); setMsg(null); };
  async function save() {
    setBusy(true);
    try {
      const r = await data.saveRunnerPage({
        eventName: d.eventName, subHeading: d.subHeading.trim(), bibOn: d.bibOn, bibFrom: Number(d.bibFrom), regHeading: d.regHeading.trim(), regEyebrow: d.regEyebrow.trim(), regEyebrowSize: d.regEyebrowSize,
        regDescriptions: d.regDescriptions.map((x) => x.trim()).filter(Boolean),
        eventDate: d.eventDate, eventTime: d.eventTime, venue: d.venue.trim(), mapUrl: d.mapUrl.trim(),
      });
      onSaved(r);
      setD(toDraft(r.settings));
      setV((x) => x + 1);
      setMsg({ ok: true, text: 'Saved. Runners see it straight away.' });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const text = (k: 'eventName' | 'subHeading' | 'regHeading' | 'regEyebrow' | 'venue' | 'mapUrl', label: string, more: { hint?: string; placeholder?: string; max?: number; type?: string } = {}) => (
    <label className="block min-w-0">
      <span className="field-label">{label}</span>
      <input className="field" type={more.type ?? 'text'} maxLength={more.max ?? 60} value={d[k]} placeholder={more.placeholder} onChange={(e) => patch({ [k]: e.target.value })} data-testid={`rp-${k}`} />
      {more.hint && <span className="mt-1 block text-sm text-ink-2">{more.hint}</span>}
    </label>
  );
  return (
    <>
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card>
          <SectionTitle title="When and where" sub="Shown on the start page, the registration form and every race pass. Leave a field empty to hide it." />
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block min-w-0"><span className="field-label">Date of the run</span>
                <input className="field" type="date" value={d.eventDate} onChange={(e) => patch({ eventDate: e.target.value })} data-testid="rp-eventDate" /></label>
              <label className="block min-w-0"><span className="field-label">Start time</span>
                <input className="field" type="time" value={d.eventTime} onChange={(e) => patch({ eventTime: e.target.value })} data-testid="rp-eventTime" /></label>
            </div>
            {text('venue', 'Place', { placeholder: 'e.g. the ground and the town', max: 120 })}
            {text('mapUrl', 'Map link', { placeholder: 'https://maps.app.goo.gl/…', hint: 'In Google Maps: Share → Copy link. Runners tap it for directions.', max: 500, type: 'url' })}
          </div>
        </Card>
        <Card>
          <SectionTitle title="Registration page" sub="The titles at the top of the form." />
          <div className="space-y-4">
            {text('regHeading', 'Name of the run', { placeholder: 'Swadeshi', hint: 'For example Swadeshi, Karyalaya.' })}
            {text('regEyebrow', 'Small line above the title', { placeholder: 'Swadeshi Run · Registration', hint: 'Empty: the name of the run and “· Registration”.', max: 80 })}
            <div className="min-w-0">
              <span className="field-label">Size of that line</span>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn btn-outline btn-sm !px-3" aria-label="A− smaller line" data-testid="rp-regEyebrow-size-dec" onClick={() => patch({ regEyebrowSize: Math.max(10, (d.regEyebrowSize || 17) - 1) })}>A−</button>
                <input type="range" min={10} max={36} step={1} value={d.regEyebrowSize || 17} aria-label="Size of the line above the title" onChange={(e) => patch({ regEyebrowSize: Number(e.target.value) })} data-testid="rp-regEyebrow-size-range" className="w-40 accent-brand" />
                <button type="button" className="btn btn-outline btn-sm !px-3" aria-label="A+ larger line" data-testid="rp-regEyebrow-size-inc" onClick={() => patch({ regEyebrowSize: Math.min(36, (d.regEyebrowSize || 17) + 1) })}>A+</button>
                <span className="text-base tabular-nums text-ink-2" data-testid="rp-regEyebrow-size-value">{d.regEyebrowSize ? `${d.regEyebrowSize}px` : 'normal'}</span>
                {d.regEyebrowSize !== 0 && <button type="button" className="btn btn-ghost btn-sm" data-testid="rp-regEyebrow-size-reset" onClick={() => patch({ regEyebrowSize: 0 })}>Back to normal</button>}
              </div>
            </div>
            <div className="min-w-0">
              <span className="field-label">Distances</span>
              <div className="space-y-2">
                {d.regDescriptions.map((x, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input className="field" maxLength={80} value={x} placeholder="5 km" aria-label={`Event description ${i + 1}`} onChange={(e) => patch({ regDescriptions: d.regDescriptions.map((y, j) => (j === i ? e.target.value : y)) })} data-testid="rp-regDescription" />
                    {d.regDescriptions.length > 1 && <button type="button" className="btn btn-ghost btn-sm !text-bad hover:!bg-bad-tint" aria-label={`Remove description ${i + 1}`} onClick={() => patch({ regDescriptions: d.regDescriptions.filter((_, j) => j !== i) })}>Remove</button>}
                  </div>
                ))}
              </div>
              <button type="button" className="btn btn-soft btn-sm mt-2" data-testid="rp-regDescription-add" onClick={() => patch({ regDescriptions: [...d.regDescriptions, ''] })}>+ Add another</button>
            </div>
          </div>
        </Card>
        <Card>
          <SectionTitle title="Bib number" sub="Given at check-in, in check-in order, and shown on the runner's page." />
          <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_11rem]">
            <div className="space-y-4">
              {text('eventName', 'Event name on the bib', { placeholder: '5 km Run' })}
              {text('subHeading', 'Line below it', { placeholder: 'RUN FOR SWADESHI' })}
              <label className="block w-44"><span className="field-label">First bib number</span>
                <input className="field tabular-nums" type="number" min={1} value={d.bibFrom} onChange={(e) => patch({ bibFrom: e.target.value })} data-testid="rp-bibFrom" /></label>
              <Toggle testid="rp-bib-toggle" on={d.bibOn} onChange={(on) => patch({ bibOn: on })} label="Bib number on runner page" sub="Off: check-in and bib printing still work, the page just doesn't show the number." />
            </div>
            <img src={`/api/admin/runner-page/bib-preview.png?v=${v}`} alt="Bib preview" className="w-44 rounded-xl border border-line" />
          </div>
        </Card>
        <Card>
          <SectionTitle title="Certificate" sub={cfg.uploadedCertificate ? 'What runners get after the finish, with their own name on it.' : 'Now runners get only their name on plain paper. Choose a ready-made certificate and change it as you like.'} />
          {cfg.certificatePaper && cfg.certificatePaper.widthMm > 0 && (
            <p className="mb-3 text-base text-ink-2" data-testid="rp-cert-paper">
              Paper: <b className="text-ink">{cfg.certificatePaper.preset ? cfg.certificatePaper.preset.replace(/\s*\(.*\)$/, '') : 'Custom'}</b> · {cfg.certificatePaper.widthMm} × {cfg.certificatePaper.heightMm} mm · {cfg.certificatePaper.widthMm >= cfg.certificatePaper.heightMm ? 'landscape' : 'portrait'}
            </p>
          )}
          <img src={`/api/admin/runner-page/certificate-preview.png?v=${v}`} alt="Certificate preview" className="w-full rounded-xl border border-line bg-white" data-testid="rp-cert-preview" style={cfg.certificatePaper?.widthMm ? { aspectRatio: `${cfg.certificatePaper.widthMm} / ${cfg.certificatePaper.heightMm}` } : undefined} />
          <Link to="/admin?tab=certificate" className={`btn mt-4 ${cfg.uploadedCertificate ? 'btn-outline' : 'btn-brand'}`} data-testid="rp-edit-certificate"><Icon name="medal" />{cfg.uploadedCertificate ? 'Edit the certificate' : 'Choose a certificate'}</Link>
        </Card>
      </div>
      <div className="card sticky-save-bar">
        <Button disabled={busy || !dirty} onClick={save} data-testid="rp-save">{busy ? 'Saving…' : 'Save'}</Button>
        {dirty && <Button variant="ghost" onClick={() => { setD(saved); setMsg(null); }}>Discard changes</Button>}
        {msg ? <span data-testid="rp-msg" role="status" className={`text-base font-semibold ${msg.ok ? 'text-ok' : 'text-bad'}`}>{msg.text}</span> : <span className="text-base text-ink-2">{dirty ? 'Unsaved changes' : 'All changes saved'}</span>}
      </div>
    </>
  );
}

/** Every form entry also goes to a Google Sheet (backup). Off until connected. */
function SheetBackup({ cfg, onSaved }: { cfg: RunnerPageAdmin; onSaved: (b: RunnerPageAdmin['backup']) => void }) {
  const b = cfg.backup;
  const [url, setUrl] = useState(b.url);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  async function run(fn: () => Promise<RunnerPageAdmin['backup']>, ok?: string) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      onSaved(r);
      setUrl(r.url);
      if (ok) setMsg({ ok: true, text: ok });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card data-testid="sheet-backup">
      <SectionTitle title="Google Sheet backup"
        sub="Every registration from the form is also added as a row to a Google Sheet of yours. The Excel/CSV export in Registrations keeps working either way."
        right={<span className={`pill ${b.enabled ? 'pill-on' : 'pill-off'}`} data-testid="backup-state">{b.enabled ? '● On' : 'Off – not connected'}</span>} />
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink-2">
            <li>Make a new Google Sheet → <b>Extensions → Apps Script</b>.</li>
            <li>Replace the code with the script on the right and save.</li>
            <li><b>Deploy → New deployment → Web app</b>, Execute as <b>Me</b>, Who has access <b>Anyone</b> → Deploy → copy the <b>Web app URL</b>.</li>
            <li>Paste it below, Save, and switch the backup on.</li>
          </ol>
          <label className="block">
            <span className="field-label">Web app URL</span>
            <span className="flex gap-2">
              <input className="field font-mono !text-sm" placeholder="https://script.google.com/macros/s/…/exec" value={url} onChange={(e) => setUrl(e.target.value)} data-testid="backup-url" />
              <Button variant="outline" disabled={busy || url === b.url} onClick={() => run(() => data.saveSheetBackup({ url }), 'Saved.')} data-testid="backup-url-save">Save</Button>
            </span>
          </label>
          <Toggle testid="backup-enabled" on={b.enabled} disabled={busy || (!b.enabled && !b.url)} label="Back up every registration"
            sub={b.url ? 'New entries are copied within seconds; anything that fails is tried again every minute.' : 'Save the web app URL first.'}
            onChange={(v) => run(() => data.saveSheetBackup({ enabled: v }), v ? 'Backup on – waiting entries are being copied.' : 'Backup off.')} />
          <div className="flex flex-wrap items-center gap-3 text-sm text-ink-2">
            <span data-testid="backup-counts"><b className="tabular-nums text-ink">{b.backedUp}</b> in the Sheet · <b className="tabular-nums text-ink">{b.waiting}</b> waiting</span>
            {b.enabled && <Button variant="outline" size="sm" disabled={busy} onClick={() => run(() => data.runSheetBackup(), 'Done.')} data-testid="backup-run">Back up now</Button>}
          </div>
          {b.lastError && <Notice tone="error" data-testid="backup-error">{b.lastError}</Notice>}
          {msg && <Notice tone={msg.ok ? 'ok' : 'error'}>{msg.text}</Notice>}
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="field-label !mb-0">Apps Script (paste into the Sheet)</span>
            <Button variant="outline" size="sm" onClick={async () => { if (await copyText(cfg.script)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }}>{copied ? '✓ Copied' : 'Copy script'}</Button>
          </div>
          <pre tabIndex={0} aria-label="Apps Script" className="max-h-64 overflow-auto rounded-xl bg-[#0b0f2a] p-3 text-xs leading-relaxed text-[#e6eafb]">{cfg.script}</pre>
          <p className="mt-2 text-xs text-ink-2">Columns: {cfg.columns.join(' · ')}</p>
        </div>
      </div>
    </Card>
  );
}

/** The word in front of every new QR code (RUN-7K3QX9MP, EXPO-7K3QX9MP …, 1–5 letters / digits),
 *  and an optional word after it (RUN-7K3QX9MP-CHENNAI25, up to 10 letters / digits). */
function BarcodePrefix() {
  const [saved, setSaved] = useState<{ prefix: string; suffix: string } | null>(null);
  const [value, setValue] = useState('');
  const [suffix, setSuffix] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    data.getBarcodePrefix().then((r) => { setSaved(r); setValue(r.prefix); setSuffix(r.suffix); }, (e) => setMsg({ ok: false, text: e.message }));
  }, []);
  if (saved === null) return msg ? <Card><Notice tone="error">{msg.text}</Notice></Card> : null;
  const valid = /^[A-Z0-9]{1,5}$/.test(value);
  const dirty = value !== saved.prefix || suffix !== saved.suffix;
  const clean = (v: string, n: number) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, n);
  const example = (p: string, x: string) => `${p}-7K3QX9MP${x ? `-${x}` : ''}`;
  async function save() {
    setBusy(true);
    try {
      const r = await data.setBarcodePrefix(value, suffix);
      setSaved(r);
      setValue(r.prefix);
      setSuffix(r.suffix);
      setMsg({ ok: true, text: `Saved. New registrations get ${example(r.prefix, r.suffix).replace('7K3QX9MP', '…')} QR codes.` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const onKey = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && valid && dirty) save(); };
  return (
    <Card>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-lg font-semibold leading-6 text-ink">QR code prefix &amp; suffix</h2>
          <p className="mt-0.5 text-sm text-ink-2">
            The word in front of every new QR code (up to 5 letters or digits – e.g. RUN, EXPO) and an optional word after it
            (up to 10 – e.g. 2026, CHENNAI25; leave empty for none).
            QR codes already given out keep theirs, so passes people already have still scan.
          </p>
        </div>
        <label className="block w-28 shrink-0">
          <span className="field-label">Prefix</span>
          <input className={`field font-mono uppercase tracking-wider ${value && !valid ? '!border-bad' : ''}`} data-testid="barcode-prefix"
            value={value} maxLength={5} autoComplete="off" spellCheck={false} placeholder="RUN"
            onChange={(e) => { setValue(clean(e.target.value, 5)); setMsg(null); }} onKeyDown={onKey} />
        </label>
        <label className="block w-44 shrink-0">
          <span className="field-label">Suffix <span className="font-normal text-ink-3">(optional)</span></span>
          <input className="field font-mono uppercase tracking-wider" data-testid="barcode-suffix"
            value={suffix} maxLength={10} autoComplete="off" spellCheck={false} placeholder="none"
            onChange={(e) => { setSuffix(clean(e.target.value, 10)); setMsg(null); }} onKeyDown={onKey} />
        </label>
        <div className="shrink-0">
          <span className="field-label">New QR codes look like</span>
          <code className="!inline-flex h-11 items-center !rounded-[var(--radius-control)] !px-3.5 !text-base" data-testid="barcode-prefix-example">{example(valid ? value : saved.prefix, suffix)}</code>
        </div>
        <Button variant="brand" className="!h-11" data-testid="barcode-prefix-save" disabled={busy || !valid || !dirty} onClick={save}>Save</Button>
      </div>
      {msg && <div className="mt-4"><Notice tone={msg.ok ? 'ok' : 'error'} data-testid="barcode-prefix-msg">{msg.text}</Notice></div>}
      {!valid && <p className="mt-2 text-xs text-bad">Prefix: type 1 to 5 letters or digits.</p>}
    </Card>
  );
}
