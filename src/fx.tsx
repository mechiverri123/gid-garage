// Small motion helpers (owner, 2026-12-31). Rule: nothing here makes anyone wait.
// Content is in place at once and only its movement is animated. All of it is off
// under reduced motion, and the pointer effects run only with a mouse.
//   startPointerFx()  magnetic primary buttons + the cursor spotlight on [data-spot] cards
//   <Count>           numbers tween to their new value from wherever they are (interruptible)
//   useFlip()         rows slide to their new place when a list is re-sorted
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { reducedMotion as reduced } from './motion';

// One document listener for both pointer effects, throttled to a frame.
// Magnetic: primary buttons lean up to 6px toward the cursor and spring back (CSS
// `translate` transition, so a new move retargets mid-flight).
let started = false;
export function startPointerFx() {
  if (started || typeof window === 'undefined' || reduced() || !window.matchMedia('(pointer: fine)').matches) return;
  started = true;
  let magnet: HTMLElement | null = null;
  let queued: PointerEvent | null = null;
  const frame = () => {
    const e = queued; queued = null;
    if (!e) return;
    const t = e.target as Element | null;
    const btn = t?.closest?.<HTMLElement>('.btn-primary, .at-btn-primary') ?? null;
    if (magnet && magnet !== btn) magnet.style.translate = '';
    magnet = btn;
    if (btn && !(btn as HTMLButtonElement).disabled) {
      const r = btn.getBoundingClientRect();
      const clamp = (v: number) => Math.max(-6, Math.min(6, v));
      btn.style.translate = `${clamp((e.clientX - r.left - r.width / 2) * 0.2)}px ${clamp((e.clientY - r.top - r.height / 2) * 0.3)}px`;
    }
    const card = t?.closest?.<HTMLElement>('[data-spot]');
    if (card) {
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - r.left}px`);
      card.style.setProperty('--my', `${e.clientY - r.top}px`);
    }
  };
  document.addEventListener('pointermove', e => { if (!queued) requestAnimationFrame(frame); queued = e; }, { passive: true });
  document.addEventListener('pointerleave', () => { if (magnet) magnet.style.translate = ''; magnet = null; });
}

// A number that counts to its value (from 0 on first show, then from whatever it
// currently shows, so a change mid-count just retargets).
export function Count({ value, format = (n: number) => String(Math.round(n)) }: { value: number; format?: (n: number) => string }) {
  const [shown, setShown] = useState(() => (reduced() ? value : 0));
  const cur = useRef(shown);
  useEffect(() => {
    if (reduced() || !Number.isFinite(value)) { cur.current = value; setShown(value); return; }
    const from = cur.current, start = performance.now(), ms = 500;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      const v = p === 1 ? value : from + (value - from) * (1 - (1 - p) ** 3);
      cur.current = v; setShown(v);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(shown)}</>;
}

// Animated sorting: children marked data-flip="<key>" slide from their old spot to
// the new one when `dep` changes. Positions are read after every render so the
// first sort animates too; lists over 80 rows skip it all (cost).
export function useFlip<T extends HTMLElement>(dep: unknown) {
  const ref = useRef<T>(null);
  const last = useRef(new Map<string, number>());
  const lastDep = useRef(dep);
  useLayoutEffect(() => {
    const box = ref.current;
    const changed = lastDep.current !== dep;
    lastDep.current = dep;
    if (!box || reduced()) return;
    const items = [...box.querySelectorAll<HTMLElement>('[data-flip]')];
    if (items.length > 80) { last.current.clear(); return; }
    const top = box.getBoundingClientRect().top;
    const next = new Map<string, number>();
    for (const el of items) {
      const y = el.getBoundingClientRect().top - top;
      next.set(el.dataset.flip!, y);
      const was = last.current.get(el.dataset.flip!);
      if (changed && was != null && Math.abs(was - y) >= 1)
        el.animate([{ transform: `translateY(${was - y}px)` }, { transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
    last.current = next;
  });
  return ref;
}
