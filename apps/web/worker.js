const VERSION = "__VERSION__";
const ASSETS = __FILES__;
const KEY = "ichat-shell-" + VERSION;
const LAZY = __LAZY__;
const marker = "/.shell-ready";
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const existing = (await caches.keys()).some((k) =>
        k.startsWith("ichat-shell-"),
      );
      if (existing) {
        try {
          await prepare();
          await self.skipWaiting();
        } catch {}
      }
    })(),
  );
});
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);
let preparing;
async function fetchAsset(url) {
  const req = new Request(url, {
    credentials: "include",
    cache: url.startsWith("/assets/") ? "default" : "reload",
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(req);
      if (response.ok) return response;
    } catch {
      if (attempt === 1) throw Error("asset unavailable");
    }
  }
  throw Error("asset unavailable");
}
async function prepare(port) {
  const cache = await caches.open(KEY);
  if (!(await cache.match(marker))) {
    let done = 0;
    let cursor = 0;
    const worker = async () => {
      while (cursor < ASSETS.length) {
        const url = ASSETS[cursor++];
        const response = await fetchAsset(url);
        if (url === "/" && !(await response.clone().text()).includes(VERSION))
          throw Error("shell version changed");
        await cache.put(url, response);
        done++;
        port?.postMessage({
          percent: Math.floor((done * 100) / ASSETS.length),
        });
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, ASSETS.length) }, worker),
    );
    await cache.put(marker, new Response(VERSION));
  }
  const old = (await caches.keys()).filter(
    (k) => k.startsWith("ichat-shell-") && k !== KEY,
  );
  for (const k of old.slice(0, -1)) await caches.delete(k);
}
self.addEventListener("message", (event) => {
  if (event.data?.type !== "prepare" || !event.ports[0]) return;
  const port = event.ports[0];
  preparing ||= prepare(port).finally(() => {
    preparing = undefined;
  });
  event.waitUntil(
    preparing.then(
      () => port.postMessage({ done: true }),
      () => port.postMessage({ error: true }),
    ),
  );
});
async function cached(request) {
  const names = [
    KEY,
    ...(await caches.keys())
      .filter((n) => n.startsWith("ichat-shell-") && n !== KEY)
      .reverse(),
  ];
  for (const name of names) {
    if (!(await caches.has(name))) continue;
    const c = await caches.open(name);
    if (await c.match(marker)) {
      const hit =
        (await c.match(request)) ||
        (await c.match(request, { ignoreSearch: true }));
      if (hit) return hit;
    }
  }
}
self.addEventListener("fetch", (event) => {
  const r = event.request,
    u = new URL(r.url);
  if (
    r.method !== "GET" ||
    u.origin !== self.location.origin ||
    u.pathname.startsWith("/api/")
  )
    return;
  if (
    r.mode === "navigate" &&
    ["/", "/push", "/install"].includes(u.pathname)
  ) {
    event.respondWith(
      (async () => {
        const hit = await cached("/");
        if (hit) return hit;
        try {
          return await fetch(r);
        } catch {
          return new Response("当前离线。请联网后从主屏幕首次启动。", {
            headers: { "Content-Type": "text/plain;charset=utf-8" },
          });
        }
      })(),
    );
    return;
  }
  if (u.pathname.startsWith("/assets/") || ASSETS.includes(u.pathname))
    event.respondWith((async () => {
      const hit=await cached(r);
      if(hit)return hit;
      const response=await fetch(r);
      if(response.ok && LAZY.includes(u.pathname) && await caches.has(KEY)) {
        const cache=await caches.open(KEY);
        if(await cache.match(marker))await cache.put(r,response.clone());
      }
      return response;
    })());
});
self.addEventListener("push", (event) => {
  let payload = { type: "test" };
  try {
    if (event.data) payload = event.data.json();
  } catch {}
  const isMessage = payload?.type === "message";
  event.waitUntil(
    self.registration.showNotification(payload?.title || "iChat", {
      body: isMessage ? payload?.body || "你有一条新消息" : "你有一条新通知",
      icon: "/icon-192.png",
      tag: isMessage ? "ichat-message" : "ichat-push-test",
      renotify: isMessage,
      data: { path: isMessage ? "/" : "/push" },
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetPath = event.notification.data?.path || "/";
  event.waitUntil(
    (async () => {
      const list = await clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const c of list) {
        const u = new URL(c.url);
        if (
          u.pathname === targetPath ||
          (targetPath === "/" &&
            u.origin === self.location.origin &&
            !u.pathname.startsWith("/admin"))
        ) {
          return c.focus();
        }
      }
      return clients.openWindow(targetPath);
    })(),
  );
});
