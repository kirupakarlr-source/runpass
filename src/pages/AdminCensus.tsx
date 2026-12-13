import { useEffect, useMemo, useState } from 'react';
import { data } from '../data/index.ts';
import { DEFAULT_POINT_NAMES, GENDER, TSHIRT_SIZES, type Participant, type ScanPoint } from '../../shared/types.ts';
import { pointDoneAt, useScanPoints } from '../scanPoints.ts';

const BLANK = 'Not given';
const KEY = 'runpass.census';

type Option = { id: string; label: string; value: (p: Participant) => string; order?: readonly string[]; from?: string; custom?: boolean; status?: boolean };

/** The form question a category reads from: exact name first, then a question containing it (or the other way round). */
function questionFor(questions: string[], name: string, re?: RegExp) {
  const n = name.toLowerCase();
  return questions.find((q) => q.toLowerCase() === n)
    ?? (re && questions.find((q) => re.test(q)))
    ?? questions.find((q) => words(q, n) || words(n, q.toLowerCase()));
}
/** "What is your blood group?" contains the words "blood group" (but "Average" does not contain "age"). */
const words = (text: string, part: string) =>
  new RegExp(`(^|[^a-z0-9])${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`, 'i').test(text);
function fromForm(id: string, label: string, questions: string[], re?: RegExp, custom?: boolean): Option {
  const q = questionFor(questions, label, re);
  return { id, label, from: q, custom, value: (p) => (q ? p.answers?.[q] ?? '' : '') };
}
const SIZE: Option = { id: 'size', label: 'T-Shirt Size', value: (p) => p.tshirtSize, order: [...TSHIRT_SIZES, BLANK] };
/** One "… Status" per scan point: scanned there or not. The built-in two keep their old names until renamed. */
function statusOption(pt: ScanPoint): Option {
  if (pt.id === 'tshirt' && pt.name === DEFAULT_POINT_NAMES.tshirt) return { id: 'in', label: 'Check-In Status', order: ['Checked in', 'Not checked in'], value: (p) => (p.tshirtIssuedAt ? 'Checked in' : 'Not checked in') };
  if (pt.id === 'certificate' && pt.name === DEFAULT_POINT_NAMES.certificate) return { id: 'out', label: 'Check-Out Status', order: ['Checked out', 'Not checked out'], value: (p) => (p.certificateIssuedAt ? 'Checked out' : 'Not checked out') };
  return { id: `pt:${pt.id}`, label: `${pt.name} Status`, status: true, order: ['Scanned', 'Not scanned'], value: (p) => (pointDoneAt(p, pt.id) ? 'Scanned' : 'Not scanned') };
}
const AGE_RE = /\bage\b/i;
const GENDER_OPT: Option = { id: 'gender', label: 'Gender', value: (p) => p.gender ?? '', order: [...GENDER, BLANK] };
/** Age groups from the registration form's age (older entries: their form answer). */
const AGE_GROUPS = ['Under 18', '18–29', '30–39', '40–49', '50–59', '60+'];
const ageGroup = (age: number) => (age < 18 ? AGE_GROUPS[0] : age < 30 ? AGE_GROUPS[1] : age < 40 ? AGE_GROUPS[2] : age < 50 ? AGE_GROUPS[3] : age < 60 ? AGE_GROUPS[4] : AGE_GROUPS[5]);
const ADD = '__add__';

/** Count of each answer, for one question. Same answer in different case = one group ("Male" / "male"). */
function tally(rows: Participant[], opt: Option) {
  const groups = new Map<string, { label: string; n: number }>();
  for (const p of rows) {
    const raw = opt.value(p).trim().replace(/\s+/g, ' ');
    const label = raw || BLANK;
    const k = label.toLowerCase();
    const g = groups.get(k);
    if (g) g.n++;
    else groups.set(k, { label, n: 1 });
  }
  const list = [...groups.values()];
  const num = (s: string) => Number(s.replace(/[^\d.]/g, ''));
  const blankLast = (a: { label: string }, b: { label: string }) => +(a.label === BLANK) - +(b.label === BLANK);
  if (opt.order) {
    const at = (l: string) => { const i = opt.order!.findIndex((o) => o.toLowerCase() === l.toLowerCase()); return i < 0 ? 99 : i; };
    list.sort((a, b) => at(a.label) - at(b.label) || b.n - a.n);
  } else if (list.every((g) => g.label === BLANK || /^\s*\d+(\.\d+)?\s*\D{0,8}$/.test(g.label))) {
    list.sort((a, b) => blankLast(a, b) || num(a.label) - num(b.label)); // ages, distances… in number order
  } else {
    list.sort((a, b) => blankLast(a, b) || b.n - a.n || a.label.localeCompare(b.label));
  }
  return list;
}

/** Admin → Reg form, at the bottom: pick a category, see how many people gave each answer. */
export function Census({ rows }: { rows: Participant[] }) {
  const questions = useMemo(() => {
    const seen = new Set<string>();
    for (const p of rows) for (const q of Object.keys(p.answers ?? {})) seen.add(q);
    return [...seen];
  }, [rows]);
  const [custom, setCustom] = useState<string[]>([]);
  const [err, setErr] = useState('');
  useEffect(() => { data.getCensusCategories().then((r) => setCustom(r.categories), (e) => setErr(e.message)); }, []);
  const [points] = useScanPoints();
  const statuses = useMemo(() => (points ?? [{ id: 'tshirt', name: DEFAULT_POINT_NAMES.tshirt }, { id: 'certificate', name: DEFAULT_POINT_NAMES.certificate }]).map(statusOption), [points]);
  const options: Option[] = [
    SIZE, ...statuses,
    { ...fromForm('age', 'Age', questions, AGE_RE), from: undefined, value: (p) => (p.age !== undefined ? String(p.age) : fromForm('age', 'Age', questions, AGE_RE).value(p)) },
    { id: 'age-group', label: 'Age Group', order: [...AGE_GROUPS, BLANK], value: (p) => (p.age !== undefined ? ageGroup(p.age) : '') },
    GENDER_OPT,
    ...custom.map((c) => fromForm(`c:${c}`, c, questions, undefined, true)),
  ];
  const [pick, setPick] = useState(() => localStorage.getItem(KEY) ?? '');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const opt = options.find((o) => o.id === pick);
  const groups = useMemo(() => (opt ? tally(rows, opt) : []), [rows, opt]);
  const choose = (id: string) => {
    if (id === ADD) { setAdding(true); setErr(''); return; }
    setAdding(false); setPick(id);
    if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY);
  };
  async function save(next: string[], select?: string) {
    try {
      const r = await data.setCensusCategories(next);
      setCustom(r.categories); setErr('');
      if (select !== undefined) choose(select);
    } catch (e) { setErr((e as Error).message); }
  }
  function add() {
    const n = name.trim().replace(/\s+/g, ' ');
    if (!n) return;
    const same = options.find((o) => o.label.toLowerCase() === n.toLowerCase());
    setName('');
    if (same) return choose(same.id);
    save([...custom, n], `c:${n}`);
  }
  const answered = groups.filter((g) => g.label !== BLANK).length;
  const formBased = !!opt?.custom;

  return (
    <section className="glass !rounded-2xl px-3.5 py-2.5" data-testid="census">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <label htmlFor="census-pick" className="text-[13px] font-semibold text-slate-700">Census</label>
        <select id="census-pick" data-testid="census-pick" value={adding ? ADD : opt ? pick : ''} onChange={(e) => choose(e.target.value)}
          className="field !h-8 !w-auto !py-0 !pl-2.5 !pr-8 !text-[13px]">
          <option value="">Choose a category…</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          <option value={ADD}>+ Add a category…</option>
        </select>
        {adding && (
          <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <input autoFocus list="census-questions" data-testid="census-new" value={name} maxLength={60} placeholder="e.g. Blood group"
              onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setAdding(false); }}
              className="field !h-8 !w-44 !py-0 !px-2.5 !text-[13px]" />
            <datalist id="census-questions">{questions.map((q) => <option key={q} value={q} />)}</datalist>
            <button type="submit" data-testid="census-add" disabled={!name.trim()} className="btn btn-brand btn-sm !h-8 !text-xs">Add</button>
            <button type="button" onClick={() => setAdding(false)} className="btn btn-ghost btn-sm !h-8 !text-xs">Cancel</button>
          </form>
        )}
        {!adding && opt && (
          <span className="text-xs text-slate-500" data-testid="census-summary">
            <b className="tabular-nums text-slate-700">{answered}</b> {answered === 1 ? 'value' : 'values'} · <b className="tabular-nums text-slate-700">{rows.length}</b> people
            {formBased && (opt.from
              ? <span className="text-slate-400"> · from form question “{opt.from}”</span>
              : <span className="text-amber-700" data-testid="census-no-question"> · no form question called “{opt.label}” yet</span>)}
          </span>
        )}
        {!adding && opt?.custom && (
          <button type="button" data-testid="census-remove" className="text-xs text-slate-400 underline-offset-2 hover:text-red-600 hover:underline"
            onClick={() => save(custom.filter((c) => `c:${c}` !== opt.id), '')}>Remove category</button>
        )}
        {!adding && !opt && <span className="text-xs text-slate-400">Count everyone by size, age, gender…</span>}
        {err && <span className="text-xs text-red-600">{err}</span>}
      </div>
      {opt && !adding && (
        <div className="mt-2 flex max-h-36 flex-wrap gap-1 overflow-y-auto" data-testid="census-values">
          {groups.length === 0 && <span className="text-xs text-slate-400">No registrations yet.</span>}
          {groups.map((g) => (
            <span key={g.label} data-testid="census-value" data-value={g.label} data-count={g.n} title={`${g.label}: ${g.n} of ${rows.length}`}
              className={`inline-flex items-center overflow-hidden rounded-md border text-[12px] leading-5 ${g.label === BLANK ? 'border-slate-900/[0.06] text-slate-400' : 'border-slate-900/10 text-slate-700'}`}>
              <span className="max-w-[14rem] truncate bg-white/70 px-1.5">{g.label}</span>
              <b className="bg-slate-900/[0.06] px-1.5 tabular-nums">{g.n}</b>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
