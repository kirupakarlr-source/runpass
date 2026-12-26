# Journey: scratch cards & vendor Cash-on-Delivery

**Actors:** runner, vendor, admin.

## Flow

1. **Admin setup (Admin → Scratch cards):** unlimited cards. Each card has an image (the prize
   revealed under the foil), a display message/phone, `active` flag, and up to **3 product
   images**. One vendor username per card applies to all its products. Card + product previews
   load through the image endpoints (private-blob safe).
2. **Assignment:** each runner gets one card at random (persisted on first assignment) on `/me`;
   after check-out a second ("finish") card is assigned the same way.
3. **Reveal:** the runner scratches the foil or taps *Open it for me*. Revealing ≥45%
   persists the revealed state (`scratch`/`scratchFinish` on the participant) — it survives
   reloads and devices. Below the threshold nothing is saved.
4. **Products & ordering:** revealed products show full-bleed images with a full-screen zoom
   viewer. Tapping **Cash on Delivery** (only where a vendor is linked) places an order recording
   runner name/phone, card, product index and vendor username.
5. **Vendor side (`/vendor`):** the vendor signs in (own portal session) and sees their orders
   oldest-first, auto-refreshed every 5s + on changes. Each order's **Respond on WhatsApp**
   opens `wa.me/<buyer>` prefilled with the Admin → Messages **Vendor reply** template rendered
   with buyer name, item, time, product image link and phone (in the vendor's UI language).
   *Delivered* moves an order from **To deliver** to **Delivered** (kept in `doneAt`; *Not delivered yet* undoes it).
6. Deactivating a card hides it from assignment/reveal and its products from new orders; past
   orders keep their history.

## Rules & edge cases

- One order per runner per product per card (re-taps are idempotent).
- Vendor visibility is by username match: orders store the vendor username at order time.
- Images: runner/vendor views receive endpoint URLs (presigned redirects hosted); the WhatsApp
  text carries an absolute URL built from the request host.

## Key code

`src/pages/AdminScratch.tsx`, `src/components/ScratchCardView.tsx`, `src/pages/Vendor.tsx`,
`server/logic.ts` (`scratchFor`, assignment), `server/runner.ts` (reveal/order endpoints),
`server/vendor.ts` (`/api/vendor/orders`, reply rendering), `server/index.ts` (`/api/scratch/*` images).
