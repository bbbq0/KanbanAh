// Small DOM helpers shared by the screens.

/** h('div', {class: 'x', onclick: fn}, 'text', child) */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter(k => k !== null && k !== undefined && k !== false));
  return el;
}

const PATHS = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  plus: 'M12 5v14M5 12h14',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  close: 'M6 6l12 12M18 6L6 18',
  gear: 'M4 8h9M19 8h1M4 16h1M11 16h9M16 5.5v5M8 13.5v5',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20',
  fold: 'M9 6l-6 6 6 6M21 6l-6 6 6 6',
  calendar: 'M5 6h14v14H5zM5 10h14M9 3.5V7M15 3.5V7',
  board: 'M4 5h4.5v14H4zM10 5h4.5v9H10zM16 5h4v6h-4z',
  cloud: 'M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 11.1 3.5 3.5 0 0 0 7 18z',
  check: 'M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M8.5 12.2l2.4 2.4 4.6-5',
  top: 'M6 5h12M12 20V9.5M7 14l5-5 5 5',
  up: 'M12 19V6M6.5 11.5L12 6l5.5 5.5',
  down: 'M12 5v13M6.5 12.5L12 18l5.5-5.5',
  archive: 'M4 5h16v4H4zM5.5 9v10h13V9M10 13h4',
  list: 'M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01',
  today: 'M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16M12 8v4.5l3 1.8',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  edit: 'M4 20h4L19 9l-4-4L4 16z',
};
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', PATHS[name]);
  svg.append(p);
  return svg;
}

export const iconButton = (name, label, onclick, props = {}) =>
  h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick, ...props }, icon(name));

export function toast(text, action, seconds = action ? 8 : 5) {
  const el = h('div', { class: 'toast' }, h('span', null, text));
  const close = () => el.remove();
  if (action) el.append(h('button', { type: 'button', onclick: () => { close(); action.run(); } }, action.label));
  document.getElementById('toasts').append(el);
  setTimeout(close, seconds * 1000);
}

/**
 * Modal dialog. onsubmit returns false to keep it open.
 * isDirty guards against losing typed text when closing with Esc or Cancel.
 */
export function dialog({ title, body, submit, onsubmit, danger, isDirty, wide }) {
  const close = () => { dlg.close(); dlg.remove(); };
  const tryClose = () => { if (!isDirty?.() || confirm('Discard your changes?')) close(); };
  const form = h('form', {
    novalidate: true,
    onsubmit: e => { e.preventDefault(); if (onsubmit?.() !== false) close(); },
  },
  h('header', null, h('h2', null, title), iconButton('close', 'Close', tryClose)),
  h('div', { class: 'dlg-body' }, body),
  (submit || danger) && h('footer', null,
    danger && h('button', { type: 'button', class: 'danger', onclick: () => { if (danger.run() !== false) close(); } }, danger.label),
    h('span', { class: 'grow' }),
    submit && h('button', { type: 'button', onclick: tryClose }, 'Cancel'),
    submit && h('button', { type: 'submit', class: 'primary' }, submit)));
  const dlg = h('dialog', {
    class: wide ? 'wide' : null, 'aria-label': title,
    oncancel: e => { if (e.target === dlg) { e.preventDefault(); tryClose(); } },
    onclose: e => { if (e.target === dlg) dlg.remove(); },
  }, form);
  document.body.append(dlg);
  dlg.showModal();
  return { close, el: dlg };
}

export const field = (label, control, hint) =>
  h('label', { class: 'field' }, h('span', null, label), control, hint && h('small', null, hint));

export const select = (options, value, props = {}) => {
  const el = h('select', props, options.map(([v, text]) => h('option', { value: v }, text)));
  el.value = value;
  return el;
};
