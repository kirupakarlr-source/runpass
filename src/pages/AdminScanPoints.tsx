import { useEffect, useMemo, useRef, useState } from 'react';
import { data } from '../data/index.ts';
import { MAX_SCAN_POINTS, type ScanPoint } from '../../shared/types.ts';
import { Button, Card, Notice } from '../components/ui.tsx';

type Draft = ScanPoint & { key: string };
const BUILT_IN_NOTE: Record<string, string> = {
  tshirt: 'Shows the T-shirt size · gives the bib number (runner page) · prints the bib',
  certificate: 'Gives the certificate (runner page) · prints the certificate',
};
let seq = 0;
const toDraft = (l: ScanPoint[]): Draft[] => l.map((x) => ({ ...x, key: x.id }));
const same = (a: Draft[], b: ScanPoint[]) => a.length === b.length && a.every((x, i) => x.id === b[i].id && x.name === b[i].name && (x.after ?? '') === (b[i].after ?? ''));

/**
 * Admin → Scan points: how many places volunteers scan at (1–100), each with its own name,
 * in the order volunteers see them, and optionally "only after" another point.
 */
export function ScanPointsEditor({ points, done, onSaved }: { points: ScanPoint[]; done: Map<string, number>; onSaved: (l: ScanPoint[]) => void }) {
  const [draft, setDraft] = useState<Draft[]>(() => toDraft(points));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState(String(points.length));
  const dirty = !same(draft, points);
  // The saved list is fetched again every few seconds. Unchanged: leave everything alone, also a number that is just being
  // typed. Changed elsewhere (e.g. a totals box renamed) and nothing edited here: follow it.
  const from = useRef(points); // the saved list this draft started from
  useEffect(() => {
    const untouched = same(draft, from.current), changed = !same(toDraft(from.current), points);
    from.current = points;
    if (changed && untouched) setDraft(toDraft(points));
  }, [points]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setCount(String(draft.length)), [draft.length]);

  const names = draft.map((x) => x.name.trim().toLowerCase());
  const problem = draft.some((x) => !x.name.trim()) ? 'Every scan point needs a name.'
    : names.some((n, i) => names.indexOf(n) !== i) ? 'Two scan points have the same name – give each its own.' : '';
  const scansAt = (id: string) => done.get(id) ?? 0;

  const set = (key: string, patch: Partial<Draft>) => { setDraft((l) => l.map((x) => (x.key === key ? { ...x, ...patch } : x))); setMsg(null); };
  const freshName = (l: Draft[]) => { let n = l.length + 1; while (l.some((x) => x.name.trim().toLowerCase() === `scan point ${n}`)) n++; return `Scan point ${n}`; };
  function add() {
    if (draft.length >= MAX_SCAN_POINTS) return;
    setDraft((l) => [...l, { id: '', key: `new-${++seq}`, name: freshName(l) }]);
    setMsg(null);
  }
  function remove(x: Draft) {
    if (draft.length <= 1) return;
    const n = x.id ? scansAt(x.id) : 0;
    if (n && !confirm(`Remove “${x.name}”?\n\n${n} ${n === 1 ? 'person was' : 'people were'} scanned there. Their scans are kept, but the point disappears from the volunteers' app and from the totals.`)) return;
    setDraft((l) => l.filter((y) => y.key !== x.key).map((y) => (y.after === x.id ? { ...y, after: undefined } : y)));
    setMsg(null);
  }
  function move(i: number, d: -1 | 1) {
    const j = i + d;
    if (j < 0 || j >= draft.length) return;
    setDraft((l) => { const c = [...l]; [c[i], c[j]] = [c[j], c[i]]; return c; });
    setMsg(null);
  }
  /** "How many?" – adds new points at the end, or takes them off the end. */
  function setHowMany(v: number) {
    const n = Math.max(1, Math.min(MAX_SCAN_POINTS, Math.round(v)));
    if (n === draft.length) return setCount(String(n));
    if (n > draft.length) {
      setDraft((l) => { const c = [...l]; while (c.length < n) c.push({ id: '', key: `new-${++seq}`, name: freshName(c) }); return c; });
    } else {
      const gone = draft.slice(n);
      const scanned = gone.filter((x) => x.id && scansAt(x.id));
      if (scanned.length && !confirm(`Remove the last ${gone.length} scan point${gone.length === 1 ? '' : 's'}?\n\n${scanned.map((x) => `${x.name}: ${scansAt(x.id)} scanned`).join('\n')}\n\nTheir scans are kept, but the points disappear from the volunteers' app and the totals.`)) {
        return setCount(String(draft.length));
      }
      const goneIds = new Set(gone.map((x) => x.id));
      setDraft((l) => l.slice(0, n).map((y) => (y.after && goneIds.has(y.after) ? { ...y, after: undefined } : y)));
    }
    setMsg(null);
  }
  async function save() {
    setBusy(true);
    try {
      // a new point has no id yet: it's sent with the page's key (ref), and "only after" it uses that key too
      const list = await data.saveScanPoints(draft.map((x) => ({ id: x.id || undefined, ref: x.key, name: x.name.trim(), after: x.after })));
      onSaved(list);
      setDraft(toDraft(list));
      setMsg({ ok: true, text: `Saved – volunteers now see ${list.length} scan point${list.length === 1 ? '' : 's'}. Phones pick it up when they open the home screen.` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const options = useMemo(() => draft.map((x) => ({ value: x.id || x.key, label: x.name.trim() || '(no name)' })), [draft]);

  return (
    <div className="space-y-4 pb-24" data-testid="scan-points">
      <Card>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
          <div className="min-w-0 flex-1 basis-80">
            <h2 className="text-xl font-semibold text-ink">Scan points</h2>
            <p className="mt-1 text-sm leading-relaxed text-ink-2">
              The places where volunteers scan passes – e.g. <b className="text-ink">Check-in</b>, <b className="text-ink">Water station</b>, <b className="text-ink">Check-out</b>.
              Each one gets its own button in the volunteers' app, its own total at the top and its own column in the list. Up to {MAX_SCAN_POINTS}.
            </p>
          </div>
          <label className="block shrink-0">
            <span className="field-label">How many scan points?</span>
            <span className="flex items-center gap-1.5">
              <button type="button" className="btn btn-outline !h-11 !w-11 !px-0 text-lg" aria-label="One less" data-testid="points-minus" disabled={draft.length <= 1} onClick={() => setHowMany(draft.length - 1)}>−</button>
              <input type="number" min={1} max={MAX_SCAN_POINTS} className="field !w-20 text-center tabular-nums" data-testid="points-count" value={count}
                onChange={(e) => setCount(e.target.value)} onBlur={() => setHowMany(Number(count) || draft.length)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setHowMany(Number(count) || draft.length); } }} />
              <button type="button" className="btn btn-outline !h-11 !w-11 !px-0 text-lg" aria-label="One more" data-testid="points-plus" disabled={draft.length >= MAX_SCAN_POINTS} onClick={() => setHowMany(draft.length + 1)}>+</button>
            </span>
          </label>
        </div>
      </Card>

      <Card flush>
        <ol className="divide-y divide-line">
          {draft.map((x, i) => (
            <li key={x.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5" data-testid="point-row" data-point={x.id || 'new'}>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ink text-sm font-semibold tabular-nums text-paper">{i + 1}</span>
              <div className="min-w-0 flex-1 basis-56">
                <input className="field !h-10" value={x.name} maxLength={30} placeholder="Name, e.g. Check-in" aria-label={`Name of scan point ${i + 1}`}
                  data-testid="point-name" onChange={(e) => set(x.key, { name: e.target.value })} />
                <p className="mt-1 truncate text-xs text-ink-3">
                  {x.id ? <>{scansAt(x.id)} scanned{BUILT_IN_NOTE[x.id] ? <> · {BUILT_IN_NOTE[x.id]}</> : null}</> : <span className="text-brand">New – save to add it</span>}
                </p>
              </div>
              <label className="block shrink-0">
                <span className="sr-only">Only after</span>
                <select className="field !h-10 !w-auto !py-0 !pr-8 !text-sm" data-testid="point-after" value={x.after ?? ''}
                  onChange={(e) => set(x.key, { after: e.target.value || undefined })}>
                  <option value="">Any time</option>
                  {options.filter((o) => o.value !== (x.id || x.key)).map((o) => <option key={o.value} value={o.value}>Only after {o.label}</option>)}
                </select>
              </label>
              <span className="flex shrink-0 items-center gap-1">
                <button type="button" className="btn btn-ghost btn-sm !h-9 !w-9 !px-0" aria-label="Move up" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className="btn btn-ghost btn-sm !h-9 !w-9 !px-0" aria-label="Move down" title="Move down" disabled={i === draft.length - 1} onClick={() => move(i, 1)}>↓</button>
                <button type="button" className="btn btn-ghost btn-sm !h-9 !w-9 !px-0 !text-bad hover:!bg-bad-tint" aria-label={`Remove ${x.name || 'this scan point'}`} title="Remove"
                  data-testid="point-remove" disabled={draft.length <= 1} onClick={() => remove(x)}>✕</button>
              </span>
            </li>
          ))}
        </ol>
        <div className="border-t divider px-4 py-3 sm:px-5">
          <Button variant="outline" data-testid="point-add" disabled={draft.length >= MAX_SCAN_POINTS} onClick={add}>+ Add a scan point</Button>
        </div>
      </Card>

      <div className="card sticky-save-bar">
        <Button variant="brand" data-testid="points-save" onClick={save} disabled={busy || !dirty || !!problem}>{busy ? 'Saving…' : 'Save scan points'}</Button>
        {dirty && <Button variant="ghost" onClick={() => { setDraft(toDraft(points)); setMsg(null); }}>Discard changes</Button>}
        {problem && <span className="text-sm text-bad" data-testid="points-problem">{problem}</span>}
        {!problem && msg && <span data-testid="points-msg"><Notice tone={msg.ok ? 'ok' : 'error'}>{msg.text}</Notice></span>}
        {!problem && !msg && (dirty ? <span className="text-sm text-warn">Unsaved changes</span> : <span className="text-sm text-ink-3">All changes saved</span>)}
      </div>
    </div>
  );
}
