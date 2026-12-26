import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { data } from '../data/index.ts';
import { certificateBody, drawnOrder, partBox, type CertificateDesign, type CertValues, type Part } from '../../shared/certificate.ts';
import { drawingOf } from '../../shared/certDrawings.ts';
import type { TextEngine } from '../../shared/certText.ts';

type Look = Pick<CertificateDesign, 'w' | 'h' | 'paper' | 'palette'>;
const round = (x: number) => Math.round(x * 100) / 100;

/** Some of a certificate's parts as one drawing. Unchanged parts are not drawn again while another one is moved. */
function Layer({ look, parts, values, engine, version, sheet, prefix }: { look: Look; parts: Part[]; values: CertValues; engine: TextEngine; version: number; sheet: boolean; prefix: string }) {
  const last = useRef<Part[]>(parts);
  if (last.current.length !== parts.length || parts.some((p, i) => p !== last.current[i])) last.current = parts;
  const same = last.current, { w, h, paper, palette } = look;
  const html = useMemo(
    () => (same.length || sheet ? certificateBody({ v: 1, w, h, paper, palette, parts: same }, values, engine, { picture: (i) => data.certificatePictureUrl(i), empty: true, prefix, sheet }) : ''),
    [same, w, h, paper, palette, values, engine, version, sheet, prefix], // eslint-disable-line react-hooks/exhaustive-deps -- version: more letters have arrived
  );
  // our own drawing code writes this: every word in it is outlines, every colour and address checked
  return <svg viewBox={`0 0 ${w} ${h}`} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden dangerouslySetInnerHTML={{ __html: html }} />;
}

/** A certificate to look at (in the list of samples). */
export function CertificatePicture({ design, values, engine, version, prefix, label }: { design: CertificateDesign; values: CertValues; engine: TextEngine; version: number; prefix: string; label: string }) {
  return (
    <div role={label ? 'img' : undefined} aria-label={label || undefined} aria-hidden={!label || undefined} className="relative w-full overflow-hidden" style={{ aspectRatio: `${design.w} / ${design.h}` }}>
      <Layer look={design} parts={design.parts} values={values} engine={engine} version={version} sheet prefix={prefix} />
    </div>
  );
}

/** What a part is called, for the list of parts and for people who cannot see the page. */
export function partName(p: Part): string {
  if (p.type === 'text') { const t = p.text.replace(/\s+/g, ' ').trim(); return t === '{name}' ? 'The runner’s name' : t ? `“${t.length > 34 ? `${t.slice(0, 33)}…` : t}”` : 'Empty words'; }
  return p.type === 'drawing' ? drawingOf(p.drawing).label : p.type === 'line' ? 'Line' : p.image ? `Picture: ${p.image.name}` : `${p.hint ?? 'Picture'} (empty)`;
}

type Grip = 'move' | 'corner' | 'left' | 'right' | 'bottom';
type Drag = { id: string; grip: Grip; tag: string; px: number; py: number; mm: number; part: Part; ink: number; h: number; moved: boolean };
const isFree = (p: Part) => (p.type === 'drawing' && !drawingOf(p.drawing).ratio); // may be stretched

/**
 * The sheet with everything on it. Click a part to choose it, drag it to move it (it clicks into place at the middle),
 * pull a corner to make it bigger or smaller; arrow keys move it a little, Shift + arrow more. Double-click words to type.
 */
export function CertificateCanvas({ design, values, engine, version, chosen, onChoose, onPart, onRemove }: {
  design: CertificateDesign; values: CertValues; engine: TextEngine; version: number; chosen: string | null;
  onChoose: (id: string | null, type?: boolean) => void; onPart: (part: Part, tag: string) => void; onRemove: (id: string) => void;
}) {
  const sheet = useRef<HTMLDivElement>(null), drag = useRef<Drag | null>(null), drags = useRef(0);
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const order = useMemo(() => drawnOrder(design.parts), [design.parts]);
  const at = order.findIndex((p) => p.id === chosen), active = at < 0 ? null : order[at];
  const boxes = useMemo(() => new Map(design.parts.map((p) => [p.id, partBox(p, values, engine)])), [design.parts, values, engine, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const pc = (mm: number, of: number) => `${(mm / of) * 100}%`;
  const place = (x: number, y: number, w: number, h: number): CSSProperties => ({ left: pc(x, design.w), top: pc(y, design.h), width: pc(w, design.w), height: pc(h, design.h) });

  function begin(e: ReactPointerEvent, p: Part, grip: Grip) {
    if (e.button) return;
    e.stopPropagation();
    if (chosen !== p.id) { onChoose(p.id); if (e.pointerType !== 'mouse') return; } // on a phone the first tap only chooses – the page can still be scrolled
    const b = boxes.get(p.id)!;
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    drag.current = { id: p.id, grip, tag: `drag-${++drags.current}`, px: e.clientX, py: e.clientY, mm: design.w / sheet.current!.clientWidth, part: p, ink: b.inkW, h: b.h, moved: false };
  }
  /** A tap just beside something small (a line, small words) means it; a tap on the empty sheet means nothing in particular. */
  function tap(e: ReactPointerEvent) {
    const r = sheet.current!.getBoundingClientRect(), mm = design.w / r.width, x = (e.clientX - r.left) * mm, y = (e.clientY - r.top) * mm;
    let best: Part | null = null, near = 14 * mm;
    for (const p of order) {
      const b = boxes.get(p.id)!;
      if (p.locked || p.turn) continue;
      const away = Math.hypot(Math.max(b.inkX - x, 0, x - b.inkX - b.inkW), Math.max(b.y - y, 0, y - b.y - b.h));
      if (away <= near) { near = away; best = p; }
    }
    onChoose(best ? best.id : null);
  }
  function move(e: ReactPointerEvent) {
    const d = drag.current;
    if (!d) return;
    let dx = (e.clientX - d.px) * d.mm, dy = (e.clientY - d.py) * d.mm;
    if (!d.moved && Math.hypot(e.clientX - d.px, e.clientY - d.py) < 4) return; // a click, not a pull
    d.moved = true;
    const p = d.part, near = 6 * d.mm;
    if (d.grip === 'move') {
      let x = p.x + dx, y = p.y + dy;
      const cx = x + p.w / 2, cy = y + d.h / 2, g: { x?: number; y?: number } = {};
      if (!e.altKey) { // Alt: no clicking into place
        const middles = [design.w / 2, ...design.parts.filter((o) => o.id !== p.id && !o.locked).map((o) => o.x + o.w / 2)];
        const hit = middles.find((m) => Math.abs(m - cx) < near);
        if (hit !== undefined) { x = hit - p.w / 2; g.x = hit; }
        if (Math.abs(design.h / 2 - cy) < near) { y = design.h / 2 - d.h / 2; g.y = design.h / 2; }
      }
      setGuides(g);
      return onPart({ ...p, x: round(x), y: round(y) }, d.tag);
    }
    if (p.turn) { const a = (-p.turn * Math.PI) / 180; [dx, dy] = [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)]; } // along the turned part
    if (d.grip === 'bottom') return onPart({ ...p, h: round(Math.max(2, d.h + dy)) } as Part, d.tag);
    const centred = p.type === 'text' && p.align === 'center';
    if (d.grip === 'corner') {
      if (isFree(p)) return onPart({ ...p, w: round(Math.max(3, p.w + dx)), h: round(Math.max(2, d.h + dy)) } as Part, d.tag);
      const f = Math.max(0.1, (d.ink + dx * (centred ? 2 : 1)) / d.ink, (d.h + dy) / d.h);
      if (p.type !== 'text') return onPart({ ...p, w: round(p.w * f), h: round(d.h * f) } as Part, d.tag);
      const size = Math.min(400, Math.max(4, Math.round(p.size * f * 10) / 10)), w = round(p.w * (size / p.size));
      return onPart({ ...p, size, w, x: round(p.align === 'left' ? p.x : p.align === 'right' ? p.x + p.w - w : p.x + (p.w - w) / 2) }, d.tag);
    }
    const out = d.grip === 'right' ? dx : -dx, w = round(Math.max(5, p.w + out * (centred ? 2 : 1)));
    onPart({ ...p, w, x: round(centred ? p.x + (p.w - w) / 2 : d.grip === 'left' ? p.x + p.w - w : p.x) }, d.tag);
  }
  function end() { drag.current = null; setGuides({}); }

  function keys(e: KeyboardEvent, p: Part) {
    const step = e.shiftKey ? 5 : 0.5, by = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[e.key];
    if (by) { e.preventDefault(); onChoose(p.id); onPart({ ...p, x: round(p.x + by[0]), y: round(p.y + by[1]) }, `keys-${p.id}`); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); onRemove(p.id); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onChoose(p.id, true); }
    else if (e.key === 'Escape') onChoose(null);
  }

  const layer = { look: design, values, engine, version };
  const grips: Grip[] = !active ? [] : active.type === 'line' ? ['left', 'right'] : active.type === 'text' ? ['left', 'right', 'corner'] : isFree(active) ? ['right', 'bottom', 'corner'] : ['corner'];
  const GRIP: Record<Exclude<Grip, 'move'>, string> = {
    corner: '-bottom-2 -right-2 cursor-nwse-resize rounded-full h-[1.1rem] w-[1.1rem]', left: '-left-1.5 top-1/2 -translate-y-1/2 h-5 w-2.5 cursor-ew-resize rounded-full', right: '-right-1.5 top-1/2 -translate-y-1/2 h-5 w-2.5 cursor-ew-resize rounded-full', bottom: '-bottom-1.5 left-1/2 -translate-x-1/2 h-2.5 w-5 cursor-ns-resize rounded-full',
  };
  return (
    <div ref={sheet} data-testid="certificate-sheet" className="relative w-full select-none overflow-hidden rounded-md bg-white shadow-[0_0_0_1px_var(--line),0_10px_28px_rgb(20_26_60/0.16)]" style={{ aspectRatio: `${design.w} / ${design.h}` }}
      onPointerDown={tap} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <Layer {...layer} parts={at < 0 ? order : order.slice(0, at)} sheet prefix="below" />
      <Layer {...layer} parts={active ? [active] : []} sheet={false} prefix="chosen" />
      <Layer {...layer} parts={at < 0 ? [] : order.slice(at + 1)} sheet={false} prefix="above" />
      {guides.x !== undefined && <div className="pointer-events-none absolute inset-y-0 w-px bg-fuchsia-500" style={{ left: pc(guides.x, design.w) }} />}
      {guides.y !== undefined && <div className="pointer-events-none absolute inset-x-0 h-px bg-fuchsia-500" style={{ top: pc(guides.y, design.h) }} />}
      {order.map((p) => {
        const mine = p.id === chosen;
        if (p.locked && !mine) return null; // the background: chosen from the list of parts
        const b = boxes.get(p.id)!, thin = p.type === 'line' ? 2.2 : 0; // a thin line is hard to hit
        return (
          <div key={p.id} className="pointer-events-none absolute" style={{ ...place(b.x, b.y - thin, b.w, b.h + 2 * thin), transform: p.turn ? `rotate(${p.turn}deg)` : undefined, zIndex: mine ? 2 : undefined }}>
            <div role="button" tabIndex={0} aria-label={`${partName(p)}. Press Enter to change it, arrow keys to move it.`} aria-pressed={mine} data-testid="certificate-part" data-part={p.id}
              onPointerDown={(e) => begin(e, p, 'move')} onDoubleClick={() => onChoose(p.id, true)} onKeyDown={(e) => keys(e, p)}
              className={`pointer-events-auto absolute inset-y-0 rounded-sm outline-offset-2 hover:shadow-[0_0_0_1.5px_#2c3ca6] ${mine ? 'cursor-move touch-none' : 'cursor-pointer'}`}
              style={{ left: pc(b.inkX - b.x, b.w), width: pc(b.inkW, b.w) }} />
            {mine && (
              <div className="pointer-events-none absolute -inset-[3px] rounded-sm border-2 border-dashed border-[#2c3ca6]" data-testid="certificate-chosen">
                {grips.map((g) => <span key={g} data-testid={`grip-${g}`} aria-hidden onPointerDown={(e) => begin(e, p, g)} className={`pointer-events-auto absolute touch-none border-2 border-white bg-[#2c3ca6] shadow-md after:absolute after:-inset-2.5 ${GRIP[g as Exclude<Grip, 'move'>]}`} />)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
