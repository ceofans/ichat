import { api, err, icon, note } from "./ui";
import { panel, safeText } from "./panel";
import { memberName, type Mailbox, type Room } from "./mailbox";
const tokenOf = (v: string) =>
  /^(?:ichat:invite:)?([a-f0-9]{32})$/i.exec(v.trim())?.[1].toLowerCase();

async function decodeImageFile(file: File): Promise<string> {
  if (file.size > 12 * 1024 * 1024) throw Error("请选择小于 12 MB 的二维码图片");
  const img = new Image(),
    url = URL.createObjectURL(file);
  try {
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * scale));
    c.height = Math.max(1, Math.round(img.height * scale));
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0, c.width, c.height);
    const { default: scan } = await import("jsqr");
    const data = g.getImageData(0, 0, c.width, c.height);
    return scan(data.data, c.width, c.height)?.data || "";
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function scanPanel(onToken: (token: string) => Promise<void> | void) {
  const { dialog, el, close } = panel(
    "扫一扫",
    `<div class="scan-stage">
      <video id="scan-video" autoplay playsinline muted></video>
      <div class="scan-frame" aria-hidden="true"><span class="scan-line"></span></div>
    </div>
    <p role="status" class="scan-status">正在打开摄像头…</p>
    <div class="scan-actions">
      <button type="button" class="soft-btn" id="scan-album">${icon("file")}从相册选择二维码</button>
      <button type="button" class="primary" id="scan-retry" hidden>重新扫描</button>
      <input id="scan-file" type="file" accept="image/*" hidden>
    </div>`,
  );
  const video = el<HTMLVideoElement>("#scan-video");
  const status = el<HTMLElement>("[role=status]");
  const retryBtn = el<HTMLButtonElement>("#scan-retry");
  const albumBtn = el<HTMLButtonElement>("#scan-album");
  const fileInput = el<HTMLInputElement>("#scan-file");
  let stream: MediaStream | undefined;
  let timer = 0;
  let closed = false;
  let handling = false;

  function stopCamera() {
    clearTimeout(timer);
    timer = 0;
    stream?.getTracks().forEach((t) => t.stop());
    stream = undefined;
    video.srcObject = null;
  }

  async function handleRaw(raw: string) {
    if (handling || closed) return;
    const token = tokenOf(raw);
    if (!token) {
      status.textContent = "未识别到 iChat 好友邀请码，请对准好友二维码";
      return;
    }
    handling = true;
    stopCamera();
    status.textContent = "已识别，正在处理…";
    try {
      await onToken(token);
      if (!closed) close();
    } catch (e: any) {
      handling = false;
      status.textContent = e?.message || "添加失败，请重试";
      retryBtn.hidden = false;
    }
  }

  async function startCamera() {
    stopCamera();
    handling = false;
    retryBtn.hidden = true;
    if (!navigator.mediaDevices?.getUserMedia) {
      status.textContent = "当前环境不支持打开摄像头，可从相册选择二维码图片";
      return;
    }
    status.textContent = "正在打开摄像头…";
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      if (closed) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play().catch(() => {});
      status.textContent = "将好友二维码放入框内自动扫描";

      let detector: any = null;
      if ("BarcodeDetector" in window) {
        try {
          const formats = await (window as any).BarcodeDetector.getSupportedFormats?.();
          if (!formats || formats.includes("qr_code")) {
            detector = new (window as any).BarcodeDetector({ formats: ["qr_code"] });
          }
        } catch {
          detector = null;
        }
      }
      const jsqrMod = detector ? null : await import("jsqr");
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });

      const tick = async () => {
        if (closed || handling || !stream) return;
        try {
          if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            if (detector) {
              const found = await detector.detect(video);
              const raw = found?.[0]?.rawValue;
              if (raw) {
                await handleRaw(String(raw));
                return;
              }
            } else if (jsqrMod && ctx) {
              const side = Math.min(video.videoWidth, video.videoHeight);
              const out = Math.min(480, side);
              canvas.width = out;
              canvas.height = out;
              const sx = Math.floor((video.videoWidth - side) / 2);
              const sy = Math.floor((video.videoHeight - side) / 2);
              ctx.drawImage(video, sx, sy, side, side, 0, 0, out, out);
              const img = ctx.getImageData(0, 0, out, out);
              const hit = jsqrMod.default(img.data, out, out);
              if (hit?.data) {
                await handleRaw(hit.data);
                return;
              }
            }
          }
        } catch {}
        if (!closed && !handling && stream) {
          timer = window.setTimeout(tick, 180);
        }
      };
      timer = window.setTimeout(tick, 220);
    } catch (e: any) {
      status.textContent =
        e?.name === "NotAllowedError"
          ? "未开启摄像头权限，可在浏览器设置中允许，或从相册选图"
          : "无法打开摄像头，可从相册选择二维码图片";
      retryBtn.hidden = false;
    }
  }

  retryBtn.onclick = () => void startCamera();
  albumBtn.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    try {
      const raw = await decodeImageFile(f);
      if (!raw) throw Error("未识别到二维码");
      await handleRaw(raw);
    } catch (e: any) {
      status.textContent = e?.message || "未识别到二维码";
    } finally {
      fileInput.value = "";
    }
  };

  const onHide = () => {
    if (document.hidden && !closed) close();
  };
  document.addEventListener("visibilitychange", onHide);
  dialog.addEventListener(
    "close",
    () => {
      closed = true;
      document.removeEventListener("visibilitychange", onHide);
      stopCamera();
    },
    { once: true },
  );
  void startCamera();
}

export async function invitePanel(joined: (id: string) => void, myUid?: number) {
  const { dialog, el, close } = panel(
    "添加好友",
    `<div class="panel-card">
      <form id="direct-add-form">
        <label for="friend-query">通过账号 ID、邮箱或手机号添加</label>
        <input id="friend-query" placeholder="输入对方 ID（如 10001）、邮箱或手机号" required maxlength="120" autocomplete="off">
        <button class="primary">添加好友</button>
      </form>
    </div>
    <div class="panel-card">
      ${
        myUid
          ? `<div class="uid-banner"><span>我的账号 ID：<strong class="num">${safeText(String(myUid))}</strong></span><button type="button" class="soft-btn" id="copy-my-uid">复制 ID</button></div>`
          : ""
      }
      <button type="button" class="soft-btn" id="create-invite">生成我的邀请码和二维码</button>
      <div id="my-invite" class="invite-box" hidden><canvas aria-label="好友邀请二维码"></canvas><output></output><button type="button" class="soft-btn" id="copy-invite">复制邀请码</button></div>
    </div>
    <div class="panel-card">
      <form id="code-add-form"><label for="friend-code">或输入对方的 32 位邀请码</label><input id="friend-code" placeholder="输入或粘贴 32 位邀请码" required maxlength="64" autocomplete="off"><button class="soft-btn">通过邀请码添加</button></form>
      <div class="file-picker">
        <button type="button" class="soft-btn" id="open-camera-scan">${icon("scan")}打开摄像头扫一扫</button>
        <label for="qr-photo">或从相册选择二维码图片</label>
        <input id="qr-photo" type="file" accept="image/*" capture="environment">
      </div>
    </div>
    <p role="status"></p>`,
  );
  const status = el('[role="status"]'),
    queryInput = el<HTMLInputElement>("#friend-query"),
    input = el<HTMLInputElement>("#friend-code");
  const copyUidBtn = dialog.querySelector<HTMLButtonElement>("#copy-my-uid");
  if (copyUidBtn && myUid) {
    copyUidBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(String(myUid));
        status.textContent = "已复制我的账号 ID：" + myUid;
      } catch {
        status.textContent = "我的账号 ID：" + myUid;
      }
    };
  }
  el<HTMLFormElement>("#direct-add-form").onsubmit = async (e) => {
    e.preventDefault();
    const q = queryInput.value.trim();
    if (!q) return;
    status.textContent = "正在发送申请…";
    try {
      await api("rooms/add", { query: q });
      close();
      note("已发送好友申请");
    } catch (err: any) {
      status.textContent = err?.message || "添加失败";
    }
  };
  el<HTMLButtonElement>("#create-invite").onclick = async () => {
    try {
      const { token } = await api("rooms/invite", {});
      const QR = await import("qrcode");
      if (!dialog.open) return;
      await QR.toCanvas(el("canvas"), "ichat:invite:" + token, {
        width: 196,
        margin: 3,
      });
      el("output").textContent = token;
      el("#my-invite").hidden = false;
      el<HTMLButtonElement>("#copy-invite").onclick = async () => {
        try {
          await navigator.clipboard.writeText(token);
          status.textContent = "邀请码已复制。";
        } catch {
          status.textContent = "请长按或选择上方邀请码复制。";
        }
      };
    } catch (e: any) {
      status.textContent = e.message;
    }
  };
  el<HTMLButtonElement>("#open-camera-scan").onclick = () => {
    void scanPanel(async (token) => {
      const r = await api("rooms/join", { token });
      close();
      joined(r.id);
      note("已添加好友");
    });
  };
  el<HTMLInputElement>("#qr-photo").onchange = async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const value = tokenOf(await decodeImageFile(f));
      if (!value) throw Error("未识别到 iChat 好友邀请码");
      input.value = value;
      status.textContent = "二维码已识别";
    } catch (e: any) {
      status.textContent = e.message;
    }
  };
  el<HTMLFormElement>("#code-add-form").onsubmit = async (e) => {
    e.preventDefault();
    const token = tokenOf(input.value);
    if (!token) {
      status.textContent = "请输入有效的邀请码";
      return;
    }
    try {
      const r = await api("rooms/join", { token });
      close();
      joined(r.id);
    } catch (e: any) {
      status.textContent = e.message;
    }
  };
}
export async function friendRequests(
  joined: (id: string) => void,
  onChanged?: () => void,
) {
  const p = panel("新的朋友", '<div class="panel-card" id="requests"></div><p role="status"></p>');
  const list = p.el<HTMLElement>("#requests");
  p.dialog.addEventListener("close", () => onChanged?.(), { once: true });
  async function refresh() {
    const { requests } = await api("rooms/requests");
    list.replaceChildren();
    if (!requests.length) list.textContent = "暂无好友申请";
    for (const item of requests) {
      const row = document.createElement("div");
      row.className = "uid-banner";
      const name = document.createElement("span");
      name.textContent = item.name ? item.name + " · " + item.uid : "账号 " + item.uid;
      row.append(name);
      const actions = document.createElement("span");
      actions.className = "voice-actions";
      for (const [action, label, cls] of [
        ["accept", "接受", "primary"],
        ["decline", "拒绝", "soft-btn"],
      ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = cls;
        button.textContent = label;
        button.onclick = async () => {
          try {
            const result = await api("rooms/" + action, { id: item.id });
            if (result.id) {
              p.close();
              joined(result.id);
            } else {
              await refresh();
              onChanged?.();
            }
          } catch (error: any) {
            p.el('[role="status"]').textContent = error.message;
          }
        };
        actions.append(button);
      }
      row.append(actions);
      list.append(row);
    }
  }
  await refresh().catch((e) => { p.el('[role="status"]').textContent = e.message; });
}

export function groupPanel(
  box: Mailbox,
  account: string,
  done: (id: string) => void,
) {
  const contacts = box.rooms
    .filter((r) => r.direct)
    .flatMap((r) => r.members.filter((m) => m.account !== account));
  const { el, close } = panel(
    "发起群聊",
    `<form><label for="group-name">群名称</label><input id="group-name" placeholder="输入群名称" maxlength="32" required><fieldset><legend>选择联系人</legend>` +
      (contacts.length
        ? contacts
            .map(
              (m) =>
                '<label class="member-option"><input type="checkbox" name="member" value="' +
                safeText(m.account) +
                '"><span>' +
                safeText(memberName(m)) +
                "</span></label>",
            )
            .join("")
        : '<p class="fieldset-empty">暂无可邀请的联系人，请先添加好友</p>') +
      '</fieldset><button class="primary">创建群聊</button></form><p role="status"></p>',
  );
  el<HTMLFormElement>("form").onsubmit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    try {
      const r = await api("rooms/group", {
        title: el<HTMLInputElement>("#group-name").value.trim(),
        members: new FormData(form).getAll("member"),
      });
      close();
      done(r.id);
    } catch (e) {
      el('[role="status"]').textContent = e.message;
    }
  };
}
export function roomDetails(room: Room, box: Mailbox, account: string) {
  const management = !room.direct && room.owner === account;
  const changed = new Set(box.verifyChanges(room));
  const { el, close } = panel(
    room.direct ? "会话详情" : "群管理",
    "<h3>成员与设备指纹</h3><p>首次联系或更换设备时，请用另一种方式与对方核对指纹。</p>" +
      room.members
        .map(
          (m) =>
            '<div class="member-key"><strong>' +
            safeText(memberName(m)) + (changed.has(m) ? " · 设备已变更" : "") +
            "</strong><code>" +
            safeText(
              m.fingerprint?.match(/.{1,4}/g)?.join(" ") || "等待首次登录",
            ) +
            "</code></div>",
        )
        .join("") +
      (changed.size
        ? '<button class="primary" id="trust">已核对，信任新设备</button>'
        : "") +
      (management ? '<button id="manage-members">编辑群名和成员</button>' : ""),
  );
  if (management)
    el("#manage-members").onclick = () => {
      close();
      const choices = new Map(room.members.map((m) => [m.account, m]));
      for (const r of box.rooms.filter((x) => x.direct))
        for (const m of r.members) choices.set(m.account, m);
      const p = panel(
        "编辑群聊",
        '<form><label for="edit-group">群名称</label><input id="edit-group" maxlength="32" required><fieldset><legend>群成员</legend>' +
          [...choices.values()]
            .filter((m) => m.account !== account)
            .map(
              (m) =>
                '<label><input name="who" type="checkbox" value="' +
                safeText(m.account) +
                '" ' +
                (room.members.some((x) => x.account === m.account)
                  ? "checked"
                  : "") +
                ">" +
                safeText(memberName(m)) +
                "</label>",
            )
            .join("") +
          '</fieldset><button class="primary">保存</button></form><p role="status"></p>',
      );
      p.el<HTMLInputElement>("#edit-group").value = room.title;
      p.el<HTMLFormElement>("form").onsubmit = async (e) => {
        e.preventDefault();
        try {
          await api("rooms/manage", {
            room: room.id,
            title: p.el<HTMLInputElement>("#edit-group").value,
            members: [
              account,
              ...new FormData(e.currentTarget as HTMLFormElement).getAll("who"),
            ],
          });
          await box.pump();
          p.close();
        } catch (error) {
          p.el('[role="status"]').textContent = error.message;
        }
      };
    };
  if (changed.size)
    el<HTMLButtonElement>("#trust").onclick = async () => {
      const button = el<HTMLButtonElement>("#trust");
      button.disabled = true;
      try {
        await box.trust(room);
        close();
        note("已更新设备指纹");
      } catch (e) {
        button.disabled = false;
        err(e);
      }
    };
}
