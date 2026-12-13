import { messageBatch, readMessages } from "./store";
import type { Body } from "./mailbox";

type Entry = {
  id: string;
  room: string;
  sender: string;
  created: string;
  status: string;
  unread: boolean;
};

type Timeline = { messages: Entry[]; unread: number };

// Keep only the ordered headers in memory. Bodies live in encrypted IndexedDB.
export function messageIndex(decrypt: (row: any) => Promise<Body>) {
  const entries = new Map<string, Entry>();
  const timelines = new Map<string, Timeline>();
  const queued = new Set<string>();
  const previews = new Map<string, Body>();
  let totalUnread = 0;

  const timeline = (room: string) => timelines.get(room);
  const latest = (room: string) => timeline(room)?.messages.at(-1);
  const compare = (a: Entry, b: Entry) =>
    a.created.localeCompare(b.created) || a.id.localeCompare(b.id);

  function index(row: Entry, initial = false) {
    const { id, room, created, sender, status, unread } = row;
    if (!room) return;
    let list = timelines.get(room);
    if (!list) {
      list = { messages: [], unread: 0 };
      timelines.set(room, list);
    }
    const current = entries.get(id);
    const delta = Number(!!unread) - Number(!!current?.unread);
    totalUnread += delta;
    list.unread += delta;
    if (status === "queued") queued.add(id);
    else queued.delete(id);
    if (current) {
      current.status = status;
      current.unread = unread;
      return;
    }
    const entry = { id, room, created, sender, status, unread };
    entries.set(id, entry);
    const items = list.messages;
    if (initial) {
      items.push(entry);
      return;
    }
    const previous = items.at(-1);
    if (!previous || compare(previous, entry) <= 0) {
      if (previous) previews.delete(previous.id);
      items.push(entry);
    } else {
      let start = 0,
        end = items.length;
      while (start < end) {
        const mid = (start + end) >>> 1;
        if (compare(items[mid], entry) < 0) start = mid + 1;
        else end = mid;
      }
      items.splice(start, 0, entry);
    }
  }

  async function preview(row: any, body?: Body) {
    if (!row.local || latest(row.room)?.id !== row.id || previews.has(row.id))
      return;
    const value = body || (await decrypt(row).catch(() => undefined));
    if (!value || latest(row.room)?.id !== row.id) return;
    previews.set(
      row.id,
      value.kind === "voice" ? { ...value, audio: "" } : value,
    );
  }

  async function load() {
    let after: string | undefined;
    for (;;) {
      const rows = await messageBatch(after);
      for (const row of rows) index(row, true);
      if (rows.length < 256) break;
      after = rows.at(-1).id;
    }
    const ids: string[] = [];
    for (const list of timelines.values()) {
      list.messages.sort(compare);
      ids.push(list.messages.at(-1)!.id);
    }
    for (let i = 0; i < ids.length; i += 32) {
      const last = await readMessages(ids.slice(i, i + 32));
      await Promise.all(last.map((row) => preview(row)));
    }
  }

  async function page(ids: string[]) {
    const values = new Map<string, Body>();
    const rows = await readMessages(ids);
    await Promise.all(
      rows.map(async (row) => {
        if (!row.local) return;
        // A single damaged record must not prevent the rest of a page from opening.
        const body = await decrypt(row).catch(() => undefined);
        if (body) values.set(row.id, body);
      }),
    );
    return values;
  }

  return {
    load,
    index,
    preview,
    page,
    timeline,
    latest,
    queued,
    entries,
    previews,
    get unread() {
      return totalUnread;
    },
  };
}
