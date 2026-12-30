import { lazy, Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { data } from '../data/index.ts';
import type { RunnerPageAdmin } from '../data/DataService.ts';
import type { Participant, RunnerPageSettings } from '../../shared/types.ts';
import { Button, Card, Notice, SectionTitle } from '../components/ui.tsx';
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
      <div className="segmented" role="tablist" aria-label="Reg form sections">
        <button type="button" role="tab" aria-current={sub === 'settings' ? 'page' : undefined} className="segment" data-testid="regform-tab-settings" onClick={() => setSub('settings')}>Settings</button>
        <button type="button" role="tab" aria-current={sub === 'questions' ? 'page' : undefined} className="segment" data-testid="regform-tab-questions" onClick={() => setSub('questions')}>Questions</button>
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

type Draft = { eventName: string; subHeading: string; bibOn: boolean; bibFrom: string; regHeading: string; regEyebrow: string; regEyebrowSize: number; regTitle: string; regDescriptions: string[] };
/** Event name, bib numbers; the certificate shown is the one designed in Printer → Bib & certificate. */
function RunnerPage({ cfg, onSaved }: { cfg: RunnerPageAdmin; onSaved: (c: RunnerPageAdmin) => void }) {
  const toDraft = (s: RunnerPageSettings): Draft => ({ eventName: s.eventName, subHeading: s.subHeading ?? '', bibOn: s.bibOn !== false, bibFrom: String(s.bibFrom), regHeading: s.regHeading ?? '', regEyebrow: s.regEyebrow ?? '', regEyebrowSize: s.regEyebrowSize ?? 0, regTitle: s.regTitle ?? '', regDescriptions: s.regDescriptions?.length ? [...s.regDescriptions] : s.regDescription ? [s.regDescription] : [''] });
  const [d, setD] = useState<Draft>(toDraft(cfg.settings));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [v, setV] = useState(0); // refreshes the previews after saving
  const saved = toDraft(cfg.settings);
  const dirty = d.eventName !== saved.eventName || d.subHeading !== saved.subHeading || d.bibOn !== saved.bibOn || d.bibFrom !== saved.bibFrom || d.regHeading !== saved.regHeading || d.regEyebrow !== saved.regEyebrow || d.regEyebrowSize !== saved.regEyebrowSize || d.regTitle !== saved.regTitle || JSON.stringify(d.regDescriptions) !== JSON.stringify(saved.regDescriptions);
  const set = (k: keyof Draft, val: string) => { setD({ ...d, [k]: val }); setMsg(null); };
  async function save() {
    setBusy(true);
    try {
      const r = await data.saveRunnerPage({ eventName: d.eventName, subHeading: d.subHeading.trim(), bibOn: d.bibOn, bibFrom: Number(d.bibFrom), regHeading: d.regHeading.trim(), regEyebrow: d.regEyebrow.trim(), regEyebrowSize: d.regEyebrowSize, regTitle: d.regTitle.trim(), regDescriptions: d.regDescriptions.map((x) => x.trim()).filter(Boolean) });
      onSaved(r);
      setD(toDraft(r.settings));
      setV((x) => x + 1);
      setMsg({ ok: true, text: 'Saved. Runner pages use this from now on.' });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <SectionTitle title="Runner page: bib number & certificate"
        sub="At check-in the runner's page shows their bib number; at check-out their certificate (4K picture and PDF) to download." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block min-w-0">
              <span className="field-label">Event name (on the bib picture)</span>
              <input className="field" maxLength={60} value={d.eventName} placeholder="5 km Run" onChange={(e) => set('eventName', e.target.value)} data-testid="rp-eventName" />
            </label>
            <label className="block min-w-0">
              <span className="field-label">Sub-heading (on the bib picture)</span>
              <input className="field" maxLength={60} value={d.subHeading} placeholder="RUN FOR SWADESHI" onChange={(e) => set('subHeading', e.target.value)} data-testid="rp-subHeading" />
            </label>
          </div>
          <label className="block min-w-0">
            <span className="field-label">Registration heading</span>
            <input className="field" maxLength={60} value={d.regHeading} placeholder="Swadeshi" onChange={(e) => set('regHeading', e.target.value)} data-testid="rp-regHeading" />
            <span className="mt-1 block text-xs text-slate-500">Shown at the top of the registration form, before “· Registration” (e.g. Swadeshi, Karyalaya).</span>
          </label>
          <label className="block min-w-0">
            <span className="field-label">Form title (the big heading)</span>
            <input className="field" maxLength={80} value={d.regTitle} placeholder="Register for the run" onChange={(e) => set('regTitle', e.target.value)} data-testid="rp-regTitle" />
            <span className="mt-1 block text-xs text-slate-500">The large heading under the eyebrow line (e.g. “Register for the run”). Leave empty for the built-in default.</span>
          </label>
          <label className="block min-w-0">
            <span className="field-label">Eyebrow line (very top of the form)</span>
            <input className="field" maxLength={80} value={d.regEyebrow} placeholder="Swadeshi Run · Registration" onChange={(e) => set('regEyebrow', e.target.value)} data-testid="rp-regEyebrow" />
            <span className="mt-1 block text-xs text-slate-500">The small line at the very top (e.g. “SWADESHI RUN · REGISTRATION”). Leave empty to use the heading above + “· Registration”.</span>
          </label>
          <div className="min-w-0">
            <span className="field-label">Eyebrow text size</span>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-glass btn-sm !px-3" aria-label="Decrease eyebrow text size" data-testid="rp-regEyebrow-size-dec"
                onClick={() => { setD({ ...d, regEyebrowSize: Math.max(10, (d.regEyebrowSize || 12) - 1) }); setMsg(null); }}>A−</button>
              <input type="range" min={10} max={36} step={1} value={d.regEyebrowSize || 12} aria-label="Eyebrow text size"
                onChange={(e) => { setD({ ...d, regEyebrowSize: Number(e.target.value) }); setMsg(null); }} data-testid="rp-regEyebrow-size-range" className="w-44 accent-emerald-600" />
              <button type="button" className="btn btn-glass btn-sm !px-3" aria-label="Increase eyebrow text size" data-testid="rp-regEyebrow-size-inc"
                onClick={() => { setD({ ...d, regEyebrowSize: Math.min(36, (d.regEyebrowSize || 12) + 1) }); setMsg(null); }}>A+</button>
              <span className="text-sm tabular-nums text-slate-600" data-testid="rp-regEyebrow-size-value">{d.regEyebrowSize ? `${d.regEyebrowSize}px` : 'default'}</span>
              {d.regEyebrowSize !== 0 && (
                <button type="button" className="text-sm font-medium text-brand-700 underline" data-testid="rp-regEyebrow-size-reset"
                  onClick={() => { setD({ ...d, regEyebrowSize: 0 }); setMsg(null); }}>Use default size</button>
              )}
            </div>
            <span className="mt-1 block text-xs text-slate-500">Bigger or smaller — the line at the top of the registration form follows this size.</span>
          </div>
          <div className="min-w-0">
            <span className="field-label">Event descriptions</span>
            <div className="space-y-2">
              {d.regDescriptions.map((v, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input className="field" maxLength={80} value={v} placeholder="5 Kms" aria-label={`Event description ${i + 1}`}
                    onChange={(e) => { setD({ ...d, regDescriptions: d.regDescriptions.map((x, j) => (j === i ? e.target.value : x)) }); setMsg(null); }} data-testid="rp-regDescription" />
                  {d.regDescriptions.length > 1 && (
                    <button type="button" className="btn btn-ghost btn-sm shrink-0 !text-red-600 hover:!bg-red-50" aria-label={`Remove description ${i + 1}`}
                      onClick={() => { setD({ ...d, regDescriptions: d.regDescriptions.filter((_, j) => j !== i) }); setMsg(null); }}>Remove</button>
                  )}
                </div>
              ))}
            </div>
            <button type="button" className="btn btn-soft-brand btn-sm mt-2" data-testid="rp-regDescription-add"
              onClick={() => { setD({ ...d, regDescriptions: [...d.regDescriptions, ''] }); setMsg(null); }}>+ Add description</button>
            <span className="mt-1 block text-xs text-slate-500">Shown as pills under the form title (e.g. 5 Kms, 10 Kms) — add as many as you like.</span>
          </div>
          <label className="block w-44">
            <span className="field-label">Bib numbers start from</span>
            <input className="field font-mono" type="number" min={1} value={d.bibFrom} onChange={(e) => set('bibFrom', e.target.value)} data-testid="rp-bibFrom" />
            <span className="mt-1 block text-xs text-slate-500">Given in check-in order.</span>
          </label>
          <Toggle testid="rp-bib-toggle" on={d.bibOn} onChange={(v) => { setD((cur) => ({ ...cur, bibOn: v })); setMsg(null); }} label="Bib number on runner page" sub="Off hides the bib number card from /me (check-in and bib printing still work)." />
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button variant="brand" disabled={busy || !dirty} onClick={save} data-testid="rp-save">{busy ? 'Saving…' : 'Save'}</Button>
            {dirty && <Button variant="ghost" onClick={() => { setD(saved); setMsg(null); }}>Discard</Button>}
          </div>
          {msg && <Notice tone={msg.ok ? 'ok' : 'error'} data-testid="rp-msg">{msg.text}</Notice>}
          <img src={`/api/admin/runner-page/bib-preview.png?v=${v}`} alt="Bib preview" className="w-44 rounded-xl shadow-[0_12px_32px_-16px_rgb(0_0_255/0.5)]" />
        </div>
        <div className="min-w-0 space-y-3">
          <p className="eyebrow">Certificate – as designed in Printer (sample runner)</p>
          {cfg.certificatePaper && cfg.certificatePaper.widthMm > 0 && (
            <p className="text-sm text-slate-600" data-testid="rp-cert-paper">
              Paper: <b>{cfg.certificatePaper.preset ? cfg.certificatePaper.preset.replace(/\s*\(.*\)$/, '') : 'Custom'}</b> · {cfg.certificatePaper.widthMm} × {cfg.certificatePaper.heightMm} mm · {cfg.certificatePaper.widthMm >= cfg.certificatePaper.heightMm ? 'landscape' : 'portrait'}
            </p>
          )}
          <img src={`/api/admin/runner-page/certificate-preview.png?v=${v}`} alt="Certificate preview" className="w-full rounded-md bg-white shadow-[0_0_0_1px_rgb(15_23_42/0.08),0_12px_32px_-16px_rgb(15_23_42/0.45)]" data-testid="rp-cert-preview" />
          <p className="text-sm text-slate-600">
            {cfg.uploadedCertificate
              ? 'This is the certificate designed in Printer → Bib & certificate (Check-out · Certificate), with each runner\'s name in its name field.'
              : 'No certificate design uploaded yet. Upload it in Printer → Bib & certificate (Check-out · Certificate) and place the name field.'}
          </p>
          <Link to="/admin?tab=printer" className="btn btn-glass btn-sm" data-testid="rp-edit-certificate">Edit the certificate design</Link>
        </div>
      </div>
    </Card>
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
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-600">
            <li>Make a new Google Sheet → <b>Extensions → Apps Script</b>.</li>
            <li>Replace the code with the script on the right and save.</li>
            <li><b>Deploy → New deployment → Web app</b>, Execute as <b>Me</b>, Who has access <b>Anyone</b> → Deploy → copy the <b>Web app URL</b>.</li>
            <li>Paste it below, Save, and switch the backup on.</li>
          </ol>
          <label className="block">
            <span className="field-label">Web app URL</span>
            <span className="flex gap-2">
              <input className="field font-mono !text-[13px]" placeholder="https://script.google.com/macros/s/…/exec" value={url} onChange={(e) => setUrl(e.target.value)} data-testid="backup-url" />
              <Button variant="glass" disabled={busy || url === b.url} onClick={() => run(() => data.saveSheetBackup({ url }), 'Saved.')} data-testid="backup-url-save">Save</Button>
            </span>
          </label>
          <Toggle testid="backup-enabled" on={b.enabled} disabled={busy || (!b.enabled && !b.url)} label="Back up every registration"
            sub={b.url ? 'New entries are copied within seconds; anything that fails is tried again every minute.' : 'Save the web app URL first.'}
            onChange={(v) => run(() => data.saveSheetBackup({ enabled: v }), v ? 'Backup on – waiting entries are being copied.' : 'Backup off.')} />
          <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
            <span data-testid="backup-counts"><b className="tabular-nums text-slate-900">{b.backedUp}</b> in the Sheet · <b className="tabular-nums text-slate-900">{b.waiting}</b> waiting</span>
            {b.enabled && <Button variant="glass" size="sm" disabled={busy} onClick={() => run(() => data.runSheetBackup(), 'Done.')} data-testid="backup-run">Back up now</Button>}
          </div>
          {b.lastError && <Notice tone="error" data-testid="backup-error">{b.lastError}</Notice>}
          {msg && <Notice tone={msg.ok ? 'ok' : 'error'}>{msg.text}</Notice>}
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="field-label !mb-0">Apps Script (paste into the Sheet)</span>
            <Button variant="glass" size="sm" onClick={async () => { if (await copyText(cfg.script)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }}>{copied ? '✓ Copied' : 'Copy script'}</Button>
          </div>
          <pre className="max-h-64 overflow-auto rounded-xl bg-slate-900 p-3 text-[11.5px] leading-relaxed text-slate-100">{cfg.script}</pre>
          <p className="mt-2 text-xs text-slate-500">Columns: {cfg.columns.join(' · ')}</p>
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
          <h2 className="text-[17px] font-semibold leading-6 text-slate-900">QR code prefix &amp; suffix</h2>
          <p className="mt-0.5 text-sm text-slate-500">
            The word in front of every new QR code (up to 5 letters or digits – e.g. RUN, EXPO) and an optional word after it
            (up to 10 – e.g. 2026, CHENNAI25; leave empty for none).
            QR codes already given out keep theirs, so passes people already have still scan.
          </p>
        </div>
        <label className="block w-28 shrink-0">
          <span className="field-label">Prefix</span>
          <input className={`field font-mono uppercase tracking-wider ${value && !valid ? '!border-red-400' : ''}`} data-testid="barcode-prefix"
            value={value} maxLength={5} autoComplete="off" spellCheck={false} placeholder="RUN"
            onChange={(e) => { setValue(clean(e.target.value, 5)); setMsg(null); }} onKeyDown={onKey} />
        </label>
        <label className="block w-44 shrink-0">
          <span className="field-label">Suffix <span className="font-normal text-slate-400">(optional)</span></span>
          <input className="field font-mono uppercase tracking-wider" data-testid="barcode-suffix"
            value={suffix} maxLength={10} autoComplete="off" spellCheck={false} placeholder="none"
            onChange={(e) => { setSuffix(clean(e.target.value, 10)); setMsg(null); }} onKeyDown={onKey} />
        </label>
        <div className="shrink-0">
          <span className="field-label">New QR codes look like</span>
          <code className="!inline-flex h-11 items-center !rounded-[var(--radius-control)] !px-3.5 !text-[15px]" data-testid="barcode-prefix-example">{example(valid ? value : saved.prefix, suffix)}</code>
        </div>
        <Button variant="brand" className="!h-11" data-testid="barcode-prefix-save" disabled={busy || !valid || !dirty} onClick={save}>Save</Button>
      </div>
      {msg && <div className="mt-4"><Notice tone={msg.ok ? 'ok' : 'error'} data-testid="barcode-prefix-msg">{msg.text}</Notice></div>}
      {!valid && <p className="mt-2 text-xs text-red-600">Prefix: type 1 to 5 letters or digits.</p>}
    </Card>
  );
}
