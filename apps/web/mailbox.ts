import * as pgp from "openpgp";
import { api } from "./ui";
import { read, deviceWrite, change, clearSession, putFile, getFile } from "./store";
import { people } from "../../packages/shared/demo.js";

export type Member = {
  account: string;
  name: string | null;
  avatar?: string | null;
  key: string | null;
  fingerprint: string | null;
  device: string | null;
};
export type Room = {
  id: string;
  title: string;
  owner: string;
  direct: boolean;
  members: Member[];
};
export type FileBody = {
  kind: "file";
  name: string;
  mime: string;
  size: number;
  blobId: string;
  key: string;
  iv: string;
};
export type Body =
  | { kind: "text"; text: string }
  | { kind: "voice"; audio: string; mime: string; seconds: number }
  | FileBody;
const CLOUD_MAX_BYTES = 10 * 1024 * 1024;
function bytesToBase64(bytes: Uint8Array) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192)
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(out);
}
function base64ToBytes(text: string) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
const encoder = new TextEncoder(),
  decoder = new TextDecoder();
const known = new Map<string, Promise<pgp.Key>>();
function parse(member: Member) {
  if (!member.key || !member.fingerprint)
    throw Error("等待联系人首次打开聊天页");
  if (!known.has(member.key))
    known.set(member.key, pgp.readKey({ armoredKey: member.key }));
  return known.get(member.key)!.then((key) => {
    if (key.isPrivate() || key.getFingerprint() !== member.fingerprint)
      throw Error("设备指纹不符");
    return key;
  });
}
function valid(body: any): body is Body {
  if (body?.kind === "text") {
    return (
      typeof body.text === "string" &&
      !!body.text.trim() &&
      body.text.length <= 2000
    );
  }
  if (body?.kind === "voice") {
    return (
      typeof body.audio === "string" &&
      body.audio.length <= 340000 &&
      /^[A-Za-z0-9+/]+=*$/.test(body.audio) &&
      ["audio/webm", "audio/ogg", "audio/mp4"].includes(body.mime) &&
      Number.isFinite(body.seconds) &&
      body.seconds > 0 &&
      body.seconds <= 30
    );
  }
  if (body?.kind === "file") {
    return (
      typeof body.name === "string" &&
      body.name.length > 0 &&
      body.name.length <= 200 &&
      typeof body.mime === "string" &&
      body.mime.length <= 120 &&
      Number.isSafeInteger(body.size) &&
      body.size > 0 &&
      body.size <= CLOUD_MAX_BYTES &&
      typeof body.blobId === "string" &&
      /^[0-9a-f-]{36}$/i.test(body.blobId) &&
      typeof body.key === "string" &&
      body.key.length <= 64 &&
      typeof body.iv === "string" &&
      body.iv.length <= 32
    );
  }
  return false;
}
export function memberName(m: Member) {
  return people[m.account] || m.name || "内测用户 " + m.account.slice(0, 4);
}
export function roomName(r: Room, account: string) {
  return r.direct
    ? memberName(r.members.find((m) => m.account !== account)!)
    : r.title;
}
export async function mailbox(
  s: any,
  onChange: () => void,
  onConfirmed: () => void,
) {
  const persist = (key: string, value: any) =>
    deviceWrite(s.device, (t) => t.objectStore("meta").put(value, key));
  let vault = await read("meta", "vault");
  if (!vault) {
    const wrap = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    const pair = await pgp.generateKey({
      type: "ecc",
      curve: "nistP256",
      userIDs: [{ name: "iChat device" }],
      format: "armored",
    });
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      wrap,
      encoder.encode(pair.privateKey),
    );
    const candidate = { wrap, iv, sealed, publicKey: pair.publicKey };
    await deviceWrite(s.device, (t) => {
      const meta = t.objectStore("meta"),
        r = meta.get("vault");
      r.onsuccess = () => {
        vault = r.result || candidate;
        if (!r.result) meta.put(candidate, "vault");
      };
    });
  }
  const secret = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: vault.iv },
    vault.wrap,
    vault.sealed,
  );
  const privateKey = await pgp.readPrivateKey({
    armoredKey: decoder.decode(secret),
  });
  const fingerprint = privateKey.getFingerprint();
  let name =
    (await read("meta", "alias")) ||
    people[s.account] ||
    "内测用户 " + s.account.slice(0, 4);
  let avatar: string | null = (await read("meta", "avatar")) || null;
  let rooms: Room[] = (await read("meta", "rooms")) || [];
  let status = "正在联机…",
    published = false,
    stopped = false;
  const sound = new Set<string>(),
    plain = new Map<string, Body>();
  const pins: Record<string, string> = (await read("meta", "pins")) || {};
  const verifyChanges = (r: Room) =>
    r.members.filter(
      (m) =>
        m.fingerprint && pins[m.account] && pins[m.account] !== m.fingerprint,
    );
  let rows: any[] = [];
  async function fetchRows() {
    rows = ((await read("messages")) || [])
      .filter((m) => m.room)
      .sort((a, b) => a.created.localeCompare(b.created));
    for (const m of rows) {
      if (plain.has(m.id) || !m.local) continue;
      const bytes = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: m.local.iv,
          additionalData: encoder.encode(m.room + "/" + m.id),
        },
        vault.wrap,
        m.local.data,
      );
      plain.set(m.id, JSON.parse(decoder.decode(bytes)));
    }
    onChange();
  }
  async function seal(room: string, id: string, body: Body) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(room + "/" + id) },
      vault.wrap,
      encoder.encode(JSON.stringify(body)),
    );
    return { iv, data };
  }
  async function publish(includeAvatar = false) {
    await api("rooms/profile", {
      key: vault.publicKey,
      fingerprint,
      name,
      ...(includeAvatar || avatar ? { avatar } : {}),
    });
    await persist("alias", name);
    if (includeAvatar) await persist("avatar", avatar);
    published = true;
  }
  async function refreshRooms() {
    const data = await api("rooms/list");
    rooms = data.rooms;
    for (const r of rooms)
      for (const m of r.members) {
        if (m.account === s.account && m.avatar && !avatar) {
          avatar = m.avatar;
          await persist("avatar", avatar);
        }
        if (m.fingerprint && pins[m.account] !== m.fingerprint) {
          await parse(m);
          pins[m.account] = m.fingerprint;
        }
      }
    await persist("pins", pins);
    await persist("rooms", rooms);
  }
  async function flush() {
    for (const m of rows.filter((m) => m.status === "queued")) {
      if (Date.now() - Date.parse(m.created) > 7 * 86400000) {
        await change(s.device, m.id, (v) => v && { ...v, status: "expired" });
        continue;
      }
      const room = rooms.find((r) => r.id === m.room);
      if (m.recipientAccounts && (!room || m.recipientAccounts !== room.members.map((x) => x.account).sort().join(","))) {
        await change(s.device, m.id, (v) => v && { ...v, status: "membershipChanged", packet: undefined });
        sound.delete(m.id);
        continue;
      }
      if (
        !room ||
        room.members.some((x) => !x.key) ||
        verifyChanges(room).length
      )
        continue;
      const keys = room.members.map((x) => x.account + "/" + x.fingerprint);
      let encrypted = m.packet;
      if (!encrypted || keys.join() !== m.keys?.join()) {
        const payload = {
          room: m.room,
          id: m.id,
          sender: s.account,
          body: plain.get(m.id),
        };
        encrypted = await pgp.encrypt({
          message: await pgp.createMessage({ text: JSON.stringify(payload) }),
          encryptionKeys: await Promise.all(room.members.map(parse)),
          signingKeys: privateKey,
        });
        await change(
          s.device,
          m.id,
          (v) => v && { ...v, packet: encrypted, keys },
        );
      }
      const out = await api("rooms/post", {
        id: m.id,
        room: m.room,
        keys,
        content: encrypted,
      });
      await change(
        s.device,
        m.id,
        (v) =>
          v && {
            ...v,
            packet: undefined,
            status: out.pending.length ? "stored" : "delivered",
          },
      );
      if (sound.delete(m.id)) onConfirmed();
    }
  }
  let cursor = (await read("meta", "roomCursor")) || 0;
  let recoveredUnreadable = false;
  async function sync() {
    cursor = (await read("meta", "roomCursor")) || 0;
    if (!recoveredUnreadable && rows.some((m) => m.status === "unreadable")) {
      recoveredUnreadable = true;
      cursor = 0;
    }
    for (let pages = 0; pages < 32; pages++) {
      const page = await api("rooms/page", { after: cursor });
      const ackIds: string[] = [];
      for (const incoming of page.rows) {
        if (incoming.sender === s.account) {
          await change(
            s.device,
            incoming.id,
            (v) =>
              v && {
                ...v,
                status: incoming.pending.length ? "stored" : "delivered",
                packet: undefined,
              },
          );
        } else if (incoming.content) {
          const room = rooms.find((r) => r.id === incoming.room);
          const member = room?.members.find(
            (x) => x.account === incoming.sender,
          );
          if (!member?.key || !room || verifyChanges(room).length) {
            status = "请核对成员设备";
            return;
          }
          let old = await read("messages", incoming.id);
          if (!old || old.status === "unreadable") {
            let local;
            try {
              const message = await pgp.readMessage({
                armoredMessage: incoming.content,
              });
              const result = await pgp.decrypt({
                message,
                decryptionKeys: privateKey,
                verificationKeys: await parse(member),
                expectSigned: true,
              });
              await result.signatures[0].verified;
              const obj = JSON.parse(String(result.data));
              if (
                obj.id !== incoming.id ||
                obj.room !== room.id ||
                obj.sender !== incoming.sender ||
                !valid(obj.body)
              )
                throw Error();
              local = await seal(room.id, incoming.id, obj.body);
              if (obj.body.kind === "file") {
                void loadFile(obj.body).then(onChange).catch(() => {});
              }
            } catch {
              await change(s.device, incoming.id, () => ({
                id: incoming.id,
                sender: incoming.sender,
                created: incoming.created,
                room: room.id,
                status: "unreadable",
              }));
              cursor = incoming.seq;
              await persist("roomCursor", cursor);
              continue;
            }
            await change(
              s.device,
              incoming.id,
              (v) =>
                !v || v.status === "unreadable"
                  ? {
                      id: incoming.id,
                      sender: incoming.sender,
                      created: incoming.created,
                      room: room.id,
                      status: "received",
                      unread: true,
                      local,
                    }
                  : v,
            );
          }
          const latestSaved = await read("messages", incoming.id);
          if (latestSaved && latestSaved.status !== "unreadable")
            ackIds.push(incoming.id);
        }
        cursor = incoming.seq;
        await persist("roomCursor", cursor);
      }
      if (ackIds.length) await api("rooms/ack", { ids: ackIds });
      if (!page.more) break;
    }
  }
  async function sealBytes(blobId: string, bytes: ArrayBuffer) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode("file/" + blobId) },
      vault.wrap,
      bytes,
    );
    await putFile(s.device, blobId, { iv, data });
  }
  async function loadFile(body: FileBody): Promise<Blob> {
    const local = await getFile(body.blobId);
    if (local?.iv && local?.data) {
      const plainBytes = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: local.iv,
          additionalData: encoder.encode("file/" + body.blobId),
        },
        vault.wrap,
        local.data,
      );
      return new Blob([plainBytes], { type: body.mime });
    }
    const res = await fetch("/api/rooms/blob/" + body.blobId, {
      cache: "no-store",
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw Error("文件暂不可用或已过期");
    const cipher = await res.arrayBuffer();
    const fileKey = await crypto.subtle.importKey(
      "raw",
      base64ToBytes(body.key),
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );
    const plainBytes = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(body.iv) },
      fileKey,
      cipher,
    );
    await sealBytes(body.blobId, plainBytes);
    void fetch("/api/rooms/blob/" + body.blobId + "/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => {});
    return new Blob([plainBytes], { type: body.mime });
  }
  async function queue(room: string, body: Body) {
    if (!valid(body) || !rooms.some((r) => r.id === room))
      throw Error("内容无效，文字最多 2000 字，录音最多 30 秒");
    const id = crypto.randomUUID(),
      local = await seal(room, id, body);
    const target = rooms.find((r) => r.id === room)!;
    if (verifyChanges(target).length)
      throw Error("请先在会话详情核对设备指纹");
    await change(s.device, id, () => ({
      id,
      room,
      local,
      sender: s.account,
      created: new Date().toISOString(),
      status: "queued",
      recipientAccounts: target.members.map((x) => x.account).sort().join(","),
    }));
    if (!(await read("messages", id)))
      throw Error("本机会话已变更，请重新打开聊天页");
    plain.set(id, body);
    sound.add(id);
    await fetchRows();
    void pump().catch(() => {});
  }
  async function sendFile(room: string, file: File) {
    if (!rooms.some((r) => r.id === room)) throw Error("请选择一个会话");
    if (!file.size || file.size > CLOUD_MAX_BYTES)
      throw Error("云端加密传输支持 10 MB 以内文件");
    const plainBytes = await file.arrayBuffer();
    const fileKey = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt"],
    );
    const rawKey = new Uint8Array(await crypto.subtle.exportKey("raw", fileKey));
    const fileIv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: fileIv },
      fileKey,
      plainBytes,
    );
    const res = await fetch("/api/rooms/blob?room=" + encodeURIComponent(room), {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: cipher,
      signal: AbortSignal.timeout(60000),
    });
    const out = await res.json();
    if (!res.ok) throw Error(out.error || "文件上传失败");
    await sealBytes(out.id, plainBytes);
    await queue(room, {
      kind: "file",
      name: (file.name || "未命名文件").slice(0, 200),
      mime: (file.type || "application/octet-stream").slice(0, 120),
      size: file.size,
      blobId: out.id,
      key: bytesToBase64(rawKey),
      iv: bytesToBase64(fileIv),
    });
  }
  let running: Promise<void> | undefined,
    again = false;
  const pump = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await fetchRows();
        if (!navigator.onLine) {
          status = "正在联机…";
          break;
        }
        try {
          if (!published) await publish();
          await refreshRooms();
          status = "已连接";
          await sync();
          await fetchRows();
          await flush();
        } catch (e) {
          status = e.status === 401 ? "会话已过期" : "正在联机…";
          if (e.status === 401 && !stopped) {
            stopped = true;
            await clearSession(s.device);
            location.replace("/");
          }
        }
        await fetchRows();
      } while (again && !stopped);
    })().finally(() => {
      running = undefined;
      onChange();
    });
    return running;
  };
  await fetchRows();
  return {
    get rooms() {
      return rooms;
    },
    get rows() {
      return rows;
    },
    get status() {
      return status;
    },
    name: () => name,
    avatar: () => avatar,
    fingerprint,
    body: (id: string) => plain.get(id),
    pump,
    verifyChanges,
    async backup(password: string) {
      if (password.length < 12) throw Error("请设置至少 12 位的备份口令");
      const items = rows
        .filter((m) => plain.has(m.id))
        .map((m) => ({
          id: m.id,
          room: m.room,
          sender: m.sender,
          created: m.created,
          status: m.status,
          body: plain.get(m.id),
        }));
      const payload = JSON.stringify({
        version: 1,
        account: s.account,
        secret: privateKey.armor(),
        items,
      });
      if (payload.length > 16 * 1024 * 1024)
        throw Error("备份大于 16 MB，请更换空间充足的设备后再操作");
      return await pgp.encrypt({
        message: await pgp.createMessage({ text: payload }),
        passwords: [password],
      });
    },
    async restore(file: File, password: string) {
      if (!file.size || file.size > 25 * 1024 * 1024)
        throw Error("备份文件大小无效");
      const result = await pgp.decrypt({
        message: await pgp.readMessage({ armoredMessage: await file.text() }),
        passwords: [password],
      });
      const data = JSON.parse(String(result.data));
      if (
        data.version !== 1 ||
        data.account !== s.account ||
        !Array.isArray(data.items) ||
        data.items.length > 25000
      )
        throw Error("这份备份不属于当前账号，或格式不受支持");
      const key = await pgp.readPrivateKey({ armoredKey: data.secret });
      const pub = key.toPublic(),
        iv = crypto.getRandomValues(new Uint8Array(12));
      const secret = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        vault.wrap,
        encoder.encode(key.armor()),
      );
      const entries = [];
      for (const item of data.items) {
        if (
          typeof item.id !== "string" ||
          typeof item.room !== "string" ||
          typeof item.sender !== "string" ||
          !Number.isFinite(Date.parse(item.created)) ||
          !valid(item.body)
        )
          throw Error("备份中的记录无效");
        const local = await seal(item.room, item.id, item.body);
        const status = [
          "queued",
          "stored",
          "delivered",
          "received",
          "expired",
        ].includes(item.status)
          ? item.status
          : "received";
        entries.push({
          id: item.id,
          room: item.room,
          sender: item.sender,
          created: item.created,
          local,
          status,
          unread: false,
        });
      }
      stopped = true;
      try {
        if (running) await running;
        await api("rooms/profile", {
          key: pub.armor(),
          fingerprint: pub.getFingerprint(),
          name,
          replace: fingerprint,
        });
        await deviceWrite(s.device, (t) => {
          const meta = t.objectStore("meta"),
            messages = t.objectStore("messages");
          meta.put(
            { ...vault, iv, sealed: secret, publicKey: pub.armor() },
            "vault",
          );
          pins[s.account] = pub.getFingerprint();
          meta.put(pins, "pins");
          meta.delete("roomCursor");
          const cursor = messages.openCursor();
          cursor.onsuccess = () => {
            const c = cursor.result;
            if (c) {
              if (c.value.status === "unreadable") c.delete();
              c.continue();
            }
          };
          for (const row of entries) {
            const r = messages.get(row.id);
            r.onsuccess = () => {
              if (!r.result || r.result.status === "unreadable")
                messages.put(row);
            };
          }
        });
        location.reload();
      } catch (e) {
        stopped = false;
        throw e;
      }
    },
    async trust(r: Room) {
      for (const m of verifyChanges(r)) {
        await parse(m);
        pins[m.account] = m.fingerprint!;
      }
      await persist("pins", pins);
      await pump();
    },
    async rename(value: string) {
      name = value;
      await publish();
      await pump();
    },
    async setAvatar(value: string | null) {
      avatar = value;
      await publish(true);
      await pump();
    },
    async markRead(room: string) {
      const unread = rows.filter((x) => x.room === room && x.unread);
      if (!unread.length) return;
      await Promise.all(
        unread.map((x) =>
          change(s.device, x.id, (v) => v && { ...v, unread: false }),
        ),
      );
      for (const m of unread) m.unread = false;
    },
    queue,
    sendFile,
    loadFile,
    stop: () => {
      stopped = true;
      sound.clear();
    },
  };
}
export type Mailbox = Awaited<ReturnType<typeof mailbox>>;
