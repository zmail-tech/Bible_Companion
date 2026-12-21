const CACHE_NAME = "bible-companion-v19";
const STATIC_ASSETS = [
  "./",
  "./index.html",
  "./css/app.css?v=19",
  "./js/app.js?v=19",
  "./js/bible.js?v=19",
  "./js/settings.js?v=19",
  "./js/api.js?v=19",
  "./manifest.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS);
    }).catch(() => {
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
    })
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Never intercept or cache API traffic (auth, state, AI proxy)
  if (url.pathname.startsWith("/api/") || url.pathname.includes("/chat/completions")) {
    return;
  }

  event.respondWith(
    // Revalidate static assets so a cached HTML/JS pair cannot come from
    // different application versions. Fall back to the cache only offline.
    fetch(event.request).then((response) => {
      if (!response || response.status !== 200 || response.type !== "basic") {
        return response;
      }

      const responseToCache = response.clone();
      caches.open(CACHE_NAME).then((cache) => {
        cache.put(event.request, responseToCache);
      });

      return response;
    }).catch(() => {
      return caches.match(event.request).then((cached) => {
        return cached || caches.match("./index.html");
      });
    })
  );
});
