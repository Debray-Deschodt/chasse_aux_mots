// Service worker — Chasse au mot
// Stratégie :
//  - Page (navigation) : network-first -> toujours la dernière version en ligne,
//    repli sur le cache uniquement si hors-ligne.
//  - Fichiers statiques (icônes, manifeste, dessins) : cache-first, complété par le réseau.
//  - Tout le reste (Montage, etc.) : le service worker n'y touche pas.
//  - /api/* : jamais mis en cache (état, scores, auth passent toujours par le réseau).
const CACHE = "cam-v11";   // à augmenter dès que animaux.js, decor.js ou une icône change
// ?v= : le même numéro que dans index.html, à augmenter en même temps. Une nouvelle page ne reçoit ainsi jamais les anciens dessins.
const SHELL = [
  "/", "/manifest.webmanifest", "/animaux.js?v=11", "/decor.js?v=11",
  "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("cam-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;                 // POST (scores, auth) -> réseau direct
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;       // ressources tierces -> on ne touche pas
  const page = req.mode === "navigate" && url.pathname === "/";
  if (!page && !SHELL.includes(url.pathname + url.search)) return;        // uniquement les fichiers du jeu (ni API, ni Montage)

  // Page : on tente le réseau d'abord, et on garde une copie pour le hors-ligne
  if (page) {
    e.respondWith(
      fetch(req, { cache: "no-store" })
        .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put("/", copy)); } return res; })
        .catch(() => caches.match("/").then((r) => r || caches.match(req)))
    );
    return;
  }

  // Statiques : cache d'abord, réseau en complément
  e.respondWith(
    caches.match(req).then((cached) =>
      cached ||
      fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; })
        .catch(() => cached)
    )
  );
});
