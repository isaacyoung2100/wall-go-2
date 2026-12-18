// 圍牆棋的 service worker：讓「加到主畫面」可以用，斷線時同一台與跟電腦下也能玩。
//
// - 頁面（navigation）：先走網路，拿到就更新快取；斷線才用快取的版本。新版部署後重新整理就會拿到。
// - assets/ 底下帶雜湊的檔案：內容永遠不變，直接用快取。
// - 圖示、manifest、Google 字型：先給快取，背景再更新。
// - 其他一律不經手：Firestore、Firebase SDK、WebSocket、自架伺服器的 /health。
const CACHE = 'wallgo-v1';
const ASSET_LIMIT = 40; // 每次部署會換一組雜湊檔名，舊的留太多就刪
const STATIC = /\.(?:png|webmanifest|ico|svg)$/;
const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 先把首頁和它引用的 JS/CSS 存起來，第一次造訪後馬上斷線也能開
    const res = await fetch('./', { cache: 'no-cache' });
    if (res.ok) {
      const html = await res.clone().text();
      await cache.put('./', res);
      const assets = [...new Set(html.match(/assets\/[\w.-]+\.(?:js|css)/g) || [])];
      await Promise.all(assets.map((a) => cache.add(a).catch(() => {})));
    }
    await cache.addAll(['manifest.webmanifest', 'icon-192.png']).catch(() => {});
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

async function trimAssets(cache) {
  const keys = (await cache.keys()).filter((r) => new URL(r.url).pathname.includes('/assets/'));
  for (const old of keys.slice(0, Math.max(0, keys.length - ASSET_LIMIT))) await cache.delete(old);
}

async function networkFirstPage(request) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request);
    if (res.ok) await cache.put('./', res.clone()); // ?room=XXXX 也是同一頁，統一存在 ./
    return res;
  } catch {
    return (await cache.match('./')) || Response.error();
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) { await cache.put(request, res.clone()); trimAssets(cache); }
  return res;
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(event.request);
  const update = fetch(event.request).then((res) => {
    if (res.ok || res.type === 'opaque') return cache.put(event.request, res.clone()).then(() => res);
    return res;
  });
  if (hit) { event.waitUntil(update.catch(() => {})); return hit; }
  return update;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    if (request.mode === 'navigate') return event.respondWith(networkFirstPage(request));
    if (url.pathname.includes('/assets/')) return event.respondWith(cacheFirst(request));
    if (STATIC.test(url.pathname)) return event.respondWith(staleWhileRevalidate(event));
    return; // /health、/ws 等交給網路
  }
  if (FONT_HOSTS.has(url.hostname)) event.respondWith(staleWhileRevalidate(event));
});
