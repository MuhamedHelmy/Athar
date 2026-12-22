const CACHE = 'baqiyat-v5';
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

  // Cache-first for static immutable media (adhan.mp3, icons) to save >99% bandwidth
  if (url.pathname === '/adhan.mp3' || url.pathname.endsWith('.png')) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }))
    );
    return;
  }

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
  let data = { title: 'أثر · تذكير بالذكر 🌙', body: 'سبحان الله وبحمده، سبحان الله العظيم\n📌 كلمتان خفيفتان على اللسان ثقيلتان في الميزان', url: '/' };
  try {
    if (e.data) data = { ...data, ...e.data.json() };
  } catch {
    try { if (e.data) data.body = e.data.text(); } catch {}
  }
  const notifTag = 'athar-dhikr';
  e.waitUntil(
    self.registration.showNotification(data.title || 'أثر · الباقيات الصالحات 🌙', {
      body: data.body || 'اذكر الله يذكرك 🌿',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      dir: 'rtl',
      lang: 'ar',
      vibrate: [180, 80, 180],
      silent: false,
      requireInteraction: true,
      tag: notifTag,
      renotify: true,
      actions: [
        { action: 'open', title: '📿 افتح التطبيق' },
        { action: 'done', title: '✓ تم الذكر' },
      ],
      data: { url: data.url || '/' },
    }).then(() => {
      // Keep visible ~20 seconds to read comfortably, then auto-close so it never gets stuck on screen
      return new Promise((resolve) => {
        setTimeout(() => {
          self.registration.getNotifications({ tag: notifTag })
            .then((ns) => ns.forEach((n) => n.close()))
            .finally(resolve);
        }, 20000);
      });
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  if (e.action === 'done') return;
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
