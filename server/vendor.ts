import type { Express, NextFunction, Request, Response } from 'express';
import type { Db } from './db.ts';
import { requireRole } from './auth.ts';
import { assetVersion, ensureTemplateTranslation, templateVariant } from './logic.ts';
import { fmtTime } from './time.ts';
import { DEFAULT_TEMPLATES, localeForLang, renderTemplate, type TemplateLang } from '../shared/messages.ts';
import type { ProductOrder, VendorOrderView } from '../shared/types.ts';

type H = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => void;

/** The vendor reply text for one order (Admin → Messages → Vendor reply message), picture link included:
    the vendor's Respond button simply shares this as a wa.me link. */
function waTextFor(db: Db, req: Request, o: ProductOrder, imageUrl: string | null): string {
  const rawLang = req.get('x-runpass-lang');
  const lang: TemplateLang = rawLang === 'ta' || rawLang === 'hi' ? rawLang : 'en';
  const configured = templateVariant(db, 'vendor', lang);
  const template = configured.trim() ? configured : DEFAULT_TEMPLATES.vendor[lang]; // empty = the standard order message
  const image = imageUrl ? (/^https?:\/\//.test(imageUrl) ? imageUrl : `${req.protocol}://${req.get('host')}${imageUrl}`) : '';
  return renderTemplate(template, { name: o.name, item: o.product + 1, placedTime: fmtTime(o.at, localeForLang(lang)), image, phone: o.phone }).trim();
}

function toView(db: Db, req: Request, o: ProductOrder): VendorOrderView {
  const card = (db.data.settings?.scratchCards ?? []).find((c) => c.id === o.cardId);
  const img = card?.active ? card.products?.[o.product] : undefined;
  const imageUrl = img ? (/^https?:\/\//.test(img) && !/\.private\.blob\.vercel-storage\.com/.test(img) ? img : `/api/scratch/${o.cardId}/products/${o.product}/image?v=${assetVersion(img)}`) : null;
  return { ...o, imageUrl, waText: waTextFor(db, req, o, imageUrl) };
}

/** Vendors (like volunteers, their own accounts): see the Cash on Delivery orders for items linked to their username. */
export function mountVendor(app: Express, db: Db, h: H) {
  app.get('/api/vendor/orders', requireRole('vendor'), h(async (req, res) => {
    // a missing Tamil/Hindi vendor-reply version is auto-translated (once) and stored
    const rawLang = req.get('x-runpass-lang');
    await ensureTemplateTranslation(db, 'vendor', rawLang === 'ta' || rawLang === 'hi' ? rawLang : 'en');
    const vendor = req.user!.username;
    const orders = (db.data.orders ?? [])
      .filter((o) => o.vendor === vendor)
      .sort((a, b) => a.at.localeCompare(b.at)) // oldest first: a work queue, numbered 1, 2, 3…
      .map((o) => toView(db, req, o));
    res.json({ orders });
  }));
  /** The vendor ticks an order off (delivered) – or puts it back on the to-do list. Only their own orders. */
  app.patch('/api/vendor/orders/:id', requireRole('vendor'), h(async (req, res) => {
    const o = (db.data.orders ?? []).find((x) => x.id === String(req.params.id) && x.vendor === req.user!.username);
    if (!o) return res.status(404).json({ error: 'Order not found' });
    if (req.body?.done) o.doneAt ??= new Date().toISOString();
    else delete o.doneAt;
    await db.write();
    res.json({ ok: true, order: toView(db, req, o) });
  }));
}
