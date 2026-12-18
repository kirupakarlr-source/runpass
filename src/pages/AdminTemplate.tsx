import { useEffect, useRef, useState, type DragEvent } from 'react';
import { data } from '../data/index.ts';
import { Button, Card, Notice, SectionTitle } from '../components/ui.tsx';
import {
  EXIT_FIELDS, PAPER_PRESETS, TEMPLATE_FIELDS, applyPreset, defaultExitElements, type PaperLayout, TEMPLATE_MAX_BYTES, TEMPLATE_MAX_PX, UNIT_STEP, defaultElements, fromUnit, toUnit,
  type HAlign, type LengthUnit, type PrintOverview, type PrintTemplate, type TemplateElement,
} from '../../shared/print.ts';
import { Toggle } from './AdminPrinter.tsx';

type Run = (fn: () => Promise<PrintOverview>) => Promise<boolean>;
const FIELD_LABEL = Object.fromEntries(TEMPLATE_FIELDS.map((f) => [f.kind, f.label]));
const FIT = [
  { id: 'fill', label: 'Fill the page (stretch)' },
  { id: 'cover', label: 'Fill the page (crop edges)' },
  { id: 'contain', label: 'Whole image (may leave edges)' },
] as const;

/**
 * Admin → Printer → Label template: upload one design (PNG / JPEG, up to 4K / 8K), pick portrait or
 * landscape, and switch on the fields to print on it – {name}, the QR code, registration ID, size, phone,
 * email, scan time, or your own words – each at its own position, size and colour.
 */
export function LabelTemplate({ o, run, initialView = 'entry' }: { o: PrintOverview; run: Run; initialView?: 'entry' | 'exit' }) {
  const saved = o.template;
  const [view, setView] = useState<'entry' | 'exit'>(initialView);
  // Each label has its own paper: the certificate (exit) can differ from the bib (entry)
  const ownExit = view === 'exit' && !!o.settings.exitLayout;
  const layoutKey: 'layout' | 'exitLayout' = ownExit ? 'exitLayout' : 'layout';
  const savedLayout = (ownExit ? o.settings.exitLayout : o.settings.layout)!;
  const [layout, setLayout] = useState<PaperLayout>(savedLayout);
  const layoutDirty = JSON.stringify(layout) !== JSON.stringify(savedLayout);
  const lastLayout = useRef(JSON.stringify(savedLayout));
  useEffect(() => {
    const s = JSON.stringify(savedLayout);
    if (s !== lastLayout.current) {
      const clean = JSON.stringify(layout) === lastLayout.current;
      lastLayout.current = s;
      if (clean) setLayout(savedLayout);
    }
  }, [savedLayout]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setLayout(savedLayout); lastLayout.current = JSON.stringify(savedLayout); }, [layoutKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const setL = (patch: Partial<PaperLayout>) => { setLayout((l) => ({ ...l, ...patch })); setMsg(null); };
  // Page & alignment edits here are saved by themselves (after a short pause), so the Paper & alignment
  // tab, the preview and printing all follow straight away.
  useEffect(() => {
    if (!layoutDirty) return;
    const t = setTimeout(() => {
      run(() => data.savePrintSettings({ [layoutKey]: layout })).then((ok) => { if (ok) lastLayout.current = JSON.stringify(layout); });
    }, 700);
    return () => clearTimeout(t);
  }, [layout]); // eslint-disable-line react-hooks/exhaustive-deps
  const unit: LengthUnit = layout.unit ?? 'mm';
  const [draft, setDraft] = useState<PrintTemplate>(saved);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const strip = (t: PrintTemplate) => JSON.stringify({ ...t, image: undefined, exitImage: undefined });
  const tplDirty = strip(draft) !== strip(saved);
  const lastSaved = useRef(strip(saved));
  const dirty = tplDirty || layoutDirty;
  useEffect(() => { // follow the server unless we are editing; the image always follows
    const s = strip(saved);
    if (s !== lastSaved.current) {
      const clean = strip(draft) === lastSaved.current; // no unsaved edits → take the server's version
      lastSaved.current = s;
      if (clean) setDraft(saved);
    }
    setDraft((d) => (d.image?.file === saved.image?.file && d.exitImage?.file === saved.exitImage?.file ? d : { ...d, image: saved.image, exitImage: saved.exitImage }));
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const [preview, setPreview] = useState(draft);
  useEffect(() => { const t = setTimeout(() => setPreview(draft), 300); return () => clearTimeout(t); }, [draft]);

  // Entry and exit labels each have their own fields; the Entry / Exit switch picks which ones you edit
  // (and which label the preview shows) – the panel and the preview always show the same label.
  const listKey: 'elements' | 'exitElements' = view === 'exit' ? 'exitElements' : 'elements';
  const els: TemplateElement[] = draft[listKey] ?? [];
  const setList = (fn: (l: TemplateElement[]) => TemplateElement[]) => { setDraft((d) => ({ ...d, [listKey]: fn(d[listKey] ?? []) })); setMsg(null); };
  const setEl = (id: string, patch: Partial<TemplateElement>) => setList((l) => l.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  const set = (patch: Partial<PrintTemplate>) => { setDraft((d) => ({ ...d, ...patch })); setMsg(null); };

  async function upload(file?: File) {
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) return setMsg({ ok: false, text: 'Please choose a PNG or JPEG image.' });
    if (file.size > TEMPLATE_MAX_BYTES) return setMsg({ ok: false, text: `That image is ${(file.size / 1e6).toFixed(1)} MB – up to 30 MB.` });
    setBusy(true);
    const ok = await run(() => data.uploadTemplateImage(file, view === 'exit'));
    setBusy(false);
    if (ok) setMsg({ ok: true, text: `Uploaded ${file.name}. Now switch on the fields to print and place them.` });
  }
  async function save() {
    if (layoutDirty) {
      if (!(await run(() => data.savePrintSettings({ [layoutKey]: layout })))) {
        setMsg({ ok: false, text: 'Paper settings could not be saved — see the red message at the top of the Printer section.' });
        return;
      }
      lastLayout.current = JSON.stringify(layout);
    }
    const ok = tplDirty ? await run(() => data.saveTemplate(draft)) : true;
    lastSaved.current = strip(draft);
    if (ok) setMsg({ ok: true, text: 'Template saved. New labels print with it.' });
    else setMsg({ ok: false, text: 'Template could NOT be saved — see the red message at the top of the Printer section. Your edits are still here; fix the problem and Save again.' });
  }
  /** Portrait ↔ landscape: swaps the paper and moves the fields to the same relative spots (save to keep). */
  function orient(toLandscape: boolean) {
    const W = layout.paperWidthMm;
    const H = layout.paperHeightMm;
    if ((W > H) === toLandscape || W === H) return;
    setL({ paperWidthMm: H, paperHeightMm: W, printableWidthMm: layout.commandSet === 'driver' ? H : Math.min(layout.printableWidthMm, H) });
    const fx = H / W;
    const fy = W / H;
    const move = (l: TemplateElement[] = []) => l.map((e) => ({ ...e, xMm: r1(e.xMm * fx), yMm: r1(e.yMm * fy), widthMm: e.kind === 'barcode' ? r1(Math.min(e.widthMm, H * 0.8)) : e.widthMm }));
    setDraft((d) => ({ ...d, elements: move(d.elements), exitElements: move(d.exitElements) }));
  }
  function replace() {
    const fresh = (view === 'exit' ? defaultExitElements : defaultElements)(layout.paperWidthMm, layout.paperHeightMm);
    setList((cur) => [
      ...fresh.map((f) => { const old = cur.find((e) => e.kind === f.kind); return old ? { ...f, id: old.id, enabled: old.enabled, color: old.color, bold: old.bold, showText: old.showText, whiteBox: old.whiteBox } : f; }),
      ...cur.filter((e) => e.kind === 'text').map((e, i) => ({ ...e, xMm: r1(layout.paperWidthMm / 2), yMm: r1(layout.paperHeightMm * (0.15 + i * 0.06)), align: 'center' as HAlign })),
    ]);
  }
  function addText() {
    const n = els.filter((e) => e.kind === 'text').length;
    const id = `text-${Date.now().toString(36)}`;
    setList((cur) => [...cur, {
        id, kind: 'text', enabled: true, xMm: r1(layout.paperWidthMm / 2), yMm: r1(layout.paperHeightMm * (0.12 + n * 0.06)), align: 'center',
        fontPt: Math.max(8, Math.round(Math.min(layout.paperWidthMm, layout.paperHeightMm) / 8)), bold: false, color: '#000000',
        widthMm: 0, heightMm: 0, showText: true, whiteBox: false, text: 'Welcome {name}!',
      }]);
  }

  const img = view === 'exit' ? draft.exitImage : draft.image; // bib design / certificate design
  // Print quality: how many image pixels land on each inch of paper (300+ = sharp)
  const ppi = img ? Math.round(Math.min(img.widthPx / (layout.paperWidthMm / 25.4), img.heightPx / (layout.paperHeightMm / 25.4))) : 0;
  const quality = ppi >= 300 ? { t: 'Sharp', c: 'pill-on' } : ppi >= 150 ? { t: 'Good', c: 'bg-sky-100/80 text-sky-800' } : { t: 'Low – may look soft', c: 'bg-amber-100/80 text-amber-800' };
  const landscape = layout.paperWidthMm > layout.paperHeightMm;
  const need = { w: Math.round((layout.paperWidthMm / 25.4) * 300), h: Math.round((layout.paperHeightMm / 25.4) * 300) };
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); upload(e.dataTransfer.files[0]); };

  return (
    <Card>
      <SectionTitle
        title="Label template"
        sub="Your own design under the printed fields: upload one image (PNG or JPEG), choose portrait or landscape, and pick what to print on it."
        right={<>
          <Toggle testid="template-enabled" on={draft.enabled} onChange={(v) => set({ enabled: v })} label={draft.enabled ? 'Template on' : 'Template off'} />
          <Button variant="ghost" disabled={!dirty} onClick={() => { setDraft(saved); setLayout(savedLayout); setMsg(null); }}>Undo</Button>
          <Button variant="brand" data-testid="template-save" disabled={!dirty} onClick={save}>Save template</Button>
        </>}
      />
      {msg && <div className="mb-4"><Notice tone={msg.ok ? 'ok' : 'error'} data-testid="template-msg">{msg.text}</Notice></div>}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className="min-w-0 space-y-5">
          {/* image */}
          <div
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
            className={`flex flex-wrap items-center gap-4 rounded-2xl border border-dashed p-4 transition ${drag ? 'border-brand-500 bg-brand-50/60' : 'border-slate-900/15 bg-white/45'}`}
            data-testid="template-drop">
            <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="hidden" data-testid="template-file" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
            {img ? (
              <>
                <img src={data.templateImageUrl(img.file, view === 'exit')} alt="Template" className="h-24 w-24 shrink-0 rounded-xl bg-white object-contain shadow-[0_0_0_1px_rgb(15_23_42/0.08)]" data-testid="template-thumb" />
                <div className="min-w-0 flex-1 basis-52 text-sm">
                  <p className="truncate font-semibold text-slate-900" title={img.name} data-testid="template-name">{img.name}</p>
                  <p className="text-xs text-slate-500" data-testid="template-px">{img.widthPx} × {img.heightPx} px · {img.bytes < 1e6 ? `${Math.max(1, Math.round(img.bytes / 1e3))} KB` : `${(img.bytes / 1e6).toFixed(1)} MB`} · {img.mime === 'image/png' ? 'PNG' : 'JPEG'}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                    <span className={`pill ${quality.c}`} data-testid="template-quality">{quality.t}</span>
                    {ppi} pixels per inch on this paper{ppi < 300 ? ` · for sharp prints use ${need.w} × ${need.h} px or more` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button size="sm" variant="glass" disabled={busy} data-testid="template-replace" onClick={() => fileRef.current?.click()}>{busy ? 'Uploading…' : 'Replace'}</Button>
                  <Button size="sm" variant="ghost" className="!text-red-600" data-testid="template-remove"
                    onClick={() => { if (confirm('Remove the template image? The fields stay.')) run(() => data.removeTemplateImage(view === 'exit')); }}>Remove</Button>
                </div>
              </>
            ) : (
              <div className="flex w-full flex-wrap items-center gap-4">
                <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-white/80 text-2xl shadow-[0_0_0_1px_rgb(15_23_42/0.06)]">🖼</span>
                <div className="min-w-0 flex-1 basis-56 text-sm text-slate-600">
                  <p className="font-semibold text-slate-900">Drop your design here</p>
                  <p className="text-xs leading-relaxed text-slate-500">
                    One PNG or JPEG at a time · up to 30 MB and {TEMPLATE_MAX_PX.toLocaleString()} px a side (HD, 4K and 8K all fine).
                    For sharp prints on this paper: {need.w} × {need.h} px (300 dpi).
                  </p>
                </div>
                <Button variant="brand" disabled={busy} data-testid="template-upload" onClick={() => fileRef.current?.click()}>{busy ? 'Uploading…' : 'Choose image'}</Button>
              </div>
            )}
          </div>

          {/* page */}
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <span className="field-label">Orientation</span>
              <div className="segmented !p-0.5" role="radiogroup" aria-label="Orientation">
                <button type="button" role="radio" aria-checked={!landscape} aria-current={!landscape ? 'page' : undefined} data-testid="orient-portrait" className="segment !h-10 !normal-case" onClick={() => orient(false)}>▯ Portrait</button>
                <button type="button" role="radio" aria-checked={landscape} aria-current={landscape ? 'page' : undefined} data-testid="orient-landscape" className="segment !h-10 !normal-case" onClick={() => orient(true)}>▭ Landscape</button>
              </div>
              <span className="mt-1 block text-xs text-slate-500" data-testid="template-paper">{toUnit(layout.paperWidthMm, unit)} × {toUnit(layout.paperHeightMm, unit)} {unit} (Paper & alignment)</span>
              {img && img.widthPx !== img.heightPx && (img.widthPx > img.heightPx) !== landscape && (
                <button type="button" className="mt-1 block text-left text-xs font-medium text-amber-700 underline" data-testid="orient-hint" onClick={() => orient(!landscape)}>
                  Your image is {img.widthPx > img.heightPx ? 'landscape' : 'portrait'} – switch to {img.widthPx > img.heightPx ? 'Landscape' : 'Portrait'}?
                </button>
              )}
            </div>
            <label className="block min-w-0">
              <span className="field-label">Image on the page</span>
              <select className="field" data-testid="template-fit" value={view === 'exit' ? draft.exitFit ?? draft.fit : draft.fit} onChange={(e) => set(view === 'exit' ? { exitFit: e.target.value as PrintTemplate['fit'] } : { fit: e.target.value as PrintTemplate['fit'] })}>
                {FIT.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </select>
            </label>
            <div>
              <span className="field-label">Use it for</span>
              <div className="flex flex-col">
                <Toggle testid="template-entry" on={draft.useForEntry} onChange={(v) => set({ useForEntry: v })} label="Entry labels" />
                <Toggle testid="template-exit" on={draft.useForExit} onChange={(v) => set({ useForExit: v })} label="Exit labels" sub="name, time and your text only" />
              </div>
            </div>
          </div>

          {/* page alignment (the parts of Paper & alignment a template needs) */}
          <div className="rounded-2xl border border-white/70 bg-white/45 p-3 shadow-[inset_0_1px_0_rgb(255_255_255/0.9)]" data-testid="template-alignment">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <p className="eyebrow mr-auto">Page & alignment</p>
              <div className="segmented !p-0.5" role="radiogroup" aria-label="Units">
                {(['mm', 'cm', 'in', 'm'] as LengthUnit[]).map((u) => (
                  <button key={u} type="button" role="radio" aria-checked={unit === u} aria-current={unit === u ? 'page' : undefined} data-testid={`tpl-unit-${u}`}
                    className="segment !h-8 !px-3 !text-[13px] !normal-case" onClick={() => setL({ unit: u })}>{u}</button>
                ))}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
              <label className="block min-w-0">
                <span className="field-label">Paper size</span>
                <select className="field" data-testid="tpl-paper-preset" value={layout.paperPreset ?? 'custom'} onChange={(e) => setLayout((l) => applyPreset(l, e.target.value))}>
                  <optgroup label="Thermal rolls">{PAPER_PRESETS.filter((p) => p.kind === 'thermal').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
                  <optgroup label="Labels">{PAPER_PRESETS.filter((p) => p.kind === 'label').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
                  <optgroup label="Sheets (office printer)">{PAPER_PRESETS.filter((p) => p.kind === 'sheet').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
                  <option value="custom">Custom size</option>
                </select>
              </label>
              <div className="flex items-end gap-2">
                <Len label="W" mm={layout.paperWidthMm} unit={unit} testid="tpl-paper-w"
                  onChange={(v) => setL({ paperWidthMm: v, paperPreset: 'custom', ...(layout.commandSet === 'driver' ? { printableWidthMm: v } : {}) })} />
                <Len label="H" mm={layout.paperHeightMm} unit={unit} testid="tpl-paper-h" onChange={(v) => setL({ paperHeightMm: v, paperPreset: 'custom' })} />
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="text-xs font-medium text-slate-500">Margins</span>
              <Len label="L" mm={layout.marginLeftMm} unit={unit} testid="tpl-margin-l" onChange={(v) => setL({ marginLeftMm: v })} />
              <Len label="R" mm={layout.marginRightMm} unit={unit} testid="tpl-margin-r" onChange={(v) => setL({ marginRightMm: v })} />
              <Len label="T" mm={layout.marginTopMm} unit={unit} testid="tpl-margin-t" onChange={(v) => setL({ marginTopMm: v })} />
              <Len label="B" mm={layout.marginBottomMm} unit={unit} testid="tpl-margin-b" onChange={(v) => setL({ marginBottomMm: v })} />
              <span className="ml-2 text-xs font-medium text-slate-500" title="If the print lands a little off on the paper: + moves it right / down">Shift print</span>
              <Len label="X" mm={layout.offsetXMm} unit={unit} testid="tpl-offset-x" onChange={(v) => setL({ offsetXMm: v })} />
              <Len label="Y" mm={layout.offsetYMm} unit={unit} testid="tpl-offset-y" onChange={(v) => setL({ offsetYMm: v })} />
            </div>
          </div>

          {/* fields */}
          <div>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <div className="segmented !p-0.5" role="tablist" aria-label="Which label to edit">
                {(['entry', 'exit'] as const).map((v) => (
                  <button key={v} type="button" className="segment !h-8 !px-3 !text-[13px] !normal-case" data-testid={`edit-${v}`} aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)}>
                    {v === 'entry' ? 'Entry label' : 'Exit label'}
                  </button>
                ))}
              </div>
              <p className="eyebrow mr-auto" data-testid="fields-for">{view === 'entry' ? 'Entry' : 'Exit'} label · position from the top-left corner ({unit})</p>
              <Button size="sm" variant="ghost" onClick={replace} title="Put the fields back in their starting places for this paper size">Re-place for this paper</Button>
              <Button size="sm" variant="glass" data-testid="template-add-text" onClick={addText}>＋ Your own text</Button>
            </div>
            <ul className="space-y-1.5" data-testid="template-fields">
              {els.map((e) => (
                <FieldRow key={e.id} e={e} unit={unit} exitView={view === 'exit'} onChange={(p) => setEl(e.id, p)}
                  onRemove={e.kind === 'text' ? () => setList((l) => l.filter((x) => x.id !== e.id)) : undefined} />
              ))}
            </ul>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              In your own text you can use <code>{'{name}'}</code> <code>{'{barcode}'}</code> <code>{'{regId}'}</code> <code>{'{size}'}</code> <code>{'{phone}'}</code> <code>{'{email}'}</code> <code>{'{time}'}</code>.
              Fields with no answer (e.g. no phone given) are left off. Colours print on office printers; thermal printers print black.
            </p>
          </div>
        </div>

        {/* preview */}
        <div className="min-w-0">
          <div className="segmented mb-3" role="tablist" aria-label="Template preview">
            {(['entry', 'exit'] as const).map((v) => (
              <button key={v} type="button" className="segment" data-testid={`template-preview-${v}`} aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)}>{v === 'entry' ? 'Entry label' : 'Exit label'}</button>
            ))}
          </div>
          <div className="glass-inset grid max-h-[720px] place-items-center overflow-auto p-4">
            <img data-testid="template-preview" alt={`${view} label with template`} src={data.printPreviewUrl(view, layout, o.settings.includeRegistrationId, { ...preview, enabled: true })}
              style={{ width: layout.paperWidthMm <= 120 ? layout.paperWidthMm * 6 : '100%', maxWidth: '100%' }}
              className="rounded-sm bg-white shadow-[0_0_0_1px_rgb(15_23_42/0.08),0_6px_18px_-6px_rgb(15_23_42/0.25)]" />
          </div>
          <p className="mt-2 text-center text-xs text-slate-500">
            {draft.enabled ? 'Exactly what prints' : 'Preview only – switch the template on to print with it'}
            {view === 'exit' && !draft.useForExit ? ' · exit labels use the plain layout' : ''}
          </p>
          <div className="mt-3 flex justify-center">
            <Button variant="glass" size="sm" disabled={!o.status.printers.length || dirty || !draft.enabled} title={dirty ? 'Save the template first' : undefined}
              onClick={() => run(() => data.testPrint(view))}>Print a sample</Button>
          </div>
        </div>
      </div>
    </Card>
  );
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** One field: on/off, where, how big, style. */
function FieldRow({ e, unit, onChange, onRemove, exitView }: { e: TemplateElement; unit: LengthUnit; onChange: (p: Partial<TemplateElement>) => void; onRemove?: () => void; exitView?: boolean }) {
  const exitToo = exitView || EXIT_FIELDS.includes(e.kind);
  return (
    <li className={`glass-inset px-2.5 py-2 ${e.enabled ? '' : 'opacity-70'}`} data-testid="template-field" data-kind={e.kind} data-id={e.id}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {e.kind === 'barcode' ? (
          // QR code: the QR and the number under it are switched on / off separately
          <span className="flex w-[9.5rem] shrink-0 flex-col gap-1">
            <MiniSwitch on={e.enabled && e.showBars !== false} testid="field-bars" label="QR code"
              onChange={(v) => onChange({ showBars: v, enabled: v || (e.enabled && e.showText) })} />
            <MiniSwitch on={e.enabled && e.showText} testid="field-number" label="Number"
              onChange={(v) => onChange({ showText: v, enabled: v || (e.enabled && e.showBars !== false) })} />
          </span>
        ) : (
          <>
            <MiniSwitch on={e.enabled} testid="field-on" label="" aria={`Print ${FIELD_LABEL[e.kind]}`} onChange={(v) => onChange({ enabled: v })} />
            <span className="w-28 truncate text-sm font-medium text-slate-800" title={exitToo ? 'Also on exit labels' : 'Entry labels only'}>
              {FIELD_LABEL[e.kind]}{!exitToo && <span className="ml-1 text-[10px] font-normal text-slate-400">entry</span>}
            </span>
          </>
        )}
        <Len label="X" mm={e.xMm} unit={unit} onChange={(v) => onChange({ xMm: v })} testid="field-x" />
        <Len label="Y" mm={e.yMm} unit={unit} onChange={(v) => onChange({ yMm: v })} testid="field-y" />
        <div className="inline-flex rounded-lg border border-slate-900/10 bg-white/70 p-0.5" role="radiogroup" aria-label="Align">
          {(['left', 'center', 'right'] as HAlign[]).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={e.align === a} title={`Align ${a}`} data-testid={`field-align-${a}`} onClick={() => onChange({ align: a })}
              className={`grid h-7 w-7 place-items-center rounded-md text-xs ${e.align === a ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-900/5'}`}>
              {a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'}
            </button>
          ))}
        </div>
        {e.kind === 'barcode' ? (
          <>
            <Len label="W" mm={e.widthMm} unit={unit} onChange={(v) => onChange({ widthMm: v })} testid="field-w" />
            <Len label="H" mm={e.heightMm} unit={unit} onChange={(v) => onChange({ heightMm: v })} testid="field-h" />
            {e.showText && (
              <label className="inline-flex items-center gap-1 text-xs text-slate-500" title="Size of the number / code under the bars (0 = automatic)">
                <input type="number" min={0} max={300} step={1} className="field !h-8 !w-16 !rounded-lg !px-2 !text-[13px] tabular-nums" value={e.textPt ?? 0} data-testid="field-text-size"
                  onChange={(ev) => onChange({ textPt: Math.min(300, Math.max(0, Number(ev.target.value) || 0)) })} aria-label="Number size (pt, 0 = automatic)" />pt
              </label>
            )}
          </>
        ) : (
          <>
            <label className="inline-flex items-center gap-1 text-xs text-slate-500">
              <input type="number" min={4} max={300} step={1} className="field !h-8 !w-16 !rounded-lg !px-2 !text-[13px] tabular-nums" value={e.fontPt} data-testid="field-size"
                onChange={(ev) => onChange({ fontPt: Math.min(300, Number(ev.target.value) || 4) })} aria-label="Font size" />pt
            </label>
            <Chip on={e.bold} onClick={() => onChange({ bold: !e.bold })} title="Bold"><b>B</b></Chip>
          </>
        )}
        {e.kind !== 'barcode' && <label className="inline-flex items-center" title="Turn this field (clockwise, around its centre)">
          <select className="field !h-8 !w-[4.75rem] !rounded-lg !py-0 !pl-2 !pr-6 !text-[13px] !bg-[position:right_0.4rem_center]" value={e.rotate ?? 0} data-testid="field-rotate"
            aria-label="Rotate" onChange={(ev) => onChange({ rotate: Number(ev.target.value) as TemplateElement['rotate'] })}>
            <option value={0}>↻ 0°</option><option value={90}>↻ 90°</option><option value={180}>↻ 180°</option><option value={270}>↻ 270°</option>
          </select>
        </label>}
        <input type="color" value={e.color} onChange={(ev) => onChange({ color: ev.target.value })} aria-label="Colour" title="Colour" data-testid="field-color"
          className="h-8 w-8 shrink-0 cursor-pointer rounded-lg border border-slate-900/10 bg-white/70 p-0.5" />
        <Chip on={e.whiteBox} onClick={() => onChange({ whiteBox: !e.whiteBox })} title="White box behind it (reads on any background)">▢</Chip>
        {onRemove && <button type="button" className="btn btn-ghost btn-sm !h-8 !px-2 !text-red-600" aria-label="Remove this text" onClick={onRemove}>✕</button>}
      </div>
      {e.kind === 'text' && (
        <input className="field mt-1.5 !h-9 !text-sm" placeholder="e.g. Welcome {name} – size {size}" value={e.text} maxLength={300} data-testid="field-text"
          onChange={(ev) => onChange({ text: ev.target.value })} />
      )}
    </li>
  );
}

function MiniSwitch({ on, onChange, label, testid, aria }: { on: boolean; onChange: (v: boolean) => void; label: string; testid: string; aria?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={aria ?? label} data-testid={testid} onClick={() => onChange(!on)} className="inline-flex items-center gap-2 text-left">
      <span className={`relative inline-block h-5 w-8 shrink-0 rounded-full transition-colors ${on ? 'bg-brand-500' : 'bg-slate-300'}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? 'left-3.5' : 'left-0.5'}`} />
      </span>
      {label && <span className="text-sm font-medium text-slate-800">{label}</span>}
    </button>
  );
}

function Chip({ on, onClick, title, children }: { on: boolean; onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} title={title} aria-label={title} onClick={onClick}
      className={`grid h-8 min-w-8 place-items-center rounded-lg border px-1.5 text-xs transition ${on ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-900/10 bg-white/70 text-slate-500 hover:text-slate-800'}`}>
      {children}
    </button>
  );
}

/** A small length box in the chosen unit (stored in mm). */
function Len({ label, mm, unit, onChange, testid }: { label: string; mm: number; unit: LengthUnit; onChange: (mm: number) => void; testid: string }) {
  const [text, setText] = useState(String(toUnit(mm, unit)));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(String(toUnit(mm, unit))); }, [mm, unit]);
  return (
    <label className="inline-flex items-center gap-1 text-xs text-slate-500">
      <span className="w-3 text-right font-medium">{label}</span>
      <input type="number" step={UNIT_STEP[unit]} className="field !h-8 !w-[4.5rem] !rounded-lg !px-2 !text-[13px] tabular-nums" value={text} data-testid={testid} aria-label={`${label} (${unit})`}
        onFocus={() => (focused.current = true)} onBlur={() => { focused.current = false; setText(String(toUnit(mm, unit))); }}
        onChange={(ev) => { setText(ev.target.value); const v = Number(ev.target.value); if (ev.target.value !== '' && Number.isFinite(v)) onChange(Math.round(fromUnit(v, unit) * 100) / 100); }} />
    </label>
  );
}
