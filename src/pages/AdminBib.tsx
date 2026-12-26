import { Fragment, useEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { data } from '../data/index.ts';
import { Button, Card, Notice } from '../components/ui.tsx';
import { Icon } from '../components/icons.tsx';
import { Toggle } from './AdminPrinter.tsx';
import type { PreviewBox } from '../data/DataService.ts';
import { LAYOUT_LIMITS, PAPER_PRESETS, TEMPLATE_MAX_BYTES, applyPreset, fromUnit, scaleElementsToPaper, toUnit, type LengthUnit, type PaperLayout, type PrintOverview, type TemplateElement } from '../../shared/print.ts';

type Run = (fn: () => Promise<PrintOverview>) => Promise<boolean>;

/**
 * The simple way: CHECK-IN prints the runner's BIB (big number + a QR code of that number, so the bib
 * itself can be scanned), CHECK-OUT prints their CERTIFICATE (your design, with their name on it).
 * Everything else (exact positions, fonts, colours) is under "Fine-tune" below.
 */
export function BibCertificate({ o, run, onFineTune, fineLabel = null }: { o: PrintOverview; run: Run; onFineTune: (label: 'entry' | 'exit') => void; fineLabel?: 'entry' | 'exit' | null }) {
  const t = o.template;
  const n = o.settings.numbering;
  const on = t.enabled;
  const ready = n.enabled && t.enabled && t.useForEntry && t.useForExit && o.settings.auto;
  const [bibPaper, setBibPaper] = useState('a6');
  const [certPaper, setCertPaper] = useState('a4');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const exitLayout = o.settings.exitLayout ?? o.settings.layout;

  async function setup() {
    if (await run(() => data.quickSetup({ bibPaper, certificatePaper: certPaper }))) {
      setMsg({ ok: true, text: 'Done! Check-in now prints the bib, check-out prints the certificate. Upload your certificate design below.' });
    }
  }
  return (
    <div className="space-y-5" data-testid="bib-certificate">
      <Card>
        <div className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 flex-1 basis-80">
            <h2 className="text-xl font-semibold text-ink">Bib & certificate</h2>
            <p className="mt-1 text-sm leading-relaxed text-ink-2">
              <b className="text-ink">Check-in</b> prints the runner's <b className="text-ink">bib</b> – a big number with a QR code of it, so the bib can be scanned later.{' '}
              <b className="text-ink">Check-out</b> prints their <b className="text-ink">certificate</b> on your design, with their name on it.
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            {/* Off = scans print the standard label again; the bib and certificate designs are kept for later. */}
            <div className="w-auto"><Toggle testid="bib-enabled" on={on} label={on ? 'Bib & certificate on' : 'Bib & certificate off'}
              onChange={(v) => run(() => data.saveTemplate(v ? { enabled: true, useForEntry: true, useForExit: true } : { enabled: false }))} /></div>
            <span className={`pill ${on && ready ? 'pill-on' : 'pill-off'}`} data-testid="bib-ready">
              {!on ? 'Off – standard labels print' : ready ? '● Ready – prints automatically' : 'Not set up yet'}
            </span>
          </div>
        </div>

        {on && !ready && (
          <div className="mt-4 flex flex-wrap items-end gap-3 rounded-2xl border border-brand bg-brand-tint p-4" data-testid="bib-setup">
            <PaperSelect label="Bib paper" value={bibPaper} onChange={setBibPaper} testid="setup-bib-paper" />
            <PaperSelect label="Certificate paper" value={certPaper} onChange={setCertPaper} testid="setup-cert-paper" />
            <Button variant="brand" size="lg" data-testid="bib-setup-go" onClick={setup}>Set up bib & certificate</Button>
            <p className="w-full text-xs text-ink-2">
              Turns on: bib numbers ({n.from} onwards), a scannable number QR code, automatic printing at check-in and check-out. You can change everything afterwards.
            </p>
          </div>
        )}
        {msg && <div className="mt-4"><Notice tone={msg.ok ? 'ok' : 'error'} data-testid="bib-msg">{msg.text}</Notice></div>}
      </Card>

      <div className={`grid gap-5 lg:grid-cols-2 ${on ? '' : 'pointer-events-none opacity-50'}`} aria-disabled={!on} data-testid="bib-cards">
        <LabelCard
          step={1} kind="entry" title="Check-in · Bib" o={o} run={run} layout={o.settings.layout}
          sub={n.enabled ? `Next bib number: ${o.numbering.next ?? '— range full'} · range ${n.from}–${n.to}` : 'Bib numbers are off – use “Set up” above'}
          switches={[
            { kind: 'name', label: 'Name' },
            { kind: 'number', label: 'Bib number (big)' },
            { kind: 'barcode', label: 'QR code of the number (scannable)' },
          ]}
          designLabel="Bib design (optional)"
          onFineTune={() => onFineTune('entry')}
          editorDisabled={fineLabel === 'entry'}
        />
        <LabelCard
          step={2} kind="exit" title="Check-out · Certificate" o={o} run={run} layout={exitLayout}
          sub="Your certificate design, with the runner's name"
          switches={[
            { kind: 'name', label: 'Name' },
            { kind: 'time', label: 'Finish date & time' },
            { kind: 'number', label: 'Bib number' },
          ]}
          designLabel="Certificate design"
          onFineTune={() => onFineTune('exit')}
          editorDisabled={fineLabel === 'exit'}
        />
      </div>
    </div>
  );
}

function PaperSelect({ label, value, onChange, testid, allowCustom }: { label: string; value: string; onChange: (v: string) => void; testid: string; allowCustom?: boolean }) {
  return (
    <label className="block min-w-[200px]">
      <span className="field-label">{label}</span>
      <select className="field" data-testid={testid} value={value} onChange={(e) => onChange(e.target.value)}>
        <optgroup label="Sheets (office printer)">{PAPER_PRESETS.filter((p) => p.kind === 'sheet').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
        <optgroup label="Labels">{PAPER_PRESETS.filter((p) => p.kind === 'label').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
        <optgroup label="Thermal rolls">{PAPER_PRESETS.filter((p) => p.kind === 'thermal').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
        {allowCustom ? <option value="custom">Custom size – type it in…</option>
          : !PAPER_PRESETS.some((p) => p.id === value) && <option value={value}>Custom size</option>}
      </select>
    </label>
  );
}

function LabelCard({ step, kind, title, sub, o, run, layout, switches, designLabel, onFineTune, editorDisabled = false }: {
  step: number; kind: 'entry' | 'exit'; title: string; sub: string; o: PrintOverview; run: Run; layout: PaperLayout;
  switches: { kind: TemplateElement['kind']; label: string }[]; designLabel: string; onFineTune: () => void;
  editorDisabled?: boolean; // this label's Fine-tune editor is open: canvas/toggles/paper are read-only here
}) {
  const t = o.template;
  const exit = kind === 'exit';
  const made = exit && o.hasCertificate; // designed on its own page (Admin → Certificate); here only its paper is chosen
  const list = (exit ? t.exitElements : t.elements) ?? [];
  const img = exit ? t.exitImage : t.image;
  const fileRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const landscape = layout.paperWidthMm > layout.paperHeightMm;
  const [customOpen, setCustomOpen] = useState(false);
  const custom = customOpen || !PAPER_PRESETS.some((p) => p.id === layout.paperPreset);

  const isOn = (k: TemplateElement['kind']) => {
    const e = list.find((x) => x.kind === k);
    if (!e) return false;
    return k === 'barcode' ? e.enabled && e.showBars !== false : e.enabled;
  };
  async function toggle(k: TemplateElement['kind']) {
    const on = !isOn(k);
    const next = list.map((e) => (e.kind !== k ? e : k === 'barcode' ? { ...e, enabled: on || (e.enabled && e.showText), showBars: on } : { ...e, enabled: on }));
    await run(() => data.saveTemplate(exit ? { exitElements: next } : { elements: next }));
    // a number on the certificate needs the exit label to carry it
    if (exit && k === 'number') await run(() => data.savePrintSettings({ numbering: { exitShows: on ? 'name-number' : 'name' } }));
  }
  async function upload(file?: File) {
    if (!file) return;
    setErr('');
    if (!['image/png', 'image/jpeg'].includes(file.type)) return setErr('Choose a PNG or JPEG image.');
    if (file.size > TEMPLATE_MAX_BYTES) return setErr('Up to 30 MB, please.');
    setBusy(true);
    await run(() => data.uploadTemplateImage(file, exit));
    setBusy(false);
  }
  const savePaper = (l: PaperLayout) => run(() => data.savePrintSettings(exit ? { exitLayout: l } : { layout: l }));
  /** Paper resize/rotation carries this label's fields onto the new sheet (scaled + clamped),
   *  so nothing is ever stranded off-page. */
  async function savePaperScaled(l: PaperLayout): Promise<boolean> {
    const scaled = scaleElementsToPaper(list, layout.paperWidthMm, layout.paperHeightMm, l.paperWidthMm, l.paperHeightMm);
    if (!(await savePaper(l))) return false;
    if (JSON.stringify(scaled) !== JSON.stringify(list)) return run(() => data.saveTemplate(exit ? { exitElements: scaled } : { elements: scaled }));
    return true;
  }
  const rotate = (toLandscape: boolean) => {
    if (landscape === toLandscape || layout.paperWidthMm === layout.paperHeightMm) return;
    void savePaperScaled({ ...layout, paperWidthMm: layout.paperHeightMm, paperHeightMm: layout.paperWidthMm, printableWidthMm: layout.commandSet === 'driver' ? layout.paperHeightMm : Math.min(layout.printableWidthMm, layout.paperHeightMm) });
  };
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); upload(e.dataTransfer.files[0]); };
  const previewKey = JSON.stringify([layout, img?.file, list]);
  const tplForPreview = { ...t, enabled: true, useForEntry: true, useForExit: true };
  const saveList = (next: TemplateElement[]) => run(() => data.saveTemplate(exit ? { exitElements: next } : { elements: next }));

  return (
    <Card>
      <div className="mb-3 flex items-start gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ink text-sm font-semibold text-paper">{step}</span>
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-semibold text-ink">{title}</h3>
          <p className="text-xs text-ink-2">{made ? 'The certificate from the Certificate page, as large as fits on this paper' : sub}</p>
        </div>
        <Button size="sm" variant="outline" disabled={!o.status.printers.length} onClick={() => run(() => data.testPrint(kind))} data-testid={`test-${kind}`}>Test print</Button>
      </div>

      {/* live preview – exactly what prints. Drag a field to move it, drag its corner to make it bigger / smaller. */}
      <DragPreview kind={kind} title={title} layout={layout} list={list} previewKey={previewKey}
        src={data.printPreviewUrl(kind, layout, o.settings.includeRegistrationId, tplForPreview)}
        loadBoxes={() => data.printPreviewBoxes(kind, layout, o.settings.includeRegistrationId, tplForPreview)}
        onSave={saveList} disabled={editorDisabled || made} />
      {exit && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Link to="/admin?tab=certificate" className={`btn ${made ? 'btn-brand' : 'btn-soft'}`} data-testid="exit-certificate"><Icon name="medal" />{made ? 'Edit the certificate' : 'Choose a ready-made certificate'}</Link>
          {!made && <p className="min-w-0 flex-1 basis-48 text-sm text-ink-2">Six designs for this run. Every word, colour and picture on them can be changed.</p>}
        </div>
      )}

      {/* what to print */}
      {!made && <div className={`mt-4 space-y-1 ${editorDisabled ? 'pointer-events-none opacity-50' : ''}`} aria-disabled={editorDisabled || undefined}>
        <p className="eyebrow mb-1">Print on it</p>
        {switches.map((x) => (
          <Switch key={x.kind} on={isOn(x.kind)} label={x.label} testid={`${kind}-show-${x.kind}`} onChange={() => toggle(x.kind)} />
        ))}
      </div>}

      {/* design image */}
      {!made && <div className="mt-4">
        <p className="eyebrow mb-1.5">{designLabel}</p>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="hidden" data-testid={`${kind}-design-file`} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
        <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
          className={`flex items-center gap-3 rounded-2xl border border-dashed p-3 transition ${drag ? 'border-brand bg-brand-tint' : 'border-line bg-paper'}`}>
          {img
            ? <img src={data.templateImageUrl(img.file, exit)} alt="" className="h-12 w-12 shrink-0 rounded-lg bg-white object-cover" />
            : <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-paper text-xl">🖼</span>}
          <div className="min-w-0 flex-1 text-xs text-ink-2">
            {img ? <><b className="block truncate text-sm text-ink" data-testid={`${kind}-design-name`}>{img.name}</b>{img.widthPx} × {img.heightPx} px</> : <>Drop a PNG / JPEG here{exit ? ' – your certificate, without the name' : ' – or leave plain'}</>}
          </div>
          <Button size="sm" variant={img ? 'outline' : 'brand'} disabled={busy} data-testid={`${kind}-design-choose`} onClick={() => fileRef.current?.click()}>{busy ? 'Uploading…' : img ? 'Replace' : 'Choose image'}</Button>
          {img && <Button size="sm" variant="ghost" className="!text-bad" onClick={() => { if (confirm('Remove this design?')) run(() => data.removeTemplateImage(exit)); }}>Remove</Button>}
        </div>
        {err && <div className="mt-2"><Notice tone="error">{err}</Notice></div>}
      </div>}

      {/* paper */}
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className={editorDisabled ? 'pointer-events-none opacity-50' : ''}>
          <PaperSelect label="Paper" value={custom ? 'custom' : layout.paperPreset ?? 'custom'} testid={`${kind}-paper`} allowCustom
            onChange={(v) => { if (v === 'custom') setCustomOpen(true); else { setCustomOpen(false); void savePaperScaled(applyPreset(layout, v)); } }} />
        </div>
        <div className={editorDisabled ? 'pointer-events-none opacity-50' : ''}>
          <span className="field-label">Orientation</span>
          <div className="tabs !p-0.5" role="radiogroup" aria-label="Orientation">
            <button type="button" role="radio" aria-checked={!landscape} aria-current={!landscape ? 'page' : undefined} className="tab !h-10 !normal-case" data-testid={`${kind}-portrait`} onClick={() => rotate(false)}>Portrait</button>
            <button type="button" role="radio" aria-checked={landscape} aria-current={landscape ? 'page' : undefined} className="tab !h-10 !normal-case" data-testid={`${kind}-landscape`} onClick={() => rotate(true)}>Landscape</button>
          </div>
        </div>
        {!made && <button type="button" className="mb-3 ml-auto text-sm font-medium text-brand underline" data-testid={`${kind}-finetune`} onClick={onFineTune}>Fine-tune positions →</button>}
      </div>
      {custom && <div className={editorDisabled ? 'pointer-events-none opacity-50' : ''}><CustomPaper kind={kind} layout={layout} onSave={(w, h, unit) => savePaperScaled({
        ...layout, unit, paperPreset: 'custom', paperWidthMm: w, paperHeightMm: h,
        printableWidthMm: layout.commandSet === 'driver' ? w : Math.min(layout.printableWidthMm, w),
      })} /></div>}
    </Card>
  );
}

function Switch({ on, onChange, label, testid }: { on: boolean; onChange: () => void; label: ReactNode; testid: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} data-testid={testid} onClick={onChange}
      className="flex w-full items-center gap-3 rounded-xl px-1 py-1.5 text-left transition hover:bg-well">
      <span className={`relative inline-block h-6 w-10 shrink-0 rounded-full transition-colors ${on ? 'bg-ok' : 'bg-edge'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[1.125rem]' : 'left-0.5'}`} />
      </span>
      <span className="text-sm font-medium text-ink">{label}</span>
    </button>
  );
}

const LABELS: Record<string, string> = { name: 'Name', number: 'Bib number', barcode: 'QR code', time: 'Finish time', text: 'Text', regId: 'Reg ID', size: 'T-shirt size', phone: 'Phone', email: 'Email' };
type Drag = { id: string; mode: 'move' | 'size'; px: number; py: number; dx: number; dy: number; scale: number; mmPerPx: number; box: PreviewBox };

/**
 * The label preview with every printed field as a handle you can grab:
 * drag = move it anywhere, corner = bigger / smaller, arrow keys = nudge (Shift = 5 mm), centre line snaps.
 * Saves on release; the picture then redraws exactly as it will print.
 */
function DragPreview({ kind, title, layout, list, src, previewKey, loadBoxes, onSave, disabled = false }: {
  kind: 'entry' | 'exit'; title: string; layout: PaperLayout; list: TemplateElement[]; src: string; previewKey: string;
  loadBoxes: () => Promise<{ boxes: PreviewBox[] }>; onSave: (next: TemplateElement[]) => Promise<boolean>;
  /** While this label's Fine-tune editor is open, the canvas is read-only — two live editors
   *  for the same fields must never save over each other. */
  disabled?: boolean;
}) {
  const W = layout.paperWidthMm, H = layout.paperHeightMm;
  const imgRef = useRef<HTMLImageElement>(null);
  const [boxes, setBoxes] = useState<PreviewBox[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [loaded, setLoaded] = useState('');
  const load = useRef(loadBoxes);
  load.current = loadBoxes;
  useEffect(() => {
    let live = true;
    load.current().then((r) => live && setBoxes(r.boxes), () => {});
    return () => { live = false; };
  }, [previewKey]);

  const ox = layout.offsetXMm || 0, oy = layout.offsetYMm || 0; // the preview shows "Shift print" too
  const pct = (mm: number, of: number) => `${(mm / of) * 100}%`;
  const el = (id: string) => list.find((e) => e.id === id);
  const sel = selected ? el(selected) : undefined;

  /** The field after a move / resize (in paper mm, kept on the paper). */
  function changed(e: TemplateElement, b: PreviewBox, d: { dx: number; dy: number; scale: number }): TemplateElement {
    const r2 = (n: number) => Math.round(n * 100) / 100;
    let next = { ...e };
    if (d.scale !== 1) {
      // Clamp to the SERVER's field limits (TEMPLATE_LIMITS in shared/print.ts) — a value the
      // server rejects makes the whole save fail and the field snaps back (the certificate
      // name starts at 82pt, so one generous resize used to hit the 300pt ceiling).
      if (e.kind === 'barcode') {
        next.widthMm = r2(Math.min(1000, Math.max(5, (e.widthMm || layout.barcodeWidthMm) * d.scale)));
        next.heightMm = r2(Math.min(500, Math.max(2.54, (e.heightMm || layout.barcodeHeightMm) * d.scale)));
      } else {
        next.fontPt = Math.round(Math.min(300, Math.max(4, e.fontPt * d.scale)) * 10) / 10;
        if (e.widthMm > 0) next.widthMm = r2(Math.min(1000, e.widthMm * d.scale));
      }
    }
    const w = b.w * d.scale;
    let x = e.xMm + d.dx;
    x = Math.min(Math.max(x, e.align === 'left' ? 0 : e.align === 'right' ? Math.min(w, W) : Math.min(w / 2, W / 2)), e.align === 'left' ? Math.max(0, W - w) : e.align === 'right' ? W : Math.max(W / 2, W - w / 2));
    // snap to the middle of the paper
    const centre = e.align === 'left' ? x + w / 2 : e.align === 'right' ? x - w / 2 : x;
    if (Math.abs(centre - W / 2) < W * 0.015) x += W / 2 - centre;
    next = { ...next, xMm: r2(x), yMm: r2(Math.min(Math.max(0, e.yMm + d.dy), Math.max(0, H - b.h * d.scale))) };
    return next;
  }
  async function commit(id: string, d: { dx: number; dy: number; scale: number }, force = false) {
    const e = el(id), b = boxes.find((x) => x.id === id);
    if (!e || !b || (Math.abs(d.dx) < 0.05 && Math.abs(d.dy) < 0.05 && d.scale === 1)) return;
    // A tap or a would-be scroll starting on the canvas must not move/save the field:
    // pointer drags commit only past ~3mm (keyboard nudges pass force=true).
    if (!force && d.scale === 1 && Math.abs(d.dx) < 3 && Math.abs(d.dy) < 3) return;
    const n = changed(e, b, d);
    // keep the handle where it was dropped until the new picture arrives
    setBoxes((bs) => bs.map((x) => (x.id !== id ? x : { ...x, x: x.x + (n.xMm - e.xMm) - (x.w * d.scale - x.w) * (e.align === 'left' ? 0 : e.align === 'right' ? 1 : 0.5), y: n.yMm, w: x.w * d.scale, h: x.h * d.scale })));
    const ok = await onSave(list.map((x) => (x.id === id ? n : x)));
    if (!ok) load.current().then((r) => setBoxes(r.boxes), () => {}); // save failed: put the handle back where the server has it
  }

  function down(ev: ReactPointerEvent, b: PreviewBox, mode: Drag['mode']) {
    if (disabled) return;
    ev.preventDefault();
    ev.stopPropagation();
    const rect = imgRef.current!.getBoundingClientRect();
    (ev.target as Element).setPointerCapture?.(ev.pointerId);
    setSelected(b.id);
    setDrag({ id: b.id, mode, px: ev.clientX, py: ev.clientY, dx: 0, dy: 0, scale: 1, mmPerPx: W / rect.width, box: b });
  }
  function move(ev: ReactPointerEvent) {
    if (!drag) return;
    const dx = (ev.clientX - drag.px) * drag.mmPerPx, dy = (ev.clientY - drag.py) * drag.mmPerPx;
    if (drag.mode === 'move') setDrag({ ...drag, dx, dy });
    else {
      const s = Math.max((drag.box.w + dx) / drag.box.w, (drag.box.h + dy) / drag.box.h);
      setDrag({ ...drag, scale: Math.min(8, Math.max(0.15, s)) });
    }
  }
  function up() {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    commit(d.id, d);
  }
  function key(ev: ReactKeyboardEvent, b: PreviewBox) {
    const step = ev.shiftKey ? 5 : 0.5;
    const m: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (m[ev.key]) { ev.preventDefault(); commit(b.id, { dx: m[ev.key][0], dy: m[ev.key][1], scale: 1 }, true); }
    if (ev.key === '+' || ev.key === '=') commit(b.id, { dx: 0, dy: 0, scale: 1.1 }, true);
    if (ev.key === '-') commit(b.id, { dx: 0, dy: 0, scale: 1 / 1.1 }, true);
  }

  const ready = loaded === src;
  const snapped = drag && (() => {
    const e = el(drag.id);
    if (!e) return false;
    const n = changed(e, drag.box, drag);
    const w = drag.box.w * drag.scale;
    const c = e.align === 'left' ? n.xMm + w / 2 : e.align === 'right' ? n.xMm - w / 2 : n.xMm;
    return Math.abs(c - W / 2) < 0.01;
  })();

  return (
    <div>
      <div className="inset grid min-h-48 place-items-center overflow-hidden p-3" onPointerDown={() => setSelected(null)}>
        <div className="relative max-w-full touch-none select-none" data-testid={`bib-canvas-${kind}`} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
          <img ref={imgRef} key={previewKey} data-testid={`bib-preview-${kind}`} alt={`${title} preview`} src={src} draggable={false} onLoad={() => setLoaded(src)}
            className="block max-h-80 w-auto max-w-full rounded-md bg-white" />
          {snapped && <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-fuchsia-500" />}
          {ready && !disabled && boxes.map((b) => {
            const d = drag?.id === b.id ? drag : null;
            const e = el(b.id);
            if (!e) return null;
            const n = d ? changed(e, b, d) : e;
            const w = b.w * (d?.scale ?? 1), h = b.h * (d?.scale ?? 1);
            const left = d ? (e.align === 'left' ? n.xMm : e.align === 'right' ? n.xMm - w : n.xMm - w / 2) : b.x;
            const top = d ? n.yMm : b.y;
            const pad = Math.max(0.8, Math.min(W, H) / 120);
            const on = selected === b.id;
            return (
              <Fragment key={b.id}>
              {/* while dragging, the field itself travels with the finger (a piece of the picture); its old place fades */}
              {d && <div className="pointer-events-none absolute bg-paper" style={{ left: pct(b.x - pad + ox, W), top: pct(b.y - pad + oy, H), width: pct(b.w + 2 * pad, W), height: pct(b.h + 2 * pad, H), transform: b.rotate ? `rotate(${b.rotate}deg)` : undefined }} />}
              <div role="button" tabIndex={0} aria-label={`${LABELS[b.kind] ?? b.kind} – drag to move`} data-testid={`drag-${kind}-${b.kind}`}
                onPointerDown={(ev) => down(ev, b, 'move')} onKeyDown={(ev) => key(ev, b)} onFocus={() => setSelected(b.id)}
                className={`group absolute cursor-move rounded-[3px] outline-none transition-[box-shadow] ${on || d ? 'shadow-[0_0_0_2px_#0b7440]' : 'shadow-[0_0_0_1px_rgb(11_116_64/0.4)] hover:shadow-[0_0_0_2px_rgb(11_116_64/0.75)]'}`}
                style={{
                  left: pct(left - pad + ox, W), top: pct(top - pad + oy, H), width: pct(w + 2 * pad, W), height: pct(h + 2 * pad, H),
                  transform: b.rotate ? `rotate(${b.rotate}deg)` : undefined,
                  zIndex: d ? 2 : on ? 3 : 1, // selected field's handles (incl. corner) stay reachable
                }}>
                {d && <DragSnippet src={src} W={W} H={H} b={b} pad={pad} ox={ox} oy={oy} />}
                <span className={`pointer-events-none absolute -top-5 left-0 whitespace-nowrap rounded bg-[#0b7440] px-1.5 py-px text-xs font-medium text-white ${on || d ? '' : 'hidden group-hover:block'}`}>
                  {LABELS[b.kind] ?? b.kind}{e.kind === 'barcode' ? '' : ` · ${(d ? n.fontPt : e.fontPt)} pt`}
                </span>
                <span onPointerDown={(ev) => down(ev, b, 'size')} data-testid={`size-${kind}-${b.kind}`} aria-hidden
                  className={`absolute -bottom-2 -right-2 h-4 w-4 cursor-nwse-resize rounded-full border-2 border-white bg-ok shadow ${on || d ? '' : 'hidden group-hover:block'}`} />
              </div>
              </Fragment>
            );
          })}
        </div>
      </div>
      <div className="mt-2 flex min-h-8 flex-wrap items-center gap-2 text-xs text-ink-2">
        {sel ? (
          <>
            <b className="text-ink">{LABELS[sel.kind] ?? sel.kind}</b>
            <span className="tabular-nums" data-testid={`pos-${kind}`}>{sel.xMm.toFixed(1)} × {sel.yMm.toFixed(1)} mm</span>
            <span className="text-ink-3">·</span>
            <SizeField el={sel} layout={layout} onChange={(n) => onSave(list.map((x) => (x.id === sel.id ? n : x)))} testid={`size-field-${kind}`} />
            <button type="button" className="btn btn-outline btn-sm !h-7 !px-2 !text-xs" data-testid={`centre-${kind}`}
              onClick={() => { const b = boxes.find((x) => x.id === sel.id); if (b) onSave(list.map((x) => (x.id === sel.id ? { ...x, align: 'center', xMm: Math.round((W / 2) * 100) / 100 } : x))); }}>
              Centre ↔
            </button>
          </>
        ) : !disabled && <span>Drag any field to move it · drag its green corner to resize · arrow keys nudge</span>}
      </div>
    </div>
  );
}

/** The field's own pixels, cut out of the preview, so it visibly moves / grows while you drag. */
function DragSnippet({ src, W, H, b, pad, ox, oy }: { src: string; W: number; H: number; b: PreviewBox; pad: number; ox: number; oy: number }) {
  const bw = b.w + 2 * pad, bh = b.h + 2 * pad;
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[3px]"
      style={{
        backgroundImage: `url("${src}")`, backgroundRepeat: 'no-repeat',
        backgroundSize: `${(W / bw) * 100}% ${(H / bh) * 100}%`,
        backgroundPosition: `${((b.x - pad + ox) / (W - bw || 1)) * 100}% ${((b.y - pad + oy) / (H - bh || 1)) * 100}%`,
      }} />
  );
}

/** Type an exact size: text in pt, barcode height in mm. */
function SizeField({ el, layout, onChange, testid }: { el: TemplateElement; layout: PaperLayout; onChange: (e: TemplateElement) => void; testid: string }) {
  const bar = el.kind === 'barcode';
  const value = bar ? el.heightMm || layout.barcodeHeightMm : el.fontPt;
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  const apply = () => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n === value) return setV(String(value));
    onChange(bar ? { ...el, heightMm: Math.min(200, Math.max(2.54, n)) } : { ...el, fontPt: Math.min(300, Math.max(4, n)) });
  };
  return (
    <label className="inline-flex items-center gap-1">
      {bar ? 'Height' : 'Size'}
      <input className="field !h-7 !w-16 !px-2 !text-xs tabular-nums" inputMode="decimal" value={v} data-testid={testid}
        onChange={(e) => setV(e.target.value)} onBlur={apply} onKeyDown={(e) => e.key === 'Enter' && apply()} />
      {bar ? 'mm' : 'pt'}
    </label>
  );
}

const UNITS: LengthUnit[] = ['mm', 'cm', 'in', 'm'];

/** Your own paper size, typed in mm / cm / inches / metres. */
function CustomPaper({ kind, layout, onSave }: { kind: string; layout: PaperLayout; onSave: (wMm: number, hMm: number, unit: LengthUnit) => Promise<boolean> }) {
  const [unit, setUnit] = useState<LengthUnit>(layout.unit ?? 'mm');
  const [w, setW] = useState(String(toUnit(layout.paperWidthMm, unit)));
  const [h, setH] = useState(String(toUnit(layout.paperHeightMm, unit)));
  const [saved, setSaved] = useState(false);
  useEffect(() => { setW(String(toUnit(layout.paperWidthMm, unit))); setH(String(toUnit(layout.paperHeightMm, unit))); }, [layout.paperWidthMm, layout.paperHeightMm, unit]);
  const [wMin, wMax] = LAYOUT_LIMITS.paperWidthMm, [hMin, hMax] = LAYOUT_LIMITS.paperHeightMm;
  const wMm = Math.round(fromUnit(Number(w), unit) * 100) / 100, hMm = Math.round(fromUnit(Number(h), unit) * 100) / 100;
  const badW = !(w.trim() && wMm >= wMin && wMm <= wMax), badH = !(h.trim() && hMm >= hMin && hMm <= hMax);
  const same = wMm === layout.paperWidthMm && hMm === layout.paperHeightMm && unit === (layout.unit ?? 'mm');
  async function apply() {
    if (badW || badH || same) return;
    if (await onSave(wMm, hMm, unit)) { setSaved(true); setTimeout(() => setSaved(false), 2000); }
  }
  const enter = (e: ReactKeyboardEvent) => e.key === 'Enter' && apply();
  return (
    <div className="mt-3 rounded-2xl border border-line bg-paper p-3" data-testid={`${kind}-custom-paper`}>
      <div className="flex flex-wrap items-end gap-2">
        <label className="block w-28">
          <span className="field-label">Width</span>
          <input className={`field tabular-nums ${badW ? '!border-bad' : ''}`} inputMode="decimal" value={w} data-testid={`${kind}-custom-w`} onChange={(e) => setW(e.target.value)} onKeyDown={enter} />
        </label>
        <span className="pb-3 text-ink-3">×</span>
        <label className="block w-28">
          <span className="field-label">Height</span>
          <input className={`field tabular-nums ${badH ? '!border-bad' : ''}`} inputMode="decimal" value={h} data-testid={`${kind}-custom-h`} onChange={(e) => setH(e.target.value)} onKeyDown={enter} />
        </label>
        <div className="tabs !p-0.5" role="radiogroup" aria-label="Unit">
          {UNITS.map((u) => (
            <button key={u} type="button" role="radio" aria-checked={unit === u} aria-current={unit === u ? 'page' : undefined} data-testid={`${kind}-custom-unit-${u}`}
              className="tab !h-10 !px-3 !normal-case" onClick={() => setUnit(u)}>{u}</button>
          ))}
        </div>
        <Button variant="brand" className="!h-11" disabled={badW || badH || same} data-testid={`${kind}-custom-apply`} onClick={apply}>{saved ? 'Saved ✓' : 'Use this size'}</Button>
      </div>
      <p className={`mt-2 text-xs ${badW || badH ? 'text-bad' : 'text-ink-2'}`}>
        {badW || badH
          ? `Width ${toUnit(wMin, unit)}–${toUnit(wMax, unit)} ${unit}, height ${toUnit(hMin, unit)}–${toUnit(hMax, unit)} ${unit}.`
          : <>= {wMm} × {hMm} mm{unit !== 'mm' ? '' : ` · ${toUnit(wMm, 'in')} × ${toUnit(hMm, 'in')} in`}</>}
      </p>
    </div>
  );
}
