// RunPass service worker – makes the volunteer link installable as an app (Android "Install app").
// It never caches the app or any scan: everything always comes fresh from RunPass. If the phone has no connection
// when opening a page, runners get the one thing they need – the pass this phone saved when it last opened (one small
// page with their QR code, see src/offlinePass.ts) – and everyone else a short page that says so.
const NOT_REACHABLE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RunPass</title><body style="background:#222f8a;color:#fff;font:18px/1.5 system-ui;display:grid;place-items:center;height:100vh;margin:0;text-align:center"><div style="padding:24px"><h2>No connection</h2><p>Check the phone\'s internet, then try again.</p><p><a href="" style="display:inline-block;padding:14px 28px;border-radius:12px;background:#ffb81f;color:#141a3c;font-weight:700;text-decoration:none">Try again</a></p></div>';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return; // API calls, scans, images: straight to the network
  const path = new URL(e.request.url).pathname;
  e.respondWith(fetch(e.request).catch(async () => {
    const saved = ['/', '/me', '/login'].includes(path) ? await caches.match('/saved-pass').catch(() => undefined) : undefined;
    return saved ?? new Response(NOT_REACHABLE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }));
});

// Runner notifications (checked in → bib number, checked out → certificate). Sent by RunPass through the
// browser's push service; shown even when the page is closed.
self.addEventListener('push', (e) => {
  let m = { title: 'RunPass', body: '', url: '/me', tag: 'runpass' };
  try { m = { ...m, ...e.data.json() }; } catch { /* plain text */ }
  e.waitUntil(self.registration.showNotification(m.title, {
    body: m.body, tag: m.tag, renotify: true, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: m.url },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/me', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.startsWith(self.location.origin));
    if (open) return open.navigate(url).then((c) => (c ?? open).focus());
    return self.clients.openWindow(url);
  }));
});
