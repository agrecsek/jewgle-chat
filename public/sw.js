const cacheName = 'jewgle-shell-v3'
const shell = ['/offline.html', '/manifest.webmanifest', '/jewgle.png', '/jewgle-unread.png', '/message-chime.wav', '/icon-192.png', '/icon-512.png']
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)))
})
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('jewgle-shell-') && key !== cacheName).map(key => caches.delete(key)))))
})
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.search) return
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(fetch(event.request).catch(() => caches.match('/offline.html')))
    return
  }
  if (!shell.includes(url.pathname) && !/^\/assets\/[\w.-]+\.(js|css|woff2|mjs)$/.test(url.pathname)) return
  event.respondWith(caches.open(cacheName).then(async cache => {
    const cached = await cache.match(event.request)
    if (cached) return cached
    const response = await fetch(event.request)
    if (response.ok && !response.redirected && response.type !== 'opaque') await cache.put(event.request, response.clone())
    return response
  }))
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(clients => {
    const chat = clients.find(client => new URL(client.url).origin === self.location.origin)
    return chat ? chat.focus() : self.clients.openWindow('/')
  }))
})
