/*
 * Keeps the installed app opening at once, and saying something useful when the Mac is asleep.
 * Router data (/api/) is never stored. __BUILD__ changes with every build, which is how an installed app learns of a new one.
 */
const CACHE = 'bawaba-__BUILD__'

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.add('./')).then(() => self.skipWaiting())))
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())))

const keep = (key, res) => { if (res.status === 200) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(key, copy)) } return res }
self.addEventListener('fetch', (e) => {
  const { request } = e, url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/api/') || url.pathname.endsWith('.crt')) return
  if (request.mode === 'navigate') {
    // Fresh page when the Mac answers in time, the stored one when it does not.
    const late = new Promise((_, no) => setTimeout(no, 3000))
    // Asked for by address: passing the navigation itself on carries the site the link was on, and Bawaba refuses other sites.
    const page = () => fetch(request.url, { credentials: 'same-origin' })
    e.respondWith(Promise.race([page(), late]).then((r) => (r.ok ? keep('./', r) : Promise.reject(r))).catch(() => caches.match('./').then((hit) => hit || page())))
  } else if (url.pathname.includes('/assets/')) {
    e.respondWith(caches.match(request).then((hit) => hit || fetch(request).then((r) => keep(request, r))))
  }
})

self.addEventListener('push', (e) => {
  const { title = 'Bawaba', body = '', url = '#/home', tag } = e.data ? e.data.json() : {}
  e.waitUntil(self.registration.showNotification(title, { body, tag, dir: 'auto', icon: 'icon-192.png', badge: 'badge.png', data: { url } }))
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = new URL(e.notification.data.url, self.registration.scope).href
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(([open]) => (open ? open.focus().then(() => open.navigate(url)).catch(() => self.clients.openWindow(url)) : self.clients.openWindow(url))))
})
