export const app = document.querySelector<HTMLElement>("#app")!;
export const q = (id: string) => document.getElementById(id)!;
let timer;
export function note(message: string) {
  const node = q("notice");
  node.textContent = message;
  node.classList.add("visible");
  clearTimeout(timer);
  timer = setTimeout(() => node.classList.remove("visible"), 4600);
}
export async function api(path: string, body?: object) {
  const headers = new Headers();
  if (body) headers.set("Content-Type", "application/json");
  if (path.startsWith("sms/") && standalone()) headers.set("X-iChat-Display-Mode", "standalone");
  const res = await fetch("/api/" + path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json();
  if (!res.ok)
    throw Object.assign(new Error(data.error || "请求失败"), {
      status: res.status,
    });
  return data;
}
export const icons = {
  search:'<circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>',
  mic:'<rect x="8.5" y="2" width="7" height="13" rx="3.5"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4m-3 0h6"/>',
  smile:'<circle cx="12" cy="12" r="9"/><path d="M8 14q4 5 8 0m-7-5h.1m5.8 0h.1"/>',
  phone:'<path d="m6 3 4 4-2 3q2 4 6 6l3-2 4 4q-1 4-5 3C10 20 4 14 3 8q-1-4 3-5Z"/>',
  video:'<rect x="2.5" y="5" width="13" height="14" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  dots:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  file:'<path d="M3 8V5h6l2 3h10v12H3Z"/>',
  chat: '<path d="M21 11.5a8.5 8.5 0 0 1-8.8 8.5 11 11 0 0 1-4.3-.8L3 21l1.4-5a8.5 8.5 0 1 1 16.6-4.5Z"/><path d="M8 11.5h.1m3.9 0h.1m3.9 0h.1"/>',
  users:
    '<circle cx="9" cy="8" r="3.3"/><path d="M2.7 20v-1.3a6.3 6.3 0 0 1 12.6 0V20m.5-15.1a3.4 3.4 0 0 1 0 6.4m1 3a5.7 5.7 0 0 1 4.5 5.6"/>',
  me: '<circle cx="12" cy="7.5" r="3.5"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0Z"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  bell: '<path d="M5 16c2-2 2-4 2-7a5 5 0 0 1 10 0c0 3 0 5 2 7l1 1H4Zm5 4a2.5 2.5 0 0 0 4 0"/>',
  down: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  send: '<path d="m3 10 18-7-6 18-4-8-8-3Z"/><path d="m11 13 10-10"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  camera: '<path d="M4 8a2 2 0 0 1 2-2h2l1.4-2h5.2L16 6h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><circle cx="12" cy="12.5" r="3.2"/>',
  explore: '<path d="M11.5 3.5c.6 4.8 3.2 7.4 8 8-4.8.6-7.4 3.2-8 8-.6-4.8-3.2-7.4-8-8 4.8-.6 7.4-3.2 8-8Z"/><path d="M19 3.5v3M17.5 5h3"/>',
  scan: '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M5 12h14"/>',
  keyboard: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M6.5 9.5h.1M10 9.5h.1M13.5 9.5h.1M17 9.5h.1M6.5 13h.1M17 13h.1M9 15.5h6"/>',
};
export function icon(key: string) {
  return (
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    icons[key] +
    "</svg>"
  );
}
export const avatar = (id: string) =>
  '<span class="avatar ' +
  (id === "lin" ? "apricot" : "sage") +
  '">' +
  (id === "lin" ? "林" : "余") +
  "</span>";
export const standalone = () =>
  matchMedia("(display-mode: standalone)").matches ||
  (navigator as any).standalone === true;
export const err = (e: any) => note(e?.message || "操作未完成，请重试");
export const fmt = (n: string | number) =>
  new Date(n).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
