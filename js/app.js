import * as M from './model.js';
import * as store from './store.js';
import * as od from './onedrive.js';
import * as todo from './todo.js';
import * as file from './file.js';
import { readKanbanTasker, importChanges } from './importer.js';
import { h, icon, iconButton, toast, dialog, field, select } from './ui.js';
import * as drag from './drag.js';
import { showMenu } from './menu.js';
import { platform, isNative, call, onHost } from './host.js';
import { setupView } from './setup.js';
import * as api from './api.js';
import { connectDialog, connectSummary } from './connect.js';

const { recs, commit } = store;
const root = document.getElementById('app');
const prefs = JSON.parse(localStorage.getItem('ks.prefs') ?? '{}');
const savePrefs = () => localStorage.setItem('ks.prefs', JSON.stringify(prefs));
prefs.folded ??= {};

const view = { mode: 'board', query: '', priority: '', month: null, day: M.localDate(), drawer: false, adding: null, draft: '' };

const currentBoard = () => {
  const all = M.boards(recs);
  return all.find(b => b.id === prefs.board) ?? all[0] ?? null;
};
const openBoard = id => {
  prefs.board = id;
  savePrefs();
  Object.assign(view, { drawer: false, adding: null, mode: view.mode === 'today' ? 'board' : view.mode });
  render();
};
const openToday = () => { Object.assign(view, { drawer: false, adding: null, mode: 'today' }); render(); };

const PRIORITIES = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']];
const REMINDERS = [['', 'None'], ['0', 'At due time'], ['5', '5 minutes before'], ['10', '10 minutes before'], ['15', '15 minutes before'],
  ['60', '1 hour before'], ['120', '2 hours before'], ['1440', '1 day before'], ['2880', '2 days before']];

const prettyDate = (s, opts = { month: 'short', day: 'numeric' }) => {
  const [y, m, d] = s.split('-').map(Number);
  if (y !== new Date().getFullYear()) opts = { ...opts, year: 'numeric' };
  return new Date(y, m - 1, d).toLocaleDateString(undefined, opts);
};
const prettyTime = t => {
  const [hh, mm] = t.split(':').map(Number);
  return new Date(2000, 0, 1, hh, mm).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Commit with an Undo button. */
function commitUndoable(changes, message) {
  const undo = commit(changes);
  toast(message, { label: 'Undo', run: () => commit(undo) });
}

// ---- Rendering ----

let stopDrag = null, renderQueued = false, lastBoard = null;

function render() {
  // Redrawing would drop the card being dragged; drag's onEnd redraws.
  if (drag.dragging) { renderQueued = true; return; }
  renderQueued = false;
  const board = currentBoard();
  const same = lastBoard === `${board?.id}/${view.mode}`;
  const scroll = {};
  if (same) for (const el of root.querySelectorAll('[data-scroll]')) scroll[el.dataset.scroll] = [el.scrollLeft, el.scrollTop];
  const active = document.activeElement;
  const focus = root.contains(active) && active.dataset.focus
    ? { key: active.dataset.focus, sel: active.matches('input:not([type=checkbox]),textarea') ? [active.selectionStart, active.selectionEnd] : null } : null;

  stopDrag?.();
  stopDrag = null;
  root.replaceChildren(
    sidebar(board),
    h('div', { class: 'scrim', hidden: !view.drawer, onclick: () => { view.drawer = false; render(); } }),
    h('main', null, topbar(board), !board ? welcome() : view.mode === 'today' ? todayView() : view.mode === 'calendar' ? calendar(board) : boardView(board)));
  root.classList.toggle('drawer-open', view.drawer);

  for (const el of root.querySelectorAll('[data-scroll]')) {
    const s = scroll[el.dataset.scroll];
    if (s) [el.scrollLeft, el.scrollTop] = s;
  }
  if (focus) {
    const el = root.querySelector(`[data-focus="${focus.key}"]`);
    el?.focus({ preventScroll: true });
    if (focus.sel) el?.setSelectionRange(...focus.sel);
  }
  lastBoard = `${board?.id}/${view.mode}`;
  const area = root.querySelector('.board');
  if (area) {
    stopDrag = drag.enableDrag(area, {
      onDrop: (card, col, before) => commit(M.moveCardChanges(recs, card, col, before)),
      onEnd: () => { if (renderQueued) render(); },
    });
  }
}

// The count beside Today also changes as time passes, so it is compared now and then.
let shownDue = '';
const dueNow = () => { const { late, today } = M.agenda(recs); return { late: late.length, today: today.length }; };
const dueKey = d => `${M.localDate()}/${d.late}/${d.today}`;

function sidebar(board) {
  const counts = M.cardCounts(recs), due = dueNow(), onToday = view.mode === 'today';
  shownDue = dueKey(due);
  return h('nav', { class: 'sidebar', 'aria-label': 'Boards', 'data-scroll': 'nav' },
    h('div', { class: 'side-head' }, h('strong', null, 'Boards'), h('span', { class: 'grow' }), iconButton('list', 'Manage boards', manageDialog), iconButton('plus', 'New board', () => boardDialog())),
    board && h('button', { type: 'button', class: 'today-link', 'data-focus': 'today', 'aria-current': onToday ? 'page' : null, onclick: openToday },
      icon('today'), h('span', { class: 'name' }, 'Today'),
      due.late + due.today > 0 && h('span', { class: `count${due.late ? ' late' : ''}`, title: `${due.late} overdue, ${due.today} due today` }, due.late + due.today)),
    h('ul', null, M.boards(recs).map(b => h('li', null,
      h('button', { type: 'button', class: 'board-link', 'data-id': b.id, 'data-focus': b.id, 'aria-current': b.id === board?.id && !onToday ? 'page' : null, title: b.v.notes || null, onclick: () => openBoard(b.id) },
        h('span', { class: 'name' }, b.v.name), h('span', { class: 'count' }, counts.get(b.id) ?? 0))))),
    h('span', { class: 'grow' }),
    h('button', { type: 'button', class: 'side-action', onclick: todoDialog }, icon('check'), 'Add from To Do'),
    h('button', { type: 'button', class: 'side-action', onclick: pickImport }, icon('board'), 'Import Kanban Tasker'),
    h('button', { type: 'button', class: 'side-action', onclick: settingsDialog }, icon('gear'), 'Settings'));
}

function topbar(board) {
  const today = board && view.mode === 'today';
  return h('header', { class: 'topbar' },
    iconButton('menu', 'Boards', () => { view.drawer = !view.drawer; render(); }, { class: 'icon-btn only-narrow' }),
    h('div', { class: 'title' }, h('h1', { title: (!today && board?.v.notes) || null }, today ? 'Today' : board?.v.name ?? 'KanbanAh'),
      board && !today && iconButton('edit', 'Edit board', () => boardDialog(board))),
    board && h('div', { class: 'filters' },
      h('label', { class: 'search' }, icon('search'), h('input', {
        type: 'search', placeholder: 'Search cards', 'aria-label': 'Search cards', 'data-focus': 'search', value: view.query,
        oninput: e => { view.query = e.target.value; if (!e.isComposing) render(); }, oncompositionend: render,
      })),
      select([['', 'All priorities'], ...PRIORITIES], view.priority, {
        'aria-label': 'Filter by priority', 'data-focus': 'priority', onchange: e => { view.priority = e.target.value; render(); },
      })),
    board && !today && iconButton('archive', 'Archived cards', () => archiveDialog(board)),
    board && !today && iconButton(view.mode === 'board' ? 'calendar' : 'board', view.mode === 'board' ? 'Show calendar' : 'Show board',
      () => { view.mode = view.mode === 'board' ? 'calendar' : 'board'; render(); }),
    syncButton());
}

function welcome() {
  const archived = M.archivedBoards(recs).length;
  return h('section', { class: 'welcome' },
    h('h2', null, archived ? 'All boards are archived' : 'No boards yet'),
    h('p', null, 'Start a new board, bring your boards over from Kanban Tasker, or connect OneDrive if you already use this app on another device.'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'primary', onclick: () => boardDialog() }, 'New board'),
      archived > 0 && h('button', { type: 'button', onclick: manageDialog }, 'Show archived boards'),
      h('button', { type: 'button', onclick: pickImport }, 'Import Kanban Tasker'),
      h('button', { type: 'button', onclick: () => connect() }, 'Connect OneDrive')));
}

const matches = card => {
  if (view.priority && card.v.priority !== view.priority) return false;
  const q = view.query.trim().toLowerCase();
  return !q || [card.v.title, card.v.desc, ...(card.v.tags ?? [])].some(s => String(s ?? '').toLowerCase().includes(q));
};

// A search also looks through finished cards that are hidden for their age.
const inView = card => !!view.query.trim() || !M.isTucked(recs, card);

function boardView(board) {
  const { cols, groups } = M.groupCards(recs, board.id);
  return h('div', { class: 'board', 'data-scroll': 'board' },
    cols.map(col => column(col, groups.get(col.id))),
    h('button', { type: 'button', class: 'add-column', onclick: () => columnDialog(board) }, icon('plus'), 'Add column'));
}

const toggleFold = col => { prefs.folded[col.id] = !prefs.folded[col.id] || undefined; savePrefs(); render(); };
function startAdding(col) {
  delete prefs.folded[col.id];
  savePrefs();
  Object.assign(view, { mode: 'board', adding: col.id, draft: '' });
  render();
  root.querySelector('[data-focus=quick]').focus();
}

function column(col, cards) {
  const folded = !!prefs.folded[col.id];
  const toggle = () => toggleFold(col);
  const count = h('span', { class: 'count' }, cards.length);
  if (folded) {
    return h('section', { class: 'column folded', 'data-id': col.id, 'aria-label': col.v.name },
      h('button', { type: 'button', class: 'unfold', title: `Expand ${col.v.name}`, 'aria-expanded': 'false', onclick: toggle }, count, h('span', null, col.v.name)),
      h('div', { class: 'cards' }));
  }
  const kept = cards.filter(inView), shown = kept.filter(matches);
  return h('section', { class: 'column', 'data-id': col.id, 'aria-label': col.v.name },
    h('header', null, h('h2', null, col.v.name), count, h('span', { class: 'grow' }),
      iconButton('fold', `Collapse ${col.v.name}`, toggle),
      iconButton('more', `Edit column ${col.v.name}`, () => columnDialog(currentBoard(), col))),
    col.v.done && hideOld(col, cards),
    h('div', { class: 'cards', 'data-scroll': col.id }, shown.map(cardView),
      shown.length < kept.length && h('p', { class: 'hidden-note' }, `${plural(kept.length - shown.length, 'card')} hidden by filter`)),
    view.adding === col.id ? quickAdd(col, cards) : h('button', {
      type: 'button', class: 'add-card', onclick: () => startAdding(col),
    }, icon('plus'), 'Add card'));
}

/** The option in finished columns. It is kept with the board, so it is the same on every device. */
function hideOld(col, cards) {
  const hide = !recs[col.v.board].v.showOld, old = cards.filter(c => M.isOldFinished(recs, c)).length;
  return h('label', { class: 'check hide-old' }, h('input', {
    type: 'checkbox', checked: hide, 'data-focus': `old-${col.id}`,
    onchange: e => commit([{ id: col.v.board, kind: 'board', set: { showOld: !e.target.checked } }]),
  }), h('span', null, `Hide finished over ${M.KEEP_DAYS} days ago${hide && old ? ` (${old})` : ''}`));
}

function quickAdd(col, cards) {
  const stop = () => { view.adding = null; view.draft = ''; render(); };
  const add = () => {
    const title = view.draft.trim();
    if (!title) return stop();
    view.draft = '';
    commit([{ id: M.newId(), kind: 'card', set: M.blankCard(col, cards, title) }]);
    root.querySelector('[data-focus=quick]')?.focus(); // ready for the next card, also after clicking Add
    const list = root.querySelector(`[data-scroll="${col.id}"]`);
    if (list) list.scrollTop = list.scrollHeight;
  };
  return h('form', { class: 'quick', onsubmit: e => { e.preventDefault(); add(); } },
    h('input', {
      placeholder: 'Card title', 'aria-label': 'New card title', 'data-focus': 'quick', value: view.draft, enterkeyhint: 'done', autocomplete: 'off',
      oninput: e => { view.draft = e.target.value; }, onkeydown: e => { if (e.key === 'Escape') stop(); },
    }),
    h('div', { class: 'row' }, h('button', { type: 'submit', class: 'primary' }, 'Add'),
      h('button', { type: 'button', onclick: () => { const t = view.draft; stop(); cardDialog(null, col, t); } }, 'More details'),
      iconButton('close', 'Cancel', stop)));
}


function cardView(card) {
  const { v } = card, done = M.isFinished(recs, card), late = M.isOverdue(recs, card);
  return h('article', {
    class: `card${done ? ' done' : ''}`, 'data-id': card.id, 'data-focus': card.id, tabindex: 0, role: 'button', 'aria-label': v.title,
    onclick: () => cardDialog(card),
    onkeydown: e => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cardDialog(card); }
      if (e.altKey && e.key.startsWith('Arrow') && view.mode === 'board') { e.preventDefault(); nudge(card, e.key); }
    },
  },
  h('h3', null, v.title),
  v.desc && h('p', { class: 'desc' }, v.desc.slice(0, 400)),
  v.tags?.length > 0 && h('div', { class: 'tags' }, v.tags.map(t => h('span', { class: 'tag' }, t))),
  h('div', { class: 'meta' },
    h('span', { class: `priority ${v.priority}` }, PRIORITIES.find(p => p[0] === v.priority)?.[1] ?? 'Low'),
    v.due && !v.finish && h('span', { class: late ? 'late' : null }, `${late ? 'Overdue' : 'Due'} ${prettyDate(v.due)}${v.dueTime ? `, ${prettyTime(v.dueTime)}` : ''}`),
    v.finish && h('span', null, `Finished ${prettyDate(v.finish)}`),
    view.mode === 'today' && h('span', null, recs[v.board].v.name),
    v.todo && h('span', { title: `From ${v.todo.listName} in Microsoft To Do` }, 'To Do')));
}

/** Alt+arrow keys move the focused card. */
function nudge(card, key) {
  const { cols, groups } = M.groupCards(recs, card.v.board);
  const ci = cols.findIndex(c => groups.get(c.id).includes(card)), list = groups.get(cols[ci].id).filter(inView), i = list.indexOf(card);
  if (key === 'ArrowUp' && i > 0) commit(M.moveCardChanges(recs, card.id, cols[ci].id, list[i - 1].id));
  if (key === 'ArrowDown' && i < list.length - 1) commit(M.moveCardChanges(recs, card.id, cols[ci].id, list[i + 2]?.id));
  const to = cols[ci + (key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0)];
  if (to && to !== cols[ci]) commit(M.moveCardChanges(recs, card.id, to.id, groups.get(to.id).filter(inView)[i]?.id));
  root.querySelector(`[data-focus="${card.id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

const finishCard = card => commitUndoable(M.finishChanges(recs, card.id), `Finished ${card.v.title}`);

function todayView() {
  const { late, today, soon } = M.agenda(recs), all = [...late, ...today, ...soon];
  const part = (name, cards, none) => {
    const shown = cards.filter(matches);
    return (shown.length > 0 || none) && h('section', { 'aria-label': name },
      h('h2', null, name, h('span', { class: 'count' }, shown.length)),
      shown.length ? shown.map(c => h('div', { class: 'today-row' }, cardView(c), iconButton('check', `Mark ${c.v.title} finished`, () => finishCard(c)))) : h('p', { class: 'muted' }, none));
  };
  const hidden = all.length - all.filter(matches).length;
  return h('div', { class: 'today-list', 'data-scroll': 'today' },
    part('Overdue', late), part('Today', today, 'Nothing else is due today.'), part('Next 7 days', soon, 'Nothing is due in the next 7 days.'),
    hidden > 0 && h('p', { class: 'hidden-note' }, `${plural(hidden, 'card')} hidden by filter`),
    h('p', { class: 'muted' }, 'Unfinished cards with a due date, from all your boards.'));
}

function calendar(board) {
  const byDay = Map.groupBy ? Map.groupBy(M.cardsOfBoard(recs, board.id).filter(c => c.v.due && matches(c)), c => c.v.due) : groupDue(board);
  const [y, m] = (view.month ?? view.day.slice(0, 7)).split('-').map(Number);
  const first = new Date(y, m - 1, 1), today = M.localDate();
  const shift = n => { view.month = M.localDate(new Date(y, m - 1 + n, 1)).slice(0, 7); render(); };
  const cells = Array.from({ length: Math.ceil((first.getDay() + new Date(y, m, 0).getDate()) / 7) * 7 }, (_, i) => new Date(y, m - 1, 1 - first.getDay() + i));
  const byTime = (a, b) => (a.v.dueTime ?? '99').localeCompare(b.v.dueTime ?? '99');
  const picked = (byDay.get(view.day) ?? []).sort(byTime);
  return h('div', { class: 'calendar', 'data-scroll': 'cal' },
    h('div', { class: 'cal-head' }, h('h2', null, first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })), h('span', { class: 'grow' }),
      h('button', { type: 'button', onclick: () => { view.day = today; view.month = null; render(); } }, 'Today'),
      iconButton('left', 'Previous month', () => shift(-1)), iconButton('right', 'Next month', () => shift(1))),
    h('div', { class: 'cal-grid' },
      cells.slice(0, 7).map(d => h('div', { class: 'dow' }, d.toLocaleDateString(undefined, { weekday: 'short' }))),
      cells.map(d => {
        const key = M.localDate(d), due = (byDay.get(key) ?? []).sort(byTime);
        return h('button', {
          type: 'button', class: `day${d.getMonth() !== m - 1 ? ' other' : ''}${key === today ? ' today' : ''}`, 'aria-pressed': String(key === view.day),
          'data-focus': key, 'aria-label': `${prettyDate(key, { month: 'long', day: 'numeric' })}, ${plural(due.length, 'card')} due`,
          onclick: () => { view.day = key; view.month = key.slice(0, 7); render(); },
        }, h('span', { class: 'num' }, d.getDate()),
        due.slice(0, 3).map(c => h('span', { class: `pip ${c.v.priority}${M.isFinished(recs, c) ? ' done' : ''}` }, h('span', null, c.v.title))),
        due.length > 3 && h('span', { class: 'extra' }, `+${due.length - 3}`));
      })),
    h('h3', null, `Due ${prettyDate(view.day, { weekday: 'long', month: 'long', day: 'numeric' })}`),
    picked.length ? h('div', { class: 'day-list' }, picked.map(cardView)) : h('p', { class: 'muted' }, 'Nothing due this day.'));
}
function groupDue(board) {
  const map = new Map();
  for (const c of M.cardsOfBoard(recs, board.id)) if (c.v.due && matches(c)) map.set(c.v.due, [...(map.get(c.v.due) ?? []), c]);
  return map;
}

// ---- Dialogs ----

/** Both return whether it was done. */
function archiveBoard(board) {
  const open = M.cardsOfBoard(recs, board.id).filter(c => !M.isFinished(recs, c)).length;
  if (open && !confirm(`${board.v.name} still has ${plural(open, 'unfinished card')}. Archive it anyway?`)) return false;
  commitUndoable(M.archiveChanges(recs, board.id, true), `Archived ${board.v.name}`);
  return true;
}
function deleteBoard(board) {
  const kept = M.archivedCards(recs, board.id).length;
  if (!confirm(`Delete "${board.v.name}" and its ${plural(M.cardsOfBoard(recs, board.id).length, 'card')}${kept ? `, plus ${kept} archived` : ''}?`)) return false;
  commitUndoable([{ id: board.id, kind: 'board', set: { deleted: true } }], `Deleted ${board.v.name}`);
  return true;
}

const archiveCards = cards => commitUndoable(M.archiveCardChanges(cards), `Archived ${cards.length === 1 ? cards[0].v.title : plural(cards.length, 'card')}`);

function archiveDialog(board) {
  const MOST = 200;
  const find = h('input', { type: 'search', placeholder: 'Search archived cards', 'aria-label': 'Search archived cards', oninput: () => draw() });
  const now = h('div', { class: 'row' }), box = h('div', { class: 'manage' });
  dialog({ title: `Archived cards in ${board.v.name}`, body: [now, find, box], wide: true });
  const restore = c => {
    const undo = commit(M.restoreCardChanges(recs, c.id));
    toast(`Restored ${c.v.title}${M.isTucked(recs, c) ? `. It is hidden in ${recs[c.v.column].v.name}, because it was finished over ${M.KEEP_DAYS} days ago` : ''}`, { label: 'Undo', run: () => commit(undo) });
    draw();
  };
  const draw = () => {
    const finished = M.cardsOfBoard(recs, board.id).filter(c => M.isFinished(recs, c)), all = M.archivedCards(recs, board.id);
    const q = find.value.trim().toLowerCase();
    const list = all.filter(c => !q || [c.v.title, c.v.desc, ...(c.v.tags ?? [])].some(s => String(s ?? '').toLowerCase().includes(q)));
    now.replaceChildren(finished.length ? h('button', { type: 'button', class: 'primary', onclick: () => { archiveCards(finished); draw(); } }, `Archive ${plural(finished.length, 'finished card')}`)
      : h('p', { class: 'muted' }, 'There are no finished cards on the board to archive.'));
    find.hidden = !all.length;
    box.replaceChildren(...[
      list.length > 0 && h('ul', null, list.slice(0, MOST).map(c => h('li', { 'data-id': c.id },
        h('span', { class: 'name' }, c.v.title, h('small', null, c.v.finish ? `Finished ${prettyDate(c.v.finish)}` : 'No finish date')),
        h('button', { type: 'button', 'aria-label': `Restore ${c.v.title}`, onclick: () => restore(c) }, 'Restore'),
        h('button', { type: 'button', class: 'danger', 'aria-label': `Delete ${c.v.title}`, onclick: () => { commitUndoable([{ id: c.id, kind: 'card', set: { deleted: true } }], 'Card deleted'); draw(); } }, 'Delete')))),
      list.length > MOST && h('p', { class: 'muted' }, `Showing the newest ${MOST} of ${list.length}. Search to find older ones.`),
      !list.length && h('p', { class: 'muted' }, all.length ? 'No archived card matches.' : 'Archived cards leave the board but are kept here. You can restore them at any time.'),
    ].filter(Boolean));
  };
  draw();
}

function manageDialog() {
  view.drawer = false;
  render();
  const body = h('div', { class: 'manage' });
  dialog({ title: 'Manage boards', body, wide: true });
  const draw = focus => {
    const list = M.boards(recs), archived = M.archivedBoards(recs), counts = M.cardCounts(recs);
    const move = (b, to, name) => { commit(M.moveBoardChanges(recs, b.id, to)); draw([b.id, name]); };
    const row = (b, ...actions) => h('li', { 'data-id': b.id }, h('span', { class: 'name' }, b.v.name, h('small', null, plural(counts.get(b.id) ?? 0, 'card'))), actions);
    body.replaceChildren(...[
      h('h3', null, 'Order'),
      list.length ? h('ul', null, list.map((b, i) => row(b,
        iconButton('top', `Move ${b.v.name} to the top`, () => move(b, 0, 'top'), { 'data-move': 'top', disabled: i === 0 }),
        iconButton('up', `Move ${b.v.name} up`, () => move(b, i - 1, 'up'), { 'data-move': 'up', disabled: i === 0 }),
        iconButton('down', `Move ${b.v.name} down`, () => move(b, i + 1, 'down'), { 'data-move': 'down', disabled: i === list.length - 1 }),
        h('button', { type: 'button', 'aria-label': `Archive ${b.v.name}`, onclick: () => { if (archiveBoard(b)) draw(); } }, 'Archive')))) : h('p', { class: 'muted' }, 'No boards in use.'),
      h('h3', null, 'Archived'),
      archived.length ? h('ul', null, archived.map(b => row(b,
        h('button', { type: 'button', 'aria-label': `Restore ${b.v.name}`, onclick: () => { commit(M.archiveChanges(recs, b.id, false)); draw(); } }, 'Restore'),
        h('button', { type: 'button', class: 'danger', 'aria-label': `Delete ${b.v.name}`, onclick: () => { if (deleteBoard(b)) draw(); } }, 'Delete'))))
        : h('p', { class: 'muted' }, 'Archived boards keep all their cards, but are hidden from the list and the calendar and send no reminders. You can restore them at any time.'),
    ]);
    if (!focus) return;
    // Keep the keyboard on the board that moved, also when it reaches the end of the list.
    const el = body.querySelector(`[data-id="${focus[0]}"]`);
    (el?.querySelector(`[data-move=${focus[1]}]:enabled`) ?? el?.querySelector('[data-move]:enabled'))?.focus();
    el?.scrollIntoView({ block: 'nearest' });
  };
  draw();
}

function boardDialog(board) {
  const name = h('input', { value: board?.v.name ?? '', maxlength: 200, required: true });
  const notes = h('textarea', { rows: 4, value: board?.v.notes ?? '' });
  const start = [name.value, notes.value].join('\0');
  const dlg = dialog({
    title: board ? 'Edit board' : 'New board', submit: board ? 'Save' : 'Create board',
    body: [field('Name', name), field('Notes', notes), board && h('div', { class: 'row' },
      h('button', { type: 'button', onclick: () => { if (archiveBoard(board)) dlg.close(); } }, icon('archive'), 'Archive board'))],
    isDirty: () => [name.value, notes.value].join('\0') !== start,
    onsubmit: () => {
      if (!name.value.trim()) { name.focus(); toast('Give the board a name.'); return false; }
      const set = { name: name.value.trim(), notes: notes.value };
      if (board) commit([{ id: board.id, kind: 'board', set }]);
      else {
        const changes = M.newBoardChanges(recs, set.name, set.notes);
        view.mode = 'board';
        commit(changes);
        openBoard(changes[0].id);
      }
    },
    danger: board && { label: 'Delete board', run: () => deleteBoard(board) },
  });
}

function columnDialog(board, col) {
  const cols = M.columnsOf(recs, board.id);
  const name = h('input', { value: col?.v.name ?? '', maxlength: 200 });
  const done = h('input', { type: 'checkbox', checked: !!col?.v.done });
  const place = select([...cols.filter(c => c !== col).map((c, i) => [String(i), `Before ${c.v.name}`]), ['end', 'At the end']],
    col && cols.at(-1) !== col ? String(cols.indexOf(col)) : 'end');
  const placeStart = place.value;
  const snap = () => [name.value, done.checked, place.value].join('\0');
  const start = snap();
  dialog({
    title: col ? 'Edit column' : 'New column', submit: col ? 'Save' : 'Add column',
    body: [field('Name', name), field('Position', place),
      h('label', { class: 'check' }, done, 'Cards here are finished')],
    isDirty: () => snap() !== start,
    onsubmit: () => {
      if (!name.value.trim()) { name.focus(); toast('Give the column a name.'); return false; }
      const set = { name: name.value.trim(), done: done.checked };
      let renumber = [];
      if (!col || place.value !== placeStart) {
        const others = cols.filter(c => c !== col);
        const at = M.positionAt(others, place.value === 'end' ? others.length : +place.value);
        set.pos = at.pos;
        renumber = at.renumber;
      }
      if (!col) set.board = board.id;
      commit([...renumber, { id: col?.id ?? M.newId(), kind: 'column', set }]);
    },
    danger: col && {
      label: 'Delete column',
      run: () => {
        if (cols.length === 1) { toast('A board needs at least one column.'); return false; }
        const cards = M.groupCards(recs, board.id).groups.get(col.id);
        const drop = { id: col.id, kind: 'column', set: { deleted: true } };
        if (!cards.length) return void commitUndoable([drop], `Deleted ${col.v.name}`);
        const others = cols.filter(c => c !== col);
        const to = select([...others.map(c => [c.id, `Move them to ${c.v.name}`]), ['', 'Delete them too']], others[0].id);
        dialog({
          title: `Delete ${col.v.name}?`, submit: 'Delete column',
          body: [field(`What should happen to its ${plural(cards.length, 'card')}?`, to)],
          onsubmit: () => {
            let pos = to.value ? M.groupCards(recs, board.id).groups.get(to.value).at(-1)?.v.pos ?? 0 : 0;
            commitUndoable([drop, ...cards.map(c => ({
              id: c.id, kind: 'card', set: to.value ? { column: to.value, pos: ++pos } : { deleted: true },
            }))], `Deleted ${col.v.name}`);
          },
        });
      },
    },
  });
}

const columnSelect = value => {
  const el = h('select', null, M.boards(recs).map(b =>
    h('optgroup', { label: b.v.name }, M.columnsOf(recs, b.id).map(c => h('option', { value: c.id }, c.v.name)))));
  el.value = value;
  return el;
};

function cardDialog(card, col, draftTitle = '') {
  let dlg = null;
  const v = card?.v ?? M.blankCard(col, M.groupCards(recs, col.v.board).groups.get(col.id), draftTitle);
  const input = (type, value) => h('input', { type, value: value ?? '' });
  const title = h('textarea', { rows: 2, value: v.title, maxlength: 1000, class: 'title-input' });
  const desc = h('textarea', { rows: 6, value: v.desc ?? '' });
  const priority = select(PRIORITIES, v.priority);
  const start = input('date', v.start), due = input('date', v.due), dueTime = input('time', v.dueTime), finish = input('date', v.finish);
  const reminder = select(REMINDERS, String(v.reminder ?? ''));

  // A card in a column deleted elsewhere is shown in, and saved to, the first column.
  const home = recs[v.column]?.v.deleted || !recs[v.column] ? M.columnsOf(recs, v.board)[0]?.id : v.column;
  const place = columnSelect(home);

  let tags = [...(v.tags ?? [])];
  const known = [...new Set(M.cardsOfBoard(recs, v.board).flatMap(c => c.v.tags ?? []))].sort();
  const tagBox = h('div', { class: 'tags' });
  const tagInput = h('input', {
    placeholder: 'Add a tag', list: 'known-tags', 'aria-label': 'Add a tag', enterkeyhint: 'done', autocomplete: 'off',
    onkeydown: e => { if ((e.key === 'Enter' && !e.isComposing) || e.key === ',') { e.preventDefault(); addTags(); } },
    onblur: () => addTags(),
  });
  const addTags = () => {
    const fresh = tagInput.value.split(',').map(s => s.trim()).filter(Boolean);
    if (!fresh.length) return;
    tags = [...new Set([...tags, ...fresh])];
    tagInput.value = '';
    drawTags();
  };
  const drawTags = () => tagBox.replaceChildren(...tags.map(t => h('span', { class: 'tag' }, t,
    h('button', { type: 'button', 'aria-label': `Remove tag ${t}`, onclick: () => { tags = tags.filter(x => x !== t); drawTags(); } }, '×'))));
  drawTags();

  const collect = () => ({
    title: title.value.replace(/\s+/g, ' ').trim(), desc: desc.value, priority: priority.value, tags,
    start: start.value || null, due: due.value || null, dueTime: (due.value && dueTime.value) || null,
    reminder: due.value && reminder.value !== '' ? +reminder.value : null, finish: finish.value || null,
  });
  const before = JSON.stringify(collect());

  dlg = dialog({
    title: card ? 'Edit card' : 'New card', submit: card ? 'Save' : 'Add card', wide: true,
    isDirty: () => JSON.stringify(collect()) !== before || place.value !== home || !!tagInput.value,
    body: [
      field('Title', title), field('Description', desc),
      h('div', { class: 'grid' }, field('Column', place), field('Priority', priority)),
      h('div', { class: 'field' }, h('span', null, 'Tags'), tagBox, tagInput, h('datalist', { id: 'known-tags' }, known.map(t => h('option', { value: t })))),
      h('div', { class: 'grid' }, field('Due date', due), field('Due time', dueTime), field('Reminder', reminder), field('Start date', start), field('Finish date', finish)),
      card && h('p', { class: 'muted' }, [
        v.created && `Created ${prettyDate(v.created)}`,
        v.start && !v.finish && v.start <= M.localDate() && `${plural(Math.round((new Date(M.localDate()) - new Date(v.start)) / 864e5), 'day')} in progress`,
      ].filter(Boolean).join(' · ')),
      v.todo && h('p', { class: 'muted' }, [
        `From ${v.todo.listName} in Microsoft To Do. Finishing either one finishes the other`,
        v.todo.reminder && `To Do reminds you ${new Date(v.todo.reminder).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`,
        v.todo.repeats && 'Repeats in To Do', v.todo.files && 'Has files in To Do',
      ].filter(Boolean).join(' · ')),
      card && !v.archived && M.isFinished(recs, card) && h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => {
        if (JSON.stringify(collect()) !== before && !confirm('Discard your changes?')) return;
        dlg.close();
        archiveCards([card]);
      } }, icon('archive'), 'Archive card')),
    ],
    onsubmit: () => {
      addTags();
      const now = collect();
      if (!now.title) { title.focus(); toast('Give the card a title.'); return false; }
      if (now.reminder !== null && !now.dueTime) { dueTime.focus(); toast('A reminder needs a due time.'); return false; }
      if (!card) {
        const target = recs[place.value];
        const cards = M.groupCards(recs, target.v.board).groups.get(target.id);
        const base = M.blankCard(target, cards, now.title);
        commit([{ id: M.newId(), kind: 'card', set: { ...base, ...now, finish: now.finish ?? base.finish } }]);
        return;
      }
      // Save only what was edited here, so changes synced in meanwhile survive.
      const old = JSON.parse(before);
      const set = Object.fromEntries(Object.entries(now).filter(([k, x]) => JSON.stringify(x) !== JSON.stringify(old[k])));
      const changes = [];
      if (place.value !== home) {
        const move = M.moveCardChanges(recs, card.id, place.value);
        Object.assign(move.at(-1).set, set);
        changes.push(...move);
      } else if (Object.keys(set).length) changes.push({ id: card.id, kind: 'card', set });
      if (changes.length) commit(changes);
      if (now.reminder !== null) askNotifications();
    },
    danger: card && { label: 'Delete card', run: () => commitUndoable([{ id: card.id, kind: 'card', set: { deleted: true } }], 'Card deleted') },
  });
  if (!card) title.focus();
}

// ---- Right-click menus ----

function cardMenu(card) {
  const done = M.isFinished(recs, card), reopen = done && M.reopenChanges(recs, card.id);
  const columns = board => M.columnsOf(recs, board).map(c => ({
    label: c.v.name, disabled: c.id === card.v.column, run: () => commitUndoable(M.moveCardChanges(recs, card.id, c.id), `Moved to ${c.v.name}`),
  }));
  const others = M.boards(recs).filter(b => b.id !== card.v.board);
  return [
    { label: 'Open', run: () => cardDialog(card) },
    ...(view.mode === 'today' ? [{ label: 'Show its board', run: () => openBoard(card.v.board) }] : []),
    { label: 'Move to', items: () => [...columns(card.v.board), others.length && null, others.length && {
      label: 'Another board', items: () => others.map(b => ({ label: b.v.name, items: () => columns(b.id) })),
    }].filter(x => x !== 0) },
    { label: 'Priority', items: () => PRIORITIES.map(([value, label]) => ({
      label, checked: card.v.priority === value, run: () => commit([{ id: card.id, kind: 'card', set: { priority: value } }]),
    })) },
    done ? { label: 'Reopen', disabled: !reopen, run: () => commitUndoable(reopen, `Reopened ${card.v.title}`) }
      : { label: 'Mark finished', run: () => finishCard(card) },
    { label: 'Duplicate', run: () => commitUndoable(M.duplicateChanges(recs, card.id), 'Card duplicated') },
    ...(done ? [{ label: 'Archive', run: () => archiveCards([card]) }] : []),
    null,
    { label: 'Delete', danger: true, run: () => commitUndoable([{ id: card.id, kind: 'card', set: { deleted: true } }], 'Card deleted') },
  ];
}

const columnMenu = (col, cards = M.groupCards(recs, col.v.board).groups.get(col.id) ?? []) => [
  { label: 'Add card', run: () => startAdding(col) },
  ...(col.v.done ? [{ label: 'Archive all cards', disabled: !cards.length, run: () => archiveCards(cards) }] : []),
  { label: 'Edit column', run: () => columnDialog(recs[col.v.board], col) },
  { label: prefs.folded[col.id] ? 'Expand' : 'Collapse', run: () => toggleFold(col) },
  null,
  { label: 'Add column', run: () => columnDialog(recs[col.v.board]) },
];

function boardMenu(board) {
  const list = M.boards(recs), i = list.indexOf(board);
  return [
    { label: 'Open', run: () => openBoard(board.id) },
    { label: 'Edit board', run: () => boardDialog(board) },
    null,
    { label: 'Move up', disabled: i === 0, run: () => commit(M.moveBoardChanges(recs, board.id, i - 1)) },
    { label: 'Move down', disabled: i === list.length - 1, run: () => commit(M.moveBoardChanges(recs, board.id, i + 1)) },
    null,
    { label: 'Archive', run: () => archiveBoard(board) },
    { label: 'Delete', danger: true, run: () => deleteBoard(board) },
  ];
}

const listMenu = () => [
  { label: 'New board', run: () => boardDialog() }, { label: 'Manage boards', run: manageDialog }, { label: 'Import Kanban Tasker', run: pickImport },
];

function spaceMenu(board) {
  if (!board || view.mode === 'today') return listMenu();
  return [
    { label: 'Add card', run: () => startAdding(M.columnsOf(recs, board.id)[0]) },
    { label: 'Add column', run: () => columnDialog(board) },
    { label: 'Add from To Do', run: todoDialog },
    null,
    { label: view.mode === 'board' ? 'Show calendar' : 'Show board', run: () => { view.mode = view.mode === 'board' ? 'calendar' : 'board'; render(); } },
    { label: 'Archived cards', run: () => archiveDialog(board) },
    { label: 'Manage boards', run: manageDialog },
  ];
}

document.addEventListener('contextmenu', e => {
  const at = s => e.target.closest?.(s), id = s => recs[at(s)?.dataset.id];
  // Text boxes keep cut, copy and paste. On a touch screen, press and hold drags the card.
  if (e.pointerType === 'touch' || at('textarea, input:not([type=checkbox])') || (at('dialog') && String(getSelection()))) return;
  e.preventDefault();
  if (drag.dragging || at('dialog, .menu, .toast')) return;
  const card = id('.card'), board = id('.board-link'), col = id('.column');
  const items = card ? cardMenu(card) : board ? boardMenu(board) : at('.sidebar') ? listMenu() : col ? columnMenu(col) : spaceMenu(currentBoard());
  let { clientX: x, clientY: y } = e;
  if (e.pointerType === '') { // the menu key or Shift+F10
    const r = (at('.card, .board-link, .column') ?? e.target).getBoundingClientRect();
    [x, y] = [r.left + 16, r.top + Math.min(24, r.height)];
  }
  showMenu(x, y, items);
});

// ---- Import and backup ----

const pickFiles = (multiple, done) => {
  // No "accept" filter: iPhone would grey out .db files.
  const input = h('input', { type: 'file', multiple, hidden: true, onchange: () => { input.remove(); if (input.files.length) done([...input.files]); } });
  document.body.append(input);
  input.click();
};

function pickImport() {
  view.drawer = false;
  render();
  pickFiles(true, async files => {
    try {
      const wal = files.find(f => /-wal$/i.test(f.name));
      const db = files.find(f => f !== wal && !/-shm$/i.test(f.name));
      if (!db) throw new Error('Choose the .db file as well as the -wal file.');
      importDialog(readKanbanTasker(await db.arrayBuffer(), wal ? await wal.arrayBuffer() : null));
    } catch (e) {
      toast(`Could not import: ${e.message}`, null, 10);
    }
  });
}

function importDialog({ boards, dates }) {
  const names = new Set(M.boards(recs).map(b => b.v.name));
  const rows = boards.map(b => {
    const dup = names.has(b.name);
    return { b, box: h('input', { type: 'checkbox', checked: !dup && !b.orphan }), dup };
  });
  const order = select([['mdy', 'Month / day / year'], ['dmy', 'Day / month / year']], dates.order);
  if (!boards.length) return toast('That database has no boards in it.');
  dialog({
    title: 'Import from Kanban Tasker', submit: 'Import',
    body: [
      h('div', { class: 'import-list' }, rows.map(({ b, box, dup }) => h('label', { class: 'check' }, box,
        h('span', null, b.name, h('small', null, `${plural(b.tasks.length, 'card')}${dup ? ' · a board with this name already exists' : ''}${b.orphan ? ' · not visible in Kanban Tasker' : ''}`))))),
      field('Dates in this file are written as', order, dates.certain ? 'Detected from the file.' : 'Could not tell from the file. Check that this matches the PC it came from.'),
      h('p', { class: 'muted' }, 'Boards are added alongside your existing ones.'),
    ],
    onsubmit: () => {
      const chosen = rows.filter(r => r.box.checked).map(r => r.b);
      if (!chosen.length) { toast('Choose at least one board.'); return false; }
      const changes = importChanges(recs, chosen, order.value);
      view.mode = 'board';
      commitUndoable(changes, `Imported ${plural(chosen.length, 'board')} and ${plural(changes.filter(c => c.kind === 'card').length, 'card')}`);
      openBoard(changes[0].id);
    },
  });
}

function saveBackup() {
  const url = URL.createObjectURL(new Blob([M.serialize(recs)], { type: 'application/json' }));
  const a = h('a', { href: url, download: `kanban-backup-${M.localDate()}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const restoreBackup = () => pickFiles(false, async ([file]) => {
  try {
    const old = Object.values(M.parseDoc(await file.text()));
    if (!confirm(`Restore ${file.name}? Cards in the backup go back to how they were then. Cards added since are kept.`)) return;
    commitUndoable(old.map(r => {
      const set = { ...r.v, deleted: r.v.deleted ?? false };
      if (r.kind !== 'column') set.archived = r.v.archived ?? false; // not archived yet when the backup was made
      if (recs[r.id]) { delete set.todoDone; delete set.todoMark; } // what To Do knows now, not then
      return { id: r.id, kind: r.kind, set };
    }), 'Backup restored');
  } catch (e) {
    toast(`Could not restore: ${e.message}`, null, 10);
  }
});

// ---- Microsoft To Do ----

async function todoDialog() {
  view.drawer = false;
  render();
  if (!od.account()) { toast('Connect your Microsoft account first.'); return settingsDialog(); }
  const board = currentBoard();
  if (!board) return toast('Create a board first, so there is somewhere to put the tasks.');
  const cols = M.columnsOf(recs, board.id), place = columnSelect((cols.find(c => !c.v.done) ?? cols[0]).id);
  const chosen = new Map(), linked = todo.linkedTasks(recs);
  const which = h('select', { 'aria-label': 'To Do list', disabled: true });
  const find = h('input', { type: 'search', placeholder: 'Search tasks', 'aria-label': 'Search tasks', oninput: () => draw() });
  const box = h('div', { class: 'import-list todo-list' }), note = h('p', { class: 'muted', role: 'status' }, 'Loading your lists…');
  const FILTERS = [['new', 'Not added yet'], ['added', 'Added'], ['', 'All open tasks']];
  const filter = select(FILTERS, prefs.todoFilter ?? 'new', { 'aria-label': 'Show', onchange: () => { prefs.todoFilter = filter.value; savePrefs(); draw(); } });
  const all = h('button', { type: 'button', onclick: () => { shown().forEach(t => chosen.set(t.id, { task: t, list })); draw(); } }, 'Select all');
  const none = h('button', { type: 'button', onclick: () => { chosen.clear(); draw(); } }, 'Clear');
  let lists = [], list = null, tasks = [], busy = false;

  const shown = (withLinked = false) => {
    const q = find.value.trim().toLowerCase();
    return tasks.filter(t => (withLinked || !linked.has(t.id)) && (!q || t.title?.toLowerCase().includes(q)) && (!filter.value || isAdded(t) === (filter.value === 'added')));
  };
  // A task moved to another list loses its link to the card, but keeps its note.
  const isAdded = t => linked.has(t.id) || todo.isMarked(t);
  const count = () => {
    const added = tasks.filter(isAdded).length;
    note.textContent = !tasks.length ? 'No open tasks in this list.' : [`${plural(chosen.size, 'task')} selected`,
      filter.value === 'new' && added > 0 && `${added} already added ${added === 1 ? 'is' : 'are'} hidden`].filter(Boolean).join(' · ');
  };
  const draw = () => {
    box.replaceChildren(...shown(true).map(t => {
      const at = linked.get(t.id), due = todo.toDay(t.dueDateTime);
      return h('label', { class: 'check' }, h('input', {
        type: 'checkbox', checked: chosen.has(t.id) || !!at, disabled: !!at,
        onchange: e => { if (e.target.checked) chosen.set(t.id, { task: t, list }); else chosen.delete(t.id); count(); },
      }), h('span', null, t.title || 'Untitled', isAdded(t) && h('span', { class: 'tag' }, 'Added'), h('small', null, [
        at ? `Already on ${at}` : isAdded(t) && 'Noted as added in To Do', t.importance === 'high' && 'Important', due && `Due ${prettyDate(due)}`,
        `Created ${prettyDate(M.localDate(new Date(t.createdDateTime)))}`, t.recurrence && 'Repeats',
      ].filter(Boolean).join(' · '))));
    }));
    count();
  };
  const problem = e => {
    if (!dlg.el.isConnected) return;
    if (e instanceof od.SignInNeeded) setStatus('signin', e.message);
    note.textContent = e.message;
  };
  const load = async () => {
    const mine = list = lists.find(l => l.id === which.value);
    tasks = [];
    box.replaceChildren();
    note.textContent = 'Loading tasks…';
    prefs.todoList = mine.id;
    savePrefs();
    try {
      const got = await todo.openTasks(mine);
      if (mine !== list) return; // another list was chosen meanwhile
      tasks = got;
      draw();
    } catch (e) { if (mine === list) problem(e); }
  };
  which.addEventListener('change', load);

  const dlg = dialog({
    title: 'Add from Microsoft To Do', submit: 'Add to board', wide: true, isDirty: () => chosen.size > 0,
    body: [h('div', { class: 'grid' }, field('List', which), field('Put them in', place)), h('div', { class: 'row' }, find, filter, all, none), box, note],
    onsubmit: () => {
      if (busy) return false;
      if (!chosen.size) { toast('Choose at least one task.'); return false; }
      busy = true;
      (async () => {
        const picked = [...chosen.values()], cards = [];
        for (let i = 0; i < picked.length; i += 4) {
          note.textContent = `Reading ${plural(picked.length, 'task')}…`;
          cards.push(...await Promise.all(picked.slice(i, i + 4).map(async p => todo.cardFrom(p.task, p.list, await todo.steps(p.list, p.task)))));
        }
        if (!dlg.el.isConnected) return; // cancelled meanwhile
        const col = recs[place.value];
        dlg.close();
        commitUndoable(todo.addChanges(recs, col, cards), `Added ${plural(cards.length, 'task')} to ${recs[col.v.board].v.name}`);
        view.mode = 'board';
        openBoard(col.v.board);
      })().catch(problem).finally(() => { busy = false; });
      return false;
    },
  });
  try {
    lists = await todo.lists();
    which.append(...lists.map(l => h('option', { value: l.id }, l.name)));
    if (lists.some(l => l.id === prefs.todoList)) which.value = prefs.todoList;
    which.disabled = false;
    if (lists.length) await load(); else note.textContent = 'Microsoft To Do has no lists.';
  } catch (e) { problem(e); }
}

// ---- Settings and sync ----

function settingsDialog() {
  view.drawer = false;
  render();
  const body = h('div');
  const dlg = dialog({ title: 'Settings', body });
  const autoBox = h('input', { type: 'checkbox', onchange: e => call('setAutoStart', { on: e.target.checked }).then(on => { autoBox.checked = on; }).catch(x => toast(x.message)) });
  const autoStart = h('label', { class: 'check' }, autoBox, h('span', null, 'Start with Windows', h('small', null, 'Starts hidden in the notification area and keeps syncing.')));
  if (platform === 'windows') call('getAutoStart').then(on => { autoBox.checked = on; }).catch(console.error);
  const assistants = h('p', { class: 'muted' });
  if (platform === 'windows') call('getAssistants').then(a => { assistants.textContent = connectSummary(a.on); }).catch(console.error);
  const draw = () => {
    const acct = od.account();
    body.replaceChildren(
      h('h3', null, 'OneDrive and To Do'),
      ...(acct ? [
        h('p', null, `Connected as ${acct.name}. ${syncText()}.`),
        status.error && h('p', { class: 'problem' }, status.error),
        h('div', { class: 'row' },
          status.state === 'signin' ? h('button', { type: 'button', class: 'primary', onclick: () => connect().then(draw) }, 'Sign in again')
            : h('button', { type: 'button', class: 'primary', onclick: async () => { await syncNow(true); draw(); } }, 'Sync now'),
          h('button', { type: 'button', onclick: () => {
            if (!confirm('Disconnect OneDrive on this device? Your boards stay here and in OneDrive.')) return;
            od.signOut();
            setStatus('off');
            draw();
          } }, 'Disconnect')),
      ] : [
        h('p', { class: 'muted' }, 'Keeps your boards the same on every device, and lets you add tasks from Microsoft To Do.'),
        setupView({ signIn: startSignIn, onDone: draw }),
      ].filter(Boolean)),
      h('h3', null, 'Data'),
      ...(platform === 'windows' ? [
        h('p', { class: 'muted' }, file.state.error ? 'Your boards are safe in the app, but the copy in your Documents folder could not be saved.' : 'Your boards are also saved in this file:'),
        file.state.error && h('p', { class: 'problem' }, file.state.error),
        h('p', null, h('code', null, file.state.path)),
      ].filter(Boolean) : []),
      h('div', { class: 'row' },
        platform === 'windows' && h('button', { type: 'button', onclick: () => call('openData').catch(e => toast(e.message)) }, 'Open folder'),
        h('button', { type: 'button', onclick: () => { dlg.close(); pickImport(); } }, 'Import Kanban Tasker'),
        h('button', { type: 'button', onclick: saveBackup }, 'Save backup'),
        h('button', { type: 'button', onclick: restoreBackup }, 'Restore backup')),
      ...(platform === 'windows' ? [
        h('h3', null, 'Claude and GPT'), assistants,
        h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => { dlg.close(); connectDialog(); } }, 'Choose boards and connect')),
      ] : []),
      h('h3', null, 'Appearance'),
      select([['', 'Match device'], ['light', 'Light'], ['dark', 'Dark']], prefs.theme ?? '', {
        'aria-label': 'Theme', onchange: e => { prefs.theme = e.target.value; savePrefs(); applyTheme(); },
      }),
      h('h3', null, 'Reminders'),
      h('p', { class: 'muted' }, {
        windows: 'Reminders appear as Windows notifications, also while the window is hidden.',
        ios: 'Reminders appear as notifications, also while the app is closed.',
        web: 'Reminders appear while the app is open.',
      }[platform]),
      ...(platform === 'windows' ? [h('h3', null, 'Windows'), autoStart] : []),
      ...(!isNative && 'Notification' in window && Notification.permission === 'default'
        ? [h('button', { type: 'button', onclick: async () => { await askNotifications(); draw(); } }, 'Turn on notifications')] : []));
  };
  draw();
}

const applyTheme = () => { document.documentElement.dataset.theme = prefs.theme ?? ''; };

const status = { state: 'off', at: null, error: '' };
// Keep these short: the button has a fixed width, so the ones beside it stay put.
function syncText() {
  switch (status.state) {
    case 'off': return 'Not syncing';
    case 'busy': return 'Syncing…';
    case 'signin': return 'Sign in again';
    case 'offline': return 'Offline';
    case 'error': return 'Sync failed';
  }
  return store.pendingToken() ? 'Waiting to sync' : 'Synced';
}
function syncButton() {
  return h('button', {
    type: 'button', class: `sync ${status.state}`, title: status.error || (status.state === 'offline' ? 'Changes are kept here and sync when you are back online' : status.at ? `Last synced ${status.at.toLocaleTimeString()}` : null),
    onclick: () => {
      if (status.state === 'off') settingsDialog();
      else if (status.state === 'signin') connect();
      else syncNow(true);
    },
  }, icon('cloud'), h('span', null, syncText()));
}
function setStatus(state, error = '') {
  Object.assign(status, { state, error });
  if (state === 'ok') status.at = new Date();
  if (isNative) call('status', { text: syncText() }).catch(console.error);
  root.querySelector('.sync')?.replaceWith(syncButton());
}

async function startSignIn(silent = false) {
  await store.persist();
  if (await od.signIn({ silent })) { // a native app; a browser leaves the page instead
    toast('OneDrive connected');
    await syncNow();
  } else await new Promise(() => {}); // the page is about to go
}

async function connect(silent = false) {
  if (!od.clientId()) return settingsDialog();
  try {
    if (platform === 'windows') toast('Finish signing in in your browser.', null, 12);
    await startSignIn(silent);
  } catch (e) {
    toast(`Could not sign in: ${e.message}`, null, 10);
  }
}

let syncTimer, running = null, pulledAt = 0;
const syncSoon = (ms = 2500) => { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, ms); };

function syncNow(loud = false) {
  if (!od.account()) return;
  if (running) { syncSoon(); return running; }
  return running = (async () => {
    if (!navigator.onLine) return setStatus('offline');
    setStatus('busy');
    try {
      await od.sync(store);
      if (loud === true || Date.now() - pulledAt > 45000) { // not again after every small edit
        const found = await todo.pull(store);
        pulledAt = Date.now();
        if (found.length) {
          await od.sync(store); // another device may have moved these cards already
          const moved = todo.applyPulled(store, found);
          if (moved.length) toast(moved.length === 1 ? `${moved[0][1] ? 'Finished' : 'Reopened'} in To Do: ${moved[0][0]}` : `${plural(moved.length, 'card')} updated from To Do`);
        }
      }
      const gone = await todo.push(store);
      if (gone.length) toast(`Could not find in Microsoft To Do: ${gone.join(', ')}. It may have been deleted or moved to another list.`, null, 12);
      const refused = await todo.mark(store);
      if (refused.length) toast(`Could not add a note in Microsoft To Do for: ${refused.join(', ')}. The cards are fine.`, null, 12);
      setStatus('ok');
    } catch (e) {
      if (e instanceof od.SignInNeeded) setStatus('signin', e.message);
      else if (!navigator.onLine) setStatus('offline');
      else {
        setStatus('error', e.message);
        if (loud === true) toast(e.message, null, 10);
      }
    }
  })().finally(() => { running = null; });
}

// ---- Assistants ----

// Several changes in a row share one message, and one Undo.
let theirs = [], theirsTimer;
function answerAssistant({ id, tool, args, client }) {
  const who = /claude/i.test(client) ? 'Claude' : /codex|openai|gpt/i.test(client) ? 'Codex' : client || 'An assistant';
  let reply;
  try {
    const result = api.run(recs, tool, args, (changes, message) => {
      theirs.push({ undo: commit(changes), message });
      clearTimeout(theirsTimer);
      theirsTimer = setTimeout(() => {
        const all = theirs;
        theirs = [];
        toast(all.length === 1 ? `${who} ${all[0].message}` : `${who} made ${all.length} changes`, { label: 'Undo', run: () => all.reverse().forEach(x => commit(x.undo)) });
      }, 1200);
    });
    reply = { text: JSON.stringify(result), error: false };
  } catch (e) {
    if (!(e instanceof api.ApiError)) console.error(e);
    reply = { text: e.message, error: true };
  }
  call('apiReply', { id, reply: JSON.stringify(reply) }).catch(console.error);
}

// ---- Reminders ----

// iPhone delivers these itself, also while the app is closed.
let planned = '';
function planReminders() {
  if (platform !== 'ios') return;
  const now = Date.now(), items = [];
  for (const card of M.boards(recs).flatMap(b => M.cardsOfBoard(recs, b.id))) {
    const { v } = card;
    if (v.reminder === null || v.reminder === undefined || !v.due || !v.dueTime || M.isFinished(recs, card)) continue;
    const at = M.dueMoment(v).getTime() - v.reminder * 60000;
    if (at > now) items.push({ card: card.id, at, title: v.title, text: `Due ${prettyDate(v.due)}, ${prettyTime(v.dueTime)}` });
  }
  items.sort((a, b) => a.at - b.at).splice(60); // iPhone keeps at most 64
  const plan = JSON.stringify(items);
  if (plan === planned) return;
  planned = plan;
  call('plan', { items }).catch(e => { planned = ''; console.error(e); });
}

async function askNotifications() {
  if (platform === 'ios') await call('askNotifications').catch(console.error);
  if (!isNative && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
}

function checkReminders() {
  const now = Date.now(), fired = JSON.parse(localStorage.getItem('ks.fired') ?? '{}');
  let changed = false;
  for (const k of Object.keys(fired)) if (now - fired[k] > 7 * 864e5) { delete fired[k]; changed = true; }
  for (const card of M.boards(recs).flatMap(b => M.cardsOfBoard(recs, b.id))) {
    const { v } = card;
    if (v.reminder === null || v.reminder === undefined || !v.due || !v.dueTime || M.isFinished(recs, card)) continue;
    const at = M.dueMoment(v).getTime() - v.reminder * 60000, key = `${card.id}@${at}`;
    if (now < at || now - at > 864e5 || fired[key]) continue;
    fired[key] = now;
    changed = true;
    const text = `Due ${prettyDate(v.due)}, ${prettyTime(v.dueTime)}`;
    toast(`${v.title}: ${text}`, { label: 'Open', run: () => { if (!recs[card.id].v.deleted) cardDialog(recs[card.id]); } }, 30);
    if (platform === 'windows') call('notify', { title: v.title, text, card: card.id }).catch(console.error);
    else if (!isNative && 'Notification' in window && Notification.permission === 'granted') {
      navigator.serviceWorker?.getRegistration().then(r => r?.showNotification(v.title, { body: text, tag: key, icon: 'icons/icon-192.png' })).catch(console.error);
    }
  }
  if (changed) localStorage.setItem('ks.fired', JSON.stringify(fired));
  if (M.boards(recs).length && dueKey(dueNow()) !== shownDue) render(); // a card became late, or a new day began
}

// ---- Start ----

// Without this a fault in the app looks like a button that does nothing.
addEventListener('error', e => { if (e.error) toast(`Something went wrong: ${e.message}`, null, 12); });

applyTheme();
store.onChange(render);
store.onChange(planReminders);
store.configure({ afterCommit: () => { if (od.account()) syncSoon(); }, onError: e => toast(`Could not save on this device: ${e.message}`, null, 15) });

let signedIn = false;
try {
  signedIn = await od.handleRedirect();
} catch (e) {
  toast(`OneDrive sign-in failed: ${e.message}`, null, 15);
}
try {
  await store.reload();
} catch (e) {
  toast(`Could not open this device's storage: ${e.message}`, null, 15);
}
const saveFile = platform === 'windows' ? file.keepFile(store, { onProblem: text => toast(text, null, 15) }) : null;
await saveFile?.();
render();
if (platform === 'windows') onHost('api', answerAssistant);
if (signedIn) toast('OneDrive connected');
navigator.storage?.persist?.();
if (!isNative && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);

if (od.account()) {
  await syncNow();
  // Microsoft ends browser sign-ins after 24 hours. If the Microsoft session is
  // still alive this renews it without typing; try at most once an hour.
  const last = +localStorage.getItem('ks.autoSignIn') || 0;
  if (!isNative && status.state === 'signin' && navigator.onLine && Date.now() - last > 36e5 && !document.querySelector('dialog') && !view.adding) {
    localStorage.setItem('ks.autoSignIn', Date.now());
    await connect(true);
  }
}
checkReminders();
planReminders();
if (isNative) {
  onHost('sync', () => syncNow());
  onHost('openCard', id => {
    const card = recs[id];
    if (!card || card.v.deleted || document.querySelector('dialog')) return;
    openBoard(card.v.board);
    cardDialog(card);
  });
  call('ready').catch(console.error);
}
if (platform === 'windows') {
  // Driven by the Windows app, because page timers slow down while hidden.
  let ticks = 0;
  onHost('tick', () => { checkReminders(); saveFile(); if (++ticks % 3 === 0) syncNow(); });
} else {
  setInterval(checkReminders, 20000);
  setInterval(() => { if (!document.hidden) syncNow(); }, 60000);
}
addEventListener('online', () => syncNow());
addEventListener('offline', () => { if (od.account()) setStatus('offline'); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { render(); checkReminders(); syncNow(); }
  else if (store.pendingToken()) syncNow();
});
