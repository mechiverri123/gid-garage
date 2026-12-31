// Small admin UI pieces with no CSS import, so JobOps (also used by customer
// pages) can use them without loading the admin stylesheet.
import type { CSSProperties } from 'react';

// Initials avatar with a stable colour per name (Attio's record avatars).
const AV = ['blue', 'purple', 'orange', 'emerald', 'pink', 'cyan', 'amber', 'indigo'];
export function Avatar({ name, lg = false }: { name: string; lg?: boolean }) {
  const n = (name || '?').trim();
  const initials = n.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = AV[h % AV.length];
  return <span className={`at-av ${lg ? 'at-av-lg' : ''}`} style={{ background: `var(--${hue}-bg2)`, color: `var(--${hue}-fg)` }}>{initials}</span>;
}

// Attio-style tag: tinted fill, hairline border, coloured text (hue tokens in theme.gen.css).
export function pill(hue: string): CSSProperties {
  if (hue === 'gray') return { background: 'var(--at-hover)', borderColor: 'var(--at-border)', color: 'var(--at-text-sec)' };
  return { background: `var(--${hue}-bg)`, borderColor: `var(--${hue}-bd)`, color: `var(--${hue}-fg)` };
}
export function dot(hue: string): CSSProperties {
  return { background: hue === 'gray' ? 'var(--at-text-ter)' : `var(--${hue}-solid)` };
}
// Hue of a Tailwind text class like "text-purple-400".
export function hueOf(cls: string): string {
  return cls.match(/text-([a-z]+)-\d/)?.[1] ?? 'gray';
}
