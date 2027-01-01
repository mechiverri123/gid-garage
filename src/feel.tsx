// Homepage "feel" pieces (owner, 2026-12-31, branch feel-test). Each one is self-contained:
//   <Tach />          the logo's gauge, fixed in a corner; the needle revs toward redline as you scroll
//   <ServiceMarquee/> giant outlined service names sliding with the scroll, hot (solid red) at the centre
//   <FourBeats />     "a visit in 4 beats": one pinned section, scroll moves book → drive → diagnose → done
//   <PhotoWipe />     a full-screen job photo that opens from a slit as it scrolls in
//   <BookSparks />    every Book button throws a small burst of grinder sparks from the tap point
// Nothing here waits: content is in the page at once, only its movement follows the scroll.
// All of it turns off under reduced motion.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { reducedMotion, useSparks, useStageProgress, Stage } from './motion';

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));

// ── Tach ──────────────────────────────────────────────────────────────────────
// 0 at the top of the page, redline at the bottom (where the Book a Visit band is).
export function Tach() {
  const needle = useRef<SVGGElement>(null);
  const [red, setRed] = useState(false);
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const max = document.documentElement.scrollHeight - innerHeight;
      const p = max > 0 ? clamp(scrollY / max) : 0;
      if (needle.current) needle.current.style.transform = `rotate(${-120 + p * 240}deg)`;
      setRed(p > 0.86);
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    addEventListener('scroll', on, { passive: true });
    addEventListener('resize', on);
    return () => { removeEventListener('scroll', on); removeEventListener('resize', on); cancelAnimationFrame(raf); };
  }, []);
  // 9 ticks (0–8 ×1000 rpm) on a 240° sweep; the last two are the red zone.
  const ticks = Array.from({ length: 9 }, (_, i) => -120 + i * 30);
  return (
    <div className="tach" data-red={red || undefined} aria-hidden>
      <svg viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="47" className="tach-face" />
        <path d="M 50 50 m 0 -40 a 40 40 0 0 1 34.64 20" transform="rotate(60 50 50)" className="tach-redzone" />
        {ticks.map((a, i) => (
          <line key={i} x1="50" y1="12" x2="50" y2={i % 2 ? 17 : 20} transform={`rotate(${a} 50 50)`} className={i >= 7 ? 'tach-tick hot' : 'tach-tick'} />
        ))}
        <g ref={needle} style={{ transform: 'rotate(-120deg)' }}><line x1="50" y1="54" x2="50" y2="16" className="tach-needle" /></g>
        <circle cx="50" cy="50" r="4.5" className="tach-hub" />
        <text x="50" y="76" textAnchor="middle" className="tach-label">×1000</text>
      </svg>
    </div>
  );
}

// ── Service marquee ───────────────────────────────────────────────────────────
const WORDS_A = ['Brakes', 'Oil Change', 'Diagnostics', 'Suspension', 'Batteries'];
const WORDS_B = ['Check Engine Light', 'Pre-Purchase Inspection', 'Struts', 'Rotors', 'Spark Plugs'];

export function ServiceMarquee() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || reducedMotion()) return;
    const rows = [...el.querySelectorAll<HTMLElement>('[data-row]')];
    const words = [...el.querySelectorAll<HTMLElement>('.mq-word')];
    let raf = 0, lastY = scrollY, skew = 0, visible = false;
    const frame = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      const p = (innerHeight - r.top) / (innerHeight + r.height); // 0 entering → 1 leaving
      const v = scrollY - lastY; lastY = scrollY;
      skew += (clamp(v * 0.35, -12, 12) - skew) * 0.25; // faster scroll = more lean, eases back
      const mid = innerWidth / 2;
      const hot = words.map(w => { const b = w.getBoundingClientRect(); return Math.abs(b.left + b.width / 2 - mid) < Math.max(b.width / 2, innerWidth * 0.12); });
      words.forEach((w, i) => w.classList.toggle('hot', hot[i]));
      rows.forEach((row, i) => {
        const dir = i % 2 ? 1 : -1;
        row.style.transform = `translate3d(${dir * (p * 45 - 20)}%, 0, 0) skewX(${(-skew * dir).toFixed(2)}deg)`;
      });
      if (visible && Math.abs(skew) > 0.05) raf = requestAnimationFrame(frame); // let the lean settle
    };
    const on = () => { if (visible && !raf) raf = requestAnimationFrame(frame); };
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; on(); });
    io.observe(el);
    addEventListener('scroll', on, { passive: true });
    return () => { io.disconnect(); removeEventListener('scroll', on); cancelAnimationFrame(raf); };
  }, []);
  const row = (words: string[], i: number) => (
    <div data-row={i} className="mq-row">
      {[...words, ...words].map((w, j) => <span key={j} className="mq-word" aria-hidden={j >= words.length || undefined}>{w}<span className="mq-dot">•</span></span>)}
    </div>
  );
  return (
    <section className="mq bg-dark border-t border-white/5" aria-label="Services we do at your place">
      <div ref={box} className="mq-box">{row(WORDS_A, 0)}{row(WORDS_B, 1)}</div>
    </section>
  );
}

// ── Four beats ────────────────────────────────────────────────────────────────
const BEATS = [
  { n: '01', title: 'Book in one minute.', body: 'Pick a service and a time online, or just text us.', img: null },
  { n: '02', title: 'We come to you.', body: 'Home, work, or wherever it’s parked around Flagstaff. No tow, no waiting room.', img: '/photos/brake-rotor-after.webp' },
  { n: '03', title: 'Fix or find your issue.', body: 'We repair it right there, or track down what’s wrong. You get a clear price before any work starts.', img: '/photos/brake-tundra-rotors.webp' },
  { n: '04', title: 'Done. Pay in person or on your phone.', body: 'Tap your card on the spot, or pay from the link we text you. Then get back to your day.', img: '/photos/brake-new-rotor-caliper.webp' },
];

export function FourBeats() {
  const stage = useRef<HTMLElement>(null);
  const [at, setAt] = useState(0);
  const bar = useRef<HTMLSpanElement>(null);
  useStageProgress(stage, v => { if (bar.current) bar.current.style.transform = `scaleX(${v})`; setAt(Math.min(BEATS.length - 1, Math.floor(v * BEATS.length))); }, 0);
  if (reducedMotion()) {
    return (
      <section className="bg-dark border-t border-white/5 py-16 px-5">
        <div className="max-w-3xl mx-auto grid gap-10">{BEATS.map(b => <BeatText key={b.n} b={b} />)}</div>
      </section>
    );
  }
  return (
    <Stage stageRef={stage as RefObject<HTMLElement>} hold="260vh" phoneHold="150vh" className="bg-dark border-t border-white/5" innerClassName="beats">
      <div className="beats-wrap" aria-label="How a visit works">
        {BEATS.map((b, i) => (
          <div key={b.n} className="beat" data-on={i === at || undefined} data-past={i < at || undefined}>
            {b.img ? <img src={b.img} alt="" className="beat-img" loading="lazy" decoding="async" /> : <BookCard />}
            <div className="beat-shade" />
            <div className="beat-text"><BeatText b={b} /></div>
          </div>
        ))}
        <div className="beat-bar" aria-hidden><span ref={bar} style={{ transform: 'scaleX(0)' }} /></div>
      </div>
    </Stage>
  );
}
function BeatText({ b }: { b: typeof BEATS[number] }) {
  return (
    <div>
      <div className="beat-n">{b.n}</div>
      <div className="beat-title">{b.title}</div>
      <p className="beat-body">{b.body}</p>
    </div>
  );
}
// Beat 1 has no photo: a drawn booking card with a time being picked.
function BookCard() {
  const times = ['1:30 PM', '2:00 PM', '2:30 PM', '3:00 PM', '3:30 PM', '4:00 PM'];
  return (
    <div className="beat-card" aria-hidden>
      <div className="beat-card-in">
        <div className="bc-h">Pick a time</div>
        <div className="bc-grid">{times.map((t, i) => <span key={t} className={i === 3 ? 'on' : ''}>{t}</span>)}</div>
        <div className="bc-btn">Book a Visit</div>
      </div>
    </div>
  );
}

// ── Photo wipe ────────────────────────────────────────────────────────────────
export function PhotoWipe({ src, line, alt }: { src: string; line: string; alt: string }) {
  return (
    <section className="wipe" aria-label={alt}>
      <div className="wipe-pin">
        <img src={src} alt={alt} className="wipe-img" loading="lazy" decoding="async" />
        <div className="wipe-line">{line}</div>
      </div>
    </section>
  );
}

// ── Sparks on Book buttons ────────────────────────────────────────────────────
export function BookSparks() {
  const sparks = useSparks();
  useEffect(() => {
    const on = (e: PointerEvent) => {
      const t = (e.target as Element | null)?.closest?.('.btn-primary, [data-book]');
      if (!t || !/book/i.test(t.textContent || '')) return;
      sparks.emit(e.clientX, e.clientY, 26, { spread: 0.4, up: 1.3 });
    };
    addEventListener('pointerdown', on, { passive: true });
    return () => removeEventListener('pointerdown', on);
  }, [sparks]);
  return <canvas ref={sparks.ref} className="book-sparks" aria-hidden />;
}
