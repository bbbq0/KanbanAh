// Card dragging for mouse, pen and touch. Mouse: drag straight away.
// Touch: press and hold, so an ordinary swipe still scrolls.
export let dragging = false;

const HOLD_MS = 280;

/** onDrop(cardId, columnId, beforeCardId|null); onEnd() runs after every drag. */
export function enableDrag(board, { onDrop, onEnd }) {
  let p = null; // the current press

  const start = () => {
    clearTimeout(p.timer);
    dragging = p.active = true;
    const r = p.card.getBoundingClientRect();
    p.dx = p.x - r.left;
    p.dy = p.y - r.top;
    p.ghost = p.card.cloneNode(true);
    p.ghost.classList.add('ghost');
    p.ghost.style.width = `${r.width}px`;
    p.slot = document.createElement('div');
    p.slot.className = 'slot';
    p.slot.style.height = `${r.height}px`;
    p.card.before(p.slot);
    // Keep the original in the page: removing it would end the touch.
    p.card.classList.add('lifted');
    document.body.append(p.ghost);
    board.classList.add('is-dragging');
    navigator.vibrate?.(10);
    move();
    p.raf = requestAnimationFrame(autoscroll);
  };

  const move = () => {
    p.ghost.style.transform = `translate(${p.x - p.dx}px, ${p.y - p.dy}px) rotate(1.5deg)`;
    const col = document.elementFromPoint(p.x, p.y)?.closest?.('.column');
    if (!col) return;
    p.col = col;
    const list = col.querySelector('.cards');
    const cards = [...list.querySelectorAll('.card:not(.lifted)')];
    const next = cards.find(c => { const r = c.getBoundingClientRect(); return p.y < r.top + r.height / 2; });
    if (next) { if (p.slot.nextElementSibling !== next) next.before(p.slot); }
    else if (list.lastElementChild !== p.slot) list.append(p.slot);
  };

  const autoscroll = () => {
    if (!p?.active) return;
    const speed = (pos, lo, hi, edge) => (pos < lo + edge ? (pos - lo - edge) / 5 : pos > hi - edge ? (pos - hi + edge) / 5 : 0);
    const b = board.getBoundingClientRect();
    const sx = speed(p.x, b.left, b.right, 48);
    if (sx) board.scrollLeft += sx;
    const list = p.col?.querySelector('.cards');
    let sy = 0;
    if (list) {
      const r = list.getBoundingClientRect();
      sy = speed(p.y, r.top, r.bottom, 48);
      if (sy) list.scrollTop += sy;
    }
    if (sx || sy) move();
    p.raf = requestAnimationFrame(autoscroll);
  };

  const finish = drop => {
    if (!p) return;
    clearTimeout(p.timer);
    const { active, card, slot, ghost, col, raf } = p;
    p = null;
    if (!active) return;
    cancelAnimationFrame(raf);
    let before = slot.nextElementSibling;
    while (before && !before.matches('.card:not(.lifted)')) before = before.nextElementSibling;
    ghost.remove();
    slot.remove();
    card.classList.remove('lifted');
    board.classList.remove('is-dragging');
    // The click that follows a drag must not open the card.
    const swallow = e => { e.stopPropagation(); e.preventDefault(); };
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, true), 50);
    dragging = false;
    if (drop && col) onDrop(card.dataset.id, col.dataset.id, before?.dataset.id ?? null);
    onEnd();
  };

  const abort = new AbortController(), on = { signal: abort.signal };

  board.addEventListener('pointerdown', e => {
    const card = e.target.closest('.card');
    if (!card || e.button !== 0 || !e.isPrimary || p) return;
    p = { card, id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, touch: e.pointerType === 'touch' };
    if (p.touch) p.timer = setTimeout(start, HOLD_MS);
  }, on);
  addEventListener('pointermove', e => {
    if (!p || e.pointerId !== p.id) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (p.active) return move();
    const far = Math.hypot(p.x - p.x0, p.y - p.y0);
    if (p.touch ? far > 10 : far > 5) {
      if (p.touch) finish(false);
      else start();
    }
  }, on);
  addEventListener('pointerup', e => { if (p && e.pointerId === p.id) finish(true); }, on);
  addEventListener('pointercancel', e => { if (p && e.pointerId === p.id) finish(false); }, on);
  addEventListener('keydown', e => { if (e.key === 'Escape' && p?.active) finish(false); }, on);
  // Must be registered up front and non-passive for iOS to let us stop scrolling.
  board.addEventListener('touchmove', e => { if (p?.active) e.preventDefault(); }, { ...on, passive: false });
  board.addEventListener('contextmenu', e => { if (p?.touch) e.preventDefault(); }, on);
  board.addEventListener('dragstart', e => e.preventDefault(), on);

  return () => { finish(false); abort.abort(); };
}
