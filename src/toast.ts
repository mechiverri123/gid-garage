// Toast stack (owner, 2026-12-30): short messages that stack bottom-right and
// leave by themselves, replacing blocking alert() pop-ups for errors and
// confirmations. No tap needed, nothing waits on them. Plain DOM so any screen
// can call toast() without a provider. Max 3 on screen; reduced motion = no slide.
type Kind = 'ok' | 'error';
const MAX = 3;

// `action` adds a button (Undo): tapping it runs once and the toast leaves.
export function toast(text: string, kind: Kind = 'ok', ms = kind === 'error' ? 6000 : 3000, action?: { label: string; run: () => void }) {
  if (typeof document === 'undefined') return;
  let box = document.getElementById('toast-stack');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toast-stack';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = text;
  el.onclick = () => leave(el);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-act';
    b.textContent = action.label;
    b.onclick = e => { e.stopPropagation(); leave(el); action.run(); };
    el.appendChild(b);
  }
  box.appendChild(el);
  while (box.children.length > MAX) box.firstElementChild?.remove();
  setTimeout(() => leave(el), ms);
}

function leave(el: HTMLElement) {
  if (!el.isConnected || el.classList.contains('toast-out')) return;
  el.classList.add('toast-out');
  setTimeout(() => el.remove(), 200);
}

// Delete collapse: the removed row folds shut (~180 ms) before the list drops it.
// Call after the confirm; `remove` runs either way, so nothing waits on the animation.
export function collapseThen(from: EventTarget | null, remove: () => void) {
  const row = (from as HTMLElement | null)?.closest?.('[data-row]') as HTMLElement | null;
  if (!row || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { remove(); return; }
  row.style.height = `${row.offsetHeight}px`;
  row.style.overflow = 'hidden';
  row.getBoundingClientRect();
  row.classList.add('row-collapse');
  setTimeout(remove, 180);
}
