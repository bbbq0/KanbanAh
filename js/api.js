// What assistants and scripts can do, described for them in tools.json. Requests arrive
// through the Windows app. Only boards the user has shared can be seen or changed.
import * as M from './model.js';

const PRIORITIES = ['low', 'medium', 'high'];
const MOST_CARDS = 300, SHORT = 300;

/** A problem the caller can fix; its message is written for them. */
export class ApiError extends Error {}
const refuse = text => { throw new ApiError(text); };

export const sharedBoards = recs => M.boards(recs).filter(b => b.v.assistants === true);
export const shareChanges = (id, on) => [{ id, kind: 'board', set: { assistants: on } }];

const isText = x => typeof x === 'string';
const names = list => list.map(r => `"${r.v.name}"`).join(', ');

function pick(list, key, what) {
  if (!isText(key) || !key.trim()) refuse(`Give the ${what} as an id or a name.`);
  const byId = list.find(r => r.id === key);
  if (byId) return byId;
  const same = list.filter(r => r.v.name.trim().toLowerCase() === key.trim().toLowerCase());
  if (same.length > 1) refuse(`More than one ${what} is called "${key}". Use the id: ${same.map(r => r.id).join(', ')}.`);
  return same[0] ?? refuse(`There is no ${what} "${key}" here. ${list.length ? `Available: ${names(list)}.` : `No ${what}s are available.`}`);
}

function findBoard(recs, key) {
  const shared = sharedBoards(recs);
  if (!shared.length) refuse('No boards are shared with assistants. Ask the user to tick one in KanbanAh, under Settings > Claude and GPT.');
  return pick(shared, key, 'board');
}

function findCard(recs, id) {
  const card = isText(id) && Object.hasOwn(recs, id) ? recs[id] : null;
  // The same answer whether a card is missing or on a private board.
  if (card?.kind !== 'card' || card.v.deleted || card.v.archived || !sharedBoards(recs).some(b => b.id === card.v.board)) refuse('There is no such card on a shared board. Use get_board to see the card ids.');
  return card;
}

const realDate = s => {
  const m = isText(s) && /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
  return !!m && M.localDate(new Date(+m[1], m[2] - 1, +m[3])) === s;
};

/** Checks the card fields that were given and turns them into the app's own. */
function readFields(args, card) {
  const set = {}, given = k => args[k] !== undefined;
  const cleared = k => args[k] === null || args[k] === '';
  if (given('title')) {
    set.title = isText(args.title) ? args.title.replace(/\s+/g, ' ').trim() : '';
    if (!set.title || set.title.length > 1000) refuse('The title must be text of 1 to 1000 characters.');
  }
  if (given('description')) {
    if (!isText(args.description) || args.description.length > 50000) refuse('The description must be text of at most 50000 characters.');
    set.desc = args.description;
  }
  if (given('priority')) set.priority = PRIORITIES.includes(args.priority) ? args.priority : refuse('The priority must be low, medium or high.');
  if (given('tags')) {
    if (!Array.isArray(args.tags) || args.tags.length > 50 || !args.tags.every(t => isText(t) && t.length <= 100)) refuse('Tags must be a list of at most 50 short texts.');
    set.tags = [...new Set(args.tags.flatMap(t => t.split(',')).map(t => t.trim()).filter(Boolean))];
  }
  for (const k of ['start', 'due']) {
    if (given(k)) set[k] = cleared(k) ? null : realDate(args[k]) ? args[k] : refuse(`The ${k} date must be a real date written YYYY-MM-DD.`);
  }
  if (given('due_time')) set.dueTime = cleared('due_time') ? null : isText(args.due_time) && /^([01]\d|2[0-3]):[0-5]\d$/.test(args.due_time) ? args.due_time : refuse('The due time must be written HH:MM, from 00:00 to 23:59.');
  if (set.due === null) set.dueTime = null;
  if (set.dueTime && !(set.due ?? card?.v.due)) refuse('A due time needs a due date.');
  if (set.dueTime === null) set.reminder = null; // as in the app, a reminder needs a time
  return set;
}

const columnInfo = c => ({ id: c.id, name: c.v.name, ...(c.v.done && { finished_column: true }) });
const columnFor = (recs, card) => { const cols = M.columnsOf(recs, card.v.board); return cols.find(c => c.id === card.v.column) ?? cols[0]; };

function cardInfo(recs, card, short = false) {
  const { v } = card, desc = v.desc ?? '';
  const info = { id: card.id, title: v.title, priority: v.priority };
  if (desc) info.description = short && desc.length > SHORT ? `${desc.slice(0, SHORT)}… (shortened)` : desc;
  if (v.tags?.length) info.tags = v.tags;
  for (const [name, field] of [['start', 'start'], ['due', 'due'], ['due_time', 'dueTime'], ['finished', 'finish'], ['created', 'created']]) if (v[field]) info[name] = v[field];
  if (v.todo) info.from_microsoft_to_do = true;
  if (!short) Object.assign(info, { board: recs[v.board].v.name, column: columnFor(recs, card)?.v.name });
  return info;
}

const actions = {
  list_boards: recs => ({
    result: { boards: sharedBoards(recs).map(b => ({ id: b.id, name: b.v.name, ...(b.v.notes && { notes: b.v.notes }), columns: M.columnsOf(recs, b.id).map(columnInfo) })) },
  }),

  get_board(recs, args) {
    const board = findBoard(recs, args.board), { cols, groups } = M.groupCards(recs, board.id);
    let room = MOST_CARDS, finished = 0, left = 0;
    const columns = cols.map(col => ({
      ...columnInfo(col),
      cards: groups.get(col.id).filter(c => {
        if (args.include_finished !== true && M.isFinished(recs, c)) { finished++; return false; }
        if (room-- > 0) return true;
        left++;
        return false;
      }).map(c => cardInfo(recs, c, true)),
    }));
    return { result: { id: board.id, name: board.v.name, ...(board.v.notes && { notes: board.v.notes }), columns, ...(finished && { finished_cards_not_shown: finished }), ...(left && { more_cards_not_shown: left }) } };
  },

  get_card: (recs, args) => ({ result: cardInfo(recs, findCard(recs, args.card)) }),

  add_card(recs, args) {
    const board = findBoard(recs, args.board), { cols, groups } = M.groupCards(recs, board.id);
    if (!cols.length) refuse('This board has no columns. Ask the user to add one.');
    const col = args.column === undefined ? cols[0] : pick(cols, args.column, 'column');
    const set = readFields({ ...args, title: args.title ?? '' });
    const id = M.newId();
    return { card: id, changes: [{ id, kind: 'card', set: { ...M.blankCard(col, groups.get(col.id), set.title), ...set } }], message: `added ${set.title}` };
  },

  update_card(recs, args) {
    const card = findCard(recs, args.card), set = readFields(args, card);
    if (!Object.keys(set).length) refuse('Give at least one field to change.');
    return { card: card.id, changes: [{ id: card.id, kind: 'card', set }], message: `edited ${set.title ?? card.v.title}` };
  },

  move_card(recs, args) {
    const card = findCard(recs, args.card), { cols, groups } = M.groupCards(recs, card.v.board);
    const col = pick(cols, args.column, 'column');
    if (![undefined, 'top', 'bottom'].includes(args.position)) refuse('The position must be top or bottom.');
    const first = args.position === 'top' ? groups.get(col.id).find(c => c !== card)?.id : null;
    return { card: card.id, changes: M.moveCardChanges(recs, card.id, col.id, first), message: `moved ${card.v.title} to ${col.v.name}` };
  },
};
export const toolNames = Object.keys(actions);

/**
 * Carry out one request. commit(changes, message) saves; it must change recs at once.
 * Returns the answer as an object; throws ApiError for anything the caller got wrong.
 */
export function run(recs, tool, args, commit) {
  if (!Object.hasOwn(actions, tool)) refuse(`There is no tool "${tool}".`);
  const { result, card, changes, message } = actions[tool](recs, args ?? {});
  if (!changes) return result;
  commit(changes, message);
  return { ok: true, card: cardInfo(recs, recs[card]) };
}
