const V = "salzol-v7", D = "salzol-data";
const SHELL = ["./", "index.html", "app.js?v=7", "app.css?v=7", "manifest.webmanifest", "icon-180.png", "icon-512.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== D).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== "GET") return;
  // versioned price data (?u=<update time>): cache first, it never changes for the same version
  if (u.pathname.includes("/data/") && u.searchParams.has("u")) {
    e.respondWith(caches.open(D).then(async ca => {
      const hit = await ca.match(e.request); if (hit) return hit;
      const r = await fetch(e.request);
      if (r.ok) {
        ca.put(e.request, r.clone());
        // drop older versions of the same file
        ca.keys().then(ks => ks.forEach(k => { const ku = new URL(k.url); if (ku.pathname === u.pathname && ku.search !== u.search) ca.delete(k); }));
      }
      return r;
    }));
    return;
  }
  // network first (fresh prices / app), fall back to cache when offline (e.g. inside the supermarket)
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(V).then(ca => ca.put(e.request, c)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
