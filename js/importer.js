// Converts a Kanban Tasker database (ktdatabase.db) into KanbanAh records.
import { SqliteFile } from './sqlite.js';
import { newId, boards, localDate, looksDone, DEFAULT_COLUMNS } from './model.js';

const str = x => (x === null || x === undefined ? '' : String(x));
const DATE = /(\d{1,4})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{1,4})/;

/**
 * Kanban Tasker stores dates as text in the PC's regional format, so 3/4/2024
 * is ambiguous. Look at every date in the file to find one that settles it.
 */
export function detectDateOrder(texts) {
  let mdy = 0, dmy = 0;
  for (const s of texts) {
    const m = str(s).match(DATE);
    if (!m || m[1].length > 2) continue;
    if (+m[1] > 12) dmy++;
    else if (+m[2] > 12) mdy++;
  }
  if (mdy || dmy) return { order: mdy >= dmy ? 'mdy' : 'dmy', certain: !(mdy && dmy) };
  const parts = new Intl.DateTimeFormat(undefined).formatToParts(new Date()).map(p => p.type);
  return { order: parts.indexOf('day') < parts.indexOf('month') && parts[0] !== 'year' ? 'dmy' : 'mdy', certain: false };
}

/** Reads the date and time as written, so a due date never shifts with the time zone. */
export function parseDateTime(text, order) {
  const s = str(text).trim();
  let date = null, time = null;
  const d = s.match(DATE);
  if (d) {
    let y, m, day;
    if (d[1].length === 4) [y, m, day] = [+d[1], +d[2], +d[3]];
    else {
      [m, day] = order === 'dmy' ? [+d[2], +d[1]] : [+d[1], +d[2]];
      y = d[3].length <= 2 ? 2000 + +d[3] : +d[3];
    }
    const probe = new Date(y, m - 1, day);
    // Year 1 and 1601 are .NET/Windows "no date" values.
    if (y > 1900 && probe.getMonth() === m - 1 && probe.getDate() === day) date = localDate(probe);
  }
  const rest = d ? s.slice(d.index + d[0].length) : s;
  const t = rest.match(/(?:^|[\sT,])(\d{1,2})[:.](\d{2})(?:[:.]\d{2}(?:\.\d+)?)?\s*([ap])?\.?\s?m?/i);
  if (t) {
    let h = +t[1];
    if (t[3]) h = (h % 12) + (t[3].toLowerCase() === 'p' ? 12 : 0);
    if (h < 24 && +t[2] < 60) time = `${String(h).padStart(2, '0')}:${t[2]}`;
  }
  return { date, time };
}

/** "15 Minutes Before" -> 15, "At Time of Due Date" -> 0, "None" -> null */
export function parseReminder(text) {
  const s = str(text);
  if (/at time/i.test(s)) return 0;
  const m = s.match(/(\d+)\s*(min|hour|day)/i);
  return m ? +m[1] * { min: 1, hour: 60, day: 1440 }[m[2].toLowerCase()] : null;
}

export function readKanbanTasker(dbBuffer, walBuffer = null) {
  const db = new SqliteFile(dbBuffer, walBuffer);
  if (!db.has('tblBoards') || !db.has('tblTasks')) {
    throw new Error('This database has no Kanban Tasker boards in it.');
  }
  const tasks = db.rows('tblTasks'), columns = db.rows('tblColumns');
  const list = db.rows('tblBoards').map(b => ({ id: b.id, name: str(b.name).trim() || 'Untitled board', notes: str(b.notes) }));
  const known = new Set(list.map(b => b.id));
  if (tasks.some(t => !known.has(t.boardid))) {
    list.push({ id: null, name: 'Recovered tasks', notes: 'Tasks whose board no longer existed in Kanban Tasker.', orphan: true });
  }
  for (const b of list) {
    const mine = x => (b.orphan ? !known.has(x.boardid) : x.boardid === b.id);
    b.tasks = tasks.filter(mine).sort((x, y) => (x.columnindex ?? 0) - (y.columnindex ?? 0) || x.id - y.id);
    b.columns = b.orphan ? [] : columns.filter(mine).sort((x, y) => x.position - y.position || x.id - y.id);
  }
  const dates = detectDateOrder(tasks.flatMap(t => [t.datecreated, t.duedate, t.startdate, t.finishdate]));
  return { boards: list, dates };
}

/** Changes that add the chosen boards as new boards; nothing existing is touched. */
export function importChanges(recs, chosen, order) {
  const out = [];
  let boardPos = boards(recs).at(-1)?.v.pos ?? 0;
  for (const b of chosen) {
    const boardId = newId();
    out.push({ id: boardId, kind: 'board', set: { name: b.name, notes: b.notes, pos: ++boardPos } });

    const byName = new Map();
    let colPos = 0;
    const addColumn = (name, limit) => {
      const id = newId(), key = name.trim().toLowerCase();
      const col = { id, done: looksDone(name) };
      out.push({ id, kind: 'column', set: { board: boardId, name, pos: ++colPos, limit, done: col.done } });
      if (!byName.has(key)) byName.set(key, col);
      return col;
    };
    // Databases from before column editing (2021) have no column rows.
    if (b.columns.length) for (const c of b.columns) addColumn(str(c.columnname) || 'Untitled', Math.max(0, +c.maxtasklimit || 0));
    else for (const name of DEFAULT_COLUMNS) addColumn(name, 10);

    b.tasks.forEach((t, i) => {
      const category = str(t.category).trim();
      const col = byName.get(category.toLowerCase()) ?? addColumn(category || 'Uncategorized', 0);
      const priority = str(t.colorkey).toLowerCase();
      const due = parseDateTime(t.duedate, order).date;
      out.push({
        id: newId(), kind: 'card', set: {
          board: boardId, column: col.id, pos: i + 1,
          title: str(t.title).trim() || 'Untitled', desc: str(t.description),
          priority: ['low', 'medium', 'high'].includes(priority) ? priority : 'low',
          tags: [...new Set(str(t.tags).split(',').map(s => s.trim()).filter(Boolean))],
          created: parseDateTime(t.datecreated, order).date ?? localDate(),
          start: parseDateTime(t.startdate, order).date,
          due, dueTime: due ? parseDateTime(t.timedue, order).time : null,
          reminder: parseReminder(t.remindertime),
          finish: parseDateTime(t.finishdate, order).date,
        },
      });
    });
  }
  return out;
}
