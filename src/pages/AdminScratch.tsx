import { useEffect, useState } from 'react';
import { data } from '../data/index.ts';
import { Button, Card, Input, Notice, SectionTitle } from '../components/ui.tsx';
import { compressImage } from './AdminAdvertisements.tsx';

type Draft = { id?: string; display: string; phone: string; active: boolean; image?: string | null; products: string[]; vendor: string };
const blank = (): Draft => ({ display: '', phone: '', active: true, products: ['', '', ''], vendor: '' });
const padProducts = (p?: string[]): string[] => [...(p ?? []), '', '', ''].slice(0, 3);
/** One vendor per card: older per-product links collapse to the first linked username. */
const vendorOf = (v?: string[]): string => v?.find(Boolean) ?? '';
/** Preview URL for a stored image: data URLs (just picked) and public URLs load directly;
 *  hosted PRIVATE blob URLs would 403 in an <img> — route those through the API endpoints
 *  (presigned redirect), exactly like the runner/vendor views. */
const previewSrc = (value: string | undefined | null, cardId: string | undefined, product?: number): string => {
  if (!value) return '';
  if (!value.includes('.private.blob.')) return value;
  return product === undefined ? `/api/scratch/${cardId}/image` : `/api/scratch/${cardId}/products/${product}/image`;
};
const keyOf = (d: Draft, i: number) => d.id ?? `new-${i}`;

/** Admin -> Scratch cards: unlimited cards (uploaded image + phone), stacked one below the other.
    Each runner gets one card at random on /me, below the steps bar, and scratches the foil
    to reveal its image and phone number. */
export default function AdminScratch() {
  const [rows, setRows] = useState<Draft[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    data.getScratchAdmin().then(({ cards }) => { setRows(cards.map((c) => ({ id: c.id, display: c.display, phone: c.phone, active: c.active, image: c.imageDataUrl, products: padProducts(c.products), vendor: vendorOf(c.productVendors) }))); setLoaded(true); }, (e) => setErr(e.message));
  }, []);

  const patch = (i: number, p: Partial<Draft>) => { setRows((all) => all.map((r, j) => (j === i ? { ...r, ...p } : r))); setSaved(false); };

  async function onImage(i: number, e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!f.type.startsWith('image/')) { setErr('Please upload an image file'); return; }
    setBusy(true); setErr('');
    try {
      patch(i, { image: await compressImage(f) });
    } catch (err2) {
      setErr((err2 as Error).message);
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  const patchProduct = (i: number, slot: number, value: string) => {
    setRows((all) => all.map((r, j) => (j === i ? { ...r, products: r.products.map((p, k) => (k === slot ? value : p)) } : r)));
    setSaved(false);
  };

  async function onProductImage(i: number, slot: number, e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!f.type.startsWith('image/')) { setErr('Please upload an image file'); return; }
    setBusy(true); setErr('');
    try {
      patchProduct(i, slot, await compressImage(f));
    } catch (err2) {
      setErr((err2 as Error).message);
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  async function save() {
    // Blank rows (added but never filled) are simply dropped.
    const filled = rows.filter((r) => r.image || r.display.trim() || r.phone.trim() || r.products.some(Boolean));
    for (const r of filled) if (!r.image && !r.display.trim()) { setErr('Every card needs an uploaded image.'); return; }
    setBusy(true); setErr(''); setSaved(false);
    try {
      const cards = filled.map((r) => { const vendor = r.vendor.trim().toLowerCase(); const products = r.products.filter(Boolean); const productVendors = products.map(() => vendor); return { id: r.id ?? '', display: r.display, phone: r.phone.trim(), active: r.active, ...(r.image ? { imageDataUrl: r.image } : {}), ...(products.length ? { products, ...(vendor ? { productVendors } : {}) } : {}) }; });
      const savedCards = (await data.saveScratchAdmin(cards)).cards;
      setRows(savedCards.map((c) => ({ id: c.id, display: c.display, phone: c.phone, active: c.active, image: c.imageDataUrl, products: padProducts(c.products), vendor: vendorOf(c.productVendors) })));
      setSaved(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return <Card>{err || 'Loading…'}</Card>;
  return (
    <div className="space-y-5">
      <Card>
        <div className="border-b divider px-5 py-4">
          <SectionTitle title="Scratch cards" sub="Each card is shown on the runner’s page (/me), right below the Registered / Bib / Certificate bar. A runner is assigned one card at random and scratches the foil to reveal its image. Upload one card image per card, up to 3 product images (shown when the runner taps “Display Products”) — type the vendor’s username once at the top of the card and every product’s Cash on Delivery button will send orders to that vendor — and the phone number shown below them. Add as many cards as you like, they stack below." />
        </div>
        {err && <div className="border-b divider px-4 py-2.5"><Notice tone="error">{err}</Notice></div>}
        {saved && <div className="border-b divider px-4 py-2.5"><Notice tone="ok">Saved — runners see their scratch card on /me right away.</Notice></div>}

        <div className="space-y-4 p-5 sm:p-6" data-testid="scratch-list">
          {rows.length === 0 && (
            <p className="text-sm text-slate-500">No scratch cards yet. Add one below, upload its image, and it will appear at random on runners’ pages once saved.</p>
          )}
          {rows.map((r, i) => (
            <Card key={keyOf(r, i)} className="p-4 sm:p-5" data-testid="scratch-row">
              <div className="flex flex-wrap items-start gap-4">
                <div className="w-full shrink-0 sm:w-48">
                  <span className="field-label">Card image {i + 1}</span>
                  {r.image ? (
                    <div className="relative">
                      <img src={previewSrc(r.image, r.id)} alt="Card preview" data-testid="scratch-image-preview" className="h-28 w-full rounded-xl border border-slate-900/10 object-cover bg-white" />
                      <button type="button" aria-label="Remove image" data-testid="scratch-image-remove"
                        onClick={() => patch(i, { image: null })}
                        className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">✕</button>
                    </div>
                  ) : (
                    <div className="grid h-28 place-items-center rounded-xl border-2 border-dashed border-slate-900/15 bg-white/40 px-3 text-center text-xs text-slate-500">
                      No image yet — upload the picture runners reveal.
                    </div>
                  )}
                  <input type="file" accept="image/*" onChange={(e) => onImage(i, e)} data-testid="scratch-image"
                    aria-label={`Upload image for card ${i + 1}`}
                    className="mt-2 block w-full text-sm text-slate-600 file:mr-2 file:rounded-[var(--radius-control)] file:border-0 file:bg-brand-50 file:px-3 file:py-1 file:text-[13px] file:font-semibold file:text-brand-700 hover:file:bg-brand-100" />
                </div>
                <div className="min-w-[220px] flex-1">
                  <Input label="Phone number" type="tel" inputMode="tel" autoComplete="off" value={r.phone} maxLength={24}
                    onChange={(e) => patch(i, { phone: e.target.value })}
                    placeholder="+91 98400 12345" data-testid="scratch-phone" />
                  <div className="mt-3">
                    <Input label="Vendor username" autoCapitalize="none" autoCorrect="off" autoComplete="off" value={r.vendor} maxLength={32}
                      onChange={(e) => patch(i, { vendor: e.target.value })}
                      placeholder="e.g. shopvendor" hint="Cash on Delivery orders for this card’s products go to this vendor." data-testid="scratch-vendor"
                      aria-label={`Vendor username for card ${i + 1}`} />
                  </div>
                  {r.display && !r.image && <p className="mt-2 text-xs text-slate-500">Older text card: “{r.display}” — upload an image to switch this card to an image.</p>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2 pt-6">
                  <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                    <input type="checkbox" checked={r.active} onChange={(e) => patch(i, { active: e.target.checked })} className="h-5 w-5 accent-brand-600" />
                    Active
                  </label>
                  <button type="button" className="btn btn-ghost btn-sm !text-red-600 hover:!bg-red-50" data-testid="scratch-remove"
                    onClick={() => { setRows((all) => all.filter((_, j) => j !== i)); setSaved(false); }}>Remove</button>
                </div>
              </div>
              <div className="mt-4 border-t divider pt-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="text-sm font-semibold text-slate-800">Product images</span>
                  <span className="text-xs text-slate-500">Up to 3 — shown when the runner taps “Display Products”. Cash on Delivery orders for these items go to the vendor linked above.</span>
                </div>
                <div className="mt-3 grid grid-cols-1 gap-4 min-[560px]:grid-cols-3">
                  {[0, 1, 2].map((slot) => (
                    <div key={slot} className="min-w-0">
                      <span className="field-label">Product {slot + 1}</span>
                      {r.products[slot] ? (
                        <div className="relative">
                          <img src={previewSrc(r.products[slot], r.id, slot)} alt={`Product ${slot + 1} preview`} data-testid="scratch-product-preview" className="h-24 w-full rounded-xl border border-slate-900/10 object-cover bg-white" />
                          <button type="button" aria-label={`Remove product ${slot + 1} image`} data-testid="scratch-product-remove"
                            onClick={() => patchProduct(i, slot, '')}
                            className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">✕</button>
                        </div>
                      ) : (
                        <div className="grid h-24 place-items-center rounded-xl border-2 border-dashed border-slate-900/15 bg-white/40 px-3 text-center text-xs text-slate-500">
                          No product image yet.
                        </div>
                      )}
                      <input type="file" accept="image/*" onChange={(e) => onProductImage(i, slot, e)} data-testid="scratch-product-image"
                        aria-label={`Upload product ${slot + 1} image for card ${i + 1}`}
                        className="mt-2 block w-full min-w-0 text-sm text-slate-600 file:mr-2 file:rounded-[var(--radius-control)] file:border-0 file:bg-brand-50 file:px-3 file:py-1 file:text-[13px] file:font-semibold file:text-brand-700 hover:file:bg-brand-100" />
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          ))}

          <Button variant="soft-brand" block disabled={busy} onClick={() => { setRows((all) => [...all, blank()]); setSaved(false); }} data-testid="scratch-add">
            + Add scratch card
          </Button>
          <p className="text-xs text-slate-500">Layout on the runner’s page: the card image, then the “Display Products” button revealing up to 3 product images — each with a Cash on Delivery button — orders go to the vendor linked at the top of the card — then the phone number. Each runner is assigned one active card at random (the same card on every visit, and stays revealed once scratched). Inactive cards are kept but not shown.</p>
          <Button variant="brand" block disabled={busy} onClick={save} data-testid="scratch-save">{busy ? 'Saving…' : 'Save scratch cards'}</Button>
        </div>
      </Card>
    </div>
  );
}
