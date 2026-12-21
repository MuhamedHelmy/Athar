const CACHE = 'baqiyat-v3';
const SHELL = ['/', '/index.html', '/quran.html', '/kids.html', '/login.html', '/manifest.json', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  // Network-first so updates always appear immediately, fallback to cache if offline
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

// Real Web Push Notifications (works even when app/mobile is closed)
self.addEventListener('push', (e) => {
  let data = { title: '🌙 الباقيات الصالحات — أثر', body: 'سبحان الله وبحمده، سبحان الله العظيم', url: '/' };
  try {
    if (e.data) data = { ...data, ...e.data.json() };
  } catch {
    try { if (e.data) data.body = e.data.text(); } catch {}
  }
  e.waitUntil(
    self.registration.showNotification(data.title || '🌙 الباقيات الصالحات', {
      body: data.body || 'اذكر الله يذكرك 🌿',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      dir: 'rtl',
      lang: 'ar',
      vibrate: [180, 80, 180],
      silent: false,
      requireInteraction: true,
      tag: data.tag || 'athar-dhikr',
      renotify: true,
      data: { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const targetUrl = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.includes(location.origin) && 'focus' in c) return c.focus();
      }
      if (clients.openWindow) return clients.openWindow(targetUrl);
    })
  );
});
