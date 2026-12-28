// Data model: every board, column and card is a record whose fields each carry
// their own timestamp. Merging two copies keeps the newest value of each field,
// so edits to different fields of one card on two devices both survive.
//
// record = { id, kind: 'board'|'column'|'card', v: {field: value}, t: {field: ms} }

export const FORMAT = 1;
const KINDS = new Set(['board', 'column', 'card']);
const ID = /^[a-z0-9-]{1,64}$/i;

export const newId = () => {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
};

let clock = 0;
/** Always increasing, and never behind any timestamp seen from another device. */
export function tick() {
  clock = Math.max(Date.now(), clock + 1);
  return clock;
}

const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);

/** Throws rather than guessing: a bad file must never be merged or overwritten. */
export function parseDoc(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('The data file is not valid JSON.'); }
  if (!isObj(doc) || !['kanbanah', 'kanban-sync'].includes(doc.app) || !isObj(doc.recs)) {
    throw new Error('This is not a KanbanAh data file.');
  }
  if (doc.version > FORMAT) throw Object.assign(new Error('This data was saved by a newer version of the app. Update KanbanAh to open it.'), { newer: true });
  const recs = {};
  for (const [id, r] of Object.entries(doc.recs)) {
    if (!ID.test(id) || !isObj(r) || r.id !== id || !KINDS.has(r.kind) || !isObj(r.v) || !isObj(r.t)
      || Object.keys(r.v).some(f => !Number.isFinite(r.t[f]))) {
      throw new Error('The data file contains a damaged record.');
    }
    recs[id] = r;
  }
  return recs;
}

export const serialize = recs => JSON.stringify({ app: 'kanbanah', version: FORMAT, recs });

/**
 * Merge source into target.
 * changed: target gained something. behind: source lacks something target has.
 */
export function mergeInto(target, source) {
  let changed = false;
  for (const [id, s] of Object.entries(source)) {
    let d = target[id];
    if (!d) { d = target[id] = { id, kind: s.kind, v: {}, t: {} }; changed = true; }
    for (const f of Object.keys(s.v)) {
      const st = s.t[f], dt = d.t[f] ?? -1;
      clock = Math.max(clock, st);
      if (st < dt) continue;
      const a = JSON.stringify(s.v[f]), b = JSON.stringify(d.v[f]);
      // On an exact tie every device must choose the same side.
      if (st > dt || (a !== b && a > b)) {
        d.v[f] = structuredClone(s.v[f]);
        d.t[f] = st;
        changed = true;
      }
    }
  }
  let behind = false;
  for (const [id, d] of Object.entries(target)) {
    const s = source[id];
    if (!s || Object.keys(d.v).some(f => s.t[f] !== d.t[f] || JSON.stringify(s.v[f]) !== JSON.stringify(d.v[f]))) {
      behind = true;
      break;
    }
  }
  return { changed, behind };
}

/**
 * Apply changes [{id, kind, set: {...}}] with one timestamp.
 * Returns the changes that undo them.
 */
export function applyChanges(recs, changes) {
  const ts = tick(), undo = [];
  for (const { id, kind, set } of changes) {
    const r = recs[id];
    if (!r) {
      recs[id] = { id, kind, v: structuredClone(set), t: Object.fromEntries(Object.keys(set).map(f => [f, ts])) };
      undo.unshift({ id, kind, set: { deleted: true } });
      continue;
    }
    const before = {};
    for (const [f, val] of Object.entries(set)) {
      if (JSON.stringify(r.v[f]) === JSON.stringify(val)) continue;
      before[f] = r.v[f] ?? null;
      r.v[f] = structuredClone(val);
      r.t[f] = ts;
    }
    if (Object.keys(before).length) undo.unshift({ id, kind, set: before });
  }
  return undo;
}

// ---- Queries ----

const byPos = (a, b) => (a.v.pos ?? 0) - (b.v.pos ?? 0) || (a.id < b.id ? -1 : 1);
const live = (recs, kind) => Object.values(recs).filter(r => r.kind === kind && !r.v.deleted);

/** Boards in use. Archived ones keep their cards but take part in nothing: no lists, calendar or reminders. */
export const boards = recs => live(recs, 'board').filter(b => !b.v.archived).sort(byPos);
export const archivedBoards = recs => live(recs, 'board').filter(b => b.v.archived).sort((a, b) => (a.v.name < b.v.name ? -1 : 1));
export const columnsOf = (recs, boardId) => live(recs, 'column').filter(c => c.v.board === boardId).sort(byPos);
/** Cards in use. Archived ones are only found through archivedCards. */
const liveCards = recs => live(recs, 'card').filter(c => !c.v.archived);
export const cardsOfBoard = (recs, boardId) => liveCards(recs).filter(c => c.v.board === boardId).sort(byPos);
/** Newest finish date first. */
export const archivedCards = (recs, boardId) => live(recs, 'card').filter(c => c.v.archived && c.v.board === boardId)
  .sort((a, b) => (b.v.finish ?? '').localeCompare(a.v.finish ?? '') || byPos(a, b));

/** Board id -> number of cards, in one pass, so many boards stay quick. */
export function cardCounts(recs) {
  const n = new Map();
  for (const c of liveCards(recs)) n.set(c.v.board, (n.get(c.v.board) ?? 0) + 1);
  return n;
}

/**
 * Cards grouped by column. A card whose column was deleted on another device
 * is shown in the first column instead of disappearing.
 */
export function groupCards(recs, boardId) {
  const cols = columnsOf(recs, boardId);
  const groups = new Map(cols.map(c => [c.id, []]));
  for (const card of cardsOfBoard(recs, boardId)) {
    (groups.get(card.v.column) ?? groups.get(cols[0]?.id))?.push(card);
  }
  return { cols, groups };
}

export const DEFAULT_COLUMNS = ['Backlog', 'To Do', 'In Progress', 'Review', 'Completed'];
export const looksDone = name => /^(completed?|done|finished)$/i.test(String(name).trim());

export function newBoardChanges(recs, name, notes = '', columnNames = DEFAULT_COLUMNS) {
  const id = newId();
  const last = boards(recs).at(-1);
  return [
    { id, kind: 'board', set: { name, notes, pos: (last?.v.pos ?? 0) + 1 } },
    ...columnNames.map((n, i) => ({
      id: newId(), kind: 'column', set: { board: id, name: n, pos: i + 1, done: looksDone(n) },
    })),
  ];
}

/** Position for an item inserted before index i of a sorted list; renumbers if the gap is used up. */
export function positionAt(list, i) {
  const prev = list[i - 1]?.v.pos, next = list[i]?.v.pos;
  if (prev === undefined && next === undefined) return { pos: 1, renumber: [] };
  if (next === undefined) return { pos: prev + 1, renumber: [] };
  if (prev === undefined) return { pos: next - 1, renumber: [] };
  const mid = (prev + next) / 2;
  if (next - prev > 1e-6 && mid > prev && mid < next) return { pos: mid, renumber: [] };
  return {
    pos: i + 1,
    renumber: list.map((r, k) => ({ id: r.id, kind: r.kind, set: { pos: k < i ? k + 1 : k + 2 } })),
  };
}

/** Move a board so that it becomes number `to` (from 0) in the list. */
export function moveBoardChanges(recs, id, to) {
  const others = boards(recs).filter(b => b.id !== id);
  const { pos, renumber } = positionAt(others, Math.min(Math.max(to, 0), others.length));
  return [...renumber, { id, kind: 'board', set: { pos } }];
}

/** Archive a board, or bring it back at the end of the list. */
export const archiveChanges = (recs, id, on) => (on ? [{ id, kind: 'board', set: { archived: true } }]
  : [{ id, kind: 'board', set: { archived: false, pos: (boards(recs).at(-1)?.v.pos ?? 0) + 1 } }]);

export const archiveCardChanges = cards => cards.map(c => ({ id: c.id, kind: 'card', set: { archived: true } }));

/** Bring an archived card back to the end of its column, or of a fitting one if that column is gone. */
export function restoreCardChanges(recs, id) {
  const card = recs[id], cols = columnsOf(recs, card.v.board);
  const to = cols.find(c => c.id === card.v.column) ?? (card.v.finish && cols.find(c => c.v.done)) ?? cols[0];
  const changes = to ? moveCardChanges(recs, id, to.id) : [{ id, kind: 'card', set: {} }];
  Object.assign(changes.at(-1).set, { archived: false, finish: card.v.finish ?? null });
  return changes;
}

/** Move a card into a column before another card (or to the end). Handles the finish date. */
export function moveCardChanges(recs, cardId, columnId, beforeId = null, today = localDate()) {
  const card = recs[cardId], col = recs[columnId];
  const { groups } = groupCards(recs, col.v.board);
  const list = (groups.get(columnId) ?? []).filter(c => c.id !== cardId);
  const at = beforeId ? list.findIndex(c => c.id === beforeId) : -1;
  const { pos, renumber } = positionAt(list, at < 0 ? list.length : at);
  const set = { board: col.v.board, column: columnId, pos };
  const from = recs[card.v.column];
  if (card.v.column !== columnId) {
    if (col.v.done && !card.v.finish) set.finish = today;
    else if (from?.v.done && !col.v.done && card.v.finish) set.finish = null;
  }
  return [...renumber, { id: cardId, kind: 'card', set }];
}

/** A new card's fields, at the end of a column. */
export const blankCard = (col, cards, title) => ({
  board: col.v.board, column: col.id, pos: (cards.at(-1)?.v.pos ?? 0) + 1, title, desc: '', priority: 'low', tags: [],
  created: localDate(), start: null, due: null, dueTime: null, reminder: null, finish: col.v.done ? localDate() : null,
});

const placeOf = (recs, card) => {
  const { cols, groups } = groupCards(recs, card.v.board);
  return { cols, groups, here: cols.find(c => groups.get(c.id).includes(card)) };
};

/** Finish a card, moving it to the finished column if there is one. */
export function finishChanges(recs, id, today = localDate()) {
  const to = placeOf(recs, recs[id]).cols.find(c => c.v.done);
  return to ? moveCardChanges(recs, id, to.id, null, today) : [{ id, kind: 'card', set: { finish: today } }];
}

/** Reopen a card, moving it out of a finished column. null if every column is a finished one. */
export function reopenChanges(recs, id) {
  const { cols, here } = placeOf(recs, recs[id]);
  if (!here?.v.done) return [{ id, kind: 'card', set: { finish: null } }];
  const to = cols.find(c => !c.v.done);
  if (!to) return null;
  const changes = moveCardChanges(recs, id, to.id);
  changes.at(-1).set.finish = null;
  return changes;
}

/** A copy right below the original, not linked to its To Do task. */
export function duplicateChanges(recs, id) {
  const { groups, here } = placeOf(recs, recs[id]), list = groups.get(here.id);
  const { pos, renumber } = positionAt(list, list.indexOf(recs[id]) + 1);
  const { todo, todoDone, todoMark, ...v } = recs[id].v;
  return [...renumber, { id: newId(), kind: 'card', set: { ...v, column: here.id, pos, created: localDate() } }];
}

// ---- Dates: stored as local 'YYYY-MM-DD' and 'HH:MM' ----

const p2 = n => String(n).padStart(2, '0');
export const localDate = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export const dueMoment = v => {
  if (!v.due) return null;
  const [y, m, d] = v.due.split('-').map(Number);
  const [hh, mm] = v.dueTime ? v.dueTime.split(':').map(Number) : [23, 59];
  return new Date(y, m - 1, d, hh, mm, v.dueTime ? 0 : 59);
};
export const isFinished = (recs, card) => !!card.v.finish || !!recs[card.v.column]?.v.done;
/** Days a card stays in view in a finished column, unless its board shows all of them (v.showOld). */
export const KEEP_DAYS = 7;
export function isOldFinished(recs, card, now = new Date()) {
  if (!recs[card.v.column]?.v.done) return false;
  // Without a finish date, the day it came to the column counts.
  const day = card.v.finish || localDate(new Date(card.t.column));
  return day < localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_DAYS));
}
export const isTucked = (recs, card, now) => !recs[card.v.board]?.v.showOld && isOldFinished(recs, card, now);
export const isOverdue = (recs, card, now = new Date()) =>
  !!card.v.due && !isFinished(recs, card) && dueMoment(card.v) < now;

/** Unfinished cards that need attention, across all boards: late, due today, and due in the next 7 days. */
export function agenda(recs, now = new Date()) {
  const today = localDate(now), last = localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
  const inUse = new Set(boards(recs).map(b => b.id)), out = { late: [], today: [], soon: [] };
  for (const c of liveCards(recs)) {
    if (!c.v.due || c.v.due > last || !inUse.has(c.v.board) || isFinished(recs, c)) continue;
    out[isOverdue(recs, c, now) ? 'late' : c.v.due === today ? 'today' : 'soon'].push(c);
  }
  const when = c => `${c.v.due} ${c.v.dueTime ?? '99'}`;
  for (const list of Object.values(out)) list.sort((a, b) => when(a).localeCompare(when(b)) || byPos(a, b));
  return out;
}
