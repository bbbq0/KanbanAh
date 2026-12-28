// Microsoft To Do: pick open tasks as cards, and keep finished and reopened the same on both sides.
//
// A linked card has v.todo (where the task lives, never changed), v.todoDone (whether
// both sides last agreed it was finished) and v.todoMark ('note' once the task's notes say
// it was added; 1.3.0 used a category and wrote true). They sync like any other field, so whichever device sees a
// difference first settles it.
import { graph, fail } from './onedrive.js';
import { newId, localDate, isFinished, groupCards, boards, archivedBoards, finishChanges, reopenChanges } from './model.js';

const HOST = 'https://graph.microsoft.com/';
const LISTS = `${HOST}v1.0/me/todo/lists`;
const taskUrl = (list, id) => `${LISTS}/${encodeURIComponent(list)}/tasks/${encodeURIComponent(id)}`;

/** The line in a task's notes that says it is on a board. */
export const NOTE = 'Added to KanbanAh';
const OLD_MARK = 'Added'; // the category 1.3.0 used, which the To Do apps do not show
export const isMarked = task => !!task.body?.content?.includes(NOTE);

// Without this header notes come as plain text, stripped of formatting and even line breaks.
const AS_HTML = { headers: { Prefer: 'outlook.body-content-type="html"' } };

async function readAll(url, send = graph) {
  const out = [];
  while (url?.startsWith(HOST)) { // the sign-in must never go to another site
    const res = await send(url, AS_HTML);
    if (!res.ok) throw Object.assign(await fail(res, 'Could not read Microsoft To Do'), { status: res.status });
    const body = await res.json();
    out.push(...body.value);
    url = body['@odata.nextLink'];
  }
  return out;
}

export const lists = async () => (await readAll(LISTS)).map(l => ({ id: l.id, name: l.displayName }));
export async function openTasks(list, send = graph) {
  const url = `${LISTS}/${encodeURIComponent(list.id)}/tasks`;
  // Old lists hold thousands of finished tasks. Microsoft does not document this filter, so it may be refused.
  const all = await readAll(`${url}?$top=100&$filter=${encodeURIComponent("status ne 'completed'")}`, send)
    .catch(e => { if (e.status !== 400) throw e; return readAll(url, send); });
  return all.filter(t => t.status !== 'completed');
}
export const steps = (list, task) => readAll(`${taskUrl(list.id, task.id)}/checklistItems`);

/** To Do stores a day as the user's own midnight, written in UTC. */
export function toDay(x) {
  if (!x?.dateTime) return null;
  const [day, time = ''] = x.dateTime.split('T');
  if (x.timeZone !== 'UTC' || time.startsWith('00:00')) return day;
  return localDate(new Date(`${x.dateTime.slice(0, 19)}Z`));
}
const toMoment = x => (x?.dateTime ? x.dateTime.slice(0, 19) + (x.timeZone === 'UTC' ? 'Z' : '') : null);

function plainText(body) {
  const text = body?.content ?? '';
  if (body?.contentType !== 'html') return text.trim();
  const doc = new DOMParser().parseFromString(text.replace(/<br\s*\/?>|<\/(p|div|li)>/gi, '$&\n'), 'text/html');
  doc.querySelectorAll('style, script').forEach(el => el.remove());
  return doc.body.textContent.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The card fields for one task. */
export function cardFrom(task, list, items = []) {
  const text = plainText(task.body).split('\n').filter(line => line.trim() !== NOTE).join('\n').trim();
  const notes = [text, items.map(s => `${s.isChecked ? '[x]' : '[ ]'} ${s.displayName}`).join('\n')];
  return {
    title: (task.title ?? '').replace(/\s+/g, ' ').trim() || 'Untitled', desc: notes.filter(Boolean).join('\n\n'),
    priority: { high: 'high', low: 'low' }[task.importance] ?? 'medium', tags: [...new Set(task.categories ?? [])].filter(c => c !== OLD_MARK),
    created: localDate(new Date(task.createdDateTime ?? Date.now())), start: toDay(task.startDateTime), due: toDay(task.dueDateTime),
    dueTime: null, reminder: null, finish: null,
    todo: {
      list: list.id, listName: list.name, id: task.id, created: task.createdDateTime ?? null,
      reminder: task.isReminderOn ? toMoment(task.reminderDateTime) : null, repeats: !!task.recurrence, files: !!task.hasAttachments,
    },
    todoDone: false,
  };
}

/** Changes that add cards at the end of a column. */
export function addChanges(recs, col, cards) {
  let pos = groupCards(recs, col.v.board).groups.get(col.id)?.at(-1)?.v.pos ?? 0;
  return cards.map(c => ({
    id: newId(), kind: 'card', set: { ...c, board: col.v.board, column: col.id, pos: ++pos, finish: col.v.done ? localDate() : null },
  }));
}

/** Task id -> name of the board that already has it. */
export function linkedTasks(recs) {
  const names = new Map([...boards(recs).map(b => [b.id, b.v.name]), ...archivedBoards(recs).map(b => [b.id, `${b.v.name} (archived)`])]);
  return new Map(Object.values(recs).filter(r => r.kind === 'card' && r.v.todo && !r.v.deleted && names.has(r.v.board))
    .map(r => [r.v.todo.id, names.get(r.v.board)]));
}

/** Reports finished and reopened cards to To Do. Returns the titles of tasks that are no longer there. */
export async function push(store, send = graph) {
  const gone = [];
  for (const card of Object.values(store.recs)) {
    const { todo, todoDone, deleted, title } = card.v;
    if (card.kind !== 'card' || !todo) continue;
    const done = isFinished(store.recs, card);
    if (done === !!todoDone) continue;
    // Reopening a repeating task would leave two of them, since To Do has already made the next one.
    if (!done && (deleted || todo.repeats)) continue;
    const res = await patch(send, todo, { status: done ? 'completed' : 'notStarted' });
    if (res.status === 404) gone.push(title); // deleted, or moved to another list, which changes its id
    else if (!res.ok) throw await fail(res, 'Could not update Microsoft To Do');
    store.commit([{ id: card.id, kind: 'card', set: { todoDone: done } }]);
  }
  return gone;
}
const patch = (send, todo, body) => send(taskUrl(todo.list, todo.id), {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

// Tasks deleted or moved away. Only remembered until the app closes, because signing
// in to another account makes every task look missing.
const missing = new Set();

/**
 * Finds tasks that were completed or reopened in To Do. Changes nothing: sync once more, then
 * applyPulled, so that a card another device has already moved is not moved again.
 */
export async function pull(store, send = graph) {
  const linked = linkedTasks(store.recs), lists = new Map(), found = [];
  for (const card of Object.values(store.recs)) {
    const { todo, deleted } = card.v;
    if (card.kind !== 'card' || !todo || deleted || !linked.has(todo.id) || missing.has(todo.id)) continue;
    lists.set(todo.list, [...(lists.get(todo.list) ?? []), card]);
  }
  for (const [id, cards] of lists) {
    let open;
    try {
      open = new Map((await openTasks({ id }, send)).map(t => [t.id, t]));
    } catch (e) {
      if (e.status === 404) continue; // the whole list was deleted
      throw e;
    }
    for (const card of cards) {
      const { todo, todoDone } = card.v, task = open.get(todo.id);
      if (!!todoDone !== !!task) continue; // To Do still says what it said last time
      if (isFinished(store.recs, card) !== !!todoDone) continue; // changed here too, so push reports it
      if (task && (todo.repeats || task.recurrence)) continue; // the next round, not a reopened task
      // The list can lag behind, so ask for the task itself before moving a card.
      const res = await send(taskUrl(todo.list, todo.id));
      if (res.status === 404) { missing.add(todo.id); continue; }
      if (!res.ok) throw await fail(res, 'Could not read Microsoft To Do');
      const now = await res.json(), done = now.status === 'completed';
      if (done !== !!todoDone) found.push({ id: card.id, done, day: toDay(now.completedDateTime) ?? localDate() });
    }
  }
  return found;
}

/** Finishes or reopens the cards pull found. Returns those that changed, as [title, done]. */
export function applyPulled(store, found) {
  const { recs } = store, moved = [];
  for (const { id, done, day } of found) {
    const card = recs[id];
    if (!card || card.v.deleted || !!card.v.todoDone === done) continue;
    const agree = { id, kind: 'card', set: { todoDone: done } };
    if (isFinished(recs, card) === done) { store.commit([agree]); continue; }
    if (!done && card.v.archived) store.commit([{ id, kind: 'card', set: { archived: false } }]);
    store.commit([...(done ? finishChanges(recs, id, day) : reopenChanges(recs, id) ?? []), agree]);
    moved.push([card.v.title, done]);
  }
  return moved;
}

/**
 * The body with the note added or removed, or null if it must stay as it is. Notes that
 * only come as plain text may have lost their formatting, so they are never written back.
 */
export function noteBody(body, on) {
  const html = body?.content ?? '', text = plainText(body);
  if (text.includes(NOTE) === on) return null;
  if (!text || text === NOTE) return { contentType: 'text', content: on ? NOTE : '' };
  if (body.contentType !== 'html') return null;
  if (!on) return { contentType: 'html', content: html.replace(new RegExp(`<(div|p)\\b[^>]*>\\s*${NOTE}\\s*</\\1>|${NOTE}`), '') };
  const end = html.toLowerCase().lastIndexOf('</body>'), at = end < 0 ? html.length : end;
  return { contentType: 'html', content: `${html.slice(0, at)}<div>${NOTE}</div>${html.slice(at)}` };
}

/**
 * Notes on tasks that they are on a board, and takes the note away when their card is deleted.
 * Returns the titles of tasks that could not be noted.
 */
export async function mark(store, send = graph) {
  const linked = linkedTasks(store.recs), refused = [];
  for (const card of Object.values(store.recs)) {
    const { todo, todoDone, todoMark, title } = card.v;
    if (card.kind !== 'card' || !todo) continue;
    const on = linked.has(todo.id), want = on && 'note';
    if ((todoMark || false) === want || (on && todoDone && !todoMark)) continue; // finished tasks are not offered again anyway
    let res = await send(taskUrl(todo.list, todo.id), AS_HTML);
    if (res.ok) {
      const task = await res.json(), body = noteBody(task.body, on), old = task.categories ?? [];
      const change = { ...(body && { body }), ...(todoMark === true && old.includes(OLD_MARK) && { categories: old.filter(c => c !== OLD_MARK) }) };
      if (Object.keys(change).length) res = await patch(send, todo, change);
      if (on && (!res.ok || (!body && !isMarked(task)))) refused.push(title);
    }
    // Only a note: if the task is gone or refuses it, carry on rather than hold up syncing.
    if ([401, 403, 408, 429].includes(res.status) || res.status >= 500) throw await fail(res, 'Could not add a note in Microsoft To Do');
    store.commit([{ id: card.id, kind: 'card', set: { todoMark: want } }]);
  }
  return refused;
}
