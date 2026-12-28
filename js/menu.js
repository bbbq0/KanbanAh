// The app's own right-click menu.
// item: null for a line, or { label, run, items, danger, disabled, checked }; items: () => [...] opens in place.
import { h } from './ui.js';

let close = () => {};

export function showMenu(x, y, items) {
  close();
  const from = document.activeElement?.dataset?.focus; // redrawing replaces elements, so remember the key
  const el = h('div', { class: 'menu', role: 'menu', tabindex: -1 });
  const abort = new AbortController(), on = { signal: abort.signal, capture: true };
  let back = null;

  const button = (item, onclick, more) => h('button', {
    type: 'button', role: item.checked === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': item.checked === undefined ? null : String(item.checked),
    'aria-haspopup': item.items ? 'menu' : null, class: item.danger ? 'danger' : null, disabled: item.disabled, onclick,
  }, more ?? h('span', null, item.label), item.items && h('span', { class: 'mark', 'aria-hidden': 'true' }, '›'), item.checked && h('span', { class: 'mark', 'aria-hidden': 'true' }, '✓'));

  const fill = (list, title, up) => {
    back = up;
    el.replaceChildren(...[
      title && button({}, up, h('span', { class: 'back' }, `‹ ${title}`)), title && h('hr'),
      ...list.map(item => (!item ? h('hr') : button(item, () => {
        if (item.items) return fill(item.items(), item.label, () => fill(list, title, up));
        close();
        if (from) document.querySelector(`#app [data-focus="${CSS.escape(from)}"]`)?.focus({ preventScroll: true });
        item.run();
      }))),
    ].filter(Boolean));
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
    (title ? el.querySelectorAll('button:enabled')[1] ?? el.querySelector('button') : el).focus();
  };

  close = () => { abort.abort(); el.remove(); close = () => {}; };
  const outside = e => { if (!el.contains(e.target)) close(); };
  addEventListener('pointerdown', outside, on);
  addEventListener('scroll', outside, on);
  addEventListener('resize', close, on);
  addEventListener('blur', e => { if (e.target === window) close(); }, on);
  addEventListener('keydown', e => {
    const all = [...el.querySelectorAll('button:enabled')], i = all.indexOf(document.activeElement);
    const go = {
      ArrowDown: () => all[(i + 1) % all.length].focus(), ArrowUp: () => all.at(i < 0 ? -1 : i - 1).focus(), Home: () => all[0].focus(), End: () => all.at(-1).focus(),
      ArrowRight: () => { if (all[i]?.getAttribute('aria-haspopup')) all[i].click(); }, ArrowLeft: () => back?.(),
      Escape: () => (back ? back() : close()), Tab: close,
    }[e.key];
    if (!go) return;
    e.preventDefault();
    e.stopPropagation();
    go();
  }, on);
  document.body.append(el);
  fill(items);
}
