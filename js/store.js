// Local-only storage in this browser (IndexedDB). Nothing is uploaded anywhere.
const DB = 'vocal-booth', VER = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('audio')) {
        const s = d.createObjectStore('audio', { keyPath: 'id' });
        s.createIndex('project', 'projectId');
      }
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = t => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });

export async function listProjects() {
  const d = await open();
  const all = await req(d.transaction('projects').objectStore('projects').getAll());
  return all.sort((a, b) => (b.updated || 0) - (a.updated || 0));
}
export async function getProject(id) {
  const d = await open();
  return req(d.transaction('projects').objectStore('projects').get(id));
}
export async function saveProject(p) {
  const d = await open();
  const t = d.transaction('projects', 'readwrite');
  t.objectStore('projects').put(p);
  return done(t);
}
export async function deleteProject(id) {
  const d = await open();
  const ids = await audioIdsFor(id);
  const t = d.transaction(['projects', 'audio'], 'readwrite');
  t.objectStore('projects').delete(id);
  const a = t.objectStore('audio');
  for (const k of ids) a.delete(k);
  return done(t);
}
export async function putAudio(rec) {
  const d = await open();
  const t = d.transaction('audio', 'readwrite');
  t.objectStore('audio').put(rec);
  return done(t);
}
export async function getAudio(id) {
  const d = await open();
  return req(d.transaction('audio').objectStore('audio').get(id));
}
export async function deleteAudio(ids) {
  if (!ids.length) return;
  const d = await open();
  const t = d.transaction('audio', 'readwrite');
  const s = t.objectStore('audio');
  for (const id of ids) s.delete(id);
  return done(t);
}
export async function audioIdsFor(projectId) {
  const d = await open();
  return req(d.transaction('audio').objectStore('audio').index('project').getAllKeys(IDBKeyRange.only(projectId)));
}
export async function storageInfo() {
  let persisted = false, usage = 0, quota = 0;
  try { persisted = await navigator.storage?.persisted?.(); } catch {}
  try { const e = await navigator.storage?.estimate?.(); usage = e?.usage || 0; quota = e?.quota || 0; } catch {}
  return { persisted, usage, quota };
}
export async function askPersist() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
