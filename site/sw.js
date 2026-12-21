/* come-find-me SW v4 — network-first for page + code so upgrades land on
   the next load and HTML/JS can never mismatch from cache (FixAm v4
   pattern, 2026-12-21). Cache is only an offline fallback. Icons
   cache-first (they never change meaning). Cross-origin always network. */
var CACHE = "come-find-me-v4";
var ASSETS = ["./", "./index.html", "./style.css", "./app.js", "./geo.js", "./connection.js", "./icons.js", "./leaflet.js", "./leaflet.css", "./peerjs.min.js", "./qrcode.min.js", "./jsqr.min.js", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png", "./banner.png"];
self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(ASSETS.map(function (a) {
      return fetch(a, { cache: "no-cache" }).then(function (res) {
        if (res.ok) return c.put(a, res);
      }).catch(function () {});
    }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) {
      return k !== CACHE;
    }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET") return;
  var url = new URL(e.request.url);
  if (url.origin !== location.origin) return; /* live APIs/CDN always network */
  if (/\.(png|svg|jpe?g|webp|ico)$/.test(url.pathname)) {
    e.respondWith(caches.match(e.request).then(function (hit) {
      return hit || fetch(e.request).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        }
        return res;
      });
    }));
    return;
  }
  /* Network-first: fresh code every load, cache only when offline. */
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
    }
    return res;
  }).catch(function () {
    return caches.match(e.request).then(function (hit) {
      return hit || caches.match("./");
    });
  }));
});
