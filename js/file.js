// Windows only: keeps all boards in Documents\KanbanAh\kanban-data.json as well.
// The file is merged, never just overwritten, so it can also be put back from a
// backup, or shared by two PCs through a synced Documents folder.
import { parseDoc, serialize } from './model.js';
import * as host from './host.js';

export const state = { path: '', error: '' };

/** store: see store.js. call: talks to the Windows app; tests pass a stand-in. */
export function keepFile(store, { call = host.call, onProblem = console.error, wait = 1000 } = {}) {
  let stamp = null, dirty = false, quiet = false, timer, running = null;

  async function pass() {
    for (let attempt = 0; attempt < 5; attempt++) {
      const file = await call('readData', { stamp });
      state.path = file.path;
      if (file.text !== undefined) {
        let remote;
        try {
          remote = parseDoc(file.text);
        } catch (e) {
          if (e.newer) throw e;
          const name = await call('setAsideData');
          onProblem(`The boards file could not be read. It was kept as ${name}, and a new one was saved.`);
          stamp = null;
          dirty = true;
          continue;
        }
        dirty = false;
        quiet = true; // our own merge is not a change to write back
        const merging = store.mergeIn(remote);
        quiet = false;
        const { changed, behind } = await merging;
        if (changed) store.markPending(); // OneDrive may not have these yet
        dirty ||= behind;
      } else if (file.stamp === null) dirty = Object.keys(store.recs).length > 0;
      stamp = file.stamp;
      if (!dirty) return;
      dirty = false;
      const saved = await call('writeData', { text: serialize(store.recs), stamp }).catch(e => { dirty = true; throw e; });
      if (saved) { stamp = saved; return; }
      dirty = true; // someone else wrote first: merge again
      stamp = null;
    }
    throw new Error('Another program keeps changing the boards file.');
  }

  /** Resolves once the file and this device agree. Never rejects; see state.error. */
  const run = () => running ??= pass().then(() => { state.error = ''; }, e => {
    if (state.error !== e.message) onProblem(`Could not save the boards file: ${e.message}`);
    state.error = e.message;
  }).finally(() => { running = null; });

  store.onChange(() => {
    if (quiet) return;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(async () => { await running; run(); }, wait);
  });
  return run;
}
