// "Pill glide": one highlight that slides to whichever option is selected,
// instead of each button snapping its own colour. Used by the booking calendar
// and the admin New Job day picker. A newly mounted pill appears in place (CSS
// transitions don't run on mount); reduced-motion devices just jump (index.css).
// Options carry data-glide="<key>"; the box must be position: relative.
import { useLayoutEffect, useRef, useState } from 'react';

type Rect = { x: number; y: number; w: number; h: number };

export function useGlide(selected: string | null | undefined, className = 'bg-red-600') {
  const box = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const el = selected ? box.current?.querySelector<HTMLElement>(`[data-glide="${CSS.escape(selected)}"]`) : null;
      setRect(el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [selected]);
  const pill = rect ? (
    <span aria-hidden className={`glide-pill ${className}`}
      style={{ width: rect.w, height: rect.h, transform: `translate(${rect.x}px, ${rect.y}px)` }} />
  ) : null;
  return { box, pill };
}
