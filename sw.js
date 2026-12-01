// App-shell cache so the app opens offline. GitHub API calls are never cached here.
const CACHE = "octopus-inbox-v24";
const SHELL = ["./", "index.html", "app.js", "lib.js", "styles.css", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "vendor/editor.js", "vendor/wave.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== "octopus-inbox-fonts").map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Network first (so updates show up straight away), falling back to the cache offline.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Web font: cache-first so the app keeps its type offline.
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    e.respondWith(
      caches.open("octopus-inbox-fonts").then((c) =>
        c.match(e.request).then(
          (hit) =>
            hit ||
            fetch(e.request).then((res) => {
              if (res.ok || res.type === "opaque") c.put(e.request, res.clone());
              return res;
            }),
        ),
      ),
    );
    return;
  }
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    // no-cache: always revalidate with the server so new versions arrive immediately.
    fetch(e.request.url, { cache: "no-cache", credentials: "same-origin" })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("index.html"))),
  );
});
