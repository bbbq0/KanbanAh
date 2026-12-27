// Run tests/make_fixtures.py once, then open /tests/ on the local server.
import * as M from '../js/model.js';
import { SqliteFile, parseColumns } from '../js/sqlite.js';
import { readKanbanTasker, importChanges, parseDateTime, parseReminder, detectDateOrder } from '../js/importer.js';
import { sync } from '../js/onedrive.js';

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
  eq(g.cols.map(c => [c.v.name, c.v.limit, c.v.done]), [['Backlog', 10, false], ['To Do', 10, false], ['In Progress', 10, false], ['Review', 10, false], ['Completed', 10, true]]);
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
for (const [k, v] of saved) if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);

lines.push('', failed ? `${failed} FAILED` : 'ALL PASSED');
document.getElementById('out').textContent = lines.join('\n');
if (location.search === '?report') await fetch('/report', { method: 'POST', body: document.getElementById('out').textContent });
