import { useEffect, useState } from 'react';
import { data } from '../data/index.ts';
import type { ChoiceQuota, FormQuestionType, RegQuestion } from '../../shared/types.ts';
import { Button, Card, Input, Notice } from '../components/ui.tsx';

const TYPE_LABEL: Record<FormQuestionType, string> = { text: 'Text', tel: 'Phone number', date: 'Date', number: 'Number', choice: 'Choice (pick one)' };
const TYPE_OPTIONS = Object.entries(TYPE_LABEL) as [FormQuestionType, string][];

/**
 * Admin → Reg form → Questions: every question on the participation registration form, like the
 * Messages editor – core questions (name/phone/DOB locked for login), optional ones you can show/hide,
 * and unlimited custom text/choice/date/number questions with their options. Live preview on the right;
 * answers land on each registration (and in the Census below).
 */
export default function AdminRegFormQuestions() {
  const [saved, setSaved] = useState<RegQuestion[] | null>(null);
  const [draft, setDraft] = useState<RegQuestion[] | null>(null);
  const [quotas, setQuotas] = useState<Record<string, ChoiceQuota>>({}); // live taken/remaining per choice question
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newType, setNewType] = useState<FormQuestionType>('text');

  useEffect(() => {
    data.getFormQuestions().then((r) => { setSaved(r.questions); setDraft(r.questions); setQuotas(Object.fromEntries((r.quotas ?? []).map((x) => [x.questionId, x]))); }, (e) => setStatus({ ok: false, text: e.message }));
    // keep the seat graphs audit-live while this tab is open
    const off = data.subscribeEventConfig(() => { data.getFormQuestions().then((r) => setQuotas(Object.fromEntries((r.quotas ?? []).map((x) => [x.questionId, x]))), () => {}); });
    return off;
  }, []);
  if (!draft || !saved) return <Card>{status?.text ?? 'Loading…'}</Card>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const patch = (i: number, p: Partial<RegQuestion>) => { setDraft((all) => all!.map((q, j) => (j === i ? { ...q, ...p } : q))); setStatus(null); };
  const patchOption = (i: number, j: number, v: string) => setDraft((all) => all!.map((q, k) => (k === i ? { ...q, options: (q.options ?? []).map((o, m) => (m === j ? v : o)) } : q)));
  const addOption = (i: number) => setDraft((all) => all!.map((q, k) => (k === i ? { ...q, options: [...(q.options ?? []), ''] } : q)));
  const removeOption = (i: number, j: number) => setDraft((all) => all!.map((q, k) => (k === i ? { ...q, options: (q.options ?? []).filter((_, m) => m !== j) } : q)));
  const move = (i: number, dir: -1 | 1) => setDraft((all) => {
    const next = [...all!];
    const j = i + dir;
    if (j < 0 || j >= next.length) return all;
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  const removeQ = (i: number) => setDraft((all) => all!.filter((_, j) => j !== i));
  const patchLimit = (i: number, option: string, raw: string) => {
    setDraft((all) => all!.map((q, j) => {
      if (j !== i) return q;
      const next = { ...(q.limits ?? {}) };
      const n = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(n) || n < 0) delete next[option]; else next[option] = Math.min(1_000_000, Math.round(n));
      return { ...q, limits: Object.keys(next).length ? next : undefined };
    }));
    setStatus(null);
  };
  /** "3 of 25 registered · 22 left" + a proportional bar (taken filled, rest empty). */
  const quotaBar = (q: RegQuestion, option: string) => {
    const live = quotas[q.id]?.options.find((x) => x.option === option);
    const limit = q.limits?.[option];
    if (limit == null && !live) return null;
    const taken = live?.taken ?? 0;
    const lim = limit ?? live?.limit ?? 0;
    const remaining = Math.max(0, lim - taken);
    const pct = lim > 0 ? Math.min(100, Math.round((taken / lim) * 100)) : 0;
    const barColor = remaining === 0 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-500';
    return (
      <span className="mt-1 block w-full min-w-[7rem]" data-testid="quota-bar" aria-label={`${option}: ${taken} of ${lim} registered, ${remaining} left`}>
        <span className="block h-1.5 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={0} aria-valuemax={lim} aria-valuenow={Math.min(taken, lim)}>
          <span className={`block h-full ${barColor}`} style={{ width: `${pct}%` }} />
        </span>
        <span className="mt-0.5 block text-[11px] font-medium tabular-nums text-slate-600" data-testid="quota-text">
          {taken} of {lim} registered · <b className={remaining === 0 ? 'text-red-600' : 'text-emerald-700'}>{remaining} left</b>
        </span>
      </span>
    );
  };

  function addQuestion() {
    const label = newLabel.trim().replace(/\s+/g, ' ');
    if (!label) return;
    const q: RegQuestion = { id: `q-${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`, label, type: newType, ...(newType === 'choice' ? { options: ['Option 1'] } : {}), required: true, included: true };
    setDraft((all) => [...all!, q]);
    setNewLabel('');
    setStatus(null);
  }

  async function save() {
    setBusy(true);
    try {
      const r = await data.saveFormQuestions(draft!);
      setSaved(r.questions);
      setDraft(r.questions);
      setQuotas(Object.fromEntries((r.quotas ?? []).map((x) => [x.questionId, x])));
      setStatus({ ok: true, text: 'Saved. The registration form now shows these questions.' });
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 pb-20">
      <Card className="!p-5 text-sm text-slate-600">
        <p>These are the questions on the participation registration form. Core questions (name, phone, date of birth) are always shown — logins need them. You can hide or make optional the others, change choice options, and add your own text, phone, date, number or pick-one questions. Answers are saved with each registration and counted in the Census below.</p>
      </Card>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
        <div className="min-w-0 space-y-4">
          {draft.map((q, i) => (
            <Card key={q.id} className="p-4 sm:p-5" data-testid="regq-card">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-[200px] flex-1 basis-56">
                  <Input label="Question label" autoComplete="off" value={q.label} maxLength={80} data-testid={`q-label-${i}`}
                    aria-label={`Question ${i + 1} label`}
                    onChange={(e) => patch(i, { label: e.target.value })}
                    hint={q.locked ? 'Needed for login — always shown.' : q.core ? 'Core question — this field is built into RunPass.' : undefined} />
                </div>
                <div className="w-44 shrink-0">
                  <span className="field-label">Type</span>
                  {q.core ? (
                    <span className="pill pill-off !h-11 !px-3.5 font-mono !text-[13px]" data-testid={`q-type-${i}`}>{TYPE_LABEL[q.type]}</span>
                  ) : (
                    <select className="field" data-testid={`q-type-${i}`} aria-label={`Question ${i + 1} type`} value={q.type}
                      onChange={(e) => { const t = e.target.value as FormQuestionType; patch(i, { type: t, options: t === 'choice' ? (q.options?.length ? q.options : ['Option 1']) : undefined }); }}>
                      {TYPE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  )}
                </div>
                <div className="flex shrink-0 flex-col gap-2 pt-6">
                  <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                    <input type="checkbox" checked={q.included} disabled={q.locked} data-testid={`q-included-${i}`} aria-label={`Show question ${i + 1} on the form`}
                      onChange={(e) => patch(i, { included: e.target.checked })} className="h-5 w-5 accent-brand-600 disabled:opacity-40" />
                    Show on form
                  </label>
                  <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                    <input type="checkbox" checked={q.required} disabled={q.locked} data-testid={`q-required-${i}`} aria-label={`Require question ${i + 1}`}
                      onChange={(e) => patch(i, { required: e.target.checked })} className="h-5 w-5 accent-brand-600 disabled:opacity-40" />
                    Required
                  </label>
                </div>
                {!q.core && (
                  <div className="ml-auto flex shrink-0 items-center gap-1.5 pt-6">
                    <button type="button" className="btn btn-glass btn-sm !px-2.5" data-testid={`q-up-${i}`} aria-label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                    <button type="button" className="btn btn-glass btn-sm !px-2.5" data-testid={`q-down-${i}`} aria-label={`Move question ${i + 1} down`} disabled={i === draft.length - 1} onClick={() => move(i, 1)}>↓</button>
                    <button type="button" className="btn btn-ghost btn-sm !text-red-600 hover:!bg-red-50" data-testid={`q-remove-${i}`} aria-label={`Remove question ${i + 1}`}
                      onClick={() => removeQ(i)}>Remove</button>
                  </div>
                )}
                {q.core && <span className="pill pill-on ml-auto shrink-0">Core question</span>}
              </div>
              {q.type === 'choice' && (
                <div className="mt-3">
                  <span className="field-label">Options &amp; seats</span>
                  <div className="space-y-2">
                    {(q.options ?? []).map((o, j) => (
                      <div key={j} className="flex max-w-xl flex-wrap items-start gap-2">
                        <input className="field !h-10 min-w-0 flex-1 font-mono !text-[13px]" value={o} maxLength={60} data-testid={`q-option-${i}-${j}`}
                          aria-label={`Option ${j + 1} of question ${i + 1}`}
                          onChange={(e) => patchOption(i, j, e.target.value)} />
                        <label className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-slate-600">
                          Seats
                          <input type="number" min={0} max={1000000} placeholder="∞" value={q.limits?.[o] ?? ''} data-testid={`q-limit-${i}-${j}`}
                            aria-label={`Total seats for ${o || `option ${j + 1}`} (blank = unlimited)`}
                            onChange={(e) => patchLimit(i, o, e.target.value)}
                            className="field !h-10 !w-24 !px-2 text-center font-mono !text-[13px] tabular-nums" />
                        </label>
                        <button type="button" aria-label={`Remove option ${j + 1}`} data-testid={`q-option-remove-${i}-${j}`}
                          disabled={(q.options ?? []).length <= 1}
                          onClick={() => removeOption(i, j)}
                          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-red-500 text-[11px] font-bold text-white disabled:opacity-40">✕</button>
                        {quotaBar(q, o)}
                      </div>
                    ))}
                  </div>
                  <Button variant="soft-brand" size="sm" className="mt-2" data-testid={`q-add-option-${i}`} disabled={(q.options ?? []).length >= 20} onClick={() => addOption(i)}>+ Add option</Button>
                  <p className="mt-1.5 text-xs text-slate-500">Seats = total allowed for that option (blank = unlimited). The form shows “N left” on each option, counts every registration against it, and stops at the limit.</p>
                </div>
              )}
            </Card>
          ))}

          <Card className="p-4 sm:p-5">
            <p className="text-[17px] font-semibold text-slate-900">Add a question</p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div className="min-w-[200px] flex-1 basis-56">
                <Input label="Question label" autoComplete="off" value={newLabel} maxLength={80} data-testid="q-new-label" placeholder="e.g. Blood group"
                  onChange={(e) => setNewLabel(e.target.value)} />
              </div>
              <label className="block w-44">
                <span className="field-label">Type</span>
                <select className="field" data-testid="q-new-type" aria-label="New question type" value={newType} onChange={(e) => setNewType(e.target.value as FormQuestionType)}>
                  {TYPE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <Button variant="soft-brand" disabled={!newLabel.trim()} data-testid="q-add-btn" onClick={addQuestion}>+ Add question</Button>
            </div>
          </Card>
        </div>

        <div className="min-w-0 lg:sticky lg:top-4">
          <p className="eyebrow mb-3">Preview · registration form</p>
          <section className="glass pointer-events-none p-5 opacity-90" data-testid="regform-preview" aria-hidden>
            <p className="text-sm font-semibold text-slate-800">Register for the run</p>
            <div className="mt-4 space-y-4">
              {draft.filter((q) => q.included).map((q) => (
                <div key={q.id} className="min-w-0">
                  <span className="field-label">{q.label}{q.required ? ' *' : ''}</span>
                  {q.type === 'choice' ? (
                    <div className="flex flex-wrap gap-1.5">
                      {(q.options ?? []).map((o) => <span key={o} className="choice flex-1 basis-16">{o}</span>)}
                    </div>
                  ) : (
                    <input className="field" disabled placeholder={TYPE_LABEL[q.type]} />
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      <div className="glass sticky-save-bar">
        <Button variant="brand" onClick={save} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save questions'}</Button>
        {dirty && <Button variant="ghost" onClick={() => { setDraft(saved); setStatus(null); }}>Discard changes</Button>}
        {status && <span className={`text-sm ${status.ok ? 'text-brand-700' : 'text-red-600'}`} data-testid="regq-status" role="status">{status.text}</span>}
        {!status && !dirty && <span className="text-sm text-slate-400">All changes saved</span>}
        {!status && dirty && <span className="text-sm text-amber-700">Unsaved changes</span>}
      </div>
    </div>
  );
}
