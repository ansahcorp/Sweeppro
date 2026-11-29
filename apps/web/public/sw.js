// SweepPro web-push service worker (P1 roadmap).
// Payload-only push handler — NO caching/offline interception, so app requests
// always hit the network exactly as before. Displays OS notifications for
// events fanned out by the API (notify() → sendPushToUser) and focuses /
// navigates to the linked page on click.

self.addEventListener('push', (event) => {
  let data = { title: 'SweepPro', body: '', link: '/app', tag: undefined };
  try { data = { ...data, ...(event.data ? event.data.json() : {}) }; } catch { /* opaque payload — generic title */ }
  const opts = {
    body: data.body || '',
    tag: data.tag || 'sweeppro',
    data: { link: data.link || '/app' },
    badge: '/favicon.svg',
    icon: '/favicon.svg',
  };
  event.waitUntil(self.registration.showNotification(data.title, opts));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = event.notification?.data?.link || '/app';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      // Focus an existing app tab and deep-link it when possible.
      try { await c.navigate(new URL(link, c.url).href); } catch { /* some clients forbid navigation */ }
      if ('focus' in c) return c.focus();
    }
    return self.clients.openWindow(new URL(link, self.registration.scope).href);
  })());
});
