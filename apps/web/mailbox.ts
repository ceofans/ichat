import * as pgp from "openpgp";
import { api } from "./ui";
import {
  read,
  deviceWrite,
  change,
  clearSession,
  putFile,
  getFile,
  pendingFiles,
  messageBatch,
} from "./store";
import { messageIndex } from "./message-index";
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
const MAX_ITEMS = 100000;
const MAX_PAYLOAD = 64 * 1024 * 1024;
const MAX_ARCHIVE = 96 * 1024 * 1024;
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
  let pendingRequests = 0;
  let status = "正在联机…",
    published = false,
    stopped = false;
  const sound = new Set<string>();
  const pins: Record<string, string> = (await read("meta", "pins")) || {};
  const verifyChanges = (r: Room) =>
    r.members.filter(
      (m) =>
        m.fingerprint && pins[m.account] && pins[m.account] !== m.fingerprint,
    );
  async function decryptRow(row: any): Promise<Body> {
    const bytes = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: row.local.iv,
        additionalData: encoder.encode(row.room + "/" + row.id),
      },
      vault.wrap,
      row.local.data,
    );
    return JSON.parse(decoder.decode(bytes));
  }

  const index = messageIndex(decryptRow);
  let dirty = false;
  const updates =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel("ichat-messages-" + s.device)
      : undefined;

  async function remember(row: any, body?: Body) {
    if (!row?.room) return;
    index.index(row);
    await index.preview(row, body);
    dirty = true;
  }
  if (updates)
    updates.onmessage = async ({ data }) => {
      if (stopped || typeof data !== "string") return;
      const row = await read("messages", data);
      if (row && !stopped) {
        await remember(row);
        onChange();
      }
    };
  async function save(id: string, update: (old: any) => any, body?: Body) {
    const fileId = body?.kind === "file" ? body.blobId : undefined;
    const row = await change(s.device, id, update, fileId);
    if (fileId && row) scheduleFiles();
    if (row) {
      await remember(row, body);
      if (!stopped) updates?.postMessage(id);
    }
    return row;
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
    const changed = JSON.stringify(data.rooms) !== JSON.stringify(rooms);
    if (changed && rooms.some((room) => verifyChanges(room).length))
      recoverPending = true;
    rooms = data.rooms;
    pendingRequests = Number(data.pendingRequests || 0);
    for (const r of rooms)
      for (const m of r.members) {
        if (m.account === s.account && m.avatar && !avatar) {
          avatar = m.avatar;
          await persist("avatar", avatar);
        }
        // A changed peer key becomes trusted only through the confirmation UI.
        if (m.fingerprint && !pins[m.account]) {
          try {
            await parse(m);
            pins[m.account] = m.fingerprint;
          } catch {
            m.key = null;
          }
        }
      }
    await deviceWrite(s.device, (t) => {
      const meta = t.objectStore("meta"),
        req = meta.get("pins");
      req.onsuccess = () => {
        const saved = req.result || {};
        for (const [id, key] of Object.entries<string>(saved)) {
          if (pins[id] !== key) {
            pins[id] = key;
            recoverPending = dirty = true;
          }
        }
        if (Object.keys(saved).length !== Object.keys(pins).length)
          meta.put(pins, "pins");
      };
      if (changed) meta.put(rooms, "rooms");
    });
    dirty ||= changed;
  }
  async function flush() {
    const pending = [...index.queued].map((id) => index.entries.get(id)!);
    pending.sort((a, b) => a.created.localeCompare(b.created));
    for (const { id } of pending) {
      if (stopped) return;
      const m = await read("messages", id);
      if (m?.status !== "queued") {
        await remember(m);
        continue;
      }
      if (Date.now() - Date.parse(m.created) > 7 * 86400000) {
        await save(m.id, (v) => v && { ...v, status: "expired" });
        continue;
      }
      const room = rooms.find((r) => r.id === m.room);
      if (
        !room ||
        m.recipientAccounts !==
          room.members
            .map((x) => x.account)
            .sort()
            .join(",")
      ) {
        await save(
          m.id,
          (v) => v && { ...v, status: "membershipChanged", packet: undefined },
        );
        sound.delete(m.id);
        continue;
      }
      if (room.members.some((x) => !x.key) || verifyChanges(room).length)
        continue;
      const keys = room.members.map((x) => x.account + "/" + x.fingerprint);
      let encrypted = m.packet;
      if (!encrypted || keys.join() !== m.keys?.join()) {
        const payload = {
          room: m.room,
          id: m.id,
          sender: s.account,
          body: await decryptRow(m),
        };
        encrypted = await pgp.encrypt({
          message: await pgp.createMessage({ text: JSON.stringify(payload) }),
          encryptionKeys: await Promise.all(room.members.map(parse)),
          signingKeys: privateKey,
        });
        await save(m.id, (v) => v && { ...v, packet: encrypted, keys });
      }
      const out = await api("rooms/post", {
        id: m.id,
        room: m.room,
        keys,
        content: encrypted,
      });
      await save(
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
  let recoverPending = true;

  async function receive(incoming: any) {
    const old = await read("messages", incoming.id);
    if (old?.local) {
      if (old.room !== incoming.room || old.sender !== incoming.sender)
        return false;
      if (!index.entries.has(old.id)) await remember(old);
      return true;
    }
    let room = rooms.find((r) => r.id === incoming.room);
    if (
      !room ||
      !room.members.some((m) => m.account === incoming.sender && m.key)
    ) {
      await refreshRooms();
      room = rooms.find((r) => r.id === incoming.room);
    }
    const member = room?.members.find((x) => x.account === incoming.sender);
    if (!room || !member?.key || verifyChanges(room).length) return false;
    const header = {
      id: incoming.id,
      room: room.id,
      sender: incoming.sender,
      created: incoming.created,
    };
    let body: Body;
    try {
      const result = await pgp.decrypt({
        message: await pgp.readMessage({ armoredMessage: incoming.content }),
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
      body = obj.body;
    } catch {
      await save(incoming.id, (v) => v || { ...header, status: "unreadable" });
      return false;
    }
    const local = await seal(room.id, incoming.id, body);
    await save(
      incoming.id,
      (v) =>
        v?.local
          ? v
          : {
              ...header,
              status: "received",
              unread: true,
              local,
            },
      body,
    );
    return true;
  }

  async function syncPages(after: number, pendingBefore?: number) {
    while (!stopped) {
      const page = await api("rooms/page", { after, pendingBefore });
      const ackIds: string[] = [];
      for (const incoming of page.rows) {
        if (stopped) return;
        if (!Number.isSafeInteger(incoming.seq) || incoming.seq <= after)
          throw Error("同步位置无效");
        if (incoming.sender === s.account) {
          await save(
            incoming.id,
            (v) =>
              v && {
                ...v,
                status: incoming.pending.length ? "stored" : "delivered",
                packet: undefined,
              },
          );
        } else if (incoming.content && (await receive(incoming))) {
          ackIds.push(incoming.id);
        }
        after = incoming.seq;
      }
      // A failed ACK must leave this page eligible for idempotent replay.
      if (ackIds.length) await api("rooms/ack", { ids: ackIds });
      if (pendingBefore === undefined && page.rows.length)
        await persist("roomCursor", after);
      if (!page.more || !page.rows.length) return;
    }
  }

  async function sync() {
    const cursor = (await read("meta", "roomCursor")) || 0;
    if (recoverPending) {
      recoverPending = false;
      try {
        if (cursor) await syncPages(0, cursor);
      } catch (error) {
        recoverPending = true;
        throw error;
      }
    }
    await syncPages(cursor);
  }

  async function encryptBytes(blobId: string, bytes: ArrayBuffer) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode("file/" + blobId) },
      vault.wrap,
      bytes,
    );
    return { iv, data };
  }

  const downloads = new Map<string, Promise<Blob>>();
  let fileWork = Promise.resolve();
  function loadFile(body: FileBody): Promise<Blob> {
    const previous = downloads.get(body.blobId);
    if (previous) return previous;
    const work = fileWork
      .then(() => openFile(body))
      .finally(() => downloads.delete(body.blobId));
    downloads.set(body.blobId, work);
    fileWork = work.then(
      () => {},
      () => {},
    );
    return work;
  }

  async function openFile(body: FileBody): Promise<Blob> {
    if (stopped) throw Error("会话已结束");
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
    if (!res.ok)
      throw Object.assign(Error("文件暂不可用或已过期"), {
        status: res.status,
      });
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
    if (plainBytes.byteLength !== body.size) throw Error("文件长度不符");
    const sealed = await encryptBytes(body.blobId, plainBytes);
    await deviceWrite(
      s.device,
      (t) => {
        t.objectStore("files").put(sealed, body.blobId);
        t.objectStore("meta").put("", "download:" + body.blobId);
      },
      true,
    );
    scheduleFiles();
    return new Blob([plainBytes], { type: body.mime });
  }

  let fileTimer = 0,
    handlingFiles = false,
    moreFiles = false;
  let fileRetry = 2000;
  function scheduleFiles(delay = 0) {
    if (stopped || !navigator.onLine) return;
    if (handlingFiles) {
      moreFiles = true;
      return;
    }
    clearTimeout(fileTimer);
    fileTimer = window.setTimeout(() => void drainFiles(), delay);
  }
  async function drainFiles() {
    fileTimer = 0;
    if (handlingFiles || stopped) return;
    handlingFiles = true;
    let failed = false;
    try {
      for (const [blobId, messageId] of await pendingFiles()) {
        if (stopped || !navigator.onLine) break;
        try {
          if (messageId) {
            const row = await read("messages", messageId);
            const body = row?.local && (await decryptRow(row));
            if (body?.kind !== "file" || body.blobId !== blobId)
              throw Error("文件记录缺失");
            await loadFile(body);
          }
          await api("rooms/blob/" + blobId + "/ack", {});
        } catch (error) {
          if (error.status !== 404) {
            failed = true;
            continue;
          }
        }
        await deviceWrite(s.device, (t) =>
          t.objectStore("meta").delete("download:" + blobId),
        );
      }
    } catch {
      failed = true;
    } finally {
      handlingFiles = false;
      if (moreFiles || failed) scheduleFiles(moreFiles ? 0 : fileRetry);
      moreFiles = false;
      fileRetry = failed ? Math.min(60000, fileRetry * 2) : 2000;
    }
  }

  async function queue(room: string, body: Body) {
    if (!valid(body) || !rooms.some((r) => r.id === room))
      throw Error("内容无效，文字最多 2000 字，录音最多 30 秒");
    const target = rooms.find((r) => r.id === room)!;
    const id = crypto.randomUUID(),
      local = await seal(room, id, body);
    if (verifyChanges(target).length) throw Error("请先在会话详情核对设备指纹");
    await save(id, () => ({
      id,
      room,
      local,
      sender: s.account,
      created: new Date().toISOString(),
      status: "queued",
      recipientAccounts: target.members
        .map((x) => x.account)
        .sort()
        .join(","),
    }));
    sound.add(id);
    onChange();
    void pump(false).catch(() => {});
  }
  async function sendFile(room: string, file: File) {
    const target = rooms.find((r) => r.id === room);
    if (!target) throw Error("请选择一个会话");
    if (verifyChanges(target).length) throw Error("请先在会话详情核对设备指纹");
    if (!file.size || file.size > CLOUD_MAX_BYTES)
      throw Error("云端加密传输支持 10 MB 以内文件");
    const plainBytes = await file.arrayBuffer();
    const fileKey = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt"],
    );
    const rawKey = new Uint8Array(
      await crypto.subtle.exportKey("raw", fileKey),
    );
    const fileIv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: fileIv },
      fileKey,
      plainBytes,
    );
    const recipients = target.members
      .map((x) => x.account)
      .sort()
      .join(",");
    const res = await fetch(
      "/api/rooms/blob?room=" + encodeURIComponent(room),
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: cipher,
        signal: AbortSignal.timeout(60000),
      },
    );
    const out = await res.json();
    if (!res.ok) throw Error(out.error || "文件上传失败");
    await putFile(s.device, out.id, await encryptBytes(out.id, plainBytes));
    const current = rooms.find((r) => r.id === room);
    if (
      current?.members
        .map((x) => x.account)
        .sort()
        .join(",") !== recipients
    )
      throw Error("成员已变更，请重新发送");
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
  let running: Promise<void> | undefined;
  let again = false,
    refresh = false,
    retryTimer = 0,
    retryDelay = 2000;
  const pump = (includeRooms = true): Promise<void> => {
    if (stopped) return Promise.resolve();
    refresh ||= includeRooms;
    if (running) {
      again = true;
      return running;
    }
    clearTimeout(retryTimer);
    running = (async () => {
      do {
        again = false;
        const before = status;
        if (!navigator.onLine) {
          status = "正在联机…";
          if (before !== status) onChange();
          break;
        }
        try {
          if (!published) {
            await publish();
            refresh = true;
          }
          if (refresh) {
            refresh = false;
            await refreshRooms();
          }
          await sync();
          await flush();
          retryDelay = 2000;
          status = "已连接";
        } catch (e) {
          status = e.status === 401 ? "会话已过期" : "正在联机…";
          if (e.status === 401 && !stopped) {
            stop();
            await clearSession(s.device);
            location.replace("/");
          } else if (!stopped) {
            refresh = true;
            again = false;
            retryTimer = window.setTimeout(() => void pump(), retryDelay);
            retryDelay = Math.min(60000, retryDelay * 2);
          }
        }
        if (!fileTimer) scheduleFiles();
        if (!stopped && (dirty || before !== status)) onChange();
        dirty = false;
      } while (again && !stopped);
    })().finally(() => {
      running = undefined;
    });
    return running;
  };

  function stop() {
    stopped = true;
    clearTimeout(retryTimer);
    clearTimeout(fileTimer);
    updates?.close();
    sound.clear();
  }

  await index.load();
  return {
    get rooms() {
      return rooms;
    },
    get pendingRequests() {
      return pendingRequests;
    },
    get unread() {
      return index.unread;
    },
    timeline: index.timeline,
    latest: index.latest,
    page: index.page,
    get status() {
      return status;
    },
    name: () => name,
    avatar: () => avatar,
    fingerprint,
    body: (id: string) => index.previews.get(id),
    pump,
    verifyChanges,
    async backup(password: string, reportMissing?: (count: number) => void) {
      if (password.length < 12) throw Error("请设置至少 12 位的备份口令");
      const items = [],
        files: Record<string, string> = {};
      const missing = new Set<string>();
      let after: string | undefined,
        bytes = 0;
      const check = (extra: number) => {
        bytes += extra;
        if (bytes > MAX_PAYLOAD) throw Error("备份内容超过 64 MB，未导出");
      };
      for (;;) {
        const batch = await messageBatch(after);
        const rows = batch.filter((row) => row.room && row.local);
        for (let i = 0; i < rows.length; i += 32) {
          const chunk = rows.slice(i, i + 32);
          const bodies = await Promise.all(chunk.map(decryptRow));
          for (const [j, row] of chunk.entries()) {
            const { id, room, sender, created, status, recipientAccounts } =
              row;
            const body = bodies[j];
            if (!valid(body)) throw Error("本机记录无效，未导出");
            const item = {
              id,
              room,
              sender,
              created,
              status,
              recipientAccounts,
              body,
            };
            if (items.length >= MAX_ITEMS)
              throw Error("备份超过 10 万条，未导出");
            check(encoder.encode(JSON.stringify(item)).length);
            items.push(item);
            if (
              body.kind !== "file" ||
              files[body.blobId] ||
              missing.has(body.blobId)
            )
              continue;
            if (!(await getFile(body.blobId))) {
              missing.add(body.blobId);
              continue;
            }
            check(4 * Math.ceil(body.size / 3));
            const blob = await loadFile(body);
            if (blob.size !== body.size) throw Error("附件长度不符，未导出");
            files[body.blobId] = bytesToBase64(
              new Uint8Array(await blob.arrayBuffer()),
            );
          }
        }
        if (batch.length < 256) break;
        after = batch.at(-1).id;
      }
      const payload = JSON.stringify({
        version: 2,
        account: s.account,
        secret: privateKey.armor(),
        pins,
        items,
        files,
      });
      if (encoder.encode(payload).length > MAX_PAYLOAD)
        throw Error("备份内容超过 64 MB，未导出");
      const archive = await pgp.encrypt({
        message: await pgp.createMessage({ text: payload }),
        passwords: [password],
      });
      if (archive.length > MAX_ARCHIVE) throw Error("备份文件过大，未导出");
      reportMissing?.(missing.size);
      return archive;
    },
    async restore(file: File, password: string) {
      if (!file.size || file.size > MAX_ARCHIVE)
        throw Error("备份文件大小无效");
      const result = await pgp.decrypt({
        message: await pgp.readMessage({ armoredMessage: await file.text() }),
        passwords: [password],
      });
      const payload = String(result.data);
      if (encoder.encode(payload).length > MAX_PAYLOAD)
        throw Error("备份内容超过 64 MB");
      const data = JSON.parse(payload);
      if (
        ![1, 2].includes(data.version) ||
        data.account !== s.account ||
        !Array.isArray(data.items) ||
        data.items.length > MAX_ITEMS ||
        (data.version === 2 &&
          (!data.files ||
            typeof data.files !== "object" ||
            Array.isArray(data.files)))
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
      const entries = [],
        fileSizes = new Map<string, number>();
      const restoredFiles = new Map<
        string,
        Awaited<ReturnType<typeof encryptBytes>>
      >();
      const seen = new Set<string>();
      for (const item of data.items) {
        if (
          typeof item.id !== "string" ||
          !item.id ||
          seen.has(item.id) ||
          typeof item.room !== "string" ||
          typeof item.sender !== "string" ||
          !Number.isFinite(Date.parse(item.created)) ||
          !valid(item.body)
        )
          throw Error("备份中的记录无效");
        seen.add(item.id);
        if (item.body.kind === "file")
          fileSizes.set(item.body.blobId, item.body.size);
        const local = await seal(item.room, item.id, item.body);
        const status = [
          "queued",
          "stored",
          "delivered",
          "received",
          "expired",
          "membershipChanged",
        ].includes(item.status)
          ? item.status
          : "received";
        entries.push({
          id: item.id,
          room: item.room,
          sender: item.sender,
          created: item.created,
          local,
          status:
            status === "queued" &&
            (!item.recipientAccounts || item.sender !== s.account)
              ? "membershipChanged"
              : status,
          recipientAccounts:
            typeof item.recipientAccounts === "string"
              ? item.recipientAccounts
              : undefined,
          unread: false,
        });
      }
      if (data.version === 2) {
        for (const [id, encoded] of Object.entries(data.files)) {
          if (!fileSizes.has(id) || typeof encoded !== "string")
            throw Error("备份附件无效");
          const bytes = base64ToBytes(encoded);
          if (bytes.length !== fileSizes.get(id))
            throw Error("备份附件长度不符");
          restoredFiles.set(id, await encryptBytes(id, bytes.buffer));
        }
      }
      const restoredPins: Record<string, string> = {};
      if (data.version === 2 && data.pins) {
        for (const [id, fp] of Object.entries(data.pins)) {
          if (typeof fp !== "string" || !/^[0-9a-f]{40,64}$/.test(fp))
            throw Error("备份指纹无效");
          restoredPins[id] = fp;
        }
      }
      stopped = true;
      let replaced = false;
      try {
        if (running) await running;
        await api("rooms/profile", {
          key: pub.armor(),
          fingerprint: pub.getFingerprint(),
          name,
          replace: fingerprint,
        });
        replaced = pub.getFingerprint() !== fingerprint;
        await deviceWrite(
          s.device,
          (t) => {
            const meta = t.objectStore("meta"),
              messages = t.objectStore("messages");
            const files = t.objectStore("files");
            meta.put(
              { ...vault, iv, sealed: secret, publicKey: pub.armor() },
              "vault",
            );
            meta.put(
              { ...restoredPins, ...pins, [s.account]: pub.getFingerprint() },
              "pins",
            );
            meta.delete("roomCursor");
            for (const [id, file] of restoredFiles) files.put(file, id);
            for (const row of entries) {
              const r = messages.get(row.id);
              r.onsuccess = () => {
                if (!r.result || r.result.status === "unreadable")
                  messages.put(row);
              };
            }
          },
          true,
        );
        location.reload();
      } catch (e) {
        stopped = false;
        if (replaced) {
          await api("rooms/profile", {
            key: vault.publicKey,
            fingerprint,
            name,
            replace: pub.getFingerprint(),
          });
        }
        throw e;
      }
    },
    async trust(r: Room) {
      if (running) await running;
      const changed = verifyChanges(r);
      for (const member of changed) await parse(member);
      const current = rooms.find((room) => room.id === r.id);
      if (
        !current ||
        changed.some(
          (m) =>
            current.members.find((peer) => peer.account === m.account)
              ?.fingerprint !== m.fingerprint,
        )
      )
        throw Error("设备信息已更新，请重新核对");
      await deviceWrite(s.device, (t) => {
        const meta = t.objectStore("meta"),
          req = meta.get("pins");
        req.onsuccess = () => {
          const next = { ...pins, ...req.result };
          for (const m of changed) next[m.account] = m.fingerprint!;
          meta.put(next, "pins");
        };
      });
      for (const m of changed) pins[m.account] = m.fingerprint!;
      recoverPending = dirty = true;
      onChange();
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
      const list = index.timeline(room);
      if (!list?.unread) return;
      const unread = list.messages.filter((x) => x.unread);
      await deviceWrite(s.device, (t) => {
        const messages = t.objectStore("messages");
        for (const { id } of unread) {
          const req = messages.get(id);
          req.onsuccess = () => {
            if (req.result?.unread)
              messages.put({ ...req.result, unread: false });
          };
        }
      });
      for (const item of unread) {
        index.index({ ...item, unread: false });
        if (!stopped) updates?.postMessage(item.id);
      }
    },
    queue,
    sendFile,
    loadFile,
    stop,
  };
}
export type Mailbox = Awaited<ReturnType<typeof mailbox>>;
