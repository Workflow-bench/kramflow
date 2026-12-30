// A page with nothing but the shared queue document and its merge code, driven from the test. Not the UI: the same lib code, hammered by several tabs at once.
import { docToStorage, emptyDoc, enqueue, mergeDocs, parseDoc, remove, type QueueDoc } from "@/lib/queue/note-queue";
import { adoptDoc, mutateDoc, type DocIO } from "@/lib/queue/shared-store";

const KEY = "kramflow-stress:queue";
const LOCK = "kramflow-stress-lock";
const raw = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { return null; } };
const io: DocIO = {
  read: () => parseDoc(raw()),
  write: (d) => { const v = JSON.stringify(docToStorage(d)); try { localStorage.setItem(KEY, v); } catch { return false; } return localStorage.getItem(KEY) === v; },
};
let mem: QueueDoc = emptyDoc();
let repairs = 0;
window.addEventListener("storage", (e) => { if (e.key === KEY) void adoptDoc(LOCK, io, () => mem).then((r) => { if (r.changed) repairs++; mem = mergeDocs(mem, r.doc); }); });
const w = window as unknown as Record<string, unknown>;
const uuid = (n: number, tab: number) => `${String(tab).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
w.__q = {
  async add(n: number, tab: number) {
    const id = uuid(n, tab);
    const r = await mutateDoc(LOCK, io, () => mem, (l) => { const q = enqueue(l, { id, kind: "comment", data: { body: id }, now: Date.now() }); return q.ok ? q.list : l; }, () => Date.now());
    mem = mergeDocs(mem, r.doc);
    return r.ok;
  },
  async remove(n: number, tab: number) {
    const id = uuid(n, tab);
    const r = await mutateDoc(LOCK, io, () => mem, (l) => remove(l, id), () => Date.now());
    mem = mergeDocs(mem, r.doc);
    return r.ok;
  },
  stored: () => io.read(),
  mem: () => mem,
  repairs: () => repairs,
  adopt: async () => { const r = await adoptDoc(LOCK, io, () => mem); mem = mergeDocs(mem, r.doc); return r.changed; },
  hasLocks: () => typeof navigator.locks?.request === "function",
};
document.getElementById("root")!.textContent = "stress";
