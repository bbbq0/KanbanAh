// Run tests/make_fixtures.py once, then open /tests/ on the local server.
import * as M from '../js/model.js';
import { SqliteFile, parseColumns } from '../js/sqlite.js';
import { readKanbanTasker, importChanges, parseDateTime, parseReminder, detectDateOrder } from '../js/importer.js';
import { sync } from '../js/onedrive.js';
import * as todo from '../js/todo.js';
import * as assist from '../js/api.js';
import { keepFile, state as fileState } from '../js/file.js';

const lines = [];
let failed = 0;
const eq = (a, b, what = '') => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} got ${JSON.stringify(a)?.slice(0, 300)}, wanted ${JSON.stringify(b)?.slice(0, 300)}`);
};
const throws = fn => { try { fn(); } catch { return; } throw new Error('expected an error'); };
async function test(name, fn) {
  try { await fn(); lines.push(`ok    ${name}`); } catch (e) { failed++; lines.push(`FAIL  ${name}\n      ${e.message}`); }
}
const load = async f => {
  const r = await fetch(`fixtures/${f}`);
  if (!r.ok) throw new Error(`missing fixture ${f}`);
  return r.arrayBuffer();
};
const clone = x => structuredClone(x);
const make = () => {
  const recs = {};
  const ch = M.newBoardChanges(recs, 'B');
  M.applyChanges(recs, ch);
  const cols = M.columnsOf(recs, ch[0].id);
  const add = (id, col = cols[0], pos = 1) => M.applyChanges(recs, [{ id, kind: 'card', set: { board: ch[0].id, column: col.id, pos, title: id } }]);
  return { recs, board: ch[0].id, cols, add };
};
const order = (recs, board, col) => M.groupCards(recs, board).groups.get(col).map(c => c.id);

// ---- SQLite and import ----

await test('imports boards, columns and cards', async () => {
  const { boards, dates } = readKanbanTasker(await load('basic.db'));
  eq(boards.map(b => [b.name, b.tasks.length]), [['Work', 3], ['Home é 日本 🎉', 1], ['Recovered tasks', 1]]);
  eq(dates, { order: 'mdy', certain: true });
  const recs = {};
  M.applyChanges(recs, importChanges(recs, boards.slice(0, 2), 'mdy'));
  const [work, home] = M.boards(recs);
  const g = M.groupCards(recs, work.id);
  eq(g.cols.map(c => [c.v.name, c.v.limit, c.v.done]), [['Backlog', undefined, false], ['To Do', undefined, false], ['In Progress', undefined, false], ['Review', undefined, false], ['Completed', undefined, true]]);
  const prog = g.groups.get(g.cols[2].id);
  eq(prog.map(c => c.v.title), ['First', 'Second'], 'ColumnIndex order');
  const { desc, board, column, pos, ...v } = prog[1].v;
  eq([desc.length, desc.slice(-3)], [50003, 'END'], 'overflow text');
  eq(v, { title: 'Second', priority: 'high', tags: ['a', 'b', 'c'], created: '2021-08-07', start: '2021-08-20', due: '2021-08-25', dueTime: '17:30', reminder: 15, finish: null });
  eq(g.groups.get(g.cols[0].id)[0].v.due, null, 'row older than the date columns');
  const hg = M.groupCards(recs, home.id);
  eq(hg.cols.at(-1).v.name, 'Somewhere else', 'unknown category becomes a column');
  eq(hg.groups.get(hg.cols.at(-1).id)[0].v.finish, '2022-01-02');
});
await test('imports databases from before tblColumns', async () => {
  const recs = {};
  M.applyChanges(recs, importChanges(recs, readKanbanTasker(await load('old.db')).boards.slice(0, 1), 'mdy'));
  eq(M.columnsOf(recs, M.boards(recs)[0].id).map(c => c.v.name), M.DEFAULT_COLUMNS);
});
await test('reads UTF-16 databases', async () => {
  eq(readKanbanTasker(await load('utf16.db')).boards[1].name, 'Home é 日本 🎉');
});
for (const size of [512, 1024, 4096, 65536]) {
  await test(`matches real SQLite row for row (page size ${size})`, async () => {
    const want = await (await fetch('fixtures/big.json')).json();
    const got = new SqliteFile(await load(`big${size}.db`)).rows('tblTasks');
    eq(got.length, want.length);
    want.forEach((w, i) => { for (const k of Object.keys(w)) eq(got[i][k], w[k], `row ${i} ${k}`); });
  });
}
await test('applies the -wal file when given, works without it', async () => {
  const db = await load('wal.db'), wal = await load('wal.db-wal');
  eq(readKanbanTasker(db).boards[0].name, 'Work');
  eq(readKanbanTasker(db, wal).boards[0].name, 'Work (from wal)');
  const torn = wal.slice(0);
  new Uint8Array(torn)[32 + 24 + 5] ^= 255;
  eq(readKanbanTasker(db, torn).boards[0].name, 'Work', 'corrupt frame ignored');
});
await test('rejects files that are not usable', async () => {
  throws(() => readKanbanTasker(new TextEncoder().encode('hello world, not a database').buffer));
  throws(() => readKanbanTasker(new ArrayBuffer(0)));
  const db = await load('basic.db');
  throws(() => readKanbanTasker(db.slice(0, 9000)));
});
await test('parses column definitions', () => {
  eq(parseColumns('CREATE TABLE t([a b] int, "c,d" TEXT DEFAULT (1+(2)), e INTEGER PRIMARY KEY, CHECK (e > 0))').map(c => [c.name, c.rowid]),
    [['a b', false], ['c,d', false], ['e', true]]);
});
await test('parses dates in regional formats', () => {
  const p = (s, o = 'mdy') => { const r = parseDateTime(s, o); return [r.date, r.time]; };
  eq(p('8/6/2021 5:06:19 PM'), ['2021-08-06', '17:06']);
  eq(p('8/6/2021 5:06:19\u202fPM'), ['2021-08-06', '17:06']);
  eq(p('12/6/2021 12:06:19 AM -04:00'), ['2021-12-06', '00:06']);
  eq(p('06/08/2021 17:06:19', 'dmy'), ['2021-08-06', '17:06']);
  eq(p('06.08.2021 17:06:19 +02:00', 'dmy'), ['2021-08-06', '17:06']);
  eq(p('2021-08-06 5:06:19 p.m.'), ['2021-08-06', '17:06']);
  eq(p('5:30 PM'), [null, '17:30']);
  eq(p('1/1/0001 12:00:00 AM +00:00'), [null, '00:00']);
  eq(p(''), [null, null]);
  eq(p('31/2/2021', 'dmy'), [null, null]);
  eq(detectDateOrder(['3/4/2021', '25/4/2021']), { order: 'dmy', certain: true });
  eq(['None', '', null, 'At Time of Due Date', '5 Minutes Before', '2 Hours Before', '1 Day Before'].map(parseReminder), [null, null, null, 0, 5, 120, 1440]);
});

// ---- Boards ----

await test('boards move by position and stay in order', () => {
  const recs = {}, ids = ['A', 'B', 'C', 'D'].map(n => { const ch = M.newBoardChanges(recs, n); M.applyChanges(recs, ch); return ch[0].id; });
  const names = () => M.boards(recs).map(b => b.v.name).join('');
  const move = (i, to) => { M.applyChanges(recs, M.moveBoardChanges(recs, ids[i], to)); return names(); };
  eq([move(3, 0), move(0, 2), move(1, 9), move(1, -1)], ['DABC', 'DBAC', 'DACB', 'BDAC']);
  for (let i = 0; i < 120; i++) move(i % 2 ? 0 : 2, 1);
  eq([M.boards(recs)[1].v.name, new Set(M.boards(recs).map(b => b.v.pos)).size], ['A', 4]);
});
await test('an archived board is hidden with its cards kept, and comes back last', () => {
  const { recs, board, add } = make();
  add('x');
  M.applyChanges(recs, M.newBoardChanges(recs, 'Other'));
  const undo = M.applyChanges(recs, M.archiveChanges(recs, board, true));
  eq([M.boards(recs).map(b => b.v.name), M.archivedBoards(recs).map(b => b.v.name), M.cardsOfBoard(recs, board).length], [['Other'], ['B'], 1]);
  M.applyChanges(recs, M.archiveChanges(recs, board, false));
  eq(M.boards(recs).map(b => b.v.name), ['Other', 'B']);
  M.applyChanges(recs, M.archiveChanges(recs, board, true));
  M.applyChanges(recs, undo);
  eq(M.archivedBoards(recs).length, 0, 'undo');
});

// ---- Assistants ----

const assistant = () => {
  const t = make(), commit = ch => M.applyChanges(t.recs, ch);
  commit(M.newBoardChanges(t.recs, 'Private'));
  const secret = M.boards(t.recs)[1];
  commit([{ id: 'hidden', kind: 'card', set: { board: secret.id, column: M.columnsOf(t.recs, secret.id)[0].id, pos: 1, title: 'Secret' } }]);
  commit(assist.shareChanges(t.board, true));
  const ask = (tool, args) => assist.run(t.recs, tool, args, commit);
  const no = (tool, args) => { try { ask(tool, args); } catch (e) { if (e instanceof assist.ApiError) return e.message; throw e; } throw new Error(`${tool} was allowed: ${JSON.stringify(args)}`); };
  return { ...t, secret, commit, ask, no };
};
await test('every described tool exists, and the other way round', async () => {
  const doc = await (await fetch('../js/tools.json')).json();
  eq(doc.tools.map(t => t.name), assist.toolNames);
});
await test('assistants add, edit and move cards on a shared board', () => {
  const t = assistant();
  eq(t.ask('list_boards').boards.map(b => [b.name, b.columns.length, b.columns[4].finished_column]), [['B', 5, true]]);
  const { card } = t.ask('add_card', { board: 'b', title: ' Fix\n it ', column: 'to do', priority: 'high', tags: ['x', 'x', 'y'], due: '2030-02-28', due_time: '09:30' });
  eq([card.title, card.column, card.tags, card.due_time, card.created], ['Fix it', 'To Do', ['x', 'y'], '09:30', M.localDate()]);
  t.ask('add_card', { board: t.board, title: 'Second', column: 'To Do' });
  const top = t.ask('add_card', { board: t.board, title: 'Third' }).card;
  eq(top.column, 'Backlog');
  t.ask('move_card', { card: top.id, column: 'To Do', position: 'top' });
  const cards = () => t.ask('get_board', { board: 'B' }).columns[1].cards.map(c => c.title);
  eq(cards(), ['Third', 'Fix it', 'Second']);
  t.ask('move_card', { card: top.id, column: 'To Do' });
  eq(cards(), ['Fix it', 'Second', 'Third']);
  const e = t.ask('update_card', { card: card.id, description: 'z'.repeat(400), due: null }).card;
  eq([e.title, e.priority, e.description.length, e.due, e.due_time], ['Fix it', 'high', 400, undefined, undefined]);
  eq(t.ask('get_board', { board: 'B' }).columns[1].cards[0].description.endsWith('(shortened)'), true);
  eq(t.ask('move_card', { card: card.id, column: 'Completed' }).card.finished, M.localDate());
  const b = t.ask('get_board', { board: 'B' });
  eq([b.columns[4].cards.length, b.finished_cards_not_shown, t.ask('get_board', { board: 'B', include_finished: true }).columns[4].cards.length], [0, 1, 1]);
});
await test('assistants cannot see or change anything else', () => {
  const t = assistant();
  const before = M.serialize(t.recs);
  const missing = t.no('get_card', { card: 'nope' });
  for (const id of ['hidden', t.board, '__proto__', 'constructor', 7, null, undefined]) eq(t.no('get_card', { card: id }), missing);
  for (const b of ['Private', t.secret.id]) eq(t.no('get_board', { board: b }).includes('Private') && !t.no('get_board', { board: b }).includes(`"${b}" here`), false);
  t.no('add_card', { board: t.secret.id, title: 'x' });
  t.no('move_card', { card: 'hidden', column: 'Backlog' });
  t.no('update_card', { card: 'hidden', title: 'x' });
  t.no('delete_card', { card: 'hidden' });
  t.no('constructor', {});
  const secretColumn = M.columnsOf(t.recs, t.secret.id)[0].id;
  t.no('add_card', { board: 'B', title: 'x', column: secretColumn });
  for (const bad of [{ title: ' ' }, { title: 5 }, { title: 'x', priority: 'urgent' }, { title: 'x', due: '2030-02-30' }, { title: 'x', due_time: '09:00' }, { title: 'x', due: '2030-01-01', due_time: '25:00' }, { title: 'x', tags: 'a' }]) t.no('add_card', { board: 'B', ...bad });
  eq(M.serialize(t.recs), before);
  const { card } = t.ask('add_card', { board: 'B', title: 'x', assistants: true, todo: { id: 'T' }, deleted: true, pos: -5 });
  eq([t.recs[card.id].v.todo, t.recs[card.id].v.deleted, t.recs[card.id].v.pos, t.recs[card.id].v.assistants], [undefined, undefined, 1, undefined], 'extra fields are dropped');
  t.commit(M.archiveChanges(t.recs, t.board, true));
  eq([t.ask('list_boards').boards, t.no('get_card', { card: card.id })], [[], missing], 'archived');
  t.commit([...M.archiveChanges(t.recs, t.board, false), ...assist.shareChanges(t.board, false)]);
  t.no('get_board', { board: 'B' });
});

// ---- Merge ----

await test('edits to different fields on two devices both survive', () => {
  const { recs: pc, add } = make();
  add('x');
  const phone = clone(pc);
  M.applyChanges(pc, [{ id: 'x', kind: 'card', set: { title: 'from pc' } }]);
  M.applyChanges(phone, [{ id: 'x', kind: 'card', set: { desc: 'from phone' } }]);
  M.mergeInto(pc, phone);
  M.mergeInto(phone, pc);
  eq([pc.x.v.title, pc.x.v.desc], ['from pc', 'from phone']);
  eq(M.mergeInto(phone, pc), { changed: false, behind: false }, 'converged');
});
await test('exact ties resolve the same way on both devices', () => {
  const a = { x: { id: 'x', kind: 'card', v: { title: 'A' }, t: { title: 5 } } }, b = clone(a);
  b.x.v.title = 'B';
  const a2 = clone(a);
  M.mergeInto(a, b);
  M.mergeInto(b, a2);
  eq(a.x.v.title, b.x.v.title);
});
await test('a deletion is not undone by an older copy', () => {
  const { recs, board, add } = make();
  add('x');
  const old = clone(recs);
  M.applyChanges(recs, [{ id: 'x', kind: 'card', set: { deleted: true } }]);
  M.mergeInto(recs, old);
  eq(M.cardsOfBoard(recs, board).length, 0);
});
await test('undo restores edits, additions and deletions', () => {
  const { recs, board, add } = make();
  const undoAdd = add('x');
  const undo = M.applyChanges(recs, [{ id: 'x', kind: 'card', set: { deleted: true, title: 'z' } }]);
  M.applyChanges(recs, undo);
  eq(M.cardsOfBoard(recs, board).map(c => c.v.title), ['x']);
  M.applyChanges(recs, undoAdd);
  eq(M.cardsOfBoard(recs, board).length, 0);
});
await test('a card whose column vanished shows in the first column', () => {
  const { recs, board, cols, add } = make();
  add('x', cols[2]);
  M.applyChanges(recs, [{ id: cols[2].id, kind: 'column', set: { deleted: true } }]);
  eq(order(recs, board, cols[0].id), ['x']);
});
await test('cards keep their order through many inserts at one spot', () => {
  const { recs, board, cols, add } = make();
  ['a', 'b', 'c'].forEach((id, i) => add(id, cols[0], i + 1));
  for (let i = 0; i < 200; i++) M.applyChanges(recs, M.moveCardChanges(recs, i % 2 ? 'a' : 'c', cols[0].id, i % 2 ? 'c' : 'a'));
  // Each step puts one card directly before the other, so b is pushed to the end.
  M.applyChanges(recs, M.moveCardChanges(recs, 'b', cols[0].id, order(recs, board, cols[0].id)[1]));
  eq(order(recs, board, cols[0].id)[1], 'b');
  eq(new Set(M.cardsOfBoard(recs, board).map(c => c.v.pos)).size, 3, 'positions stay distinct');
});
await test('finish date follows moves in and out of a finished column', () => {
  const { recs, cols, add } = make();
  add('x');
  M.applyChanges(recs, M.moveCardChanges(recs, 'x', cols[4].id, null, '2024-05-01'));
  eq(recs.x.v.finish, '2024-05-01');
  M.applyChanges(recs, M.moveCardChanges(recs, 'x', cols[0].id));
  eq(recs.x.v.finish, null);
});
await test('finish, reopen and duplicate from the menu', () => {
  const { recs, board, cols, add } = make();
  ['a', 'b'].forEach((id, i) => add(id, cols[1], i + 1));
  M.applyChanges(recs, [{ id: 'a', kind: 'card', set: { created: '2020-01-01', todo: { id: 'T' }, todoDone: false } }]);
  M.applyChanges(recs, M.duplicateChanges(recs, 'a'));
  const copy = recs[order(recs, board, cols[1].id)[1]];
  eq([order(recs, board, cols[1].id).indexOf('b'), copy.v.title, copy.v.todo, copy.v.created], [2, 'a', undefined, M.localDate()]);
  M.applyChanges(recs, M.finishChanges(recs, 'a', '2024-05-01'));
  eq([recs.a.v.column, recs.a.v.finish], [cols[4].id, '2024-05-01']);
  M.applyChanges(recs, M.reopenChanges(recs, 'a'));
  eq([recs.a.v.column, recs.a.v.finish], [cols[0].id, null]);
  M.applyChanges(recs, [{ id: cols[4].id, kind: 'column', set: { done: false } }]);
  M.applyChanges(recs, M.finishChanges(recs, 'a', '2024-05-02'));
  eq([recs.a.v.column, recs.a.v.finish], [cols[0].id, '2024-05-02'], 'no finished column');
  M.applyChanges(recs, M.reopenChanges(recs, 'a'));
  eq(recs.a.v.finish, null);
  M.applyChanges(recs, cols.map(c => ({ id: c.id, kind: 'column', set: { done: true } })));
  eq(M.reopenChanges(recs, 'a'), null);
});
await test('archived cards leave the board and come back to their place', () => {
  const { recs, board, cols, add } = make();
  ['a', 'b'].forEach((id, i) => add(id, cols[4], i + 1));
  M.applyChanges(recs, [{ id: 'a', kind: 'card', set: { finish: '2024-05-01', due: '2024-05-01' } }]);
  M.applyChanges(recs, M.archiveCardChanges([recs.a]));
  eq([order(recs, board, cols[4].id), M.cardCounts(recs).get(board), M.archivedCards(recs, board).map(c => c.id)], [['b'], 1, ['a']]);
  M.applyChanges(recs, M.restoreCardChanges(recs, 'a'));
  eq([order(recs, board, cols[4].id), recs.a.v.finish, M.archivedCards(recs, board)], [['b', 'a'], '2024-05-01', []]);
  M.applyChanges(recs, M.archiveCardChanges([recs.a]));
  M.applyChanges(recs, [{ id: cols[4].id, kind: 'column', set: { deleted: true } }]);
  M.applyChanges(recs, M.restoreCardChanges(recs, 'a'));
  eq([recs.a.v.column, recs.a.v.finish], [cols[0].id, '2024-05-01'], 'its column is gone');
});
await test('Today lists what is late, due today and due soon on boards in use', () => {
  const { recs, board, cols, add } = make(), now = new Date(2024, 4, 30, 12, 0);
  const due = { late: ['2024-05-29'], hour: ['2024-05-30', '11:00'], today: ['2024-05-30'], later: ['2024-05-30', '18:00'], soon: ['2024-06-06'], far: ['2024-06-07'], done: ['2024-05-29'], filed: ['2024-05-29'], none: [null] };
  for (const [id, [d, t = null]] of Object.entries(due)) { add(id, cols[id === 'done' ? 4 : 0]); M.applyChanges(recs, [{ id, kind: 'card', set: { due: d, dueTime: t } }]); }
  M.applyChanges(recs, M.archiveCardChanges([recs.filed]));
  const ids = () => Object.values(M.agenda(recs, now)).map(l => l.map(c => c.id));
  eq(ids(), [['late', 'hour'], ['later', 'today'], ['soon']]);
  M.applyChanges(recs, M.archiveChanges(recs, board, true));
  eq(ids(), [[], [], []]);
});
await test('cards finished over 7 days ago are hidden, unless their board shows them', () => {
  const { recs, board, cols, add } = make(), now = new Date(2024, 4, 30, 12, 0);
  for (const [id, finish, col = 4] of [['old', '2024-05-22'], ['week', '2024-05-23'], ['new', '2024-05-30'], ['elsewhere', '2024-01-01', 0]]) {
    add(id, cols[col]);
    M.applyChanges(recs, [{ id, kind: 'card', set: { finish } }]);
  }
  add('undated', cols[4]);
  M.applyChanges(recs, [{ id: 'undated', kind: 'card', set: { finish: null } }]);
  const hidden = at => M.cardsOfBoard(recs, board).filter(c => M.isTucked(recs, c, at)).map(c => c.id).sort();
  eq(hidden(now), ['old']);
  eq(hidden(new Date(Date.now() + 9 * 864e5)), ['new', 'old', 'undated', 'week'], 'no finish date: counted from when it was moved there');
  M.applyChanges(recs, [{ id: board, kind: 'board', set: { showOld: true } }]);
  eq([hidden(now), M.isOldFinished(recs, recs.old, now)], [[], true]);
});
await test('assistants cannot reach archived cards', () => {
  const t = assistant(), { card } = t.ask('add_card', { board: t.board, title: 'Old' });
  M.applyChanges(t.recs, M.archiveCardChanges([t.recs[card.id]]));
  throws(() => t.ask('get_card', { card: card.id }));
});
await test('refuses damaged data files', () => {
  const { recs } = make();
  eq(M.parseDoc(M.serialize(recs)), recs);
  for (const bad of ['', '{}', '[]', '{"app":"kanbanah","version":1,"recs":{"a":{"id":"b"}}}', '{"app":"kanbanah","version":1,"recs":{"a":{"id":"a","kind":"card","v":{"title":1},"t":{}}}}',
    '{"app":"kanbanah","version":99,"recs":{}}']) throws(() => M.parseDoc(bad));
  M.parseDoc('{"app":"kanban-sync","version":1,"recs":{}}'); // backups from before the rename
});

// ---- Sync, against an in-memory OneDrive ----

const cloud = () => ({ text: null, v: 0, uploads: 0, beforeUpload: null });
const api = (c, strict = true) => ({
  info: async () => (c.text === null ? null : { eTag: `e${c.v}` }),
  download: async () => c.text,
  upload: async (text, eTag) => {
    const hook = c.beforeUpload;
    c.beforeUpload = null;
    await hook?.();
    if (strict && (eTag ? eTag !== `e${c.v}` : c.text !== null)) return null;
    c.text = text;
    c.uploads++;
    return `e${++c.v}`;
  },
});
const device = recs => {
  let token = 'dirty';
  return {
    recs, reload: async () => {}, pendingToken: () => token, clearPending: t => { if (t === token) token = null; }, touch: t => { token = t; },
    mergeRemote: async remote => M.mergeInto(recs, remote).behind,
  };
};
const saved = ['ks.etag'].map(k => [k, localStorage.getItem(k)]);
const syncAs = async (d, a) => {
  // Each simulated device has its own remembered eTag.
  if (d.etag) localStorage.setItem('ks.etag', d.etag); else localStorage.removeItem('ks.etag');
  await sync(d, a);
  d.etag = localStorage.getItem('ks.etag');
};

await test('two devices converge through OneDrive', async () => {
  const c = cloud(), one = make(), pc = device(one.recs), phone = device({});
  one.add('x');
  await syncAs(pc, api(c));
  await syncAs(phone, api(c));
  eq(M.mergeInto(clone(pc.recs), phone.recs), { changed: false, behind: false });
  eq(c.uploads, 1, 'nothing to upload from the phone');
  M.applyChanges(phone.recs, [{ id: 'x', kind: 'card', set: { title: 'edited' } }]);
  phone.touch('p1');
  await syncAs(phone, api(c));
  await syncAs(pc, api(c));
  eq(pc.recs.x.v.title, 'edited');
  eq([pc.pendingToken(), phone.pendingToken()], [null, null]);
});
await test('an upload racing another device merges and retries', async () => {
  const c = cloud(), one = make(), pc = device(one.recs);
  one.add('x');
  await syncAs(pc, api(c));
  const phone = device(clone(pc.recs));
  M.applyChanges(pc.recs, [{ id: 'x', kind: 'card', set: { title: 'pc' } }]);
  M.applyChanges(phone.recs, [{ id: 'x', kind: 'card', set: { desc: 'phone' } }]);
  pc.touch('p2');
  c.beforeUpload = async () => { M.mergeInto(phone.recs, M.parseDoc(c.text)); c.text = M.serialize(phone.recs); c.v++; };
  await syncAs(pc, api(c));
  const final = M.parseDoc(c.text);
  eq([final.x.v.title, final.x.v.desc], ['pc', 'phone']);
});
await test('an overwritten upload is repaired on the next sync', async () => {
  const c = cloud(), one = make(), pc = device(one.recs);
  one.add('x');
  await syncAs(pc, api(c));
  const stale = c.text;
  M.applyChanges(pc.recs, [{ id: 'x', kind: 'card', set: { title: 'mine' } }]);
  pc.touch('p3');
  await syncAs(pc, api(c));
  c.text = stale;
  c.v++;
  await syncAs(pc, api(c));
  eq(M.parseDoc(c.text).x.v.title, 'mine');
});
await test('a change made during upload stays pending', async () => {
  const c = cloud(), one = make(), pc = device(one.recs);
  c.beforeUpload = async () => pc.touch('later');
  await syncAs(pc, api(c));
  eq(pc.pendingToken(), 'later');
});
await test('a corrupt OneDrive file is never overwritten', async () => {
  const c = cloud(), pc = device(make().recs);
  c.text = 'garbage';
  let error;
  await syncAs(pc, api(c)).catch(e => { error = e; });
  eq([!!error, c.text], [true, 'garbage']);
});

// ---- Microsoft To Do ----

const LIST = { id: 'L/1=', name: 'Errands' };
const TASK = {
  id: 'T1=', title: ' Buy  milk ', importance: 'high', status: 'notStarted', categories: ['Home'], createdDateTime: '2024-03-10T12:00:00.123Z',
  body: { contentType: 'html', content: '<p>Two <b>litres</b></p><script>x()</scr' + 'ipt><p>Oat</p>' }, isReminderOn: true,
  reminderDateTime: { dateTime: '2024-03-12T15:30:00.0000000', timeZone: 'UTC' }, dueDateTime: { dateTime: '2024-03-12T00:00:00.0000000', timeZone: 'UTC' },
};
await test('a To Do task keeps its details as a card', () => {
  const v = todo.cardFrom(TASK, LIST, [{ displayName: 'Bag', isChecked: true }, { displayName: 'Pay', isChecked: false }]);
  eq([v.title, v.desc, v.priority, v.tags, v.created, v.due], ['Buy milk', 'Two litres\nOat\n\n[x] Bag\n[ ] Pay', 'high', ['Home'], '2024-03-10', '2024-03-12']);
  eq(v.todo, { list: 'L/1=', listName: 'Errands', id: 'T1=', created: '2024-03-10T12:00:00.123Z', reminder: '2024-03-12T15:30:00Z', repeats: false, files: false });
  eq(todo.cardFrom({ id: 'x', title: 'Plain', importance: 'normal' }, LIST).priority, 'medium');
});
await test('To Do days stored as local midnight in UTC stay the same day', () => {
  const midnight = new Date(2024, 6, 4).toISOString();
  eq(todo.toDay({ dateTime: midnight.replace('Z', '0000'), timeZone: 'UTC' }), '2024-07-04');
  eq([todo.toDay(null), todo.toDay({ dateTime: '2024-07-04T00:00:00.0000000', timeZone: 'Pacific Standard Time' })], [null, '2024-07-04']);
});
const linkedStore = () => {
  const { recs, cols, board } = make(), store = { recs, commit: ch => M.applyChanges(recs, ch) }, sent = [];
  const add = extra => { const ch = todo.addChanges(recs, cols[0], [todo.cardFrom({ ...TASK, ...extra }, LIST)]); store.commit(ch); return ch[0].id; };
  const send = status => async (url, o) => { sent.push([url.split('/lists/')[1], o.method, JSON.parse(o.body).status]); return new Response('{}', { status }); };
  const move = (id, col) => store.commit(M.moveCardChanges(recs, id, cols[col].id));
  return { recs, board, store, sent, add, send, move };
};
await test('finishing a card completes its To Do task once, reopening reopens it', async () => {
  const t = linkedStore(), id = t.add();
  await todo.push(t.store, t.send(200));
  eq(t.sent, [], 'nothing to report yet');
  t.move(id, 4);
  await todo.push(t.store, t.send(200));
  await todo.push(t.store, t.send(200));
  eq(t.sent, [['L%2F1%3D/tasks/T1%3D', 'PATCH', 'completed']]);
  t.move(id, 0);
  await todo.push(t.store, t.send(200));
  eq(t.sent.at(-1)[2], 'notStarted');
});
await test('a failed To Do update is tried again, a missing task is not', async () => {
  const t = linkedStore(), id = t.add();
  t.move(id, 4);
  let error;
  await todo.push(t.store, t.send(503)).catch(e => { error = e; });
  eq([!!error, t.recs[id].v.todoDone], [true, false]);
  eq(await todo.push(t.store, t.send(404)), ['Buy milk']);
  eq(await todo.push(t.store, t.send(404)), []);
});
await test('deleting an open card leaves its To Do task alone; repeating tasks are never reopened', async () => {
  const t = linkedStore(), a = t.add(), b = t.add({ id: 'T2', recurrence: {} });
  eq([...todo.linkedTasks(t.recs)], [['T1=', 'B'], ['T2', 'B']]);
  t.store.commit(M.archiveChanges(t.recs, t.board, true));
  eq(todo.linkedTasks(t.recs).get('T2'), 'B (archived)', 'not offered again');
  t.store.commit(M.archiveChanges(t.recs, t.board, false));
  t.store.commit([{ id: a, kind: 'card', set: { deleted: true } }]);
  eq([...todo.linkedTasks(t.recs).keys()], ['T2'], 'can be picked again');
  t.move(b, 4);
  await todo.push(t.store, t.send(200));
  t.move(b, 0);
  await todo.push(t.store, t.send(200));
  t.move(b, 4);
  await todo.push(t.store, t.send(200));
  eq(t.sent.map(s => s[2]), ['completed']);
});

// A small To Do: tasks by id, answering like Microsoft's service.
const fakeTodo = tasks => {
  const f = { tasks, patches: [], filter: true, stale: null };
  f.send = async (url, o = {}) => {
    const J = (b, status = 200) => new Response(JSON.stringify(b), { status }), id = decodeURIComponent(url.split('/tasks/')[1] ?? '');
    if (!id) {
      if (url.includes('$filter') && !f.filter) return J({}, 400);
      return J({ value: f.stale ?? Object.values(tasks).filter(t => !f.filter || t.status !== 'completed') });
    }
    if (!tasks[id]) return J({}, 404);
    if (o.method === 'PATCH') { f.patches.push(JSON.parse(o.body)); Object.assign(tasks[id], JSON.parse(o.body)); }
    return J(tasks[id]);
  };
  f.round = async store => { const r = todo.applyPulled(store, await todo.pull(store, f.send)); await todo.push(store, f.send); await todo.mark(store, f.send); return r; };
  return f;
};
await test('completing and reopening a task in To Do does the same to its card', async () => {
  for (const filter of [true, false]) {
    const t = linkedStore(), id = t.add(), f = fakeTodo({ 'T1=': { ...TASK } }), done = () => M.isFinished(t.recs, t.recs[id]);
    f.filter = filter;
    eq([await f.round(t.store), done()], [[], false]);
    f.patches.length = 0;
    Object.assign(f.tasks['T1='], { status: 'completed', completedDateTime: { dateTime: '2024-03-11T00:00:00.0000000', timeZone: 'UTC' } });
    eq([await f.round(t.store), done(), t.recs[id].v.finish], [[['Buy milk', true]], true, '2024-03-11']);
    t.store.commit(M.archiveCardChanges([t.recs[id]]));
    eq(await f.round(t.store), []);
    f.tasks['T1='].status = 'notStarted';
    eq([await f.round(t.store), done(), t.recs[id].v.archived], [[['Buy milk', false]], false, false]);
    eq([await f.round(t.store), f.patches], [[], []], 'nothing is echoed back');
    t.move(id, 4);
    await f.round(t.store);
    eq([f.tasks['T1='].status, done(), await f.round(t.store)], ['completed', true, []], 'finished here');
  }
});
await test('lagging lists, repeating and missing tasks never move a card', async () => {
  const t = linkedStore(), id = t.add(), again = t.add({ id: 'T2', recurrence: {} }), lost = t.add({ id: 'T3' });
  const f = fakeTodo({ 'T1=': { ...TASK }, T2: { ...TASK, id: 'T2', recurrence: {} } });
  t.move(id, 4);
  t.move(again, 4);
  await f.round(t.store);
  f.tasks.T2.status = 'notStarted'; // the next round, under the same id
  f.stale = [{ ...TASK }, f.tasks.T2]; // the list still shows T1 as open
  eq([await f.round(t.store), M.isFinished(t.recs, t.recs[id]), M.isFinished(t.recs, t.recs[again]), M.isFinished(t.recs, t.recs[lost])], [[], true, true, false]);
});
await test('a card another device already moved is not moved again', async () => {
  const t = linkedStore(), id = t.add(), f = fakeTodo({ 'T1=': { ...TASK, status: 'completed' } });
  const found = await todo.pull(t.store, f.send);
  t.move(id, 4); // arrives with the sync in between
  const at = t.recs[id].t.pos;
  eq([todo.applyPulled(t.store, found), t.recs[id].t.pos, t.recs[id].v.todoDone], [[], at, true]);
});
await test('tasks on a board say so in their notes, until the card is deleted', async () => {
  const t = linkedStore(), id = t.add(), f = fakeTodo({ 'T1=': { ...TASK } }), task = () => f.tasks['T1='];
  await f.round(t.store);
  await f.round(t.store);
  eq([task().body.content, f.patches.length], [TASK.body.content + '<div>Added to KanbanAh</div>', 1]);
  eq([todo.isMarked(task()), todo.cardFrom(task(), LIST).desc], [true, 'Two litres\nOat'], 'the note is not copied to cards');
  t.store.commit([{ id, kind: 'card', set: { deleted: true } }]);
  await f.round(t.store);
  eq([task().body.content, task().status, task().categories], [TASK.body.content, 'notStarted', ['Home']]);
  t.add({ id: 'gone' });
  eq(await todo.mark(t.store, f.send), [], 'a missing task does not hold up syncing');
});
await test('the category 1.3.0 left behind is replaced by the note', async () => {
  const t = linkedStore(), id = t.add(), f = fakeTodo({ 'T1=': { ...TASK, body: { contentType: 'text', content: '' }, categories: ['Home', 'Added'] } });
  t.store.commit([{ id, kind: 'card', set: { todoMark: true } }]);
  await f.round(t.store);
  eq([f.tasks['T1='].categories, f.tasks['T1='].body, t.recs[id].v.todoMark], [['Home'], { contentType: 'text', content: 'Added to KanbanAh' }, 'note']);
});
await test('notes are never written back without their formatting', async () => {
  const plain = { contentType: 'text', content: 'One Two' }, t = linkedStore(), f = fakeTodo({ 'T1=': { ...TASK, body: plain } });
  t.add();
  eq([await todo.mark(t.store, f.send), f.patches, await todo.mark(t.store, f.send)], [['Buy milk'], [], []], 'told once');
  const full = { contentType: 'html', content: '<html><head></head><BODY><p>Hi <b>you</b></p></BODY></html>' }, on = todo.noteBody(full, true);
  eq(on.content, '<html><head></head><BODY><p>Hi <b>you</b></p><div>Added to KanbanAh</div></BODY></html>');
  eq([todo.noteBody(on, false), todo.noteBody(on, true)], [full, null]);
  eq(todo.noteBody({ contentType: 'html', content: '<p class="x">Hi</p><p class="x">Added to KanbanAh</p>' }, false).content, '<p class="x">Hi</p>', 'rewritten by To Do');
  eq(todo.noteBody({ contentType: 'html', content: '<html><body>Added to KanbanAh</body></html>' }, false), { contentType: 'text', content: '' });
});

// ---- Boards file ----

const disk = () => ({ text: null, v: 0, writes: 0, aside: [], beforeWrite: null });
const pcOn = (d, recs = {}) => {
  const seen = [], pc = { recs, pending: 0, problems: [], onChange: fn => seen.push(fn), markPending: () => { pc.pending++; } };
  pc.commit = ch => { M.applyChanges(recs, ch); seen.forEach(fn => fn()); };
  pc.mergeIn = async other => { const r = M.mergeInto(recs, other); if (r.changed) seen.forEach(fn => fn()); return r; };
  const stamp = () => (d.text === null ? null : `s${d.v}`);
  pc.run = keepFile(pc, {
    wait: 1, onProblem: p => pc.problems.push(p),
    call: async (method, a) => {
      if (method === 'readData') return { path: 'p', stamp: stamp(), ...(d.text !== null && stamp() !== a.stamp && { text: d.text }) };
      if (method === 'setAsideData') { d.aside.push(d.text); d.text = null; return 'damaged.json'; }
      d.beforeWrite?.();
      if (a.stamp !== stamp()) return null;
      d.text = a.text;
      d.v++;
      d.writes++;
      return stamp();
    },
  });
  return pc;
};
await test('boards are saved to the file, and only when something changed', async () => {
  const d = disk(), empty = pcOn(d);
  await empty.run();
  eq(d.text, null, 'no file before there are boards');
  const one = make(), pc = pcOn(d, one.recs);
  await pc.run();
  await pc.run();
  eq([M.parseDoc(d.text), d.writes], [one.recs, 1]);
  pc.commit([{ id: one.board, kind: 'board', set: { name: 'New' } }]);
  await new Promise(r => setTimeout(r, 50));
  eq([M.parseDoc(d.text)[one.board].v.name, d.writes], ['New', 2]);
  await empty.run();
  eq([M.parseDoc(M.serialize(empty.recs)), empty.pending, d.writes], [one.recs, 1, 2], 'a fresh PC gets the boards back');
});
await test('two PCs sharing the boards file keep both edits', async () => {
  const d = disk(), one = make(), a = pcOn(d, one.recs);
  one.add('x');
  await a.run();
  const b = pcOn(d);
  await b.run();
  a.commit([{ id: 'x', kind: 'card', set: { title: 'a' } }]);
  d.beforeWrite = () => { d.beforeWrite = null; const o = M.parseDoc(d.text); M.applyChanges(o, [{ id: 'x', kind: 'card', set: { desc: 'b' } }]); d.text = M.serialize(o); d.v++; };
  await a.run();
  await b.run();
  eq([a.recs.x.v.title, a.recs.x.v.desc, b.recs.x.v.title, b.recs.x.v.desc], ['a', 'b', 'a', 'b']);
  const writes = d.writes;
  for (let i = 0; i < 4; i++) { await a.run(); await b.run(); }
  eq(d.writes, writes, 'they settle');
});
await test('a damaged boards file is kept aside; a newer one is left alone', async () => {
  const d = disk(), pc = pcOn(d, make().recs);
  d.text = 'garbage';
  await pc.run();
  eq([d.aside, pc.problems.length, M.parseDoc(d.text)], [['garbage'], 1, pc.recs]);
  d.text = '{"app":"kanbanah","version":99,"recs":{}}';
  d.v++;
  await pc.run();
  eq([d.text.includes('99'), !!fileState.error, d.aside.length], [true, true, 1]);
});

for (const [k, v] of saved) if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);

lines.push('', failed ? `${failed} FAILED` : 'ALL PASSED');
document.getElementById('out').textContent = lines.join('\n');
if (location.search === '?report') await fetch('/report', { method: 'POST', body: document.getElementById('out').textContent });
