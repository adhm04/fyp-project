/* Fynex service worker (served by app.py at /sw.js so it controls every page).

   Keeps the app shell (every page, the CSS, the JavaScript, Chart.js, the fonts and the icons) in a versioned
   cache, so the pages open without a connection. The data is not here: transactions, budgets, starting history,
   the balance and the savings goal are in IndexedDB on the device and work offline anyway.

     pages (navigations)   network first (the server's latest page), cached copy if offline or no answer in 3.5 s
     /static/...           cache first: the URLs carry ?v=<file time>, so a changed file is a new URL
     /api/...              network only, never cached. Offline: a 503 JSON answer { offline: true }, which the
                           pages show as "Forecast needs a connection to the Fynex server."

   The cache name is "fynex-<version>". app.py makes the version from the file list and the file times, so any
   change to the app installs a new service worker; when it starts it deletes every older "fynex-" cache. */
"use strict";

const VERSION = {{ version | tojson }};
const CACHE = "fynex-" + VERSION;
const PAGES = {{ pages | tojson }};
const SHELL = {{ shell | tojson }};
const PAGE_TIMEOUT_MS = 3500;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache: "reload" skips the browser's HTTP cache, so the new version is fetched from the server
    await cache.addAll([...PAGES, ...SHELL].map((url) => new Request(url, { cache: "reload" })));
    await self.skipWaiting();                       // pages load their files once, so the new version can start now
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("fynex-") && k !== CACHE).map((k) => caches.delete(k)));
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "version") event.source?.postMessage({ type: "version", version: VERSION, cache: CACHE });
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) { event.respondWith(api(req)); return; }
  if (req.method !== "GET") return;
  if (req.mode === "navigate") { event.respondWith(page(event, url)); return; }
  if (url.pathname.startsWith("/static/") || url.pathname === "/manifest.webmanifest") event.respondWith(asset(req));
});

/** Network only. When the server cannot be reached, answer like the API does, marked offline. */
async function api(req) {
  try {
    return await fetch(req);
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, offline: true, errors: ["Could not reach the Fynex server."] }),
      { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }
}

function timeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** Network first, so the server's latest page is shown; the cached copy when offline. Cached by path
 *  (/forecast?tab=goal uses the /forecast copy). */
async function page(event, url) {
  const cache = await caches.open(CACHE);
  const key = url.pathname;
  const network = (async () => (await event.preloadResponse) || fetch(event.request))();
  const save = network.then((res) => {
    if (res.ok && res.type === "basic" && PAGES.includes(key)) return cache.put(key, res.clone());
  }).catch(() => {});
  event.waitUntil(save);                                  // a late answer still refreshes the cached copy
  try {
    return await timeout(network, PAGE_TIMEOUT_MS);
  } catch (e) {
    const hit = await cache.match(key);
    if (hit) return hit;
    return offlinePage();
  }
}

/** Cache first: the ?v= URLs never change content. An older copy of the same file is used if offline. */
async function asset(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok && res.type === "basic") cache.put(req, res.clone());
    return res;
  } catch (e) {
    const old = await cache.match(req, { ignoreSearch: true });
    if (old) return old;
    throw e;
  }
}

function offlinePage() {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline · Fynex</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#F5F7FA;color:#0F1B2D}
main{max-width:420px;padding:24px}a{color:#1E4FD8;font-weight:600}</style></head>
<body><main><h1>This page is not available offline</h1>
<p>Fynex has not saved a copy of this page yet. Your transactions and budgets are still on this device.</p>
<p><a href="/">Open Home</a></p></main></body></html>`;
  return new Response(html, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
}
