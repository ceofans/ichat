const ready = new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open("ichat-preview-v1", 2);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    if (!db.objectStoreNames.contains("messages"))
      db.createObjectStore("messages", { keyPath: "id" });
    if (!db.objectStoreNames.contains("files")) db.createObjectStore("files");
  };
  req.onerror = () => reject(req.error);
  req.onsuccess = () => {
    req.result.onversionchange = () => req.result.close();
    resolve(req.result);
  };
});
export async function tx(
  stores: string[],
  mode: IDBTransactionMode,
  action: (t: IDBTransaction) => void,
) {
  const db = await ready;
  return new Promise<void>((resolve, reject) => {
    const t = db.transaction(stores, mode);
    t.oncomplete = () => resolve();
    t.onerror = t.onabort = () => reject(t.error || Error("本机存储不可用"));
    action(t);
  });
}
export async function read(store: string, key?: string) {
  let value;
  await tx([store], "readonly", (t) => {
    const s = t.objectStore(store);
    const r = key ? s.get(key) : s.getAll();
    r.onsuccess = () => {
      value = r.result;
    };
  });
  return value;
}
export const meta = (key: string, value: any) =>
  tx(["meta"], "readwrite", (t) => {
    t.objectStore("meta").put(value, key);
  });
export async function clearSession(device?: string) {
  await tx(["meta"], "readwrite", (t) => {
    const metaStore = t.objectStore("meta"),
      id = metaStore.get("identity");
    id.onsuccess = () => {
      if (!device || id.result?.device === device) {
        metaStore.delete("identity");
      }
    };
  });
}
export async function clearLocal(device?: string) {
  await tx(["meta", "messages", "files"], "readwrite", (t) => {
    const meta = t.objectStore("meta"),
      id = meta.get("identity");
    id.onsuccess = () => {
      if (!device || id.result?.device === device) {
        meta.clear();
        t.objectStore("messages").clear();
        t.objectStore("files").clear();
      }
    };
  });
  try {
    await (navigator as any).clearAppBadge?.();
  } catch {}
}
export async function putFile(device: string, id: string, value: any) {
  await tx(["meta", "files"], "readwrite", (t) => {
    const r = t.objectStore("meta").get("identity");
    r.onsuccess = () => {
      if (r.result?.device === device) t.objectStore("files").put(value, id);
    };
  });
}
export const getFile = (id: string) => read("files", id);
export async function deviceWrite(
  device: string,
  work: (t: IDBTransaction) => void,
  includeFiles = false,
) {
  const stores = includeFiles
    ? ["messages", "meta", "files"]
    : ["messages", "meta"];
  let current = false;
  await tx(stores, "readwrite", (t) => {
    const r = t.objectStore("meta").get("identity");
    r.onsuccess = () => {
      if (r.result?.device !== device) return;
      current = true;
      work(t);
    };
  });
  if (!current) throw Error("本机会话已变更，请重新打开聊天页");
}
export async function change(
  device: string,
  id: string,
  update: (v: any) => any,
  fileId?: string,
) {
  let saved;
  await deviceWrite(device, (t) => {
    const s = t.objectStore("messages"),
      r = s.get(id);
    r.onsuccess = () => {
      saved = update(r.result);
      if (saved) {
        s.put(saved);
        if (fileId) t.objectStore("meta").put(id, "download:" + fileId);
      }
    };
  });
  return saved;
}
export async function mergePage(rows: any[], account: string, device: string) {
  await deviceWrite(device, (t) => {
    const s = t.objectStore("messages");
    for (const row of rows) {
      const r = s.get(row.id);
      r.onsuccess = () => {
        const old = r.result;
        if ((row.code === null && !old) || old?.seq > row.seq) return;
        s.put({
          ...old,
          id: row.id,
          seq: row.seq,
          code: row.code ?? old?.code,
          sender: row.sender,
          created: row.created,
          status:
            row.code === null || old?.status === "delivered"
              ? "delivered"
              : "stored",
          unread: old?.unread ?? row.sender !== account,
        });
      };
    }
    if (rows.length) {
      const meta = t.objectStore("meta");
      const cursor = meta.get("cursor");
      cursor.onsuccess = () =>
        meta.put(Math.max(cursor.result || 0, rows.at(-1).seq), "cursor");
    }
  });
}
export async function setIdentity(s: any) {
  await tx(["meta", "messages", "files"], "readwrite", (t) => {
    const metaStore = t.objectStore("meta"),
      ownerReq = metaStore.get("ownerAccount"),
      idReq = metaStore.get("identity");
    idReq.onsuccess = () => {
      const priorAccount = ownerReq.result || idReq.result?.account;
      if (priorAccount && priorAccount !== s.account) {
        metaStore.clear();
        t.objectStore("messages").clear();
        t.objectStore("files").clear();
      }
      metaStore.put(s.account, "ownerAccount");
      metaStore.put(s, "identity");
    };
  });
}

export async function messageBatch(after?: string) {
  let rows: any[] = [];
  await tx(["messages"], "readonly", (t) => {
    const range =
      after !== undefined ? IDBKeyRange.lowerBound(after, true) : undefined;
    const req = t.objectStore("messages").getAll(range, 256);
    req.onsuccess = () => {
      rows = req.result;
    };
  });
  return rows;
}

export async function readMessages(ids: string[]) {
  const rows: any[] = [];
  await tx(["messages"], "readonly", (t) => {
    const store = t.objectStore("messages");
    for (const id of ids) {
      const req = store.get(id);
      req.onsuccess = () => {
        if (req.result) rows.push(req.result);
      };
    }
  });
  return rows;
}

export async function pendingFiles() {
  const jobs = new Map<string, string>();
  await tx(["meta"], "readonly", (t) => {
    const range = IDBKeyRange.bound("download:", "download;");
    const req = t.objectStore("meta").openCursor(range);
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      jobs.set(String(c.key).slice("download:".length), c.value);
      c.continue();
    };
  });
  return jobs;
}
