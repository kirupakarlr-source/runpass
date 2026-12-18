import { useEffect, useRef, useState } from 'react';
import { data } from '../data/index.ts';
import type { Advertisement } from '../../shared/types.ts';
import { Button, Card, Input, Notice, SectionTitle } from '../components/ui.tsx';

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
    <div className="space-y-5">
      <Card>
        <div className="border-b divider px-5 py-4">
          <SectionTitle title="Advertisements" sub="Upload poster photos with a link and how many seconds each shows. Runners see them on the top and bottom bars of the registration form and their account page." />
        </div>
        {err && <div className="border-b divider px-4 py-2.5"><Notice tone="error">{err}</Notice></div>}

        <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_420px] p-5">
          {/* Left: build a new ad */}
          <Card className="p-5 sm:p-6">
            <h3 className="mb-4 text-[16px] font-semibold text-slate-900">Add advertisement</h3>
            <label className="block">
              <span className="field-label">Poster photo</span>
              <input type="file" accept="image/*" ref={fileInput} onChange={onImage}
                className="block w-full text-sm text-slate-600 file:mr-3 file:py-1 file:px-3 file:rounded-[var(--radius-control)] file:border-0 file:text-sm file:font-semibold file:bg-brand-50 file:text-brand-700 hover:file:bg-brand-100" />
              {preview && (
                <div className="mt-3 relative inline-block">
                  <img src={preview} alt="Preview" className="max-h-44 w-auto max-w-full object-contain rounded-xl border border-slate-900/10 bg-white" />
                  <button type="button" onClick={() => { setDraft({ ...draft, imageUrl: '' }); setPreview(null); if (fileInput.current) fileInput.current.value = ''; }}
                    className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">✕</button>
                </div>
              )}
            </label>
            <Input label="Link (opened when tapped) — this ad’s exact destination" value={draft.linkUrl}
              onChange={(e) => setDraft({ ...draft, linkUrl: e.target.value })}
              placeholder="https://www.yourshop.example/offer"
              hint="Runners go exactly here when they tap this poster. A bare domain like www.yourshop.example is completed to https:// automatically." />
            <div className="mt-4">
              <span className="field-label">Display duration (seconds)</span>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {DURATION_PRESETS.map((s) => (
                  <button key={s} type="button" onClick={() => { setDraft({ ...draft, duration: s }); setDurationText(String(s)); }}
                    aria-pressed={Number(durationText) === s}
                    className={`btn btn-sm shrink-0 ${Number(durationText) === s ? 'btn-brand' : 'btn-glass'}`}>
                    {s} s
                  </button>
                ))}
                <label className="inline-flex items-center gap-1.5 text-sm text-slate-600">
                  Custom
                  <input type="number" min="1" max="3600" inputMode="numeric" value={durationText}
                    onChange={(e) => setDurationText(e.target.value)}
                    className="field !h-8 !w-24 !px-2.5 !text-sm" aria-label="Custom duration in seconds" data-testid="ad-duration-custom" />
                  s
                </label>
              </div>
            </div>
            <p className="mt-3 text-xs text-slate-500">Unlimited advertisements can be added – each shows for its own duration before rotating to the next.</p>
            <Button variant="brand" block disabled={busy || !draft.imageUrl || !draft.linkUrl.trim()} onClick={save}
              data-testid="ad-save">
              {busy ? 'Saving…' : 'Save advertisement'}
            </Button>
          </Card>

          {/* Right: existing ads */}
          <Card className="p-5 sm:p-6">
            <h3 className="mb-4 text-[16px] font-semibold text-slate-900">Your advertisements</h3>
            {ads.length === 0 ? (
              <p className="text-sm text-slate-500">No advertisements yet. Add one above – it will appear on the registration form and the runner’s account page.</p>
            ) : (
              <div className="space-y-3" data-testid="ads-list">
                {ads.map((a) => (
                  <div key={a.id} className="glass-inset flex gap-3 p-3" data-testid="ad-item">
                    <img src={a.imageUrl.startsWith('http') && !a.imageUrl.includes('.private.blob.') ? a.imageUrl : `/api/ads/${a.id}/image`} alt="Ad" className="h-16 w-20 object-cover rounded-xl" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <input className="field !h-8 min-w-0 flex-1 !px-2.5 !text-xs font-mono" aria-label={`Destination link for ad ${a.id}`}
                          value={editingLink[a.id] ?? a.linkUrl}
                          onChange={(e) => setEditingLink((m) => ({ ...m, [a.id]: e.target.value }))}
                          data-testid={`ad-link-${a.id}`} />
                        {(editingLink[a.id] ?? a.linkUrl) !== a.linkUrl && (
                          <Button variant="brand" size="sm" className="shrink-0" disabled={busy} onClick={() => saveLink(a.id)}
                            data-testid={`ad-link-save-${a.id}`}>Save</Button>
                        )}
                        <a className="btn btn-ghost btn-sm shrink-0" href={(editingLink[a.id] ?? a.linkUrl).startsWith('http') ? (editingLink[a.id] ?? a.linkUrl) : `https://${editingLink[a.id] ?? a.linkUrl}`}
                          target="_blank" rel="noreferrer" data-testid={`ad-link-open-${a.id}`}>Open ↗</a>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">{a.duration} s per show · {fmtDateTime(a.createdAt)} · opens: <span className="font-mono">{a.linkUrl}</span></p>
                    </div>
                    <Button variant="ghost" size="sm" className="!text-red-600 hover:!bg-red-50" onClick={() => remove(a.id)}
                      data-testid={`ad-remove-${a.id}`}>Remove</Button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </Card>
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
