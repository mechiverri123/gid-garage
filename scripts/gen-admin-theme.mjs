// Generates src/admin/theme.gen.css: the Attio-style light/dark remap of every
// Tailwind colour class the admin screens use, scoped to `.at` (the admin and
// Tech app root). Customer pages and Jarvis never get the .at class, so they are
// untouched. Re-run after adding admin colour classes: node scripts/gen-admin-theme.mjs
import fs from 'node:fs';

const FILES = ['src/JobOps.tsx', 'src/AdminSchedule.tsx', 'src/ScheduleDayPicker.tsx', 'src/VocabularySettings.tsx', 'src/JobAISummary.tsx',
  ...['src/fleet', 'src/pay', 'src/nextVisit', 'src/tech', 'src/admin'].flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.tsx')).map(f => `${d}/${f}`))];
const HUES = ['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose'];
const NEUTRAL = ['gray', 'slate', 'zinc', 'neutral', 'stone'];

const tokens = new Set();
for (const f of FILES) {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/(?<![\w-])((?:[a-z-]+:)*)(bg|text|border(?:-[lrtbxy])?|divide|placeholder|accent|ring|decoration)-((?:\[#[0-9a-fA-F]{3,8}\])|(?:[a-z]+(?:-\d{2,3})?(?:\/\d{1,3})?))(?![\w/-])/g)) tokens.add(m[0]);
}

const esc = s => s.replace(/([:/\[\]#.])/g, '\\$1');
const rules = [];
for (const tok of [...tokens].sort()) {
  const parts = tok.split(':');
  const base = parts.pop();
  const variants = parts;
  if (variants.some(v => !['hover', 'focus', 'active', 'group-hover', 'placeholder', 'disabled', 'focus-within', 'sm', 'md', 'lg'].includes(v))) continue;
  const m = base.match(/^(bg|text|border(?:-[lrtbxy])?|divide|placeholder|accent|ring|decoration)-(.+)$/);
  const [, kind, rest] = m;
  let hue, shade = null, alpha = null, hex = null;
  const hx = rest.match(/^\[(#[0-9a-fA-F]{3,8})\]$/);
  if (hx) hex = hx[1].toLowerCase();
  else {
    const p = rest.match(/^([a-z]+)(?:-(\d{2,3}))?(?:\/(\d{1,3}))?$/);
    if (!p) continue;
    [, hue, shade, alpha] = p; shade = shade ? +shade : null; alpha = alpha ? +alpha : null;
  }
  const v = value(kind, hue, shade, alpha, hex);
  if (!v) continue;
  let sel = `.${esc(tok)}`;
  const pseudo = { hover: ':hover', focus: ':focus', active: ':active', disabled: ':disabled', 'focus-within': ':focus-within' };
  let prefix = '.at ';
  for (const vv of variants) {
    if (pseudo[vv]) sel += pseudo[vv];
    if (vv === 'group-hover') prefix = '.at .group:hover ';
    if (vv === 'placeholder') sel += '::placeholder';
  }
  const media = variants.find(x => ['sm', 'md', 'lg'].includes(x));
  const decl = v.map(([p, val]) => `${p}:${val}`).join(';');
  let rule;
  if (kind === 'divide') rule = `${prefix}${sel} > :not([hidden]) ~ :not([hidden]){${decl}}`;
  else if (kind === 'placeholder') rule = `${prefix}${sel}::placeholder{${decl}}`;
  else rule = `${prefix}${sel}{${decl}}`;
  if (media) rule = `@media (min-width:${{ sm: 640, md: 768, lg: 1024 }[media]}px){${rule}}`;
  rules.push(rule);
  // Solid fills keep white text on them (and on their children).
  if (kind === 'bg' && v.solid) {
    // .at.at = one more class of specificity, so this beats the text-white remap.
    if (!variants.length) rules.push(`.at.at ${sel}:not(.text-black), .at.at ${sel} .text-white{color:#fff}`);
    else if (variants.includes('hover')) rules.push(`.at.at ${sel}:not(.text-black), .at.at ${sel} *:not(.text-black){color:#fff}`);
  }
}

function value(kind, hue, shade, alpha, hex) {
  const prop = kind === 'bg' ? 'background-color' : kind === 'text' ? 'color' : kind === 'divide' ? 'border-color' : kind === 'placeholder' ? 'color'
    : kind === 'accent' ? 'accent-color' : kind === 'ring' ? '--tw-ring-color' : kind === 'decoration' ? 'text-decoration-color' : kind.startsWith('border') ? `${kind}-color` : null;
  const out = (val, solid) => { const r = [[prop, val]]; if (solid) r.solid = true; return r; };
  if (hex) {
    const map = { '#0f0f0f': 'bg', '#111': 'bg', '#0b0b0b': 'bg', '#08131e': 'bg', '#f5f8fa': 'text', '#a7b5c2': 'text-sec', '#8899a6': 'text-sec', '#657686': 'text-ter', '#34d6ff': 'primary', '#32d9ff': 'primary', '#030a11': 'on-primary' };
    const t = map[hex]; if (!t) return null;
    if (kind === 'bg') return t === 'bg' ? out('var(--at-bg)') : t === 'primary' ? out('var(--at-primary)', true) : null;
    if (kind === 'text') return out(t === 'on-primary' ? '#fff' : `var(--at-${t === 'primary' ? 'primary-fg' : t})`);
    if (kind.startsWith('border')) return out(t === 'primary' ? 'var(--at-primary)' : 'var(--at-border)');
    return null;
  }
  if (hue === 'dark') return kind === 'bg' ? out('var(--at-bg)') : kind === 'text' ? out('var(--at-text)') : null;
  if (hue === 'white') {
    if (kind === 'text') return out(alpha && alpha < 70 ? 'var(--at-text-sec)' : 'var(--at-text)');
    if (kind === 'bg') return alpha == null ? null : out(alpha >= 20 ? 'var(--at-hover-strong)' : 'var(--at-hover)');
    if (kind.startsWith('border') || kind === 'divide') return alpha == null ? out('var(--at-border-strong)') : out(alpha >= 20 ? 'var(--at-border-strong)' : 'var(--at-border)');
    return null;
  }
  if (hue === 'black') {
    if (kind === 'bg') return alpha == null ? out('var(--at-bg)') : alpha >= 50 ? out('var(--at-overlay)') : out('var(--at-sunken)');
    return null; // text-black stays black (on coloured fills)
  }
  if (NEUTRAL.includes(hue)) {
    if (kind === 'text' || kind === 'placeholder') {
      if (kind === 'placeholder') return out('var(--at-text-ter)');
      return out(shade <= 200 ? 'var(--at-text)' : shade === 300 ? 'var(--at-text-2)' : shade <= 500 ? 'var(--at-text-sec)' : 'var(--at-text-ter)');
    }
    if (kind === 'bg') {
      if (shade >= 950) return out(alpha != null ? 'var(--at-subtle)' : 'var(--at-bg)');
      if (shade === 900) return out(alpha != null ? 'var(--at-subtle)' : 'var(--at-surface)');
      if (shade === 800) return out('var(--at-subtle)');
      if (shade >= 600) return out('var(--at-hover-strong)');
      return out('var(--at-hover-strong)');
    }
    if (kind.startsWith('border') || kind === 'divide') return out(shade >= 700 || shade == null ? 'var(--at-border)' : 'var(--at-border-strong)');
    if (kind === 'ring') return out('var(--at-bg)');
    if (kind === 'decoration') return out('var(--at-border-strong)');
    return null;
  }
  if (!HUES.includes(hue)) return null;
  // Brand red solid fills, outlines and selection become the Attio blue
  // primary; red text (errors, warnings) stays red.
  if (hue === 'red' && kind === 'bg' && alpha == null && shade >= 500 && shade <= 700) return out('var(--at-primary)', true);
  if (hue === 'red' && kind.startsWith('border') && shade >= 500 && shade <= 600) return out('var(--at-primary)');
  if (kind === 'accent') return out(hue === 'red' ? 'var(--at-primary)' : `var(--${hue}-solid)`);
  if (kind === 'text' || kind === 'decoration') return out(`var(--${hue}-fg)`);
  if (kind === 'bg') {
    if (alpha == null && shade >= 400 && shade <= 700) return out(`var(--${hue}-solid)`, true);
    if (alpha != null && shade >= 400 && shade <= 600) return out(`var(--${hue}-bg)`);
    return out(shade >= 700 && (alpha == null || alpha >= 50) ? `var(--${hue}-bg2)` : `var(--${hue}-bg)`);
  }
  if (kind.startsWith('border') || kind === 'divide') return out(alpha == null && shade >= 400 && shade <= 600 ? `var(--${hue}-bd2)` : `var(--${hue}-bd)`);
  if (kind === 'ring') return out(`var(--${hue}-bd2)`);
  return null;
}

// Hue tokens: light = Tailwind 50/100 tint, 200 border, 700 text; dark = translucent 500.
const P = {
  red: ['#fef2f2', '#fee2e2', '#fecaca', '#f87171', '#ef4444', '#dc2626', '#b91c1c', '#fca5a5'],
  orange: ['#fff7ed', '#ffedd5', '#fed7aa', '#fb923c', '#f97316', '#ea580c', '#c2410c', '#fdba74'],
  amber: ['#fffbeb', '#fef3c7', '#fde68a', '#fbbf24', '#f59e0b', '#d97706', '#b45309', '#fcd34d'],
  yellow: ['#fefce8', '#fef9c3', '#fef08a', '#facc15', '#eab308', '#ca8a04', '#a16207', '#fde047'],
  lime: ['#f7fee7', '#ecfccb', '#d9f99d', '#a3e635', '#84cc16', '#65a30d', '#4d7c0f', '#bef264'],
  green: ['#f0fdf4', '#dcfce7', '#bbf7d0', '#4ade80', '#22c55e', '#16a34a', '#15803d', '#86efac'],
  emerald: ['#ecfdf5', '#d1fae5', '#a7f3d0', '#34d399', '#10b981', '#059669', '#047857', '#6ee7b7'],
  teal: ['#f0fdfa', '#ccfbf1', '#99f6e4', '#2dd4bf', '#14b8a6', '#0d9488', '#0f766e', '#5eead4'],
  cyan: ['#ecfeff', '#cffafe', '#a5f3fc', '#22d3ee', '#06b6d4', '#0891b2', '#0e7490', '#67e8f9'],
  sky: ['#f0f9ff', '#e0f2fe', '#bae6fd', '#38bdf8', '#0ea5e9', '#0284c7', '#0369a1', '#7dd3fc'],
  blue: ['#eff6ff', '#dbeafe', '#bfdbfe', '#60a5fa', '#3b82f6', '#2563eb', '#1d4ed8', '#93c5fd'],
  indigo: ['#eef2ff', '#e0e7ff', '#c7d2fe', '#818cf8', '#6366f1', '#4f46e5', '#4338ca', '#a5b4fc'],
  violet: ['#f5f3ff', '#ede9fe', '#ddd6fe', '#a78bfa', '#8b5cf6', '#7c3aed', '#6d28d9', '#c4b5fd'],
  purple: ['#faf5ff', '#f3e8ff', '#e9d5ff', '#c084fc', '#a855f7', '#9333ea', '#7e22ce', '#d8b4fe'],
  fuchsia: ['#fdf4ff', '#fae8ff', '#f5d0fe', '#e879f9', '#d946ef', '#c026d3', '#a21caf', '#f0abfc'],
  pink: ['#fdf2f8', '#fce7f3', '#fbcfe8', '#f472b6', '#ec4899', '#db2777', '#be185d', '#f9a8d4'],
  rose: ['#fff1f2', '#ffe4e6', '#fecdd3', '#fb7185', '#f43f5e', '#e11d48', '#be123c', '#fda4af'],
};
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(',');
let vars = '';
let dark = '';
for (const [h, [c50, c100, c200, c400, c500, c600, c700, c300]] of Object.entries(P)) {
  vars += `--${h}-fg:${c700};--${h}-bg:${c50};--${h}-bg2:${c100};--${h}-bd:${c200};--${h}-bd2:${c400};--${h}-solid:${c600};`;
  dark += `--${h}-fg:${c300};--${h}-bg:rgba(${rgb(c500)},.12);--${h}-bg2:rgba(${rgb(c500)},.2);--${h}-bd:rgba(${rgb(c500)},.28);--${h}-bd2:rgba(${rgb(c500)},.6);--${h}-solid:${c600};`;
}
const css = `/* GENERATED by scripts/gen-admin-theme.mjs — do not edit by hand. */
html[data-at]{${vars}}
html[data-at="dark"]{${dark}}
${rules.join('\n')}
`;
fs.writeFileSync('src/admin/theme.gen.css', css);
console.log(`${tokens.size} classes, ${rules.length} rules`);
