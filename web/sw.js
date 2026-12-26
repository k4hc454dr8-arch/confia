// Notifications sur le téléphone. Ce fichier ne garde aucune page en mémoire : le site reste toujours à jour.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => l.forEach(c => c.postMessage({ maj: 1 }))));
  e.waitUntil(self.registration.showNotification(d.t || 'Confia', { body: d.b || '', icon: 'icon-192.png', badge: 'icon-192.png', lang: 'fr', tag: d.g || undefined, renotify: !!d.g, data: { u: d.u || 'accueil' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const hash = '#' + e.notification.data.u;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async l => {
    if (l.length) { l[0].postMessage({ go: hash }); return l[0].focus(); }
    return self.clients.openWindow(new URL('./' + hash, self.registration.scope).href);
  }));
});
