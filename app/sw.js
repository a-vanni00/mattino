// Service worker: funziona offline e riceve le notifiche anche ad app chiusa.
const SHELL = "mattino-shell-v1";
const DATA = "mattino-data-v1";
const SHELL_FILES = ["./", "index.html", "app.css", "app.js", "config.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/badge-96.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => ![SHELL, DATA].includes(k)).map((k) => caches.delete(k))
  )).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (url.pathname.includes("/data/")) {
    // Dati: prima la rete, se non c'è campo l'ultima copia salvata.
    const key = url.origin + url.pathname; // senza ?t=… così la copia offline si ritrova
    e.respondWith(fetch(e.request, { cache: "no-store" }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(DATA).then((c) => c.put(key, copy)); }
      return res;
    }).catch(() => caches.match(key)));
    return;
  }
  if (url.origin === location.origin) {
    // Interfaccia: copia locale subito, aggiornata in background.
    e.respondWith(caches.match(e.request).then((hit) => {
      const net = fetch(e.request).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;
    }));
  }
});

self.addEventListener("push", (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { body: e.data && e.data.text() }; }
  const title = p.title || "Briefing del mattino";
  e.waitUntil(Promise.all([
    self.registration.showNotification(title, {
      body: p.body || "È pronto il briefing di oggi.",
      icon: "icons/icon-192.png",
      badge: "icons/badge-96.png",
      tag: "briefing-" + (p.date || ""),
      data: { url: p.url || "./" },
    }),
    // scarica già il briefing così all'apertura è istantaneo
    fetch("data/latest.json", { cache: "no-store" }).then((res) =>
      caches.open(DATA).then((c) => c.put(new URL("data/latest.json", self.registration.scope).href, res))
    ).catch(() => {}),
  ]));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || "./", self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope)) { c.postMessage("refresh"); return c.focus(); }
    }
    return self.clients.openWindow(target);
  }));
});
