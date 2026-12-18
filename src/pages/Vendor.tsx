import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { data } from '../data/index.ts';
import { ApiError } from '../data/MockDataService.ts';
import { useSession } from '../useSession.ts';
import { Logo, Notice, fmtDateTime } from '../components/ui.tsx';
import { LanguageButton, useLanguage } from '../i18n.tsx';
import type { VendorOrderView } from '../../shared/types.ts';

/** wa.me number: a 10-digit Indian mobile gets the 91 country code; longer numbers are used as dialled. */
const waDigits = (phone: string) => {
  const d = phone.replace(/\D/g, '');
  return d.length === 10 ? `91${d}` : d.replace(/^00/, '');
};

const waLink = (o: VendorOrderView) => {
  // the reply text comes from Admin → Messages (Vendor reply message), rendered server-side per order
  const text = o.waText ?? `Hi ${o.name}! About your Cash on Delivery order on RunPass (item ${o.product + 1}, placed ${fmtDateTime(o.at)}).`;
  return `https://wa.me/${waDigits(o.phone)}?text=${encodeURIComponent(text)}`;
};

export default function Vendor() {
  const [user, setUser] = useSession('vendor');
  const nav = useNavigate();
  const { lang } = useLanguage();
  const [orders, setOrders] = useState<VendorOrderView[] | null>(null);
  const ordersRef = useRef<VendorOrderView[] | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (user?.role !== 'vendor') return;
    const show = (o: VendorOrderView[]) => { ordersRef.current = o; setOrders(o); setErr(''); };
    // A 403 here almost always means the shared staff cookie now holds a DIFFERENT portal's
    // session (e.g. the admin tab was used in this browser): the page must not hang a scary
    // "Forbidden for admin accounts" banner over still-good orders. Recheck the session:
    // if it really changed, hand over to the page guard (clean redirect to vendor login);
    // if we're still the vendor, it was transient — stay silent and let the next refresh land.
    const onError = async (e: Error) => {
      if (e instanceof ApiError && e.status === 403) {
        const me = await data.me('vendor').catch(() => null);
        if (me?.role !== 'vendor') { setUser(me); return; }
        return;
      }
      if (ordersRef.current === null) setErr(e.message); // keep showing loaded orders on later hiccups
    };
    // Live: revision feed (instant locally, ~5 s polling hosted) + a 5 s safety poll so a
    // missed feed tick on serverless can never hide a new order for long.
    const off = data.subscribeVendorOrders(show, (e) => { void onError(e); });
    const t = setInterval(() => { data.getVendorOrders().then((r) => show(r.orders)).catch(() => {}); }, 5_000); // marathon auto-refresh
    return () => { off(); clearInterval(t); };
  }, [user, lang]); // lang: the WhatsApp reply texts are rendered by the server in the chosen language


  if (user === undefined) return null;
  if (user?.role !== 'vendor') return <Navigate to="/vendor/login" replace />;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[640px] flex-col px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]">
      <header className="glass app-header mb-5">
        <Logo />
        <span className="ml-auto" />
        <LanguageButton />
        <span className="pill pill-on min-w-0 max-w-[42vw] truncate font-mono sm:max-w-[220px]" title={user.username}>{user.username}</span>
        <button type="button" className="btn btn-glass btn-sm" onClick={async () => { await data.logout('vendor'); setUser(null); nav('/vendor/login', { replace: true }); }}>Log out</button>
      </header>

      <h1 className="px-1 text-2xl font-semibold tracking-tight text-slate-900">Cash on Delivery orders</h1>
      <p className="mb-4 mt-1 px-1 text-sm text-slate-500">Orders for items linked to your vendor username, oldest first. Tap Respond on WhatsApp to message the buyer.</p>

      {err && <div className="mb-4"><Notice tone="error">{err}</Notice></div>}
      {orders === null && !err && <p className="px-1 text-sm text-slate-500">Loading…</p>}
      {orders?.length === 0 && (
        <section className="glass p-6 text-center" data-testid="vendor-empty">
          <p className="font-semibold text-slate-900">No orders yet</p>
          <p className="mt-1 text-sm text-slate-500">When a runner taps Cash on Delivery under one of your linked items, the order appears here.</p>
        </section>
      )}
      {orders && orders.length > 0 && (
        <ol className="space-y-3" data-testid="vendor-orders">
          {orders.map((o, i) => (
            <li key={o.id} data-testid="order-row" className="glass flex flex-wrap items-center gap-3 p-3.5">
              <span className="w-10 shrink-0 text-right text-xl font-bold tabular-nums text-slate-400" aria-label={`Order ${i + 1}`}>#{i + 1}</span>
              {o.imageUrl
                ? <img src={o.imageUrl} alt={`Item ${o.product + 1}`} className="h-16 w-16 shrink-0 rounded-xl border border-slate-900/10 bg-white object-cover" loading="lazy" />
                : <span className="grid h-16 w-16 shrink-0 place-items-center rounded-xl border border-slate-900/10 bg-slate-900/[0.04] text-lg font-bold tabular-nums text-slate-500" aria-hidden>{o.product + 1}</span>}
              <div className="min-w-[170px] flex-1">
                <p className="font-semibold text-slate-900">{o.name}</p>
                <p><a href={`tel:${o.phone.replace(/[^+\d]/g, '')}`} className="font-mono text-sm font-semibold tabular-nums text-brand-700 underline decoration-brand-500/30 underline-offset-2">{o.phone}</a></p>
                <p className="mt-0.5 text-xs tabular-nums text-slate-500">Item {o.product + 1} · {fmtDateTime(o.at)}</p>
              </div>
              <a href={waLink(o)} target="_blank" rel="noreferrer" data-testid="order-whatsapp" aria-label={`Respond to ${o.name} on WhatsApp`}
                className="liquid liquid-brand !h-11 px-4 !text-[13px]">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-3-.4-4.2-1.1L3 20l1.1-5.3A8.5 8.5 0 1 1 21 11.5Z" />
                </svg>
                Respond on WhatsApp
              </a>
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}
