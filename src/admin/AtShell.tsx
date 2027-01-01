// Admin + Tech app shell in the Attio style (owner, 2026-12-31): left sidebar,
// sticky top bar, ⌘K search, and a light/dark switch whose new theme wipes in as
// a circle from the button ("dark mode wipe"). Layout and look only: every page
// inside keeps its own data and save logic.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Search, Sun, Moon, Menu, CornerDownLeft } from 'lucide-react';
import './theme.css';
import { startPointerFx } from '../fx';
import './theme.gen.css';

type Theme = 'light' | 'dark';
const KEY = 'gg_admin_theme';
let holders = 0;

function initialTheme(): Theme {
  const saved = localStorage.getItem(KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// Sets html[data-at] while an admin screen is mounted (toasts and the page
// background read it) and loads Inter once.
export function useAtTheme(): [Theme, (t: Theme, from?: { x: number; y: number }) => void] {
  const [theme, set] = useState<Theme>(initialTheme);
  // Several admin screens can hold the theme at once (the PIN gate inside the
  // admin page): it's removed only when the last one goes away.
  useEffect(() => { startPointerFx(); }, []);
  useEffect(() => {
    const html = document.documentElement;
    holders++;
    html.dataset.at = theme;
    return () => { if (--holders === 0) delete html.dataset.at; };
  }, [theme]);
  useEffect(() => {
    if (document.getElementById('at-inter')) return;
    const l = document.createElement('link');
    l.id = 'at-inter'; l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;450;500;600;650;700&display=swap';
    document.head.appendChild(l);
  }, []);
  function change(next: Theme, from?: { x: number; y: number }) {
    localStorage.setItem(KEY, next);
    const html = document.documentElement;
    const apply = () => { html.dataset.at = next; };
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const start = (document as any).startViewTransition?.bind(document);
    if (!start || reduce || !from) { apply(); set(next); return; }
    html.classList.add('at-wiping');
    const t = start(apply);
    t.ready.then(() => {
      const r = Math.hypot(Math.max(from.x, innerWidth - from.x), Math.max(from.y, innerHeight - from.y));
      html.animate({ clipPath: [`circle(0px at ${from.x}px ${from.y}px)`, `circle(${r}px at ${from.x}px ${from.y}px)`] },
        { duration: 560, easing: 'cubic-bezier(.3,.7,.2,1)', pseudoElement: '::view-transition-new(root)' });
    }).catch(() => {});
    t.finished.finally(() => { html.classList.remove('at-wiping'); set(next); });
  }
  return [theme, change];
}

export function ThemeToggle({ theme, onChange, label = false }: { theme: Theme; onChange: (t: Theme, from?: { x: number; y: number }) => void; label?: boolean }) {
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className={label ? 'at-nav-i at-theme' : 'at-btn at-btn-ghost at-btn-icon at-theme'} title={`Switch to ${next} mode`} aria-label={`Switch to ${next} mode`}
      onClick={e => { const r = e.currentTarget.getBoundingClientRect(); onChange(next, { x: r.left + r.width / 2, y: r.top + r.height / 2 }); }}>
      <span style={{ position: 'relative', display: 'inline-grid', placeItems: 'center', width: 17, height: 17 }}>
        <Sun className="sun" /><Moon className="moon" />
      </span>
      {label ? <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span> : <span className="at-xl" aria-hidden>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>}
    </button>
  );
}

export type NavItem = { id: string; label: string; icon: ReactNode; color?: string; badge?: number | string; section?: string; href?: string };
export type PaletteItem = { id: string; label: string; sub?: string; group: string; icon?: ReactNode; run: () => void };

export function AtIcon({ color, children }: { color: string; children: ReactNode }) {
  return <span className="at-ico" style={{ background: color }}>{children}</span>;
}

export function AtShell({ nav, active, onNav, title, actions, children, foot, theme, onTheme, palette = [], wsSub = 'Mobile mechanic' }: {
  nav: NavItem[]; active: string; onNav: (id: string) => void; title: ReactNode; actions?: ReactNode; children: ReactNode;
  foot?: ReactNode; theme: Theme; onTheme: (t: Theme, from?: { x: number; y: number }) => void; palette?: PaletteItem[]; wsSub?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pal, setPal] = useState(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPal(p => !p); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const sections: string[] = [];
  for (const n of nav) if (!sections.includes(n.section || '')) sections.push(n.section || '');
  const items: PaletteItem[] = [
    ...nav.map(n => ({ id: `nav-${n.id}`, label: n.label, group: 'Go to', icon: n.icon, run: () => (n.href ? (window.location.href = n.href) : onNav(n.id)) })),
    ...palette,
  ];
  return (
    <div className="at at-shell">
      <aside className={`at-side ${open ? 'open' : ''}`} aria-label="Admin navigation">
        <div className="at-side-top">
          <span className="at-logo"><img src="/icons/admin-192.png" alt="" /></span>
          <div className="at-ws">GID Garage<small>{wsSub}</small></div>
        </div>
        <button type="button" className="at-search" onClick={() => { setPal(true); setOpen(false); }}>
          <Search width={15} height={15} /> Search <span className="at-kbd">Ctrl K</span>
        </button>
        <nav className="at-nav">
          {sections.map(sec => (
            <div key={sec || 'main'}>
              {sec && <div className="at-nav-h">{sec}</div>}
              {nav.filter(n => (n.section || '') === sec).map(n => {
                const inner = <>{n.color ? <AtIcon color={n.color}>{n.icon}</AtIcon> : n.icon}<span>{n.label}</span>{n.badge ? <span className="at-badge">{n.badge}</span> : null}</>;
                return n.href
                  ? <a key={n.id} href={n.href} className="at-nav-i">{inner}</a>
                  : <button key={n.id} type="button" className="at-nav-i" aria-current={active === n.id ? 'page' : undefined} onClick={() => { onNav(n.id); setOpen(false); }}>{inner}</button>;
              })}
            </div>
          ))}
        </nav>
        <div className="at-side-foot">
          {foot}
          <ThemeToggle theme={theme} onChange={onTheme} label />
        </div>
      </aside>
      <div className={`at-scrim ${open ? 'open' : ''}`} onClick={() => setOpen(false)} />
      <div className="at-main">
        <header className="at-top no-print">
          <button type="button" className="at-btn at-btn-ghost at-btn-icon at-only-phone" aria-label="Open menu" onClick={() => setOpen(true)}><Menu /></button>
          <div className="at-crumb">{title}</div>
          <div className="at-top-r">
            {actions}
            <button type="button" className="at-btn at-btn-ghost at-btn-icon at-only-phone" aria-label="Search" onClick={() => setPal(true)}><Search /></button>
            <span className="at-only-wide"><ThemeToggle theme={theme} onChange={onTheme} /></span>
          </div>
        </header>
        <main className="at-page">{children}</main>
      </div>
      {pal && <Palette items={items} onClose={() => setPal(false)} />}
    </div>
  );
}

function Palette({ items, onClose }: { items: PaletteItem[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = s ? items.filter(x => `${x.label} ${x.sub || ''}`.toLowerCase().includes(s)) : items.filter(x => x.group === 'Go to' || x.group === 'Actions');
    return list.slice(0, 60);
  }, [q, items]);
  useEffect(() => { setI(0); }, [q]);
  useEffect(() => { listRef.current?.querySelector('[data-on="true"]')?.scrollIntoView({ block: 'nearest' }); }, [i]);
  function go(x?: PaletteItem) { if (!x) return; onClose(); x.run(); }
  let lastGroup = '';
  return (
    <div className="at-pal-bg" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="at-pal" role="dialog" aria-label="Search">
        <div className="at-pal-in">
          <Search />
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search jobs, customers, pages…"
            onKeyDown={e => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') { e.preventDefault(); setI(n => Math.min(n + 1, shown.length - 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setI(n => Math.max(n - 1, 0)); }
              else if (e.key === 'Enter') go(shown[i]);
            }} />
          <span className="at-kbd">Esc</span>
        </div>
        <div className="at-pal-list" ref={listRef}>
          {shown.length === 0 && <div className="at-empty"><b>Nothing matches “{q}”</b>Try a first name, a vehicle or a phone number.</div>}
          {shown.map((x, n) => {
            const head = x.group !== lastGroup; lastGroup = x.group;
            return (
              <div key={x.id}>
                {head && <div className="at-pal-h">{x.group}</div>}
                <button type="button" className="at-pal-i" data-on={n === i} onMouseEnter={() => setI(n)} onClick={() => go(x)}>
                  {x.icon}<span>{x.label}</span>{x.sub && <span className="sub">{x.sub}</span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="at-pal-foot"><span>↑↓ to move</span><span><CornerDownLeft width={11} height={11} style={{ display: 'inline', verticalAlign: '-1px' }} /> to open</span><span>Esc to close</span></div>
      </div>
    </div>
  );
}

export { Avatar } from './parts';
