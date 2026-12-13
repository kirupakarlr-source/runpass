// RunPass service worker – makes the volunteer link installable as an app (Android "Install app").
// It never caches the app or any scan: everything always comes fresh from RunPass. If the phone is offline
// when opening the app, a short page says so instead of the browser's error page.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return; // API calls, scans, images: straight to the network
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="background:#020617;color:#e2e8f0;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;text-align:center"><div><h2>RunPass is not reachable</h2><p>Check the phone\'s internet, then pull down to reload.</p></div>',
    { headers: { 'content-type': 'text/html' } },
  )));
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
