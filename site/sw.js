// shows the messages our server sends, and opens the payment when one is tapped
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  const n = e.data?.json() ?? {}
  if (!n.title) return
  e.waitUntil(
    self.registration.showNotification(n.title, {
      body: n.body,
      icon: n.tone === 'careful' ? '/img/icon-careful.png' : '/img/icon-192.png',
      tag: n.url,
      requireInteraction: n.tone === 'careful',
      data: { url: n.url },
    }),
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = e.notification.data?.url
  if (url) e.waitUntil(self.clients.openWindow(url))
})
