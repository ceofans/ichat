export function pagePolicy(path, origin, relays = []) {
  if (path === "/landing/visits-v1.html") {
    return `sandbox allow-scripts; default-src 'none'; script-src 'sha256-zgt8My7UBL/DDw/afhJeKJkI30jfNJ0phwrnvkuVB6U=' https://hm.baidu.com/hm.js; img-src https://hm.baidu.com/hm.gif; connect-src https://hm.baidu.com/hm.gif; frame-ancestors ${origin}; form-action 'none'; base-uri 'none'`;
  }
  const connections = new Set(["'self'", origin.replace(/^http/, "ws")]);
  for (const value of relays) {
    let url;
    try { url = new URL(value); } catch { continue; }
    if (url.protocol !== "https:" || url.origin !== value) continue;
    connections.add(url.origin);
    connections.add(url.origin.replace(/^https:/, "wss:"));
  }
  return `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; connect-src ${[...connections].join(" ")}; worker-src 'self'; manifest-src 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
}
