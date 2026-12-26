import { useEffect, useRef, useState } from 'react';
import { data } from '../data/index.ts';
import type { Advertisement } from '../../shared/types.ts';
import { Button, Card, Input, Notice } from '../components/ui.tsx';

const DURATION_PRESETS = [1, 5, 10, 30, 60];

/** Admin → Advertisements: upload a poster photo, set a link and display duration, add unlimited ads. */
export default function Advertisements() {
  const [ads, setAds] = useState<Advertisement[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // Draft ad being built
  const [draft, setDraft] = useState<{ imageUrl: string; linkUrl: string; duration: number }>({
    imageUrl: '', linkUrl: '', duration: 10,
  });
  const [editingLink, setEditingLink] = useState<Record<string, string>>({});
  const [durationText, setDurationText] = useState('10');
  const [preview, setPreview] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = () => data.getAds().then((a) => { setAds(a.filter((x) => x.active)); setErr(''); }, (e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  async function save() {
    if (!draft.imageUrl) { setErr('Please upload a photo'); return; }
    if (!draft.linkUrl.trim()) { setErr('Please enter a link'); return; }
    const d = Number(durationText);
    if (!Number.isInteger(d) || d < 1 || d > 3600) { setErr('Duration: enter whole seconds between 1 and 3600'); return; }
    setBusy(true); setErr('');
    try {
      const created = await data.saveAd({ imageUrl: draft.imageUrl, linkUrl: draft.linkUrl.trim(), duration: d });
      setAds((all) => [created, ...all]);
      setDraft({ imageUrl: '', linkUrl: '', duration: 10 });
      setDurationText('10');
      setPreview(null);
      if (fileInput.current) fileInput.current.value = '';
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!confirm('Remove this advertisement? It will no longer be shown to runners.')) return;
    setBusy(true);
    try {
      await data.removeAd(id);
      setAds((all) => all.filter((a) => a.id !== id));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveLink(id: string) {
    const link = (editingLink[id] ?? '').trim();
    if (!link) { setErr('Link: enter the exact website this ad opens to'); return; }
    setBusy(true); setErr('');
    try {
      const updated = await data.saveAd({ id, linkUrl: link });
      setAds((all) => all.map((a) => (a.id === id ? updated : a)));
      setEditingLink((m) => { const next = { ...m }; delete next[id]; return next; });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onImage(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!f.type.startsWith('image/')) { setErr('Please upload an image file'); return; }
    setBusy(true); setErr('');
    try {
      const compressed = await compressImage(f);
      setDraft((d) => ({ ...d, imageUrl: compressed }));
      setPreview(compressed);
    } catch (err) {
      setErr((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="max-w-[70ch] text-base text-ink-2">Posters of your sponsors, each with its own link. Runners see them below the registration form, on the login pages and on their race page – always the whole poster, one after the other.</p>
      {err && <Notice tone="error">{err}</Notice>}
      <div className="grid items-start gap-4 xl:grid-cols-2">
          <Card>
            <h3 className="mb-4 text-xl font-bold">Add advertisement</h3>
            <label className="block">
              <span className="field-label">Poster photo</span>
              <input type="file" accept="image/*" ref={fileInput} onChange={onImage}
                className="block w-full text-sm text-ink-2 file:mr-3 file:py-1 file:px-3 file:rounded-[var(--radius-control)] file:border-0 file:text-sm file:font-semibold file:bg-brand-tint file:text-brand hover:file:bg-brand-tint" />
              {preview && (
                <div className="mt-3 relative inline-block">
                  <img src={preview} alt="Preview" className="max-h-44 w-auto max-w-full object-contain rounded-xl border border-line bg-white" />
                  <button type="button" onClick={() => { setDraft({ ...draft, imageUrl: '' }); setPreview(null); if (fileInput.current) fileInput.current.value = ''; }}
                    className="absolute -right-2 -top-2 grid h-9 w-9 place-items-center rounded-full bg-[#b8231c] text-base font-bold text-white">✕</button>
                </div>
              )}
            </label>
            <Input label="Link opened when someone taps the poster" className="mt-4" value={draft.linkUrl}
              onChange={(e) => setDraft({ ...draft, linkUrl: e.target.value })}
              placeholder="https://www.yourshop.example/offer"
              hint="Exactly this page opens. https:// is added for you if you leave it out." />
            <div className="mt-4">
              <span className="field-label">Show for how many seconds</span>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {DURATION_PRESETS.map((s) => (
                  <button key={s} type="button" onClick={() => { setDraft({ ...draft, duration: s }); setDurationText(String(s)); }}
                    aria-pressed={Number(durationText) === s}
                    className={`btn btn-sm shrink-0 ${Number(durationText) === s ? 'btn-brand' : 'btn-outline'}`}>
                    {s} s
                  </button>
                ))}
                <label className="inline-flex items-center gap-1.5 text-sm text-ink-2">
                  Custom
                  <input type="number" min="1" max="3600" inputMode="numeric" value={durationText}
                    onChange={(e) => setDurationText(e.target.value)}
                    className="field !h-8 !w-24 !px-2.5 !text-sm" aria-label="Custom duration in seconds" data-testid="ad-duration-custom" />
                  s
                </label>
              </div>
            </div>
            <Button variant="brand" block className="mt-5" disabled={busy || !draft.imageUrl || !draft.linkUrl.trim()} onClick={save}
              data-testid="ad-save">
              {busy ? 'Saving…' : 'Save advertisement'}
            </Button>
          </Card>

          <Card>
            <h3 className="mb-4 text-xl font-bold">Your advertisements</h3>
            {ads.length === 0 ? (
              <p className="text-sm text-ink-2">No advertisements yet. Add the first one and it appears on the runners’ pages straight away.</p>
            ) : (
              <div className="space-y-3" data-testid="ads-list">
                {ads.map((a) => (
                  <div key={a.id} className="inset space-y-3 p-3" data-testid="ad-item">
                    <div className="flex items-center gap-3">
                      <img src={a.imageUrl.startsWith('http') && !a.imageUrl.includes('.private.blob.') ? a.imageUrl : `/api/ads/${a.id}/image`} alt="Poster" className="h-20 w-28 rounded-lg border border-line bg-white object-contain" />
                      <p className="min-w-0 flex-1 text-base">{`Shown for ${a.duration} s`}<span className="block text-sm text-ink-2">{`Added ${fmtDateTime(a.createdAt)}`}</span></p>
                      <Button variant="ghost" size="sm" className="!text-bad hover:!bg-bad-tint" onClick={() => remove(a.id)} data-testid={`ad-remove-${a.id}`}>Remove</Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input className="field min-w-0 flex-1 basis-52 !text-sm" aria-label={`Destination link for ad ${a.id}`}
                        value={editingLink[a.id] ?? a.linkUrl}
                        onChange={(e) => setEditingLink((m) => ({ ...m, [a.id]: e.target.value }))}
                        data-testid={`ad-link-${a.id}`} />
                      {(editingLink[a.id] ?? a.linkUrl) !== a.linkUrl && (
                        <Button variant="brand" size="sm" disabled={busy} onClick={() => saveLink(a.id)} data-testid={`ad-link-save-${a.id}`}>Save link</Button>
                      )}
                      <a className="btn btn-outline btn-sm" href={(editingLink[a.id] ?? a.linkUrl).startsWith('http') ? (editingLink[a.id] ?? a.linkUrl) : `https://${editingLink[a.id] ?? a.linkUrl}`}
                        target="_blank" rel="noreferrer" data-testid={`ad-link-open-${a.id}`}>Open</a>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
      </div>
    </div>
  );
}

/** Shrink a poster photo in the browser (≤1600px, JPEG/PNG – whichever is smaller) so the
    upload stays small (usually <300 KB) instead of sending a multi-MB base64 string. */
export async function compressImage(file: File): Promise<string> {
  if (file.size > 30 * 1024 * 1024) throw new Error('That photo is over 30 MB – please choose a smaller one.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Could not read that image – please try a PNG or JPG photo.'));
      i.src = url;
    });
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not process that image.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL('image/jpeg', 0.85);
    const png = canvas.toDataURL('image/png');
    return png.length < jpeg.length ? png : jpeg;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function fmtDateTime(iso?: string) {
  return iso ? new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
}
