/* Come Find Me service worker — app shell cache. Map tiles, routing and
   PeerJS signalling always go to the network. */
const CACHE = "come-find-me-v3";
const ASSETS = ["./", "./index.html", "./style.css", "./app.js", "./geo.js",
  "./connection.js",
  "./icons.js", "./leaflet.js", "./leaflet.css", "./peerjs.min.js",
  "./qrcode.min.js", "./jsqr.min.js", "./manifest.webmanifest", "./icon-192.png",
  "./icon-512.png", "./apple-touch-icon.png", "./banner.png"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
  ).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request))
  );
});
