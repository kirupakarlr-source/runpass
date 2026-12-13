import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { data } from '../data/index.ts';
import { PLACEHOLDERS, TEMPLATE_LANGS, renderTemplate, type MessageTemplates, type TemplateLang } from '../../shared/messages.ts';
import type { MessageTextSize } from '../../shared/types.ts';
import { Barcode } from '../components/Barcode.tsx';
import { Button, Card, FormattedText, MESSAGE_TEXT_SIZE_CLASS, Notice } from '../components/ui.tsx';

type Kind = keyof MessageTemplates;
const SECTIONS: { kind: Kind; title: string; when: string; canBeEmpty: boolean; tokens?: string[]; emptyNote?: string }[] = [
  { kind: 'barcode', title: 'Registration message', when: 'Sent to the runner right after they register – shown on the confirmation screen and below the barcode on their Race Pass.', canBeEmpty: false, tokens: ['{name}', '{barcode}', '{size}'] },
  { kind: 'checkin', title: 'Check-in message', when: 'Sent automatically when volunteers scan the runner at the T-shirt point (green scan) – shown only below their bib number. Leave empty to send nothing.', canBeEmpty: true, tokens: ['{name}', '{bib}', '{size}', '{checkinTime}'] },
  { kind: 'checkout', title: 'Check-out message', when: 'Sent automatically when volunteers scan the runner at the certificate point (green scan) – shown only below their certificate. Leave empty to send nothing.', canBeEmpty: true, tokens: ['{name}', '{bib}', '{checkoutTime}'] },
  {
    kind: 'duplicate', title: 'Duplicate entry message', canBeEmpty: true, tokens: ['{name}', '{barcode}'],
    when: 'When someone registers again with a phone number that is already registered, the runner who owns that number gets this message in the Messages section on their page. Empty = the registration message is used.',
  },
  {
    kind: 'vendor', title: 'Vendor reply message', canBeEmpty: true, tokens: ['{name}', '{item}', '{placedTime}', '{image}', '{phone}'],
    emptyNote: 'Empty – the standard order message is used instead.',
    when: 'Used by the vendor’s Respond on WhatsApp button: WhatsApp opens to the buyer with this text filled in ({image} becomes the product picture link). Empty = the standard order message is used.',
  },
];
const SAMPLE = { name: 'Kalaiselvi M', barcode: 'RUN-5N8TMQQQ', bib: 1001, size: 'M', checkinTime: '7 Dec, 6:42 am', checkoutTime: '7 Dec, 7:28 am', item: 1, placedTime: '12 Dec, 7:29 am', image: 'https://runpass.example/api/scratch/card/products/0/image?v=photo', phone: '98400 12345' };
const LANG_LABELS: Record<TemplateLang, string> = { en: 'English', ta: 'Tamil', hi: 'Hindi' };

/** Admin → Messages: edit the texts runners receive (registration / check-in / check-out / duplicate),
    in English, Tamil and Hindi. A runner sees the version in their chosen app language (blank versions
    fall back to English), with {placeholders} filled from the values captured when it was sent. */
export default function AdminMessages() {
  const [saved, setSaved] = useState<MessageTemplates | null>(null);
  const [defaults, setDefaults] = useState<MessageTemplates | null>(null);
  const [draft, setDraft] = useState<MessageTemplates | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const boxes = useRef<Partial<Record<Kind, HTMLTextAreaElement | null>>>({});
  const [textSize, setTextSize] = useState<MessageTextSize>('m');
  const [savedTextSize, setSavedTextSize] = useState<MessageTextSize>('m');
  const [editLang, setEditLang] = useState<TemplateLang>('en');

  useEffect(() => {
    data.getMessages().then((r) => { setSaved(r.templates); setDraft(r.templates); setDefaults(r.defaults); setTextSize(r.textSize ?? 'm'); setSavedTextSize(r.textSize ?? 'm'); },
      (e) => setStatus({ ok: false, text: e.message }));
  }, []);
  if (!draft || !saved || !defaults) return <Card>{status?.text ?? 'Loading…'}</Card>;

  const textOf = (t: MessageTemplates, k: Kind, l: TemplateLang = editLang) => t[k][l] ?? '';
  /** What a runner in the edited language actually receives (their version, or English when blank). */
  const effective = (t: MessageTemplates, k: Kind) => (textOf(t, k).trim() ? textOf(t, k) : t[k].en);
  const dirty = (Object.keys(draft) as Kind[]).some((k) => JSON.stringify(draft[k]) !== JSON.stringify(saved[k])) || textSize !== savedTextSize;
  const set = (k: Kind, v: string) => { setDraft({ ...draft, [k]: { ...draft[k], [editLang]: v } }); setStatus(null); };
  function insert(k: Kind, token: string) {
    const el = boxes.current[k];
    const v = textOf(draft!, k);
    const [a, b] = el ? [el.selectionStart, el.selectionEnd] : [v.length, v.length];
    // Update the text and move the cursor in the same step, so typing right after a click lands in the right place.
    flushSync(() => set(k, v.slice(0, a) + token + v.slice(b)));
    el?.focus();
    el?.setSelectionRange(a + token.length, a + token.length);
  }
  async function save() {
    setBusy(true);
    try {
      const r = await data.saveMessages(draft!, textSize);
      setSaved(r.templates);
      setDraft(r.templates);
      setSavedTextSize(r.textSize);
      setStatus({ ok: true, text: 'Saved. Blank Tamil/Hindi versions are auto-translated from English.' });
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 pb-20">
      <Card className="!p-5 text-sm text-slate-600">
        <p>Edit what RunPass sends to runners, in each language runners can pick. Leave a Tamil or Hindi version blank and it is auto-translated from the English text when a runner first picks that language (you can overwrite the auto-translation here with your own wording; changing the English text clears untouched translations so they are re-translated). Click a placeholder to insert it at the cursor – it&rsquo;s replaced with each runner&rsquo;s details. Messages appear in the runner&rsquo;s Notifications (bell) on their page, and as phone notifications if they turned those on.</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium text-slate-700" id="msg-edit-lang-label">Editing language</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="msg-edit-lang-label">
            {TEMPLATE_LANGS.map((l) => (
              <button key={l} type="button" aria-pressed={editLang === l} data-testid={`msg-lang-${l}`}
                onClick={() => { setEditLang(l); setStatus(null); }}
                className={editLang === l ? 'btn btn-brand btn-sm' : 'btn btn-glass btn-sm'}>{LANG_LABELS[l]}</button>
            ))}
          </div>
          <span className="text-xs text-slate-500">Blank Tamil/Hindi versions are auto-translated from English.</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {PLACEHOLDERS.map(([t, d]) => (
            <span key={t} className="inline-flex items-center gap-2 rounded-full border border-slate-900/[0.07] bg-white/60 py-1 pl-1 pr-3">
              <code className="!rounded-full !bg-slate-900 !px-2 !text-[12px] text-white">{t}</code><span className="text-xs">{d}</span>
            </span>
          ))}
        </div>
        <p className="mt-3 text-slate-500">Formatting: <code>*bold*</code> <code>_italic_</code> <code>~strike~</code> · Leave check-in or check-out empty to not send it.</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <label htmlFor="msg-text-size" className="text-sm font-medium text-slate-700">Message text size</label>
          <select id="msg-text-size" className="field !h-10 !w-44" data-testid="msg-text-size" value={textSize} onChange={(e) => { setTextSize(e.target.value as MessageTextSize); setStatus(null); }}>
            <option value="s">Small</option>
            <option value="m">Medium</option>
            <option value="l">Large</option>
            <option value="xl">Extra large</option>
          </select>
          <span className="text-xs text-slate-500">How large message texts appear on the runner page.</span>
        </div>
        <p className="mt-3 text-xs text-slate-500" data-testid="msg-edit-lang-note">Editing: {LANG_LABELS[editLang]}</p>
      </Card>

      {SECTIONS.map(({ kind, title, when, canBeEmpty, tokens, emptyNote }) => (
        <Card key={kind}>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
            <div className="min-w-0">
              <div className="flex items-baseline justify-between gap-3">
                <label htmlFor={`msg-${kind}`} className="text-[17px] font-semibold text-slate-900">{title}</label>
                <span className="shrink-0 text-xs tabular-nums text-slate-400">{textOf(draft, kind).length} / 2000</span>
              </div>
              <p className="mb-3 mt-0.5 text-sm text-slate-500">{when}</p>
              <textarea id={`msg-${kind}`} ref={(el) => { boxes.current[kind] = el; }} rows={9} maxLength={2000}
                value={textOf(draft, kind)} onChange={(e) => set(kind, e.target.value)} className="field resize-y font-mono !text-[13px]" />
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {PLACEHOLDERS.filter(([t]) => !tokens || tokens.includes(t)).map(([t]) => (
                  <button key={t} type="button" onClick={() => insert(kind, t)} className="btn btn-glass btn-sm !h-7 !px-2 font-mono !text-xs">{t}</button>
                ))}
                <button type="button" className="btn btn-ghost btn-sm ml-auto !h-7 !text-xs disabled:opacity-30"
                  disabled={textOf(draft, kind) === textOf(defaults, kind)} onClick={() => set(kind, textOf(defaults, kind))}>Reset to default</button>
              </div>
              {!effective(draft, kind).trim() && <div className="mt-2"><Notice tone="warn">{emptyNote ?? (canBeEmpty ? 'Empty – this message will not be sent.' : 'This message cannot be empty.')}</Notice></div>}
            </div>
            <div className="min-w-0">
              <p className="eyebrow mb-3">Preview · sample runner · {LANG_LABELS[editLang]}</p>
              <div className="rounded-2xl bg-[#e7ddd3] bg-[radial-gradient(circle_at_1px_1px,rgb(0_0_0/0.05)_1px,transparent_0)] bg-[length:14px_14px] p-4">
                <div className="relative max-w-[320px] rounded-2xl rounded-tl-md bg-white p-2.5 text-[14px] leading-snug shadow-[0_1px_1px_rgb(0_0_0/0.08)]" data-testid={`preview-${kind}`}>
                  {kind === 'barcode' || kind === 'duplicate' ? (
                    <div className="mb-2 flex justify-center rounded-xl bg-white py-1 shadow-[inset_0_0_0_1px_rgb(15_23_42/0.06)]" data-testid={`preview-image-${kind}`}>
                      <Barcode value={SAMPLE.barcode} name={SAMPLE.name} height={44} width={1.4} fontSize={12} />
                    </div>
                  ) : null}
                  <div className={`whitespace-pre-wrap break-words px-0.5 ${MESSAGE_TEXT_SIZE_CLASS[textSize]}`}>
                    {effective(draft, kind).trim() ? <FormattedText text={renderTemplate(effective(draft, kind), SAMPLE)} /> : <span className="text-slate-400">(not sent)</span>}
                  </div>
                  <div className="mt-1 text-right text-[10px] text-slate-400">6:42 am ✓✓</div>
                </div>
              </div>
            </div>
          </div>
        </Card>
      ))}

      <div className="glass sticky-save-bar">
        <Button variant="brand" onClick={save} disabled={busy || !dirty || !draft.barcode.en.trim()}>{busy ? 'Saving…' : 'Save messages'}</Button>
        {dirty && <Button variant="ghost" onClick={() => { setDraft(saved); setTextSize(savedTextSize); setStatus(null); }}>Discard changes</Button>}
        {status && <span className={`text-sm ${status.ok ? 'text-brand-700' : 'text-red-600'}`} data-testid="messages-status">{status.text}</span>}
        {!status && !dirty && <span className="text-sm text-slate-400">All changes saved</span>}
        {!status && dirty && <span className="text-sm text-amber-700">Unsaved changes</span>}
      </div>
    </div>
  );
}
