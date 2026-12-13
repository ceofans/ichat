import { app, api, err, fmt, icon, note, q } from "./ui";
import { worker } from "./main";
import { panel, safeText as esc } from "./panel";
import { read, clearLocal, clearSession, deviceWrite } from "./store";
import {
  mailbox,
  memberName,
  roomName,
  type Mailbox,
  type Room,
  type Body,
} from "./mailbox";
import { friendRequests, groupPanel, invitePanel, roomDetails, scanPanel } from "./contacts";
import { bindHoldVoice, warmMicPermission } from "./voice";
import { prepareSendTone, playSendTone } from "./send-tone";
import { people, phrases } from "../../packages/shared/demo.js";

export async function workspace(s: any) {
  const demo = Object.hasOwn(people, s.account);
  app.innerHTML = `<section class="workspace"><aside><div class="listhead"><h1 id="sectionTitle">消息</h1>
    <div class="head-actions"><button class="icon" id="search-room" aria-label="搜索会话">${icon("search")}</button>
    <button class="icon" id="more" aria-label="更多操作" aria-expanded="false">${icon("plus")}</button></div></div>
    <div id="menu" hidden><button data-action="group">${icon("users")}发起群聊</button><button data-action="friend">${icon("me")}添加好友</button><button data-action="scan">${icon("scan")}扫一扫</button><button data-action="file">${icon("file")}文件直传</button></div>
    <div id="filter" hidden><label class="sr-only" for="search-input">搜索会话或联系人</label><input id="search-input" type="search" placeholder="搜索会话或联系人"></div>
    <input id="avatar-file" type="file" accept="image/*" hidden>
    <div id="list"></div><nav class="tabs" aria-label="主导航">${[
      ["messages", "chat", "消息"],
      ["contacts", "users", "通讯录"],
      ["discover", "explore", "发现"],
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
      .join("")}</nav></aside>
    <article class="conversation"><div class="chathead"><button class="icon" id="goBack" aria-label="返回消息">${icon("back")}</button>
    <button class="head-name" id="room-details" aria-label="会话详情"><span id="room-title">消息</span><small id="conn" role="status">正在联机…</small></button>
    <div class="head-actions"><button class="icon" id="call" aria-label="语音通话">${icon("phone")}</button><button class="icon" id="video" aria-label="视频通话">${icon("video")}</button></div></div>
    <div class="chatbody" id="history" aria-label="聊天记录" role="region"></div>
    <div class="drop-overlay" id="drop-overlay" hidden aria-hidden="true">
      <div class="drop-card">${icon("file")}<strong id="drop-label">松开鼠标发送文件</strong><small>10 MB 内端到端加密传输，大于 10 MB 走点对点直传</small></div>
    </div>
    <form class="composer" id="composer"><div class="composer-row"><button type="button" class="icon" id="voice" aria-label="语音输入">${icon("mic")}</button>
    <div class="draft-wrap" id="draft-wrap"><label class="sr-only" for="draft">消息内容</label><textarea id="draft" rows="1" maxlength="2000" enterkeyhint="send" placeholder="输入消息…"></textarea></div>
    <button type="button" class="hold-voice" id="hold-voice" hidden>按住 说话</button>
    <button type="button" class="icon" id="emoji" aria-label="表情">${icon("smile")}</button><button class="icon" type="button" id="attach" aria-label="聊天工具">${icon("plus")}</button><button id="send" class="primary" aria-label="发送" hidden>发送</button></div>
    </form></article></section>`;
  const layout = app.querySelector(".workspace")!,
    draft = q("draft") as HTMLTextAreaElement,
    form = q("composer") as HTMLFormElement;
  const narrow = matchMedia("(max-width:760px)"),
    drafts = new Map<string, string>();
  let box: Mailbox,
    activeId = "",
    tab = "messages",
    mobile = false,
    voiceMode = false,
    lastList = "",
    lastHistory = "",
    historyEnd = 0,
    historyRoom = "",
    stickBottom = true,
    waiting = false,
    retired = false;
  const scrollToBottom = () => {
    const h = q("history");
    h.scrollTop = h.scrollHeight;
    requestAnimationFrame(() => {
      h.scrollTop = h.scrollHeight;
      requestAnimationFrame(() => {
        h.scrollTop = h.scrollHeight;
      });
    });
  };
  let sound = (await read("meta", "sendSound")) !== false;
  let pushOn = false;
  const pushSupported =
    !!worker() && "PushManager" in window && "Notification" in window;
  async function syncPush(interactive = false) {
    if (!pushSupported) return;
    if (!interactive && Notification.permission !== "granted") {
      pushOn = false;
      return;
    }
    if (interactive && Notification.permission !== "granted") {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        pushOn = false;
        throw Error("未获得通知权限，请在系统设置中开启 iChat 通知");
      }
    }
    const sw = await worker()!;
    const info = await api("push/status");
    let sub = await sw.pushManager.getSubscription();
    if (!sub) {
      const key = Uint8Array.from(
        atob(info.publicKey.replace(/-/g, "+").replace(/_/g, "/")),
        (c) => c.charCodeAt(0),
      );
      sub = await sw.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      });
    }
    await api("push/subscribe", sub.toJSON());
    pushOn = true;
  }
  const laterSound = () => {
    if (sound)
      try {
        playSendTone();
      } catch {}
  };
  const old = demo ? ((await read("messages")) || []).filter(
    (m) => !m.room && Number.isInteger(m.code),
  ) : [];
  const name = (room: Room) => roomName(room, s.account),
    active = () => box?.rooms.find((r) => r.id === activeId);
  const urls = new Map<string, string>();
  const blobs = new Map<string, Blob>();
  const avatarUrls = new Map<string, string>();
  const voicePlayer = new Audio();
  let playingVoiceId = "";
  const syncPlayingVoice = () => {
    for (const el of q("history").querySelectorAll<HTMLElement>(
      ".voice-btn[data-mid]",
    )) {
      el.classList.toggle("is-playing", el.dataset.mid === playingVoiceId);
    }
  };
  const stopVoice = () => {
    voicePlayer.pause();
    playingVoiceId = "";
    syncPlayingVoice();
  };
  voicePlayer.addEventListener("ended", stopVoice);
  voicePlayer.addEventListener("error", () => {
    if (playingVoiceId) {
      stopVoice();
      note("语音播放失败，请重试");
    }
  });
  const voiceWaveSvg =
    '<svg class="voice-wave" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">' +
    '<circle class="vw-1" cx="5.2" cy="10" r="1.2" fill="currentColor" stroke="none"/>' +
    '<path class="vw-2" d="M8.6 7.1a4.2 4.2 0 0 1 0 5.8"/>' +
    '<path class="vw-3" d="M11.8 4.4a8 8 0 0 1 0 11.2"/>' +
    "</svg>";
  const voiceWidthClass = (sec: number) =>
    sec <= 3
      ? "voice-w1"
      : sec <= 8
        ? "voice-w2"
        : sec <= 15
          ? "voice-w3"
          : sec <= 22
            ? "voice-w4"
            : "voice-w5";
  function avatarBlobUrl(dataUrl?: string | null) {
    if (!dataUrl) return "";
    const hit = avatarUrls.get(dataUrl);
    if (hit) return hit;
    const match = /^data:(image\/(?:jpeg|webp|png));base64,([A-Za-z0-9+/]+=*)$/.exec(
      dataUrl,
    );
    if (!match) return "";
    const bytes = Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: match[1] }));
    avatarUrls.set(dataUrl, url);
    return url;
  }
  const av = (label: string, group = false, image?: string | null) => {
    const src = !group ? avatarBlobUrl(image) : "";
    return (
      '<span aria-hidden="true" class="room-avatar ' +
      (group ? "group-avatar" : src ? "photo-avatar" : "") +
      '">' +
      (group
        ? icon("users")
        : src
          ? '<img src="' + esc(src) + '" alt="">'
          : esc(Array.from(label)[0] || "聊")) +
      "</span>"
    );
  };
  const recent = (room: Room) =>
    box.latest(room.id);
  function formatBytes(n: number) {
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(2) + " MB";
  }
  function isImageMime(mime: string) {
    return /^image\/(jpeg|png|webp|gif)$/i.test(mime);
  }
  function fileTag(name: string) {
    const ext = (name.split(".").pop() || "").toLowerCase();
    if (ext === "pdf") return { label: "PDF", cls: "tag-pdf" };
    if (["xls", "xlsx", "csv"].includes(ext)) return { label: "XLS", cls: "tag-xls" };
    if (["doc", "docx"].includes(ext)) return { label: "DOC", cls: "tag-doc" };
    if (["ppt", "pptx"].includes(ext)) return { label: "PPT", cls: "tag-ppt" };
    if (["zip", "rar", "7z", "tar", "gz"].includes(ext))
      return { label: "ZIP", cls: "tag-zip" };
    return { label: (ext || "FILE").slice(0, 4).toUpperCase(), cls: "tag-file" };
  }
  function canPreviewFile(name: string, mime: string) {
    const ext = (name.split(".").pop() || "").toLowerCase();
    const m = (mime || "").toLowerCase();
    return (
      [
        "pdf",
        "docx",
        "xlsx",
        "xls",
        "csv",
        "tsv",
        "txt",
        "md",
        "markdown",
        "log",
        "json",
        "xml",
        "yml",
        "yaml",
        "ini",
        "conf",
        "cfg",
        "env",
        "js",
        "mjs",
        "cjs",
        "ts",
        "tsx",
        "jsx",
        "css",
        "scss",
        "less",
        "html",
        "htm",
        "py",
        "go",
        "rs",
        "java",
        "c",
        "cpp",
        "h",
        "hpp",
        "sh",
        "bat",
        "ps1",
        "sql",
        "toml",
        "mp4",
        "webm",
        "mov",
        "m4v",
        "ogv",
        "mp3",
        "m4a",
        "wav",
        "ogg",
        "aac",
        "flac",
      ].includes(ext) ||
      m === "application/pdf" ||
      m === "application/json" ||
      m.startsWith("text/") ||
      m.startsWith("video/") ||
      m.startsWith("audio/") ||
      m ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      m ===
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
      m === "application/vnd.ms-excel"
    );
  }
  function summary(m: any, b = m && box.body(m.id)) {
    if (!m) return "";
    if (b?.kind === "text") return b.text;
    if (b?.kind === "voice") return "[语音] " + b.seconds + " 秒";
    if (b?.kind === "file")
      return isImageMime(b.mime) ? "[图片]" : "[文件] " + b.name;
    return "当前设备无法解密";
  }
  function setVoiceMode(on: boolean) {
    voiceMode = on;
    q("draft-wrap").hidden = on;
    q("hold-voice").hidden = !on;
    q("voice").innerHTML = icon(on ? "keyboard" : "mic");
    q("voice").setAttribute("aria-label", on ? "切换键盘输入" : "语音输入");
    if (on) {
      draft.blur();
      q("send").hidden = true;
      q("attach").hidden = false;
      void warmMicPermission();
    } else {
      updateDraft();
      draft.focus();
    }
  }
  function updateDraft() {
    if (voiceMode) return;
    const has = !!draft.value.trim();
    q("send").hidden = !has;
    q("attach").hidden = has;
    (q("send") as HTMLButtonElement).disabled = waiting || !active();
    drafts.set(activeId, draft.value);
    draft.rows = Math.min(4, Math.max(1, draft.value.split("\n").length));
  }
  function insert(value: string) {
    if (!active()) return;
    const a = draft.selectionStart ?? draft.value.length,
      b = draft.selectionEnd ?? a;
    if (draft.value.length - b + a + value.length > 2000) {
      note("文字最多 2000 字");
      return;
    }
    draft.setRangeText(value, a, b, "end");
    updateDraft();
    setTimeout(() => draft.focus(), 0);
  }
  async function renderHistory(room?: Room) {
    const area = q("history");
    if (historyRoom !== activeId) {
      historyRoom = activeId;
      historyEnd = 0;
      area.replaceChildren();
      stickBottom = true;
    }
    const list = room ? box.timeline(room.id)?.messages || [] : [];
    const combined = demo && room?.direct && old.length
      ? [...old, ...list].sort((a, b) => a.created.localeCompare(b.created))
      : list;
    const end = Math.min(combined.length, historyEnd || combined.length);
    const visible = combined.slice(Math.max(0, end - 45), end);
    const signature = JSON.stringify([
      room?.id, historyEnd, visible.map((x) => [x.id, x.status]),
    ]);
    if (signature === lastHistory) return;
    lastHistory = signature;
    const atEnd = !historyEnd && (stickBottom || area.scrollHeight === 0 ||
      area.scrollHeight - area.scrollTop - area.clientHeight < 120);
    let bodies: Map<string, Body>;
    try {
      bodies = await box.page(visible.filter((m) => m.room).map((m) => m.id));
    } catch (error) {
      if (lastHistory === signature) lastHistory = "";
      throw error;
    }
    if (lastHistory !== signature || retired) return;
    const keep = new Set<string>();
    for (const [id, body] of bodies) {
      if (body.kind === "file") keep.add(body.blobId);
      if (body.kind === "voice") keep.add(id);
    }
    for (const [id, url] of urls) {
      if (keep.has(id) || id === playingVoiceId || document.querySelector("dialog[open]")) continue;
      URL.revokeObjectURL(url);
      urls.delete(id);
      blobs.delete(id);
    }
    if (combined.length === 0) {
      if (!room) {
        area.innerHTML = `<div class="chat-blank"><img src="/icon.svg" width="56" height="56" alt=""><strong>暂无选中的会话</strong></div>`;
      } else {
        const empty = document.createElement("div");
        empty.className = "date";
        empty.textContent = "开始对话";
        area.replaceChildren(empty);
      }
      return;
    }
    const frag = document.createDocumentFragment();
    if (end > 45) {
      const more = document.createElement("button");
      more.className = "older";
      more.textContent = "查看更早消息";
      more.onclick = () => {
        stickBottom = false;
        historyEnd = end - 45;
        paint();
      };
      frag.append(more);
    }
    let date = "";
    for (const m of visible) {
      const day = new Date(m.created).toLocaleDateString("zh-CN");
      if (day !== date) {
        date = day;
        const d = document.createElement("div");
        d.className = "date";
        d.textContent = day;
        frag.append(d);
      }
      const mine = m.sender === s.account,
        b = bodies.get(m.id),
        row = document.createElement("div");
      row.className = "message " + (mine ? "out" : "in");
      if (!mine && !room?.direct) {
        const n = document.createElement("small");
        const member = room?.members.find((x) => x.account === m.sender);
        n.textContent = member ? memberName(member) : "群成员";
        row.append(n);
      }
      const bubble = document.createElement("div");
      bubble.className = "text";
      if (b?.kind === "voice") {
        let url = urls.get(m.id);
        if (!url) {
          const bytes = Uint8Array.from(atob(b.audio), (c) => c.charCodeAt(0));
          url = URL.createObjectURL(new Blob([bytes], { type: b.mime }));
          urls.set(m.id, url);
        }
        const sec = Math.max(1, Math.round(b.seconds || 1));
        bubble.classList.add("voice-bubble");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className =
          "voice-btn " +
          voiceWidthClass(sec) +
          (playingVoiceId === m.id ? " is-playing" : "");
        btn.dataset.mid = m.id;
        btn.setAttribute("aria-label", `播放语音消息 ${sec} 秒`);
        btn.innerHTML = mine
          ? `<span class="voice-sec">${sec}"</span>${voiceWaveSvg}`
          : `${voiceWaveSvg}<span class="voice-sec">${sec}"</span>`;
        btn.onclick = () => {
          if (playingVoiceId === m.id) {
            stopVoice();
            return;
          }
          voicePlayer.pause();
          playingVoiceId = m.id;
          syncPlayingVoice();
          voicePlayer.src = url!;
          voicePlayer.currentTime = 0;
          void voicePlayer.play().catch(() => {
            stopVoice();
            note("语音播放失败，请重试");
          });
        };
        bubble.append(btn);
      } else if (b?.kind === "file") {
        if (isImageMime(b.mime)) {
          bubble.classList.add("image-bubble");
          const img = document.createElement("img");
          img.className = "chat-img";
          img.alt = b.name;
          img.onload = () => {
            if (area.scrollHeight - area.scrollTop - area.clientHeight < 380) {
              area.scrollTop = area.scrollHeight;
            }
          };
          const cached = urls.get(b.blobId);
          if (cached) {
            img.src = cached;
          } else {
            void box
              .loadFile(b)
              .then((blob) => {
                if (!img.isConnected) return;
                const u = urls.get(b.blobId) || URL.createObjectURL(blob);
                urls.set(b.blobId, u);
                img.src = u;
              })
              .catch(() => {
                img.alt = "图片加载失败";
              });
          }
          img.onclick = async () => {
            try {
              const u =
                urls.get(b.blobId) ||
                URL.createObjectURL(await box.loadFile(b));
              urls.set(b.blobId, u);
              const p = panel(
                b.name,
                `<img class="preview-img" src="${esc(u)}" alt=""><a class="primary" href="${esc(u)}" download="${esc(b.name)}">保存原图</a>`,
              );
              p.el("a").onclick = () => p.close();
            } catch (e) {
              err(e);
            }
          };
          bubble.append(img);
        } else {
          bubble.classList.add("file-bubble");
          const tag = fileTag(b.name);
          const previewable = canPreviewFile(b.name, b.mime);
          const card = document.createElement("button");
          card.type = "button";
          card.className = "file-card";
          card.innerHTML =
            '<span class="file-meta"><strong>' +
            esc(b.name) +
            "</strong><small>" +
            esc(formatBytes(b.size)) +
            (previewable ? " · 点击预览" : " · 点击下载") +
            '</small></span><span class="file-badge ' +
            tag.cls +
            '">' +
            esc(tag.label) +
            "</span>";
          card.onclick = async () => {
            try {
              let blob = blobs.get(b.blobId);
              if (!blob) {
                note("正在解密文件…");
                blob = await box.loadFile(b);
                blobs.set(b.blobId, blob);
              }
              let u = urls.get(b.blobId);
              if (!u) {
                u = URL.createObjectURL(blob);
                urls.set(b.blobId, u);
              }
              if (previewable) {
                const { openFilePreview } = await import("./preview");
                await openFilePreview(b, blob, u);
              } else {
                const a = document.createElement("a");
                a.href = u;
                a.download = b.name;
                a.click();
              }
            } catch (e) {
              err(e);
            }
          };
          bubble.append(card);
        }
      } else {
        bubble.textContent = m.room ? summary(m, b) : phrases[m.code];
      }
      const stamp = document.createElement("small");
      stamp.textContent =
        fmt(m.created) +
        (mine
          ? " · " +
            ({
              queued: "待发送",
              stored: "已发送",
              delivered: "已送达",
              expired: "已过期",
              membershipChanged: "成员已变更，请重新发送",
            }[m.status] || "")
          : "");
      row.append(bubble, stamp);
      frag.append(row);
    }
    if (historyEnd) {
      const newer = document.createElement("button");
      newer.className = "older";
      newer.textContent = "查看更新消息";
      newer.onclick = () => {
        historyEnd = end + 45 >= combined.length ? 0 : end + 45;
        if (!historyEnd) stickBottom = true;
        paint();
      };
      frag.append(newer);
    }
    area.replaceChildren(frag);
    if (historyEnd) area.scrollTop = 0;
    if (atEnd) {
      stickBottom = false;
      scrollToBottom();
    }
  }
  function paint() {
    if (!box || retired) return;
    if (!active()) {
      const next = box.rooms.find((r) => r.direct)?.id || box.rooms[0]?.id || "";
      if (next !== activeId) {
        drafts.set(activeId, draft.value);
        activeId = next;
        draft.value = drafts.get(next) || "";
      }
    }
    const r = active();
    q("room-title").textContent = r ? name(r) : "";
    q("room-details").hidden = !r;
    q("room-details").setAttribute("aria-label", (r ? name(r) + "，" : "") + "会话详情");
    for (const id of ["call", "video"]) q(id).hidden = !r?.direct;
    q("search-room").hidden = tab === "profile" || tab === "discover";
    form.hidden = !r;
    const connection = q("conn");
    connection.textContent = !r
      ? ""
      : box.status === "已连接" && box.verifyChanges(r).length
        ? "设备已变更，请核对指纹"
        : box.status === "已连接" && r.members.some((m) => !m.key)
          ? "等待对方首次登录"
          : box.status;
    q("room-details").classList.toggle("needs-confirmation", !!r && !!box.verifyChanges(r).length);
    connection.hidden = !r || connection.textContent === "已连接";
    const filter = (q("search-input") as HTMLInputElement).value
      .trim()
      .toLocaleLowerCase();
    q("sectionTitle").textContent = {
      messages: "消息",
      contacts: "通讯录",
      discover: "发现",
      profile: "我的",
    }[tab];
    for (const id of ["messages", "contacts", "discover", "profile"])
      q(id).setAttribute("aria-current", String(tab === id));
    let html = "";
    if (tab === "discover") {
      html = "";
    } else if (tab === "profile") {
      const customSwitch = !("switch" in HTMLInputElement.prototype)
        ? " custom-switch"
        : "";
      const chevron = icon("arrow");
      html =
        '<section class="profile">' +
        '<button type="button" class="avatar-upload-btn" data-action="avatar" aria-label="上传头像">' +
        av(box.name(), false, box.avatar()) +
        '<span class="avatar-camera" aria-hidden="true">' +
        icon("camera") +
        "</span></button>" +
        "<h2>" +
        esc(box.name()) +
        "</h2>" +
        (s.uid
          ? '<button type="button" class="profile-uid" data-action="copy-uid" aria-label="复制我的账号 ID">账号 ID：' +
            esc(String(s.uid)) +
            "</button>"
          : "") +
        '</section><div class="settings">' +
        (!demo
          ? '<button data-action="rename"><span>修改昵称</span>' +
            chevron +
            '</button><button data-action="credentials"><span>账号与密码</span><span class="setting-meta">' +
            esc(s.has_password ? "已设密码" : "去设置") +
            chevron +
            '</span></button><button data-action="friend"><span>我的邀请码和二维码</span>' +
            chevron +
            "</button>"
          : "") +
        '<label class="setting-switch" for="pushNotify"><span>新消息通知</span><input type="checkbox" id="pushNotify" switch class="sound-switch' +
        customSwitch +
        '" ' +
        (pushOn ? "checked" : "") +
        (pushSupported ? "" : " disabled") +
        '></label><label class="setting-switch" for="sendSound"><span>发送提示音</span><input type="checkbox" id="sendSound" switch class="sound-switch' +
        customSwitch +
        '" ' +
        (sound ? "checked" : "") +
        '></label><button data-action="backup"><span>加密备份与恢复</span>' +
        chevron +
        '</button><a href="/push"><span>推送设置</span>' +
        chevron +
        '</a><a href="/install"><span>桌面快捷方式</span>' +
        chevron +
        '</a><button data-action="nodes"><span>网络加速节点</span>' +
        chevron +
        '</button><button data-action="refresh-version"><span>版本刷新</span><span class="setting-meta">' +
        esc(
          (
            document
              .querySelector('meta[name="ichat-build"]')
              ?.getAttribute("content") || ""
          ).slice(0, 6),
        ) +
        chevron +
        "</span></button>" +
        (demo ? '<a href="/?legacy=1"><span>旧版测试短句与历史</span>' + chevron + "</a>" : "") +
        '<button class="signout-item" data-action="signout">退出登录（保留本机记录）</button>' +
        '<button id="logout" class="danger-item" data-action="logout">退出并清除本机记录</button></div>';
    } else {
      if (tab === "contacts")
        html =
          '<div class="contact-tools"><button data-action="requests">' +
          icon("bell") +
          "<span>新的朋友</span>" +
          (box.pendingRequests
            ? '<b class="count">' + box.pendingRequests + "</b>"
            : "") +
          '</button><button data-action="friend">' +
          icon("me") +
          '添加好友 / 我的二维码</button><button data-action="group">' +
          icon("users") +
          "发起群聊</button></div>";
      const sorted = [...box.rooms].sort((a, b) =>
        tab === "contacts"
          ? name(a).localeCompare(name(b), "zh-CN")
          : (recent(b)?.created || "").localeCompare(recent(a)?.created || ""),
      );
      for (const room of sorted.filter((r) =>
        name(r).toLocaleLowerCase().includes(filter),
      )) {
        const latest = recent(room),
          peerMember = room.direct
            ? room.members.find((m) => m.account !== s.account)
            : undefined,
          unread = box.timeline(room.id)?.unread || 0;
        html +=
          '<button class="person ' +
          (room.id === activeId ? "current" : "") +
          '" data-room="' +
          esc(room.id) +
          '">' +
          av(name(room), !room.direct, peerMember?.avatar) +
          "<span><strong>" +
          esc(name(room)) +
          "</strong><small>" +
          esc(
            tab === "contacts"
              ? room.direct
                ? ""
                : room.members.length + " 位群成员"
              : summary(latest),
          ) +
          '</small></span><span class="list-tail"><small>' +
          esc(latest ? fmt(latest.created) : "") +
          "</small>" +
          (unread ? '<b class="count">' + unread + "</b>" : "") +
          "</span></button>";
      }
      if (!sorted.length)
        html +=
          '<div class="list-empty"><p>还没有联系人</p><button data-action="friend">添加好友</button></div>';
    }
    if (html !== lastList) {
      lastList = html;
      q("list").innerHTML = html;
    }
    void renderHistory(r).then(() => {
      if (r && !retired && activeId === r.id && !historyEnd && tab === "messages" &&
          !document.hidden && (!narrow.matches || mobile) && box.timeline(r.id)?.unread)
        return box.markRead(r.id).then(paint);
    }).catch(err);
    updateDraft();
    const contactsTab = q("contacts");
    let badge = contactsTab.querySelector<HTMLElement>(".tab-badge");
    if (box.pendingRequests > 0) {
      if (!badge) {
        badge = document.createElement("b");
        badge.className = "tab-badge";
        contactsTab.append(badge);
      }
      badge.textContent = String(box.pendingRequests);
    } else if (badge) {
      badge.remove();
    }
    const n = box.unread + box.pendingRequests;
    try {
      (n
        ? (navigator as any).setAppBadge?.(n)
        : (navigator as any).clearAppBadge?.()
      )?.catch(() => {});
    } catch {}
  }
  function closeRoomView() {
    stopVoice();
    mobile = false;
    layout.classList.remove("opened");
    draft.blur();
    paint();
  }
  function openRoom(id: string) {
    stopVoice();
    drafts.set(activeId, draft.value);
    activeId = id;
    draft.value = drafts.get(id) || "";
    tab = "messages";
    const wasMobile = mobile;
    mobile = true;
    historyEnd = 0;
    stickBottom = true;
    lastHistory = "";
    layout.classList.add("opened");
    if (narrow.matches && !wasMobile && !history.state?.ichatRoom) {
      history.pushState({ ichatRoom: id }, "", location.pathname);
    }
    paint();
    scrollToBottom();
    setTimeout(scrollToBottom, 60);
  }
  async function joined(id: string) {
    await box.pump();
    openRoom(id);
  }
  let relayId = sessionStorage.getItem("ichat-relay") || "", connecting = false;
  let socket: WebSocket | undefined,
    retry = 0,
    backoff = 1000;
  const transport = async () =>
    (directWire ||= (await import("./direct")).direct((packet) => {
      if (socket?.readyState !== WebSocket.OPEN)
        throw Error("信令未连接，请联网后重试");
      socket.send(JSON.stringify(packet));
    }));
  let directWire: ReturnType<typeof import("./direct").direct> | undefined;
  async function startDirect(mode: "file" | "audio" | "video", file?: File) {
    const room = active();
    if (!room?.direct) {
      note("请选择一个单聊联系人");
      return;
    }
    if (box.verifyChanges(room).length) {
      note("请先在会话详情核对设备指纹");
      return;
    }
    const peer = room.members.find((m) => m.account !== s.account)!;
    (await transport()).start(room.id, peer.account, mode, file);
  }
  const CLOUD_LIMIT = 10 * 1024 * 1024;
  async function sendAnyFile(file: File) {
    const room = active();
    if (!room) {
      note("请先选择一个会话");
      return;
    }
    if (!file.size) {
      note("不能发送空文件");
      return;
    }
    if (file.size <= CLOUD_LIMIT) {
      note("正在加密发送文件…");
      if (sound) prepareSendTone();
      historyEnd = 0;
      await box.sendFile(room.id, file);
      return;
    }
    if (!room.direct) {
      note("超过 10 MB 的大文件直传目前仅支持单聊");
      return;
    }
    await startDirect("file", file);
  }
  function selectFile() {
    const room = active();
    if (!room) {
      note("请先选择一个会话");
      return;
    }
    const f = document.createElement("input");
    f.type = "file";
    f.onchange = () => {
      if (f.files?.[0] && activeId === room.id)
        void sendAnyFile(f.files[0]).catch(err);
    };
    f.click();
  }
  function action(id: string) {
    if (id === "requests") {
      void friendRequests(joined)
        .finally(() => void box.pump(true).catch(() => {}))
        .catch(err);
      return;
    }
    closeMenu();
    if (id === "scan") {
      if (demo)
        return note("手机号登录后即可扫码添加好友。");
      void scanPanel(async (token) => {
        const r = await api("rooms/join", { token });
        await joined(r.id);
        note("已添加好友");
      }).catch(err);
    }
    if (id === "copy-uid" && s.uid) {
      void navigator.clipboard
        ?.writeText(String(s.uid))
        .then(() => note("已复制账号 ID：" + s.uid))
        .catch(() => note("我的账号 ID：" + s.uid));
      return;
    }
    if (id === "credentials") {
      const p = panel(
        "账号与密码",
        `<form id="cred-form">
          ${s.uid ? `<p class="panel-hint">我的账号 ID：<strong>${esc(String(s.uid))}</strong>（设置密码后可用 ID 或邮箱登录）</p>` : ""}
          <label for="cred-email">绑定邮箱（可选）</label>
          <input id="cred-email" type="email" maxlength="120" placeholder="you@example.com" value="${esc(s.email || "")}">
          ${s.has_password ? '<label for="cred-cur">当前密码（修改密码时必填）</label><input id="cred-cur" type="password" autocomplete="current-password" placeholder="请输入当前密码">' : ""}
          <label for="cred-new">${s.has_password ? "新密码（留空则不修改密码）" : "设置登录密码（8 位及以上）"}</label>
          <input id="cred-new" type="password" autocomplete="new-password" minlength="8" maxlength="128" placeholder="8 位及以上任意字符">
          <p role="status"></p>
          <button class="primary" type="submit">保存设置</button>
        </form>`,
      );
      const statusEl = p.el("[role=status]");
      p.el<HTMLFormElement>("#cred-form").onsubmit = async (ev) => {
        ev.preventDefault();
        const email = p.el<HTMLInputElement>("#cred-email").value.trim();
        const curEl = p.dialog.querySelector<HTMLInputElement>("#cred-cur");
        const newPassword = p.el<HTMLInputElement>("#cred-new").value;
        statusEl.textContent = "正在保存…";
        try {
          const out = await api("auth/credentials", {
            ...(email ? { email } : {}),
            ...(curEl?.value ? { currentPassword: curEl.value } : {}),
            ...(newPassword ? { newPassword } : {}),
          });
          s.email = out.email;
          s.has_password = out.hasPassword;
          p.close();
          paint();
          note("账号与密码已保存");
        } catch (error: any) {
          statusEl.textContent = error?.message || "保存失败";
        }
      };
      return;
    }
    if (id === "friend") {
      if (demo)
        return note(
          "两个共享账号已互为联系人。手机号登录后可用账号 ID、手机号或邀请码添加好友。",
        );
      void invitePanel(joined, s.uid).catch(err);
    }
    if (id === "group") groupPanel(box, s.account, joined);
    if (id === "file") selectFile();
    if (id === "backup") {
      const p = panel(
        "加密备份与恢复",
        '<p>备份包含本机可读的聊天、已保存的附件和设备密钥。换机时请在重新登录后五分钟内恢复，并使用原口令。</p><label for="backup-pass">备份口令</label><input id="backup-pass" type="password" autocomplete="off"><button id="export-backup">导出加密备份</button><a id="download-backup" hidden download="ichat-backup.asc">下载备份</a><label for="backup-file">选择要恢复的备份</label><input id="backup-file" type="file" accept=".asc"><button id="restore-backup">合并记录并恢复设备密钥</button><p role="status"></p>',
      );
      const message = p.el("[role=status]"),
        pass = p.el<HTMLInputElement>("#backup-pass");
      let href = "";
      const busy = (value: boolean) => {
        p.el<HTMLButtonElement>("#export-backup").disabled = value;
        p.el<HTMLButtonElement>("#restore-backup").disabled = value;
      };
      p.el("#export-backup").onclick = async () => {
        busy(true);
        message.textContent = "正在加密备份…";
        p.el("#download-backup").hidden = true;
        try {
          let missing = 0;
          const encoded = await box.backup(pass.value, (count) => { missing = count; });
          if (!p.dialog.open) return;
          message.textContent = missing ? "有 " + missing + " 个附件未保存在本机，备份仅含其消息记录" : "";
          if (href) URL.revokeObjectURL(href);
          href = URL.createObjectURL(
            new Blob([encoded], { type: "application/octet-stream" }),
          );
          const link = p.el<HTMLAnchorElement>("#download-backup");
          link.href = href;
          link.hidden = false;
          link.click();
        } catch (e) {
          message.textContent = e.message;
        } finally {
          busy(false);
        }
      };
      p.el("#restore-backup").onclick = async () => {
        const file = p.el<HTMLInputElement>("#backup-file").files?.[0];
        if (!file) {
          message.textContent = "请选择备份文件";
          return;
        }
        busy(true);
        message.textContent = "正在恢复备份…";
        try {
          await box.restore(file, pass.value);
        } catch (e) {
          message.textContent = e.message;
          busy(false);
        }
      };
      p.dialog.addEventListener("close", () => {
        if (href) URL.revokeObjectURL(href);
      });
    }
    if (id === "avatar") {
      const f = q("avatar-file") as HTMLInputElement;
      f.value = "";
      f.click();
    }
    if (id === "rename") {
      const p = panel(
        "修改昵称",
        '<form><label for="alias">昵称</label><input id="alias" maxlength="32" required><button class="primary">保存</button></form>',
      );
      const input = p.el<HTMLInputElement>("#alias");
      input.value = box.name();
      p.el<HTMLFormElement>("form").onsubmit = async (e) => {
        e.preventDefault();
        try {
          await box.rename(input.value.trim());
          p.close();
        } catch (e) {
          err(e);
        }
      };
    }
    if (id === "nodes") {
      const p = panel(
        "网络加速节点",
        `<p class="panel-hint">仅选择你信任的节点。节点可见连接地址和通话信令。</p>
         <div id="nodes-list" class="panel-card"><p class="panel-hint">正在测速检测全球可用节点…</p></div>
         <button type="button" class="soft-btn" id="retest-nodes">重新测速</button>`,
      );
      const listEl = p.el("#nodes-list");
      const probe = async () => {
        listEl.innerHTML = '<p class="panel-hint">正在测速检测全球可用节点…</p>';
        try {
          const data = await api("nodes");
          const all = [data.hub, ...(data.relays || [])];
          const results = await Promise.all(
            all.map(async (n: any) => {
              const t0 = performance.now();
              try {
                const r = await fetch(n.url + "/ping", {
                  credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
                  cache: "no-store",
                  signal: AbortSignal.timeout(5000),
                });
                const ms = r.ok ? Math.round(performance.now() - t0) : -1;
                return { ...n, ms };
              } catch {
                return { ...n, ms: -1 };
              }
            }),
          );
          results.sort((a, b) => (a.ms < 0 ? 99999 : a.ms) - (b.ms < 0 ? 99999 : b.ms));
          listEl.innerHTML = results
            .map(
              (n) =>
                `<div class="uid-banner"><span><strong>${esc(n.name)}</strong> · ${esc(n.region)}${n.primary ? "（主枢纽）" : ""}</span><span class="setting-meta">${n.ms >= 0 ? n.ms + " ms" : "超时"}</span><button type="button" class="soft-btn" data-node="${esc(n.id)}">${(n.primary ? !relayId : relayId===n.id) ? "使用中" : "使用"}</button></div>`,
            )
            .join("");
        } catch (e: any) {
          listEl.innerHTML = `<p class="panel-hint">${esc(e?.message || "节点列表获取失败")}</p>`;
        }
      };
      listEl.addEventListener("click", (e) => {
        const button = (e.target as Element).closest<HTMLButtonElement>("[data-node]");
        if (!button) return;
        relayId = button.dataset.node === "hub" ? "" : button.dataset.node!;
        sessionStorage.setItem("ichat-relay", relayId);
        const previous = socket; socket = undefined; previous?.close();
        void connect();
        p.close();
      });
      p.el<HTMLButtonElement>("#retest-nodes").onclick = () => void probe();
      void probe();
      return;
    }
    if (id === "refresh-version") {
      void (async () => {
        note("正在拉取线上最新版本…");
        try {
          const res = await fetch("/manifest.webmanifest?t=" + Date.now(), {
            cache: "no-store",
            signal: AbortSignal.timeout(10000),
          });
          if (!res.ok) throw Error("暂时无法连接服务器，请稍后再试");
          const sw = await worker();
          if (sw) await sw.update().catch(() => {});
          for (const k of await caches.keys()) {
            if (k.startsWith("ichat-shell-")) await caches.delete(k);
          }
          location.reload();
        } catch (e: any) {
          err(e?.name === "TimeoutError" ? Error("连接超时，请检查网络后重试") : e);
        }
      })();
    }
    if (id === "signout")
      void (async () => {
        await api("logout", {});
        retired = true;
        box.stop();
        directWire?.stop();
        socket?.close();
        await clearSession(s.device);
        location.replace("/");
      })().catch(err);
    if (id === "logout")
      void (async () => {
        await api("logout", {});
        retired = true;
        box.stop();
        directWire?.stop();
        socket?.close();
        await clearLocal(s.device);
        location.replace("/");
      })().catch(err);
  }
  function closeMenu() {
    q("menu").hidden = true;
    q("more").setAttribute("aria-expanded", "false");
  }
  async function connect() {
    if (retired || connecting || !navigator.onLine || (socket && socket.readyState < 2)) return;
    const selected = relayId;
    const directUrl = location.origin.replace(/^http/, "ws") + "/live";
    let ws: WebSocket;
    connecting = true;
    try {
      if (!selected) ws = new WebSocket(directUrl);
      else {
        const grant = await api("relay-ticket", {node:selected, channel:"/live"});
        if (retired) return;
        if (relayId !== selected) { queueMicrotask(connect); return; }
        ws = new WebSocket(grant.url.replace(/^https:/, "wss:") + "/live", "ichat-ticket-" + grant.ticket);
      }
    } catch {
      if (retired) return;
      relayId = ""; sessionStorage.removeItem("ichat-relay");
      ws = new WebSocket(directUrl);
    } finally { connecting = false; }
    let opened = false;
    socket = ws;
    ws.onopen = () => {
      opened = true;
      backoff = 1000;
    };
    let chain = Promise.resolve();
    ws.onmessage = (e) => {
      chain = chain
        .then(async () => {
          if (retired || socket !== ws) return;
          const packet = JSON.parse(e.data);
          if (packet.type === "rtc" || packet.type === "absent") {
            if (packet.type === "rtc" && packet.kind === "request") {
              const room = box.rooms.find((x) => x.id === packet.room);
              if (!room || box.verifyChanges(room).length) {
                ws.send(JSON.stringify({ type: "rtc", room: packet.room, to: packet.from,
                  id: packet.id, mode: packet.mode, kind: "end" }));
                return;
              }
            }
            await (await transport()).receive(packet);
          } else void box.pump(packet.type !== "messages").catch(err);
        })
        .catch(err);
    };
    ws.onclose = (e) => {
      if (retired || socket !== ws) return;
      socket = undefined;
      if (selected && !opened && relayId === selected) {
        relayId = ""; sessionStorage.removeItem("ichat-relay");
        note("中继暂不可用，已切回主站");
      }
      if (e.code === 4001) {
        location.replace("/");
        return;
      }
      clearTimeout(retry);
      retry = window.setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 8000);
    };
  }
  box = await mailbox(s, paint, laterSound);
  paint();
  (q("avatar-file") as HTMLInputElement).onchange = async (e) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    note("正在更新头像…");
    try {
      if (file.size > 20 * 1024 * 1024)
        throw Error("请选择小于 20 MB 的图片");
      const c = document.createElement("canvas");
      c.width = 160;
      c.height = 160;
      const g = c.getContext("2d")!;
      if (typeof createImageBitmap === "function") {
        const bmp = await createImageBitmap(file);
        try {
          const side = Math.min(bmp.width, bmp.height);
          const sx = Math.floor((bmp.width - side) / 2);
          const sy = Math.floor((bmp.height - side) / 2);
          g.drawImage(bmp, sx, sy, side, side, 0, 0, 160, 160);
        } finally {
          bmp.close();
        }
      } else {
        const img = new Image(),
          src = URL.createObjectURL(file);
        try {
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(Error("图片读取失败"));
            img.src = src;
          });
          const side = Math.min(img.naturalWidth, img.naturalHeight);
          const sx = Math.floor((img.naturalWidth - side) / 2);
          const sy = Math.floor((img.naturalHeight - side) / 2);
          g.drawImage(img, sx, sy, side, side, 0, 0, 160, 160);
        } finally {
          URL.revokeObjectURL(src);
        }
      }
      let encoded = c.toDataURL("image/jpeg", 0.82);
      if (encoded.length > 46000) encoded = c.toDataURL("image/jpeg", 0.65);
      if (encoded.length > 48000)
        throw Error("图片过大，请换一张图片重试");
      await box.setAvatar(encoded);
      note("头像已更新");
    } catch (error) {
      err(error);
    } finally {
      input.value = "";
    }
  };
  q("list").onclick = (e) => {
    const target = e.target as Element;
    const room = target.closest<HTMLElement>("[data-room]");
    if (room) openRoom(room.dataset.room!);
    const button = target.closest<HTMLElement>("[data-action]");
    if (button) action(button.dataset.action!);
  };
  q("list").onchange = (e) => {
    const item = e.target as HTMLInputElement;
    if (item.id === "pushNotify") {
      void (async () => {
        try {
          if (item.checked) {
            await syncPush(true);
            note("已开启新消息通知");
          } else {
            await api("push/revoke", {});
            const sw = await worker();
            await (await sw?.pushManager?.getSubscription())?.unsubscribe();
            pushOn = false;
            note("已关闭新消息通知");
          }
        } catch (error) {
          pushOn = false;
          item.checked = false;
          err(error);
        } finally {
          paint();
        }
      })();
    }
    if (item.id === "sendSound") {
      sound = item.checked;
      void deviceWrite(s.device, (t) =>
        t.objectStore("meta").put(sound, "sendSound"),
      ).catch(err);
    }
  };
  for (const id of ["messages", "contacts", "discover", "profile"])
    q(id).onclick = () => {
      tab = id;
      mobile = false;
      layout.classList.remove("opened");
      closeMenu();
      q("filter").hidden = true;
      (q("search-input") as HTMLInputElement).value = "";
      paint();
    };
  q("room-details").onclick = () => {
    const room = active();
    if (room) roomDetails(room, box, s.account);
  };
  q("goBack").onclick = () => {
    if (narrow.matches && history.state?.ichatRoom) {
      history.back();
    } else {
      closeRoomView();
    }
  };
  const onPopState = () => {
    if (mobile && !history.state?.ichatRoom) {
      closeRoomView();
    }
  };
  window.addEventListener("popstate", onPopState);
  let swipeX = 0,
    swipeY = 0,
    swipeTracking = false;
  const conv = layout.querySelector<HTMLElement>(".conversation")!;
  const dropOverlay = q("drop-overlay");
  let dragDepth = 0;
  const hasFiles = (e: DragEvent) =>
    Array.from(e.dataTransfer?.types || []).includes("Files");
  const preventNav = (e: DragEvent) => {
    if (hasFiles(e)) e.preventDefault();
  };
  window.addEventListener("dragover", preventNav);
  window.addEventListener("drop", preventNav);
  conv.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    const r = active();
    q("drop-label").textContent = r
      ? "松开鼠标，发送文件给 " + name(r)
      : "请先选择一个会话";
    dropOverlay.hidden = false;
  });
  conv.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  conv.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.hidden = true;
  });
  conv.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.hidden = true;
    const item = e.dataTransfer?.items?.[0];
    if (item?.webkitGetAsEntry?.()?.isDirectory) {
      note("暂不支持直接拖入文件夹，请选择具体文件");
      return;
    }
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    void sendAnyFile(file).catch(err);
  });
  draft.addEventListener("paste", (e) => {
    const file = e.clipboardData?.files?.[0];
    if (!file) return;
    e.preventDefault();
    void sendAnyFile(file).catch(err);
  });
  conv.addEventListener(
    "touchstart",
    (e) => {
      if (!narrow.matches || !mobile || e.touches.length !== 1) return;
      swipeX = e.touches[0].clientX;
      swipeY = e.touches[0].clientY;
      swipeTracking = swipeX < 120;
    },
    { passive: true },
  );
  conv.addEventListener(
    "touchend",
    (e) => {
      if (!swipeTracking || !narrow.matches || !mobile) return;
      swipeTracking = false;
      const t = e.changedTouches[0];
      const dx = t.clientX - swipeX;
      const dy = Math.abs(t.clientY - swipeY);
      if (dx > 72 && dy < 48) {
        if (history.state?.ichatRoom) history.back();
        else closeRoomView();
      }
    },
    { passive: true },
  );
  const vv = window.visualViewport;
  let maxViewportHeight = vv ? vv.height : window.innerHeight;
  const syncViewport = () => {
    if (!vv || !narrow.matches) {
      layout.classList.remove("kb-open");
      (layout as HTMLElement).style.height = "";
      (layout as HTMLElement).style.top = "";
      return;
    }
    if (vv.height > maxViewportHeight) maxViewportHeight = vv.height;
    const kbOpen =
      document.activeElement === draft || maxViewportHeight - vv.height > 100;
    layout.classList.toggle("kb-open", kbOpen);
    (layout as HTMLElement).style.height = Math.round(vv.height) + "px";
    (layout as HTMLElement).style.top = Math.round(vv.offsetTop) + "px";
    if (kbOpen) {
      window.scrollTo(0, 0);
      scrollToBottom();
    }
  };
  if (vv) {
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
  }
  draft.addEventListener("focus", () => {
    syncViewport();
    scrollToBottom();
    setTimeout(syncViewport, 100);
    setTimeout(syncViewport, 260);
    setTimeout(syncViewport, 420);
  });
  draft.addEventListener("blur", () => {
    setTimeout(syncViewport, 100);
    setTimeout(syncViewport, 260);
  });
  q("more").onclick = () => {
    q("menu").hidden = !q("menu").hidden;
    q("more").setAttribute("aria-expanded", String(!q("menu").hidden));
  };
  q("menu").onclick = (e) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-action]");
    if (b) action(b.dataset.action!);
  };
  document.addEventListener("click", (e) => {
    if (!(e.target as Element).closest("#menu,#more")) closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !q("menu").hidden) {
      closeMenu();
      q("more").focus();
    }
  });
  q("search-room").onclick = () => {
    if (tab === "profile" || tab === "discover") tab = "messages";
    q("filter").hidden = !q("filter").hidden;
    if (!q("filter").hidden) q("search-input").focus();
    else (q("search-input") as HTMLInputElement).value = "";
    paint();
  };
  q("search-input").oninput = paint;
  q("call").onclick = () => void startDirect("audio").catch(err);
  q("video").onclick = () => void startDirect("video").catch(err);
  q("attach").onclick = () => {
    const p = panel(
      "聊天工具",
      '<button id="attach-file">文件直传</button><button id="attach-voice">语音输入</button>',
    );
    p.el("#attach-file").onclick = () => {
      p.close();
      selectFile();
    };
    p.el("#attach-voice").onclick = () => {
      p.close();
      setVoiceMode(true);
    };
  };
  q("emoji").onclick = () => {
    if (voiceMode) setVoiceMode(false);
    const popular = [
      "😀", "😄", "😁", "😂", "🤣", "😊", "😉", "😍",
      "😘", "😋", "😜", "😎", "🤩", "🥳", "😏", "😌",
      "😔", "😢", "😭", "😤", "😡", "😳", "😱", "🤔",
      "🤭", "🤫", "🙄", "😬", "😴", "😷", "🤢", "😵",
      "🤝", "👍", "👎", "👌", "✌️", "👏", "🙌", "🙏",
      "💪", "👋", "❤️", "💔", "🔥", "✨", "🎉", "💯",
      "✅", "⚡", "🌹", "🎂", "☕", "🍻", "🎁", "👀",
    ];
    const p = panel(
      "表情",
      '<div class="emoji-set">' +
        popular
          .map((v) => '<button type="button">' + v + "</button>")
          .join("") +
        "</div>",
    );
    p.el(".emoji-set").onclick = (e) => {
      const b = (e.target as Element).closest("button");
      if (b) {
        insert(b.textContent!);
        p.close();
      }
    };
  };
  q("voice").onclick = () => {
    if (!active()) return;
    setVoiceMode(!voiceMode);
  };
  const unbindVoice = bindHoldVoice(
    q("hold-voice") as HTMLButtonElement,
    () => {
      if (sound) prepareSendTone();
    },
    async (body) => {
      const target = activeId;
      if (!target) return;
      historyEnd = 0;
      await box.queue(target, body);
    },
  );
  draft.oninput = updateDraft;
  draft.onkeydown = (e) => {
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.isComposing &&
      e.keyCode !== 229
    ) {
      e.preventDefault();
      if (draft.value.trim() && !waiting) form.requestSubmit();
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const room = activeId,
      value = draft.value;
    if (waiting || !value.trim()) return;
    waiting = true;
    if (sound) prepareSendTone();
    updateDraft();
    try {
      stickBottom = true;
      historyEnd = 0;
      await box.queue(room, { kind: "text", text: value.trim() });
      if (activeId === room && draft.value === value) draft.value = "";
      else if (drafts.get(room) === value) drafts.delete(room);
    } catch (error) {
      err(error);
    } finally {
      waiting = false;
      updateDraft();
      draft.focus();
    }
  };
  window.addEventListener("online", () => {
    connect();
    void box.pump().catch(err);
  });
  window.addEventListener("offline", () => {
    socket?.close();
    void box.pump().catch(err);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      connect();
      void box.pump().catch(err);
    }
  });
  let lastPoll = Date.now();
  const timer = window.setInterval(() => {
    if (document.hidden || !navigator.onLine) return;
    if (socket?.readyState === WebSocket.OPEN && Date.now() - lastPoll < 144000) return;
    lastPoll = Date.now();
    void box.pump().catch(err);
  }, 12000);
  window.addEventListener("pagehide", (e) => {
    if (!e.persisted) {
      retired = true;
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("dragover", preventNav);
      window.removeEventListener("drop", preventNav);
      if (vv) {
        vv.removeEventListener("resize", syncViewport);
        vv.removeEventListener("scroll", syncViewport);
      }
      clearInterval(timer);
      clearTimeout(retry);
      stopVoice();
      unbindVoice();
      box.stop();
      directWire?.stop();
      socket?.close();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      for (const url of avatarUrls.values()) URL.revokeObjectURL(url);
      blobs.clear();
    }
  });
  void box.pump().catch(() => {});
  void syncPush(false).then(paint).catch(() => {});
  connect();
}
