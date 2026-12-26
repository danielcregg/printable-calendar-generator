// ----------------------------------------------------------------------------
// Tombstone service worker — NOT part of the app.
//
// This project was briefly shipped as an installable PWA. That layer has been
// removed; the project is now a plain static webpage. But deleting the old
// service worker from the repo does NOT remove it from browsers that already
// installed it — that worker keeps serving its cached (now stale) copy of the
// site forever. A 404 at this URL does not reliably evict it either.
//
// So this file deliberately exists to *uninstall* the old worker: when a
// browser that still has a registration checks this URL for an update, it gets
// this worker, which clears every cache (e.g. the old "printable-calendar-v75"),
// unregisters itself, and reloads any open tabs so they load the live site
// straight from the network. After that, no service worker remains.
//
// It is therefore self-retiring. Once you're confident every previously
// installed client has opened the site at least once (a few weeks is plenty),
// this file can be deleted. Do NOT grow it into a real service worker — the
// project is intentionally not a PWA.
// ----------------------------------------------------------------------------

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // Drop only this app's old caches: other apps share this origin.
    const cacheNames = (await caches.keys()).filter((name) => name.startsWith("printable-calendar"));
    await Promise.all(cacheNames.map((name) => caches.delete(name)));

    // Remove this registration so the site goes back to a plain webpage.
    await self.registration.unregister();

    // Reload open tabs so they re-fetch from the network, not the dead cache.
    const clients = await self.clients.matchAll({ type: "window" });
    for (const client of clients) {
      client.navigate(client.url);
    }
  })());
});
