import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { data } from '../data/index.ts';
import { Button, Card, Notice } from '../components/ui.tsx';
import { Icon } from '../components/icons.tsx';
import { CertificateCanvas, CertificatePicture, partName } from '../components/CertificateCanvas.tsx';
import { useCertificateEngine } from '../certificateEngine.ts';
import { CERT_DETAILS, CERT_PAPERS, colourOf, onPaper, type CertificateDesign, type CertValues, type Colour, type DrawingPart, type LinePart, type Part, type PicturePart, type TextPart } from '../../shared/certificate.ts';
import { CERT_SAMPLES, plainDesign, sampleById } from '../../shared/certSamples.ts';
import { DRAWINGS, drawingOf, type DrawingId } from '../../shared/certDrawings.ts';
import { CERT_FONTS, type CertFont, type FontFiles, type TextEngine } from '../../shared/certText.ts';
import type { TemplateImage } from '../../shared/print.ts';

/**
 * Admin → Certificate: choose a sample (or bring an own picture) and change anything on it – words, colours, drawings,
 * logos and signatures. What is on the screen is what runners download and what is printed at the finish.
 */
type Info = { design: CertificateDesign | null; earlier: CertificateDesign | null; values: CertValues };
type Change = (fn: (d: CertificateDesign) => CertificateDesign, tag?: string) => void;
const DRAFT = 'runpass-certificate'; // work not saved yet survives a look at another page
const NAMES = { real: '', long: 'Venkatasubramanian Ramachandran Iyer', tamil: 'மீனாட்சி சுந்தரம்' };

/** Undo and redo. Steps with the same tag (one pull with the mouse, one bout of typing) count as one. */
function useHistory() {
  const [h, setH] = useState<{ past: CertificateDesign[]; now: CertificateDesign | null; next: CertificateDesign[] }>({ past: [], now: null, next: [] });
  const last = useRef({ tag: '', at: 0 });
  const change = useCallback<Change>((fn, tag = '') => {
    const at = Date.now(), join = !!tag && tag === last.current.tag && (tag.startsWith('drag') || at - last.current.at < 1500);
    last.current = { tag, at };
    setH((x) => (!x.now ? x : { past: join ? x.past : [...x.past, x.now].slice(-100), now: fn(x.now), next: [] }));
  }, []);
  const start = useCallback((d: CertificateDesign) => { last.current = { tag: '', at: 0 }; setH((x) => ({ past: x.now ? [...x.past, x.now] : [], now: d, next: [] })); }, []);
  const undo = useCallback(() => { last.current.tag = ''; setH((x) => (x.past.length ? { past: x.past.slice(0, -1), now: x.past[x.past.length - 1], next: [x.now!, ...x.next] } : x)); }, []);
  const redo = useCallback(() => { last.current.tag = ''; setH((x) => (x.next.length ? { past: [...x.past, x.now!], now: x.next[0], next: x.next.slice(1) } : x)); }, []);
  return { design: h.now, change, start, undo, redo, canUndo: h.past.length > 0, canRedo: h.next.length > 0 };
}

/** A picture ready for the certificate: PNG (keeps see-through parts) or JPEG, no larger than print needs, the right way up. */
async function tidyPicture(file: File): Promise<Blob> {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error('This file is not a picture. Choose a photo, a logo or a scanned signature (PNG or JPG).');
  const f = Math.min(1, 3600 / Math.max(img.width, img.height)), png = file.type !== 'image/jpeg';
  if (png && file.type === 'image/png' && f === 1 && file.size < 3_500_000) return file;
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * f); c.height = Math.round(img.height * f);
  const g = c.getContext('2d')!, blob = (type: string, q: number) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('The picture could not be read'))), type, q));
  g.drawImage(img, 0, 0, c.width, c.height);
  const out = await blob(png ? 'image/png' : 'image/jpeg', 0.92);
  if (out.size < 4_000_000) return out; // the hosted site takes up to 4.5 MB at once
  g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
  return blob('image/jpeg', 0.86);
}
const uploadPicture = async (file: File) => data.uploadCertificatePicture(await tidyPicture(file), file.name);

export default function AdminCertificate() {
  const { engine, version, error, retry } = useCertificateEngine();
  const { design, change, start, undo, redo, canUndo, canRedo } = useHistory();
  const [info, setInfo] = useState<Info | null>(null);
  const [saved, setSaved] = useState(''); // the design runners get now ('' = none made here yet)
  const [chosen, setChosen] = useState<string | null>(null);
  const [typing, setTyping] = useState(0); // counts up to put the cursor into the words
  const [picking, setPicking] = useState(false);
  const [who, setWho] = useState<keyof typeof NAMES>('real');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState<'' | 'save' | 'sample' | 'picture'>('');

  const load = useCallback(() => {
    data.getCertificate().then((i) => {
      setInfo(i);
      const now = i.design ? JSON.stringify(i.design) : '';
      setSaved(now);
      let draft: CertificateDesign | null = null;
      try { draft = JSON.parse(sessionStorage.getItem(DRAFT) ?? 'null'); } catch { /* none */ }
      if (draft?.parts && JSON.stringify(draft) !== now) { if (i.design) start(i.design); start(draft); setMsg({ tone: 'info', text: 'Your changes from before are still here. They are not saved yet.' }); }
      else if (i.design) start(i.design);
      else setPicking(true);
    }, (e) => setMsg({ tone: 'error', text: (e as Error).message }));
  }, [start]);
  useEffect(load, [load]);
  const now = useMemo(() => (design ? JSON.stringify(design) : ''), [design]);
  const dirty = !!design && now !== saved;
  useEffect(() => { if (!info) return; try { if (dirty) sessionStorage.setItem(DRAFT, now); else sessionStorage.removeItem(DRAFT); } catch { /* private window */ } }, [info, dirty, now]);
  useEffect(() => { if (chosen && !design?.parts.some((p) => p.id === chosen)) setChosen(null); }, [chosen, design]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target as HTMLElement).matches?.('input, textarea, select')) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); } else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [undo, redo]);

  const values = useMemo<CertValues | null>(() => info && { ...info.values, ...(NAMES[who] ? { name: NAMES[who] } : {}) }, [info, who]);
  const setPart = useCallback((part: Part, tag = '') => change((d) => ({ ...d, parts: d.parts.map((p) => (p.id === part.id ? part : p)) }), tag), [change]);
  const remove = useCallback((id: string) => { change((d) => ({ ...d, parts: d.parts.filter((p) => p.id !== id) })); setChosen(null); }, [change]);
  const add = (part: Part, bottom = false) => { change((d) => ({ ...d, parts: bottom ? [part, ...d.parts] : [...d.parts, part] })); setChosen(part.id); };
  const choose = useCallback((id: string | null, type = false) => { setChosen(id); if (type) setTyping((t) => t + 1); }, []);
  /** A different design to start from. The one before is one "Undo" away. */
  const begin = (d: CertificateDesign) => { start(d); setChosen(null); setPicking(false); setMsg(design ? { tone: 'info', text: 'Here is the new design. “Undo” brings back the one before.' } : null); window.scrollTo({ top: 0 }); };

  async function save() {
    if (!design) return;
    setBusy('save');
    try {
      const r = await data.saveCertificate(design);
      const sent = JSON.stringify(design), kept = JSON.stringify(r.design);
      if (kept !== sent) change((d) => (JSON.stringify(d) === sent ? r.design : d)); // tidied up by the server
      setSaved(kept);
      setInfo((i) => i && { ...i, design: r.design });
      setMsg({ tone: 'ok', text: 'Saved. Every runner who has finished gets this certificate now.' });
    } catch (e) { setMsg({ tone: 'error', text: (e as Error).message }); } finally { setBusy(''); }
  }
  async function sample() {
    if (!design || !values) return;
    setBusy('sample'); setMsg(null);
    const tab = window.open('', '_blank'); // opened now, while the click still counts
    try {
      const url = URL.createObjectURL(await data.certificateSample(design, 'pdf', values.name));
      if (tab) tab.location.href = url; else window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 120_000);
    } catch (e) { tab?.close(); setMsg({ tone: 'error', text: (e as Error).message }); } finally { setBusy(''); }
  }
  async function picture(file: File | undefined, then: (i: TemplateImage) => void) {
    if (!file) return;
    setBusy('picture'); setMsg(null);
    try { then(await uploadPicture(file)); } catch (e) { setMsg({ tone: 'error', text: (e as Error).message }); } finally { setBusy(''); }
  }

  if (error) return <Card><Notice tone="error">{error}</Notice><Button className="mt-4" onClick={retry}>Try again</Button></Card>;
  if (!engine || !info || !values) return <Card>{msg?.tone === 'error' ? <><Notice tone="error">{msg.text}</Notice><Button className="mt-4" onClick={() => { setMsg(null); load(); }}>Try again</Button></> : <p role="status">Loading the certificate…</p>}</Card>;
  const drawn = { values, engine, version };
  const part = design?.parts.find((p) => p.id === chosen) ?? null;

  if (picking || !design) {
    return <Samples {...drawn} paper={design ?? (info.earlier && Math.min(info.earlier.w, info.earlier.h) >= 140 ? info.earlier : { w: 297, h: 210 }) /* a sheet, not a label roll */} earlier={info.earlier} busy={busy === 'picture'} message={msg} onUse={begin} onPicture={(f, paper) => picture(f, (i) => begin(plainDesign(...paper(i), i)))} onClose={design ? () => setPicking(false) : undefined} />;
  }
  const paper = CERT_PAPERS.find((p) => (p.w === design.w && p.h === design.h) || (p.h === design.w && p.w === design.h)), wide = design.w >= design.h;
  const setPaper = (w: number, h: number) => change((d) => {
    const s = sampleById(d.sample); // nothing changed yet: the sample made for that paper
    return s && JSON.stringify(s.build(d.w, d.h)) === JSON.stringify(d) ? s.build(w, h) : onPaper(d, w, h);
  });
  return (
    <div className="space-y-4" data-testid="certificate-editor">
      <div className="flex flex-wrap items-end gap-3">
        <Button variant="brand" onClick={() => setPicking(true)} data-testid="certificate-samples"><Icon name="medal" />Choose a design</Button>
        <div className="flex gap-1.5">
          <Button variant="outline" disabled={!canUndo} onClick={undo} data-testid="certificate-undo"><Icon name="refresh" className="h-5 w-5 -scale-x-100" />Undo</Button>
          <Button variant="outline" disabled={!canRedo} onClick={redo} aria-label="Redo" title="Redo" className="!px-3" data-testid="certificate-redo"><Icon name="refresh" /></Button>
        </div>
        <label className="block"><span className="field-label">Paper</span>
          <select className="field !w-auto" data-testid="certificate-paper" value={paper?.id ?? 'own'} onChange={(e) => { const p = CERT_PAPERS.find((x) => x.id === e.target.value); if (p) setPaper(wide ? p.w : p.h, wide ? p.h : p.w); }}>
            {CERT_PAPERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}{!paper && <option value="own">{`${design.w} × ${design.h} mm`}</option>}
          </select>
        </label>
        <div className="tabs" role="group" aria-label="Which way the paper lies">
          <button type="button" className="tab" aria-pressed={wide} onClick={() => !wide && setPaper(design.h, design.w)}>Landscape</button>
          <button type="button" className="tab" aria-pressed={!wide} data-testid="certificate-portrait" onClick={() => wide && setPaper(design.h, design.w)}>Portrait</button>
        </div>
        <label className="block"><span className="field-label">Try it with</span>
          <select className="field !w-auto" data-testid="certificate-try" value={who} onChange={(e) => setWho(e.target.value as keyof typeof NAMES)}>
            <option value="real">{info.values.name}</option><option value="long">A very long name</option><option value="tamil">A Tamil name</option>
          </select>
        </label>
        <Button variant="outline" disabled={busy === 'sample'} onClick={sample} data-testid="certificate-sample"><Icon name="download" />{busy === 'sample' ? 'Making it…' : 'Sample PDF'}</Button>
      </div>
      {msg && <Notice tone={msg.tone} data-testid="certificate-message">{msg.text}</Notice>}

      {/* the certificate stays in view while the panel is scrolled – beside it on a wide screen, above it on a phone */}
      <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_21.5rem] xl:items-start xl:gap-5">
        <div className={`min-w-0 max-xl:mb-4 xl:sticky xl:top-4 ${wide ? 'max-xl:sticky max-xl:top-[3.9rem] max-xl:z-10 lg:max-xl:top-4' : ''}`}>
          <div className="mx-auto" style={wide ? undefined : { maxWidth: `min(38rem, calc((100dvh - 11rem) * ${design.w / design.h}))` } /* upright: all of it in view */}><CertificateCanvas design={design} {...drawn} chosen={chosen} onChoose={choose} onPart={setPart} onRemove={remove} /></div>
          <p className="mt-3 hidden text-base text-ink-2 xl:block">{HOW}</p>
        </div>
        <Card className="!p-4" data-testid="certificate-panel">
          {part
            ? <PartPanel key={part.id} design={design} part={part} values={values} engine={engine} version={version} typing={typing} busy={busy === 'picture'} setPart={setPart} change={change} onRemove={() => remove(part.id)}
                onDone={() => setChosen(null)} onCopy={() => add({ ...part, id: newId(), x: part.x + 5, y: part.y + 5, locked: undefined })} onPicture={(f) => picture(f, (image) => setPart({ ...(part as PicturePart), image }))} />
            : <WholePanel design={design} engine={engine} version={version} values={values} busy={busy === 'picture'} change={change} onChoose={choose} onAdd={add}
                onWords={() => { add({ id: newId(), type: 'text', text: 'Your words', x: design.w * 0.25, y: design.h * 0.46, w: design.w * 0.5, size: Math.round(Math.min(design.w, design.h) / 11), font: 'classic', colour: 'p0', align: 'center' }); setTyping((t) => t + 1); }}
                onPicture={(f) => picture(f, (image) => { const w = design.w * 0.16, h = (w * image.heightPx) / image.widthPx; add({ id: newId(), type: 'picture', image, x: (design.w - w) / 2, y: design.h * 0.08, w, h }); })} />}
        </Card>
      </div>

      <div className="card sticky-save-bar">
        <Button disabled={!dirty || busy === 'save'} onClick={save} data-testid="certificate-save">{busy === 'save' ? 'Saving…' : 'Save'}</Button>
        {dirty && saved && <Button variant="ghost" onClick={() => { start(JSON.parse(saved)); setChosen(null); setMsg(null); }} data-testid="certificate-discard">Discard changes</Button>}
        <span className="text-base text-ink-2" role="status">{dirty ? 'Not saved yet' : 'All changes saved'}</span>
        <span className="ml-auto hidden text-sm text-ink-2 sm:inline">Runners see it on their page after the finish. To print it there: <Link className="font-semibold text-brand underline underline-offset-4" to="/admin?tab=printer">Printer</Link></span>
      </div>
    </div>
  );
}
const HOW = 'Click anything on the certificate to change it. Drag it to move it, pull its round corner to make it bigger or smaller.';
const newId = () => `p${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/* ---------- choosing a design ---------- */
type Drawn = { values: CertValues; engine: TextEngine; version: number };
function Samples({ paper, earlier, busy, message, onUse, onPicture, onClose, ...drawn }: Drawn & {
  paper: { w: number; h: number }; earlier: CertificateDesign | null; busy: boolean; message: { tone: 'ok' | 'error' | 'info'; text: string } | null;
  onUse: (d: CertificateDesign) => void; onPicture: (f: File | undefined, paper: (i: TemplateImage) => [number, number]) => void; onClose?: () => void;
}) {
  const { w, h } = paper, designs = useMemo(() => CERT_SAMPLES.map((s) => ({ ...s, design: s.build(w, h) })), [w, h]), empty = useMemo(() => plainDesign(w, h), [w, h]);
  const card = 'card group block w-full overflow-hidden text-left transition hover:border-brand focus-visible:border-brand';
  const words = (label: string, about: string) => <span className="block p-3.5"><span className="block text-lg font-bold group-hover:text-brand">{label}</span><span className="mt-0.5 block text-sm text-ink-2">{about}</span></span>;
  return (
    <section aria-labelledby="choose-certificate" data-testid="certificate-gallery">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-[65ch]"><h2 id="choose-certificate" className="text-xl font-bold">Choose a certificate</h2><p className="mt-1 text-base text-ink-2">It is only the start: afterwards you can change every word, colour, drawing and picture on it.</p></div>
        {onClose && <Button variant="outline" onClick={onClose} data-testid="certificate-gallery-close"><Icon name="x" />Keep mine</Button>}
      </div>
      {message?.tone === 'error' && <div className="mb-4"><Notice tone="error">{message.text}</Notice></div>}
      <ul className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-3">
        {designs.map((s) => <li key={s.id}><button type="button" className={card} data-testid={`sample-${s.id}`} onClick={() => onUse(s.design)}><CertificatePicture design={s.design} {...drawn} prefix={`s-${s.id}-`} label="" />{words(s.label, s.about)}</button></li>)}
        {earlier && <li><button type="button" className={card} data-testid="sample-earlier" onClick={() => onUse(earlier)}><CertificatePicture design={earlier} {...drawn} prefix="s-earlier-" label="" />{words('Your design from before', 'Made in Printer → Bib & certificate')}</button></li>}
        <li>
          <label className={`${card} cursor-pointer focus-within:border-brand`}>
            <span className="grid place-items-center border-b border-line bg-well text-ink-2" style={{ aspectRatio: `${w} / ${h}` }}><span className="flex flex-col items-center gap-2 p-4 text-center text-base font-semibold"><Icon name="download" className="h-9 w-9 rotate-180" />{busy ? 'Uploading…' : 'Choose a picture'}</span></span>
            {words('Your own picture', 'A certificate made elsewhere; the name goes on top')}
            <input type="file" accept="image/*" className="sr-only" disabled={busy} data-testid="sample-picture" onChange={(e) => { onPicture(e.target.files?.[0], (i) => (i.widthPx >= i.heightPx) === (w >= h) ? [w, h] : [h, w]); e.target.value = ''; }} />
          </label>
        </li>
        <li><button type="button" className={card} data-testid="sample-empty" onClick={() => onUse(empty)}><CertificatePicture design={empty} {...drawn} prefix="s-empty-" label="" />{words('White paper', 'Start with almost nothing')}</button></li>
      </ul>
    </section>
  );
}

/* ---------- small controls ---------- */
const Row = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-end gap-3">{children}</div>;
/** A number with − and +. What is typed counts as soon as it is a number within the limits. */
function Stepper({ label, value, onValue, min, max, step = 1, unit = '', testid }: { label: string; value: number; onValue: (v: number) => void; min: number; max: number; step?: number; unit?: string; testid?: string }) {
  const id = useId(), [draft, setDraft] = useState<string | null>(null);
  const set = (v: number) => onValue(Math.round(Math.min(max, Math.max(min, v)) * 100) / 100);
  return (
    <div>
      <label className="field-label" htmlFor={id}>{label}</label>
      <div className="flex items-center">
        <button type="button" className="btn btn-outline btn-sm !h-10 !rounded-r-none !px-2.5 text-lg" aria-label={`${label}: less`} onClick={() => { setDraft(null); set(value - step); }}>−</button>
        <input id={id} className="field !h-10 !w-[4.6rem] !rounded-none border-x-0 !px-1 text-center tabular-nums" inputMode="decimal" data-testid={testid} value={draft ?? `${Math.round(value * 100) / 100}${unit}`} onFocus={(e) => { setDraft(String(Math.round(value * 100) / 100)); const el = e.target; requestAnimationFrame(() => el.select()); }} onBlur={() => setDraft(null)}
          onChange={(e) => { setDraft(e.target.value); const v = Number(e.target.value.replace(',', '.')); if (e.target.value.trim() && Number.isFinite(v) && v >= min && v <= max) onValue(v); }} />
        <button type="button" className="btn btn-outline btn-sm !h-10 !rounded-l-none !px-2.5 text-lg" aria-label={`${label}: more`} onClick={() => { setDraft(null); set(value + step); }}>+</button>
      </div>
    </div>
  );
}
function Switches<T extends string>({ label, options, value, onValue }: { label: string; options: [T, string][]; value: T; onValue: (v: T) => void }) {
  return (
    <div>
      <span className="field-label">{label}</span>
      <div className="tabs" role="group" aria-label={label}>{options.map(([v, text]) => <button key={v} type="button" className="tab !px-2.5" aria-pressed={v === value} onClick={() => onValue(v)}>{text}</button>)}</div>
    </div>
  );
}
/** One of the certificate's own colours, or any other. */
function ColourPick({ label, value, design, onValue, testid }: { label: string; value: Colour; design: CertificateDesign; onValue: (c: Colour) => void; testid?: string }) {
  return (
    <div role="group" aria-label={label}>
      <span className="field-label">{label}</span>
      <div className="flex flex-wrap items-center gap-2">
        {design.palette.map((c, i) => <button key={i} type="button" title={`Colour ${i + 1}`} aria-label={`${label}: colour ${i + 1}`} aria-pressed={value === `p${i}`} onClick={() => onValue(`p${i}`)} className="h-9 w-9 rounded-full border-2 border-edge aria-pressed:ring-[3px] aria-pressed:ring-brand aria-pressed:ring-offset-2 aria-pressed:ring-offset-paper" style={{ background: c }} />)}
        <label className={`chip cursor-pointer !pl-1.5 ${value.startsWith('#') ? '!border-brand' : ''}`}><input type="color" className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0" aria-label={`${label}: any colour`} data-testid={testid} value={colourOf(value, design)} onChange={(e) => onValue(e.target.value)} />Other</label>
      </div>
    </div>
  );
}
function FileButton({ children, busy, onFile, testid, variant = 'outline' }: { children: ReactNode; busy: boolean; onFile: (f: File | undefined) => void; testid: string; variant?: 'outline' | 'brand' }) {
  return <label className={`btn btn-${variant} cursor-pointer focus-within:ring-4 focus-within:ring-brand/30`} aria-disabled={busy || undefined}>{children}<input type="file" accept="image/*" className="sr-only" disabled={busy} data-testid={testid} onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} /></label>;
}
/** A drawing in a small box. */
const Thumb = ({ id, colours, className = '' }: { id: DrawingId; colours: string[]; className?: string }) => {
  const d = drawingOf(id), h = d.ratio ? 40 / d.ratio : id === 'ribbon' ? 9 : id === 'divider' ? 4 : 28;
  return <svg viewBox={`0 0 40 ${h}`} className={className} aria-hidden dangerouslySetInnerHTML={{ __html: d.draw(40, h, colours) }} />;
};

/* ---------- nothing chosen: the certificate as a whole ---------- */
function WholePanel({ design, busy, change, onChoose, onAdd, onWords, onPicture }: Drawn & {
  design: CertificateDesign; busy: boolean; change: Change; onChoose: (id: string) => void; onAdd: (p: Part, bottom?: boolean) => void; onWords: () => void; onPicture: (f: File | undefined) => void;
}) {
  const [adding, setAdding] = useState(false);
  const coloursFor = (id: DrawingId) => drawingOf(id).defaults.map((c, i) => (c === '#ffffff' || !design.palette[i] ? c : `p${i}`));
  const frame = design.parts.find((p): p is DrawingPart => p.type === 'drawing' && drawingOf(p.drawing).group === 'frame');
  function addDrawing(id: DrawingId) {
    const d = drawingOf(id);
    if (d.group === 'frame') { // one border at a time
      if (frame) change((x) => ({ ...x, parts: x.parts.map((p) => (p.id === frame.id ? { ...frame, drawing: id, colours: coloursFor(id) } : p)) }));
      else change((x) => ({ ...x, parts: [{ id: newId(), type: 'drawing', drawing: id, x: 0, y: 0, w: x.w, h: x.h, colours: coloursFor(id), locked: true }, ...x.parts] }));
      return;
    }
    const w = design.w * (id === 'ribbon' || id === 'divider' ? 0.4 : id === 'runners' ? 0.26 : 0.14), h = d.ratio ? w / d.ratio : id === 'ribbon' ? w * 0.16 : id === 'divider' ? 4 : w * 0.7;
    onAdd({ id: newId(), type: 'drawing', drawing: id, x: (design.w - w) / 2, y: (design.h - h) / 2, w, h, colours: coloursFor(id) });
    setAdding(false);
  }
  const shown = Object.keys(DRAWINGS) as DrawingId[], tile = 'grid place-items-center rounded-[var(--radius-control)] border-2 border-line bg-white p-1.5 hover:border-brand aria-pressed:border-brand';
  return (
    <div className="space-y-6">
      <p className="text-base text-ink-2 xl:hidden">{HOW}</p>
      <section>
        <h3 className="text-lg font-bold">Add something</h3>
        <div className="mt-2.5 grid grid-cols-2 gap-2">
          <Button variant="outline" onClick={onWords} data-testid="add-words"><Icon name="edit" />Words</Button>
          <FileButton busy={busy} onFile={onPicture} testid="add-picture"><Icon name="plus" />{busy ? 'Uploading…' : 'Picture'}</FileButton>
          <Button variant="outline" aria-expanded={adding} onClick={() => setAdding(!adding)} data-testid="add-drawing"><Icon name="medal" />Drawing</Button>
          <Button variant="outline" onClick={() => onAdd({ id: newId(), type: 'line', x: design.w * 0.3, y: design.h * 0.5, w: design.w * 0.4, thick: 0.5, colour: 'p0' })} data-testid="add-line"><span className="h-0.5 w-5 bg-current" aria-hidden />Line</Button>
        </div>
        {adding && (
          <div className="mt-3 grid grid-cols-4 gap-2" data-testid="drawings">
            {shown.filter((id) => drawingOf(id).group !== 'frame').map((id) => <button key={id} type="button" className={`${tile} h-[4.4rem]`} title={drawingOf(id).label} aria-label={`Add: ${drawingOf(id).label}`} onClick={() => addDrawing(id)}><Thumb id={id} colours={drawingOf(id).defaults} className="max-h-14 w-full" /></button>)}
          </div>
        )}
      </section>
      <section>
        <h3 className="text-lg font-bold">Border</h3>
        <div className="mt-2.5 grid grid-cols-3 gap-2">
          {shown.filter((id) => drawingOf(id).group === 'frame').map((id) => <button key={id} type="button" className={tile} title={drawingOf(id).label} aria-label={`Border: ${drawingOf(id).label}`} aria-pressed={frame?.drawing === id} data-testid={`border-${id}`} onClick={() => addDrawing(id)}><Thumb id={id} colours={coloursFor(id).map((c) => colourOf(c, design))} className="w-full" /></button>)}
          <button type="button" className={`${tile} text-sm font-semibold text-[#141a3c]`} aria-pressed={!frame} onClick={() => frame && change((x) => ({ ...x, parts: x.parts.filter((p) => p.id !== frame.id) }))}>None</button>
        </div>
      </section>
      <section>
        <h3 className="text-lg font-bold">Colours</h3>
        <p className="mt-0.5 text-sm text-ink-2">Change one here and everything in that colour follows.</p>
        <div className="mt-2.5 flex flex-wrap gap-3">
          {design.palette.map((c, i) => <Swatch key={i} label={`Colour ${i + 1}`} value={c} testid={`palette-${i}`} onValue={(v) => change((d) => ({ ...d, palette: d.palette.map((x, j) => (j === i ? v : x)) }), `palette-${i}`)} />)}
          <Swatch label="Paper" value={colourOf(design.paper, design)} testid="palette-paper" onValue={(v) => change((d) => ({ ...d, paper: v }), 'palette-paper')} />
        </div>
      </section>
      <section>
        <h3 className="text-lg font-bold">Everything on it</h3>
        <p className="mt-0.5 text-sm text-ink-2">From the front to the back.</p>
        <ul className="mt-2.5 divide-y divide-line rounded-[var(--radius-control)] border border-line" data-testid="certificate-parts">
          {[...design.parts].reverse().map((p) => <li key={p.id}><button type="button" className="flex min-h-10 w-full items-center gap-2 px-3 py-1.5 text-left text-base hover:bg-brand-tint" onClick={() => onChoose(p.id)}><span className="min-w-0 flex-1 truncate" translate={p.type === 'text' ? 'no' : undefined}>{partName(p)}</span>{p.locked && <Icon name="lock" className="h-4 w-4 text-ink-3" />}</button></li>)}
        </ul>
      </section>
    </div>
  );
}
const Swatch = ({ label, value, onValue, testid }: { label: string; value: string; onValue: (v: string) => void; testid: string }) => (
  <label className="flex cursor-pointer flex-col items-center gap-1 text-sm font-semibold text-ink-2"><input type="color" className="h-11 w-11 cursor-pointer rounded-[var(--radius-control)] border-2 border-edge bg-paper p-0.5" data-testid={testid} value={value} onChange={(e) => onValue(e.target.value)} />{label}</label>
);

/* ---------- one part ---------- */
function PartPanel({ design, part, engine, version, values, typing, busy, setPart, change, onRemove, onCopy, onDone, onPicture }: Drawn & {
  design: CertificateDesign; part: Part; typing: number; busy: boolean; setPart: (p: Part, tag?: string) => void; change: Change; onRemove: () => void; onCopy: () => void; onDone: () => void; onPicture: (f: File | undefined) => void;
}) {
  const set = <P extends Part>(p: P) => (patch: Partial<P>, tag?: string) => setPart({ ...p, ...patch }, tag && `${p.id}-${tag}`);
  const order = (front: boolean) => change((d) => { const rest = d.parts.filter((p) => p.id !== part.id); return { ...d, parts: front ? [...rest, part] : [part, ...rest] }; });
  const patch = set(part) as (x: Partial<Part>, tag?: string) => void;
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-lg font-bold" data-testid="part-title">{part.type === 'text' ? 'Words' : part.type === 'picture' ? 'Picture' : part.type === 'line' ? 'Line' : drawingOf(part.drawing).label}</h3>
        <Button variant="soft" size="sm" onClick={onDone} data-testid="part-done"><Icon name="check" className="h-4 w-4" />Done</Button>
      </div>
      {part.type === 'text' && <Words p={part} set={set(part)} design={design} engine={engine} version={version} values={values} typing={typing} />}
      {part.type === 'picture' && <PictureFields p={part} set={set(part)} busy={busy} onPicture={onPicture} />}
      {part.type === 'drawing' && <DrawingFields p={part} set={set(part)} design={design} />}
      {part.type === 'line' && (() => { const line = set<LinePart>(part); return (
        <>
          <ColourPick label="Colour" value={part.colour} design={design} onValue={(colour) => line({ colour }, 'colour')} />
          <Row><Stepper label="Thickness" value={part.thick} min={0.1} max={20} step={0.1} unit=" mm" onValue={(thick) => line({ thick }, 'thick')} /><Switches label="Look" options={[['no', 'Solid'], ['yes', 'Dashed']]} value={part.dashed ? 'yes' : 'no'} onValue={(v) => line({ dashed: v === 'yes' || undefined })} /></Row>
        </>
      ); })()}
      <div className="grid grid-cols-2 gap-2 border-t border-line pt-4">
        <Button variant="outline" onClick={() => patch({ x: Math.round(((design.w - part.w) / 2) * 100) / 100 })} data-testid="part-middle">To the middle</Button>
        <Button variant="outline" onClick={onCopy} data-testid="part-copy"><Icon name="copy" />Copy</Button>
        <Button variant="outline" className="col-span-2 !text-bad" onClick={onRemove} data-testid="part-remove"><Icon name="x" />Remove from the certificate</Button>
      </div>
      <details className="border-t border-line pt-3">
        <summary className="flex min-h-10 items-center gap-2 text-base font-semibold"><span className="flex-1">Exact place, turn, order</span><Icon name="down" /></summary>
        <div className="space-y-4 pt-2">
          <Row>
            <Stepper label="From the left" value={part.x} min={-600} max={1200} unit=" mm" onValue={(x) => patch({ x }, 'x')} testid="part-x" /><Stepper label="From the top" value={part.y} min={-600} max={1200} unit=" mm" onValue={(y) => patch({ y }, 'y')} testid="part-y" />
            <Stepper label="Width" value={part.w} min={1} max={1200} unit=" mm" onValue={(w) => patch({ w }, 'w')} testid="part-w" />{'h' in part && <Stepper label="Height" value={part.h} min={0.5} max={1200} unit=" mm" onValue={(h) => patch({ h } as Partial<Part>, 'h')} testid="part-h" />}
            <Stepper label="Turn" value={part.turn ?? 0} min={-360} max={360} step={5} unit="°" onValue={(turn) => patch({ turn: turn || undefined }, 'turn')} testid="part-turn" />
          </Row>
          <div className="grid grid-cols-2 gap-2"><Button variant="outline" size="sm" onClick={() => order(true)}>To the front</Button><Button variant="outline" size="sm" onClick={() => order(false)}>To the back</Button></div>
          <label className="flex min-h-10 items-center gap-3 text-base"><input type="checkbox" className="h-5 w-5 accent-brand" checked={!!part.locked} onChange={(e) => patch({ locked: e.target.checked || undefined })} data-testid="part-lock" />Part of the background: a click goes through it</label>
        </div>
      </details>
    </div>
  );
}

function Words({ p, set, design, engine, version, values, typing }: Drawn & { p: TextPart; set: (x: Partial<TextPart>, tag?: string) => void; design: CertificateDesign; typing: number }) {
  const box = useRef<HTMLTextAreaElement>(null), first = useRef(typing);
  useEffect(() => { if (typing !== first.current || typing) { box.current?.focus({ preventScroll: true }); box.current?.select(); } }, [typing]);
  const put = (token: string) => {
    const el = box.current!, a = el.selectionStart ?? p.text.length, b = el.selectionEnd ?? a;
    set({ text: p.text.slice(0, a) + token + p.text.slice(b) });
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + token.length, a + token.length); });
  };
  const font = CERT_FONTS[p.font] as FontFiles;
  return (
    <>
      <label className="block"><span className="sr-only">Words</span><textarea ref={box} className="field" rows={Math.min(5, Math.max(2, p.text.split('\n').length))} maxLength={600} value={p.text} onChange={(e) => set({ text: e.target.value }, 'words')} data-testid="part-words" /></label>
      <div>
        <span className="field-label">Put in, for each runner</span>
        <div className="flex flex-wrap gap-1.5">{CERT_DETAILS.map((d) => <button key={d.key} type="button" className="chip !px-2.5" title={`For example: ${values[d.key] || d.example}`} data-testid={`detail-${d.key}`} onClick={() => put(`{${d.key}}`)}>{d.label}</button>)}</div>
        {CERT_DETAILS.some((d) => p.text.includes(`{${d.key}}`)) && <p className="mt-2 text-sm text-ink-2">The words in {'{ }'} are filled in for each runner. If something is not known, these words are left out.</p>}
      </div>
      <div role="radiogroup" aria-label="Letters">
        <span className="field-label">Letters</span>
        <div className="grid grid-cols-2 gap-1.5">
          {(Object.keys(CERT_FONTS) as CertFont[]).map((f) => (
            <button key={f} type="button" role="radio" aria-checked={p.font === f} aria-label={CERT_FONTS[f].label} data-testid={`font-${f}`} onClick={() => set({ font: f })} className={`h-12 rounded-[var(--radius-control)] border-2 px-2 ${p.font === f ? 'border-brand bg-brand-tint' : 'border-line hover:border-brand'}`}>
              <FontName engine={engine} version={version} font={f} />
            </button>
          ))}
        </div>
      </div>
      <Row>
        <Stepper label="Size" value={p.size} min={4} max={400} unit=" pt" onValue={(size) => set({ size }, 'size')} testid="part-size" />
        <div className="tabs" role="group" aria-label="Look of the letters">
          <button type="button" className="tab !px-3 font-extrabold" aria-pressed={!!p.bold} disabled={!font.bold} title={font.bold ? 'Bold' : 'These letters have no bold'} aria-label="Bold" data-testid="part-bold" onClick={() => set({ bold: !p.bold || undefined })}>B</button>
          <button type="button" className="tab !px-3 italic" aria-pressed={!!p.italic} aria-label="Italic" title="Italic" onClick={() => set({ italic: !p.italic || undefined })}>I</button>
          <button type="button" className="tab !px-2.5" aria-pressed={!!p.caps} aria-label="All in capitals" title="All in capitals" onClick={() => set({ caps: !p.caps || undefined })}>ABC</button>
        </div>
      </Row>
      <ColourPick label="Colour" value={p.colour} design={design} testid="part-colour" onValue={(colour) => set({ colour }, 'colour')} />
      <Switches label="Place in its box" options={[['left', 'Left'], ['center', 'Middle'], ['right', 'Right']]} value={p.align} onValue={(align) => set({ align })} />
      <Switches label="When it is too long" options={[['one', 'Smaller letters'], ['more', 'A second line']]} value={p.oneLine ? 'one' : 'more'} onValue={(v) => set({ oneLine: v === 'one' || undefined })} />
      <Row>
        <Stepper label="Between letters" value={p.spacing ?? 0} min={-10} max={100} onValue={(spacing) => set({ spacing: spacing || undefined }, 'spacing')} />
        <Stepper label="Between lines" value={p.line ?? 1.2} min={0.7} max={3} step={0.05} onValue={(line) => set({ line }, 'line')} />
      </Row>
    </>
  );
}
/** The name of the letters, written in them. */
function FontName({ font, engine, version }: { font: CertFont; engine: TextEngine; version: number }) {
  const d = useMemo(() => {
    const text = CERT_FONTS[font].label, s = engine.shape(text, font), w = s.width * 10 + 1, x: string[] = [];
    let at = 0.5;
    for (const g of s.glyphs) { const k = 10 / engine.upem(g.file); x.push(`<path transform="matrix(${k} 0 0 ${-k} ${at + g.dx * 10} ${10.2 - g.dy * 10})" d="${engine.outline(g.file, g.gid)}"/>`); at += g.adv * 10; }
    return { w, html: x.join('') };
  }, [font, engine, version]); // eslint-disable-line react-hooks/exhaustive-deps
  return <svg viewBox={`0 0 ${d.w} 14`} className="mx-auto h-7 max-w-full" fill="currentColor" aria-hidden dangerouslySetInnerHTML={{ __html: d.html }} />;
}

function PictureFields({ p, set, busy, onPicture }: { p: PicturePart; set: (x: Partial<PicturePart>, tag?: string) => void; busy: boolean; onPicture: (f: File | undefined) => void }) {
  return (
    <>
      {p.image ? <img src={data.certificatePictureUrl(p.image)} alt="" className="max-h-40 w-full rounded-[var(--radius-control)] border border-line bg-white object-contain p-2" /> : <p className="text-base text-ink-2">{`Room for a ${(p.hint ?? 'picture').toLowerCase()}. Until you choose a picture, this place stays empty on the certificate.`}</p>}
      <FileButton variant={p.image ? 'outline' : 'brand'} busy={busy} onFile={onPicture} testid="part-picture"><Icon name="plus" />{busy ? 'Uploading…' : p.image ? 'Another picture' : 'Choose a picture'}</FileButton>
      {p.image && <Switches label="In its frame" options={[['contain', 'All of it'], ['cover', 'Fill it'], ['fill', 'Stretch']]} value={p.fit ?? 'contain'} onValue={(fit) => set({ fit: fit === 'contain' ? undefined : fit })} />}
      <p className="text-sm text-ink-2">A signature looks best as a PNG without a background.</p>
    </>
  );
}
function DrawingFields({ p, set, design }: { p: DrawingPart; set: (x: Partial<DrawingPart>, tag?: string) => void; design: CertificateDesign }) {
  const d = drawingOf(p.drawing);
  return (
    <>
      {d.colours.map((label, i) => <ColourPick key={i} label={label} value={p.colours[i] ?? d.defaults[i]} design={design} onValue={(c) => set({ colours: d.defaults.map((x, j) => (j === i ? c : p.colours[j] ?? x)) }, `colour-${i}`)} />)}
      <label className="block"><span className="field-label">{`How strong: ${p.see ?? 100} %`}</span><input type="range" min={5} max={100} step={5} value={p.see ?? 100} className="w-full accent-brand" data-testid="part-see" onChange={(e) => set({ see: Number(e.target.value) < 100 ? Number(e.target.value) : undefined }, 'see')} /></label>
      {d.group === 'picture' && <Button variant="outline" size="sm" aria-pressed={!!p.flip} onClick={() => set({ flip: !p.flip || undefined })}>Mirror it</Button>}
    </>
  );
}
