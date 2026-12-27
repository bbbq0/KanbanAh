// On-device storage (IndexedDB). Every save merges with what is on disk, so two
// open tabs cannot overwrite each other.
import { mergeInto, applyChanges } from './model.js';

export const recs = {};
const listeners = new Set();
export const onChange = fn => listeners.add(fn);
const notify = () => listeners.forEach(fn => fn());

const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('kanban-sync') : null;
if (channel) channel.onmessage = () => reload().catch(console.error);

// The database keeps the app's first name, so boards made before the rename still open.
let dbPromise;
const open = () => dbPromise ??= new Promise((ok, no) => {
  const r = indexedDB.open('kanban-sync', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});

function transact(mode, work) {
  return open().then(db => new Promise((ok, no) => {
    const tx = db.transaction('kv', mode), kv = tx.objectStore('kv');
    let result;
    const get = kv.get('recs');
    get.onsuccess = () => { result = work(get.result ?? {}, kv); };
    tx.oncomplete = () => ok(result);
    tx.onerror = tx.onabort = () => no(tx.error ?? new Error('Could not save on this device.'));
  }));
}

/** Pick up anything another tab has saved. */
export async function reload() {
  const { changed } = await transact('readonly', disk => mergeInto(recs, disk));
  if (changed) notify();
}

export async function persist() {
  const { changed } = await transact('readwrite', (disk, kv) => {
    const r = mergeInto(recs, disk);
    kv.put(recs, 'recs');
    return r;
  });
  channel?.postMessage('saved');
  if (changed) notify();
}

// A fresh token per change, so finishing a sync only clears changes it included.
export const pendingToken = () => localStorage.getItem('ks.pending');
export const markPending = () => localStorage.setItem('ks.pending', `${Date.now()}-${Math.random()}`);
export const clearPending = token => { if (pendingToken() === token) localStorage.removeItem('ks.pending'); };

let afterCommit = () => {}, onError = console.error;
export const configure = o => { afterCommit = o.afterCommit; onError = o.onError; };

/** Apply user changes: updates the screen at once, then saves. Returns undo changes. */
export function commit(changes) {
  const undo = applyChanges(recs, changes);
  notify();
  persist().then(() => {
    markPending();
    afterCommit();
  }).catch(onError);
  return undo;
}

/** Merge another copy. changed: this device gained something. behind: that copy lacks something. */
export async function mergeIn(other) {
  const result = mergeInto(recs, other);
  if (result.changed) { notify(); await persist(); }
  return result;
}

/** Merge records from OneDrive. Returns whether OneDrive's copy needs updating. */
export const mergeRemote = async remote => (await mergeIn(remote)).behind;
