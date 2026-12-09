import { app, q, icon, avatar, api, err, note, fmt } from "./ui";
import { change, clearLocal, mergePage, read, deviceWrite } from "./store";
import { prepareSendTone, playSendTone } from "./send-tone";
import { people, peerOf, phrases } from "../../packages/shared/demo.js";

type Connection = {
  socket: WebSocket;
  pending: Set<string>;
  syncingSince: number;
  again: boolean;
};

export async function chat(s: any) {
  const peer = peerOf(s.account);
  let soundEnabled = (await read("meta", "sendSound")) !== false;
  const awaitingSound = new Set<string>();
  let tab = "messages",
    mobileOpen = false,
    state = "连接中",
    connection: Connection | undefined,
    attempt = 0,
    opening = false,
    backoff = 700,
    retry,
    retired = false;
  let model = [],
    shown = 45;
  const narrow = matchMedia("(max-width:760px)");
  app.innerHTML =
    '<section class="workspace"><aside><div class="listhead"><div><h1 id="sectionTitle">消息</h1></div><button id="more" class="icon" aria-label="更多操作">' +
    icon("plus") +
    '</button></div><div id="menu" hidden><a href="/push">推送检测</a><a href="/install">安装指南</a></div><div id="list"></div><nav class="tabs" aria-label="主导航">' +
    [
      ["messages", "chat", "消息"],
      ["contacts", "users", "联系人"],
      ["profile", "me", "我的"],
    ]
      .map(
        ([id, i, label]) =>
          '<button id="' +
          id +
          '">' +
          icon(i) +
          "<span>" +
          label +
          "</span></button>",
      )
      .join("") +
    '</nav></aside><article class="conversation"><div class="chathead"><button id="goBack" class="icon" aria-label="返回消息">' +
    icon("back") +
    "</button>" +
    avatar(peer) +
    "<div><h2>" +
    people[peer] +
    '</h2><small id="conn">连接中</small></div><span class="demoTag">非安全演示</span></div><div class="chatbody" id="history" aria-label="聊天记录"></div><form class="composer" id="composer"><label for="phrase">合成测试短句</label><div><select id="phrase">' +
    phrases
      .map((p, i) => '<option value="' + i + '">' + p + "</option>")
      .join("") +
    '</select><button class="primary" aria-label="发送">' +
    icon("send") +
    "发送</button></div></form></article></section>";
  const layout = app.querySelector(".workspace")!;
  const live = (c: Connection) =>
    !retired && connection === c && c.socket.readyState === WebSocket.OPEN;
  function status(text: string) {
    state = text;
    q("conn").textContent = state;
  }
  const active = () =>
    !document.hidden && tab === "messages" && (!narrow.matches || mobileOpen);
  function renderList() {
    q("menu").hidden = true;
    const list = q("list");
    const titles = { messages: "消息", contacts: "联系人", profile: "我的" };
    q("sectionTitle").textContent = titles[tab];
    for (const id of Object.keys(titles))
      q(id).setAttribute("aria-current", String(tab === id));
    if (tab === "profile") {
      if (q("sendSound")) return;
      list.innerHTML =
        '<div class="profile">' +
        avatar(s.account) +
        "<h2>" +
        people[s.account] +
        '</h2></div><div class="settings"><label for="sendSound"><input id="sendSound" type="checkbox">发送提示音</label><a href="/push">' +
        icon("bell") +
        '推送设置</a><a href="/install">' +
        icon("down") +
        '安装与离线</a><button id="logout">' +
        icon("me") +
        '退出并清除本机记录</button></div>';
      const sound = q("sendSound") as HTMLInputElement;
      sound.checked = soundEnabled;
      sound.onchange = () => {
        soundEnabled = sound.checked;
        if (!soundEnabled) awaitingSound.clear();
        deviceWrite(s.device, (t) =>
          t.objectStore("meta").put(soundEnabled, "sendSound"),
        ).catch(err);
      };
      q("logout").onclick = async () => {
        try {
          await api("logout", {});
          await leave();
        } catch {
          note("请联网后退出，以便撤销服务器会话");
        }
      };
      return;
    }
    const unread = model.filter((m) => m.unread).length;
    list.innerHTML =
      '<div class="listlabel">' +
      (tab === "contacts" ? "测试联系人" : "最近会话") +
      '</div><button class="person" id="peer">' +
      avatar(peer) +
      "<span><strong>" +
      people[peer] +
      '</strong><small id="preview"></small></span>' +
      (unread ? '<b class="count">' + unread + "</b>" : "") +
      "</button>";
    q("preview").textContent =
      tab === "contacts"
        ? "虚构测试账号"
        : model.length
          ? phrases[model.at(-1).code]
          : "";
    q("peer").onclick = () => {
      tab = "messages";
      mobileOpen = true;
      layout.classList.add("opened");
      renderList();
      refresh().catch(err);
    };
  }
  function draw() {
    const hist = q("history"),
      nearBottom = hist.scrollHeight - hist.scrollTop - hist.clientHeight < 80;
    hist.replaceChildren();
    if (!model.length)
      hist.innerHTML =
        '<div class="empty"><div>' +
        icon("chat") +
        "</div><h3>和" +
        people[peer] +
        "的对话</h3></div>";
    if (model.length > shown) {
      const b = document.createElement("button");
      b.className = "older";
      b.textContent = "查看更早消息";
      b.onclick = () => {
        shown += 45;
        draw();
      };
      hist.append(b);
    }
    let date = "";
    for (const m of model.slice(-shown)) {
      const day = new Date(m.created).toLocaleDateString("zh-CN");
      if (day !== date) {
        const d = document.createElement("div");
        d.className = "date";
        d.textContent = day;
        hist.append(d);
        date = day;
      }
      const mine = m.sender === s.account,
        row = document.createElement("div");
      row.className = "message " + (mine ? "out" : "in");
      row.innerHTML = '<div class="text"></div><small></small>';
      row.firstElementChild!.textContent = phrases[m.code];
      row.lastElementChild!.textContent =
        fmt(m.created) +
        (mine
          ? " · " +
            ({
              queued: "待发送",
              stored: "已发送",
              delivered: "已送达",
              expired: "已过期",
            }[m.status] || "")
          : "");
      hist.append(row);
    }
    if (nearBottom) hist.scrollTop = hist.scrollHeight;
  }
  let viewChain = Promise.resolve();
  function refresh() {
    viewChain = viewChain
      .catch(() => {})
      .then(async () => {
        if (retired) return;
        const items = (await read("messages")) || [];
        model = items.sort(
          (a, b) => Date.parse(a.created) - Date.parse(b.created),
        );
        // Both a live receipt and a reconnect sync can confirm the same message.
        let confirmed = false;
        for (const m of model) {
          if (!awaitingSound.size) break;
          if (m.status !== "queued" && awaitingSound.delete(m.id)) {
            if (m.status === "stored" || m.status === "delivered")
              confirmed = true;
          }
        }
        if (confirmed && soundEnabled) {
          try {
            playSendTone();
          } catch {
            /* Audio is optional. */
          }
        }
        if (active()) {
          const unread = model.filter((m) => m.unread);
          if (unread.length)
            await deviceWrite(s.device, (t) => {
              const store = t.objectStore("messages");
              for (const m of unread) {
                m.unread = false;
                const r = store.get(m.id);
                r.onsuccess = () => {
                  if (r.result) store.put({ ...r.result, unread: false });
                };
              }
            });
        }
        try {
          const n = model.filter((m) => m.unread).length;
          if (n) await (navigator as any).setAppBadge?.(n);
          else await (navigator as any).clearAppBadge?.();
        } catch {}
        draw();
        renderList();
      });
    return viewChain;
  }
  async function leave() {
    if (retired) return;
    retired = true;
    clearTimeout(retry);
    clearInterval(catchUp);
    disconnect();
    await clearLocal(s.device);
    location.replace("/");
  }
  for (const id of ["messages", "contacts", "profile"])
    q(id).onclick = () => {
      tab = id;
      mobileOpen = false;
      layout.classList.remove("opened");
      refresh().catch(err);
    };
  q("goBack").onclick = () => {
    mobileOpen = false;
    layout.classList.remove("opened");
    renderList();
  };
  q("more").onclick = () => {
    q("menu").hidden = !q("menu").hidden;
  };
  const send = (c: Connection, obj: object) => {
    if (live(c)) c.socket.send(JSON.stringify(obj));
  };
  async function sync(c: Connection) {
    if (!live(c)) return;
    if (c.syncingSince) {
      if (Date.now() - c.syncingSince > 15000) c.socket.close();
      c.again = true;
      return;
    }
    c.syncingSince = Date.now();
    send(c, { type: "sync", after: (await read("meta", "cursor")) || 0 });
  }
  async function flush(c = connection) {
    if (!c || !live(c)) return;
    for (const m of (await read("messages")) || []) {
      if (!live(c)) return;
      if (m.status === "queued" && !c.pending.has(m.id) && c.pending.size < 8) {
        if (Date.now() - Date.parse(m.created) > 7 * 86400000) {
          await change(s.device, m.id, (v) => ({ ...v, status: "expired" }));
          continue;
        }
        c.pending.add(m.id);
        send(c, { type: "send", id: m.id, code: m.code });
      }
      if (m.status === "stored" && m.sender !== s.account)
        send(c, { type: "ack", id: m.id });
    }
  }
  q("composer").onsubmit = async (e) => {
    e.preventDefault();
    if (soundEnabled) prepareSendTone();
    try {
      if ((await read("meta", "identity"))?.device !== s.device) return leave();
      const id = crypto.randomUUID(),
        code = Number((q("phrase") as HTMLSelectElement).value);
      await change(s.device, id, () => ({
        id,
        code,
        sender: s.account,
        created: new Date().toISOString(),
        status: "queued",
        unread: false,
      }));
      if (soundEnabled) awaitingSound.add(id);
      await refresh();
      await flush();
    } catch (e) {
      err(e);
    }
  };
  async function connect() {
    if (retired || opening || (connection && connection.socket.readyState < 2))
      return;
    if (!navigator.onLine) {
      status("离线 · 消息将排队");
      return;
    }
    const ticket = ++attempt;
    opening = true;
    try {
      const actual = await api("session");
      if (retired || ticket !== attempt) return;
      if (actual.device !== s.device) return leave();
    } catch (e) {
      if (retired || ticket !== attempt) return;
      if (e.status === 401) return leave();
      status("等待重连");
      schedule();
      return;
    } finally {
      if (ticket === attempt) opening = false;
    }
    if (retired) return;
    const socket = new WebSocket(
      location.origin.replace(/^http/, "ws") + "/ws",
    );
    const c: Connection = {
      socket,
      syncingSince: 0,
      again: false,
      pending: new Set(),
    };
    connection = c;
    let frames = Promise.resolve();
    socket.onmessage = (e) => {
      frames = frames
        .then(async () => {
          if (!live(c)) return;
          const m = JSON.parse(e.data);
          if (m.type === "ready") {
            if (m.device !== s.device) return leave();
            backoff = 700;
            status("已连接");
            await sync(c);
            await flush(c);
          }
          if (m.type === "changed") await sync(c);
          if (m.type === "stored") {
            c.pending.delete(m.id);
            await change(
              s.device,
              m.id,
              (v) =>
                v && {
                  ...v,
                  status:
                    m.delivered || v.status === "delivered"
                      ? "delivered"
                      : "stored",
                },
            );
            await refresh();
            await flush(c);
          }
          if (m.type === "page") {
            await mergePage(m.rows, s.account, s.device);
            for (const row of m.rows)
              if (row.code !== null && row.sender !== s.account)
                send(c, { type: "ack", id: row.id });
            c.syncingSince = 0;
            await refresh();
            if (c.again || m.more) {
              c.again = false;
              await sync(c);
            }
          }
        })
        .catch((e) => {
          err(e);
          socket.close();
        });
    };
    socket.onclose = (e) => {
      if (connection !== c || retired) return;
      connection = undefined;
      if (e.code === 4001) {
        leave();
        return;
      }
      status(navigator.onLine ? "等待重连" : "离线 · 消息将排队");
      schedule();
    };
  }
  function schedule() {
    clearTimeout(retry);
    if (retired || !navigator.onLine) return;
    retry = setTimeout(
      () => connect().catch(err),
      backoff + Math.random() * 200,
    );
    backoff = Math.min(backoff * 2, 15000);
  }
  function disconnect() {
    attempt++;
    opening = false;
    clearTimeout(retry);
    const previous = connection;
    connection = undefined;
    previous?.socket.close();
  }
  window.addEventListener("offline", () => {
    disconnect();
    status("离线 · 消息将排队");
  });
  window.addEventListener("online", () => {
    clearTimeout(retry);
    connect().catch(err);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refresh().catch(err);
      if (connection && live(connection)) sync(connection).catch(err);
      else connect().catch(err);
    }
  });
  narrow.addEventListener("change", () => refresh().catch(err));
  const catchUp = window.setInterval(() => {
    if (!document.hidden && connection && live(connection))
      sync(connection).catch(err);
  }, 8000);
  await refresh();
  connect().catch(err);
}
