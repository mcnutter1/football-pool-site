// TeamPoolHub service worker: shows pool alerts and opens the pool when tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let msg = {};
  try { msg = e.data ? e.data.json() : {}; } catch { msg = { title: 'TeamPoolHub', body: e.data?.text() || '' }; }
  const url = typeof msg.url === 'string' && msg.url.startsWith(self.location.origin) ? msg.url : self.location.origin;
  e.waitUntil(self.registration.showNotification(msg.title || 'TeamPoolHub', {
    body: msg.body || '',
    tag: msg.tag,
    renotify: Boolean(msg.tag),
    icon: '/static/img/favicon.svg',
    badge: '/static/img/favicon.svg',
    data: { url },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || self.location.origin;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.split('?')[0] === url && 'focus' in w) return w.focus();
    }
    return self.clients.openWindow(url);
  })());
});
