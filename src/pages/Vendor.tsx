import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { data } from '../data/index.ts';
import { ApiError } from '../data/MockDataService.ts';
import { useSession } from '../useSession.ts';
import { Button, Notice, Splash, fmtDateTime } from '../components/ui.tsx';
import { Icon } from '../components/icons.tsx';
import { TopBar } from '../components/runner.tsx';
import { useLanguage } from '../i18n.tsx';
import { indianMobile, spacedMobile } from '../../shared/phone.ts';
import type { VendorOrderView } from '../../shared/types.ts';

/** wa.me number: a 10-digit Indian mobile gets the 91 country code; longer numbers are used as dialled. */
const waDigits = (phone: string) => {
  const mobile = indianMobile(phone);
  return mobile ? `91${mobile}` : phone.replace(/\D/g, '').replace(/^00/, '');
};

const waLink = (o: VendorOrderView) => {
  // the reply text comes from Admin → Messages (Vendor reply message), rendered server-side per order
  const text = o.waText ?? `Hi ${o.name}! About your Cash on Delivery order on RunPass (item ${o.product + 1}, placed ${fmtDateTime(o.at)}).`;
  return `https://wa.me/${waDigits(o.phone)}?text=${encodeURIComponent(text)}`;
};

/** The vendor's orders: what still has to be delivered, oldest first – and what already was. */
export default function Vendor() {
  const [user, setUser] = useSession('vendor');
  const nav = useNavigate();
  const { lang } = useLanguage();
  const [orders, setOrders] = useState<VendorOrderView[] | null>(null);
  const ordersRef = useRef<VendorOrderView[] | null>(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<'todo' | 'done'>('todo');
  const saving = useRef(0); // while an order is being ticked off, a refresh that started earlier must not undo it on screen

  useEffect(() => {
    if (user?.role !== 'vendor') return;
    const show = (o: VendorOrderView[]) => { if (saving.current) return; ordersRef.current = o; setOrders(o); setErr(''); };
    // A 403 here almost always means the browser's session changed: recheck it. If it really changed, hand over to
    // the page guard (clean redirect to vendor login); if we're still the vendor it was transient – the next refresh lands.
    const onError = async (e: Error) => {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        const me = await data.me('vendor').catch(() => null);
        if (me?.role !== 'vendor') setUser(me);
        return;
      }
      if (ordersRef.current === null) setErr(e.message); // keep showing loaded orders on later hiccups
    };
    // Live: revision feed (instant locally, polling hosted) + a 5 s safety poll while the page is on screen, so a
    // missed feed tick on serverless can never hide a new order for long.
    const off = data.subscribeVendorOrders(show, (e) => { void onError(e); });
    const t = setInterval(() => { if (!document.hidden) data.getVendorOrders().then((r) => show(r.orders), (e) => { void onError(e as Error); }); }, 5_000);
    return () => { off(); clearInterval(t); };
  }, [user, lang, setUser]); // lang: the WhatsApp reply texts are rendered by the server in the chosen language

  if (user === undefined) return <Splash />;
  if (user?.role !== 'vendor') return <Navigate to="/vendor/login" replace />;

  async function mark(o: VendorOrderView, done: boolean) {
    saving.current++;
    const before = ordersRef.current ?? [];
    const next = before.map((x) => (x.id === o.id ? { ...x, doneAt: done ? new Date().toISOString() : undefined } : x));
    ordersRef.current = next; setOrders(next); setErr('');
    try { await data.setOrderDone(o.id, done); } catch (e) { ordersRef.current = before; setOrders(before); setErr((e as Error).message); } finally { saving.current--; }
  }
  const todo = orders?.filter((o) => !o.doneAt) ?? [], delivered = orders?.filter((o) => o.doneAt) ?? [];
  const list = tab === 'todo' ? todo : [...delivered].sort((a, b) => b.doneAt!.localeCompare(a.doneAt!));

  return (
    <div className="flex min-h-dvh flex-col">
      <div className="cloth pb-14" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}>
        <div className="mx-auto w-full max-w-2xl px-4">
          <TopBar home="/vendor" />
          <h1 className="mt-6 text-3xl font-extrabold">Cash on Delivery orders</h1>
        </div>
      </div>
      <main id="main-content" tabIndex={-1} className="mx-auto -mt-9 flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 pb-6 focus:outline-none">
        {!!orders?.length && (
          <div className="card grid grid-cols-2 gap-1 p-1.5" role="group" aria-label="Which orders">
            {([['todo', `To deliver (${todo.length})`], ['done', `Delivered (${delivered.length})`]] as const).map(([id, label]) => (
              <button key={id} type="button" className="tab !min-h-12 !text-base" aria-pressed={tab === id} data-testid={`orders-${id}`} onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>
        )}
        {err && <Notice tone="error">{err}</Notice>}
        {orders === null && !err && <section className="card p-6"><p role="status">Loading…</p></section>}
        {orders?.length === 0 && (
          <section className="card p-7 text-center" data-testid="vendor-empty">
            <Icon name="box" className="mx-auto h-12 w-12 text-brand" />
            <p className="mt-3 text-xl font-bold">No orders yet</p>
            <p className="mx-auto mt-1 max-w-[42ch] text-base text-ink-2">When a runner taps Cash on Delivery under one of your linked items, the order appears here.</p>
          </section>
        )}
        {!!orders?.length && !list.length && <section className="card p-7 text-center text-lg font-semibold">{tab === 'todo' ? 'All orders are delivered.' : 'Nothing delivered yet.'}</section>}
        {list.length > 0 && (
          <ol className="space-y-4" data-testid="vendor-orders">
            {list.map((o) => (
              <li key={o.id} data-testid="order-row" data-done={!!o.doneAt} className="card p-4 sm:p-5">
                <div className="flex gap-4">
                  {o.imageUrl
                    ? <img src={o.imageUrl} alt={`Item ${o.product + 1}`} className="h-24 w-24 shrink-0 rounded-[var(--radius-control)] border border-line bg-white object-cover" loading="lazy" />
                    : <span className="grid h-24 w-24 shrink-0 place-items-center rounded-[var(--radius-control)] bg-brand-tint text-brand" aria-hidden><Icon name="box" className="h-10 w-10" /></span>}
                  <div className="min-w-0 flex-1">
                    <p translate="no" className="break-words text-xl font-bold">{o.name}</p>
                    <a href={`tel:${o.phone.replace(/[^+\d]/g, '')}`} className="mt-1 inline-flex min-h-11 items-center gap-2 text-lg font-semibold text-brand underline underline-offset-4"><Icon name="phone" /><span translate="no" aria-label={o.phone}>{o.phone}</span></a>
                    <p className="text-base text-ink-2">{`Item ${o.product + 1} · ${fmtDateTime(o.at)}`}</p>
                    {o.doneAt && <p className="mt-1 text-base font-semibold text-ok">{`Delivered ${fmtDateTime(o.doneAt)}`}</p>}
                  </div>
                </div>
                <div className="mt-4 grid gap-3 min-[26rem]:grid-cols-2">
                  <a href={waLink(o)} target="_blank" rel="noreferrer" data-testid="order-whatsapp" aria-label={`Respond to ${o.name} on WhatsApp`} className="btn btn-outline"><Icon name="message" />WhatsApp</a>
                  {o.doneAt
                    ? <Button variant="ghost" onClick={() => mark(o, false)} data-testid="order-undo">Not delivered yet</Button>
                    : <Button variant="primary" onClick={() => mark(o, true)} data-testid="order-done"><Icon name="check" />Mark as delivered</Button>}
                </div>
              </li>
            ))}
          </ol>
        )}
        <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <p className="text-base text-ink-2">Signed in as <b translate="no" className="font-semibold text-ink">{user.username}</b></p>
          <button type="button" className="btn btn-ghost" onClick={async () => { await data.logout('vendor'); setUser(null); nav('/vendor/login', { replace: true }); }}><Icon name="logout" />Log out</button>
        </div>
      </main>
    </div>
  );
}
