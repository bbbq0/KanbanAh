// Microsoft To Do: pick open tasks as cards, and tell To Do when those cards are finished.
//
// A linked card has v.todo (where the task lives, never changed) and v.todoDone
// (what To Do was last told). They sync like any other field, so whichever
// device sees the difference first reports it.
import { graph, fail } from './onedrive.js';
import { newId, localDate, isFinished, groupCards, boards, archivedBoards } from './model.js';

const HOST = 'https://graph.microsoft.com/';
const LISTS = `${HOST}v1.0/me/todo/lists`;
const taskUrl = (list, id) => `${LISTS}/${encodeURIComponent(list)}/tasks/${encodeURIComponent(id)}`;

async function readAll(url) {
  const out = [];
  while (url?.startsWith(HOST)) { // the sign-in must never go to another site
    const res = await graph(url);
    if (!res.ok) throw Object.assign(await fail(res, 'Could not read Microsoft To Do'), { status: res.status });
    const body = await res.json();
    out.push(...body.value);
    url = body['@odata.nextLink'];
  }
  return out;
}

export const lists = async () => (await readAll(LISTS)).map(l => ({ id: l.id, name: l.displayName }));
export async function openTasks(list) {
  const url = `${LISTS}/${encodeURIComponent(list.id)}/tasks`;
  // Old lists hold thousands of finished tasks. Microsoft does not document this filter, so it may be refused.
  const all = await readAll(`${url}?$top=100&$filter=${encodeURIComponent("status ne 'completed'")}`)
    .catch(e => { if (e.status !== 400) throw e; return readAll(url); });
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
  const notes = [plainText(task.body), items.map(s => `${s.isChecked ? '[x]' : '[ ]'} ${s.displayName}`).join('\n')];
  return {
    title: (task.title ?? '').replace(/\s+/g, ' ').trim() || 'Untitled', desc: notes.filter(Boolean).join('\n\n'),
    priority: { high: 'high', low: 'low' }[task.importance] ?? 'medium', tags: [...new Set(task.categories ?? [])],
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
    const res = await send(taskUrl(todo.list, todo.id), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: done ? 'completed' : 'notStarted' }),
    });
    if (res.status === 404) gone.push(title); // deleted, or moved to another list, which changes its id
    else if (!res.ok) throw await fail(res, 'Could not update Microsoft To Do');
    store.commit([{ id: card.id, kind: 'card', set: { todoDone: done } }]);
  }
  return gone;
}
