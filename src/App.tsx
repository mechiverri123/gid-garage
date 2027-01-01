import { Tach, ServiceMarquee, FourBeats, PhotoWipe, BookSparks } from './feel';
import { useEffect, useState, useRef, lazy, Suspense } from 'react';
import { Phone, Mail, Menu, X, MessageCircle, ChevronDown } from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import { addDays, nextOpening } from '../shared/booking-slots.js';
import { trackLead, CONVERSION } from './tracking';
import { Stage, isPhone, useStageProgress, ScrubLines, RatchetNumber, reducedMotion, useSparks, useInViewOnce, Shine, useTween, SentCheck } from './motion';
import GameRedeem from './GameRedeem';
import { pageForPath, caseStudyForPath, SERVICE_PAGES, WHY_US, HOW_IT_WORKS, AUTO_REPAIR } from '../shared/site-pages.js';
import { OLDER_VEHICLES, WARRANTY_DISCLAIMER, WARRANTY_POLICY } from '../shared/warranty-policy.js';

gsap.registerPlugin(ScrollTrigger);

// These route-only bundles (admin dashboard, estimate/invoice/PPI docs, the
// booking modal, games) are never needed for the homepage's first paint —
// lazy-loading them keeps the marketing site's JS small so it doesn't choke
// mobile Safari (source of the "grey screen until refresh" reports).
const BookingWidget = lazy(() => import('./BookingWidget'));
const AdminSchedule = lazy(() => import('./AdminSchedule').then(m => ({ default: m.AdminSchedule })));
const PromptGenerator = lazy(() => import('./PromptGenerator'));
const EstimatePage = lazy(() => import('./JobOps').then(m => ({ default: m.EstimatePage })));
const InvoicePage = lazy(() => import('./JobOps').then(m => ({ default: m.InvoicePage })));
const PPIPage = lazy(() => import('./JobOps').then(m => ({ default: m.PPIPage })));
const InspectionPage = lazy(() => import('./JobOps').then(m => ({ default: m.InspectionPage })));
const TechApp = lazy(() => import('./tech/TechApp'));
const LiveCall = lazy(() => import('./phone/LiveCall'));
const CaseStudyStudio = lazy(() => import('./caseStudies/CaseStudyStudio'));
// /admin/pay (helper pay): same PIN gate as /admin; Access guards /admin/*.
const HelperPayPage = lazy(() => Promise.all([import('./pay/HelperPay'), import('./AdminSchedule')])
  .then(([p, b]) => ({ default: () => <p.default Gate={b.AdminPasswordGate} /> })));
const GamesPage = lazy(() => import('./GamesPage'));
const JarvisPage = lazy(() => import('./JarvisPage'));
const ServicePage = lazy(() => import('./ServicePages').then(m => ({ default: m.ServicePage })));
const AreasPage = lazy(() => import('./ServicePages').then(m => ({ default: m.AreasPage })));
const CaseStudyPage = lazy(() => import('./ServicePages').then(m => ({ default: m.CaseStudyPage })));
const CaseStudiesIndex = lazy(() => import('./ServicePages').then(m => ({ default: m.CaseStudiesIndex })));

// Cancel flow now validates server-side (secret lives in the worker, not here).
async function apiPost(action: string, args: Record<string, any> = {}) {
  const res = await fetch('/api-customer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...args }),
  });
  if (!res.ok) throw new Error(await res.text());
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const PHONE = '480-757-0476';
const EMAIL = 'info@gidgarage.com';

// R2 public image URL — falls back to local /public in dev
const R2 = (import.meta.env.VITE_R2_PUBLIC_URL as string | undefined)?.replace(/\/$/, '') ?? '';
function img(filename: string) { return R2 ? `${R2}/${filename}` : `/${filename}`; }
// Size-optimized WebP copies served from the site itself (public/opt). The
// originals on R2 were 1.5 MB (logo, shown ≤64 px tall) and ~300 KB per photo,
// which held back the mobile PageSpeed load time. Emails/admin keep the originals.
// The current wide logo (car + wrench over GID GARAGE), transparent so it sits
// straight on the dark theme. 120px tall covers up to 60px on 2x screens.
const LOGO_SRCSET = '/opt/logo-wide-120.webp 491w, /opt/logo-wide-240.webp 982w';
function Logo({ className, sizes }: { className: string; sizes: string }) {
  return <img src="/opt/logo-wide-120.webp" srcSet={LOGO_SRCSET} sizes={sizes} width={491} height={120} alt="GID Garage" className={className} />;
}

const services = [
  {
    id: 'oil',
    title: 'Oil Change',
    desc: 'Full synthetic only — your vehicle deserves the best. $79.99 up to 5 quarts, +$10.99/qt after. Includes oil filter, fluid top-off and tire pressure check. No drive to the shop and no waiting room. We come to you.',
    badge: null,
  },
  {
    id: 'brakes',
    title: 'Brakes',
    desc: 'Pad replacement, rotor replacement, and complete brake system service, done where your vehicle is parked. Free estimate before any work.',
    badge: null,
  },
  {
    id: 'diag',
    title: 'Diagnostics',
    desc: '$99.99 flat. We come to you, pull and interpret your OBD2 codes, and give you a clear explanation of what\'s wrong and what it\'ll take to fix it — no dealer visit, no upselling. Includes a full visual inspection.',
    badge: null,
  },
  {
    id: 'suspension',
    title: 'Suspension',
    desc: 'Shocks, struts, control arms, tie rods, and CV axles. Get a free estimate when you book.',
    badge: null,
  },
  {
    id: 'full',
    title: 'Full Vehicle Inspection',
    desc: "See what's wrong even if you aren't having problems now. Why wait for parts to fail? We check your brakes, fluids, battery, belts, suspension and lights, and tell you what needs attention now and what can wait.",
    badge: null,
  },
  {
    id: 'audio',
    title: 'Car Audio',
    desc: 'Mobile car audio installation — head units, speakers, amplifiers, and full system builds. Free estimate. Deposit may be required for sourced parts.',
    badge: 'New',
  },
];

const MOBILE_SERVICE_PRICE: Record<string, string> = { oil: '$79.99 full synthetic', diag: '$99.99 flat' };

// Phones: a sideways swipe row done properly (owner, 2026-12-30): the next card
// peeks in, each swipe stops on one card, and dots (or a bar, for long rows)
// show where you are. Nothing moves by itself (Baymard: no autorotation on mobile).
// Children set their own width and `snap-start`.
function SwipeRail({ label, children }: { label: string; children: React.ReactNode[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const n = children.length;
  const onScroll = () => {
    const el = ref.current, card = el?.firstElementChild as HTMLElement | null;
    if (el && card) setAt(Math.min(n - 1, Math.round(el.scrollLeft / (card.offsetWidth + 12))));
  };
  return (
    <div role="region" aria-roledescription="carousel" aria-label={label}>
      <div ref={ref} onScroll={onScroll}
        className="rail flex gap-3 overflow-x-auto overflow-y-hidden overscroll-x-contain snap-x snap-mandatory scroll-px-5 px-5 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {children}
      </div>
      {n > 1 && (n <= 8 ? (
        <div className="flex justify-center gap-1.5 mt-3" aria-hidden="true">
          {children.map((_, i) => <span key={i} className={`h-1.5 rounded-full transition-all duration-300 ${i === at ? 'w-5 bg-red-600' : 'w-1.5 bg-white/25'}`} />)}
        </div>
      ) : (
        <div className="mx-5 mt-3 h-0.5 bg-white/10" aria-hidden="true">
          <div className="h-full bg-red-600 transition-[width] duration-300" style={{ width: `${((at + 1) / n) * 100}%` }} />
        </div>
      ))}
    </div>
  );
}

// Fades + rises content into place the first time it enters the viewport.
// Pure IntersectionObserver, no animation library — keeps the bundle small.
function Reveal({ children, className = '', delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          obs.unobserve(el);
        }
      },
      { threshold: 0.15, rootMargin: '0px 0px -40px 0px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  return (
    <div ref={ref} className={`reveal ${visible ? 'is-visible' : ''} ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

// Drives the whole page's scroll through Lenis for that weighted, eased
// scroll feel — then feeds it through gsap.ticker so ScrollTrigger-based
// animations (hero, future scroll-linked effects) stay perfectly in sync
// instead of drifting a frame behind.
function useSmoothScroll(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    // allowNestedScroll: wheel/trackpad over a box that scrolls on its own (the
    // booking popup's time slots, dropdowns, swipe rows) scrolls that box
    // instead of being swallowed by the page's smooth scroll.
    const lenis = new Lenis({ duration: 1.1, easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)), allowNestedScroll: true });
    lenis.on('scroll', ScrollTrigger.update);
    const tick = (time: number) => lenis.raf(time * 1000);
    gsap.ticker.add(tick);
    gsap.ticker.lagSmoothing(0);
    // The hero banner image loads async and changes hero height, which the
    // pinned-hero ScrollTrigger's "bottom top" end depends on — recalculate
    // once everything (including images) has actually loaded.
    const onLoad = () => ScrollTrigger.refresh();
    window.addEventListener('load', onLoad);
    return () => {
      window.removeEventListener('load', onLoad);
      gsap.ticker.remove(tick);
      lenis.destroy();
    };
  }, [enabled]);
}

// Splits text into words, each masked in its own overflow-hidden box, then
// animates them up into place with a stagger on mount — the word-by-word
// hero reveal used on Jeton / Truck'N Roll-style sites.
function AnimatedWords({ text, as: Tag = 'span', className = '', delay = 0 }: { text: string; as?: 'span' | 'div'; className?: string; delay?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const words = text.split(' ');

  useEffect(() => {
    if (!ref.current) return;
    const targets = ref.current.querySelectorAll('.word-inner');
    gsap.fromTo(
      targets,
      { yPercent: 115, opacity: 0 },
      { yPercent: 0, opacity: 1, duration: 0.9, ease: 'power4.out', stagger: 0.06, delay }
    );
  }, [delay]);

  return (
    <Tag ref={ref as any} className={className}>
      {words.map((w, i) => (
        <span key={i} style={{ display: 'inline-block', overflow: 'hidden', verticalAlign: 'top' }}>
          <span className="word-inner" style={{ display: 'inline-block' }}>
            {w}
            {i < words.length - 1 ? '\u00A0' : ''}
          </span>
        </span>
      ))}
    </Tag>
  );
}

// Full-viewport, edge-to-edge split — massive stacked type on one side, a
// real full-height job photo on the other. This is the actual scale move:
// letters filling most of the viewport, not just a bigger paragraph.
function MissionStatement() {
  const stageRef = useRef<HTMLElement>(null);
  return (
    <Stage stageRef={stageRef} hold="35vh" phoneHold="0px" className="bg-dark border-t border-white/5" innerClassName="pt-20 pb-10 md:py-24">
      <div className="grid md:grid-cols-[0.85fr_1.15fr] gap-10 md:gap-12 items-center">
        <div className="pl-5 pr-5 md:pl-8 md:pr-8 lg:pl-[max(2rem,calc((100vw-80rem)/2+2rem))] lg:pr-8">
          <h2 className="text-white font-black uppercase leading-[0.82] tracking-tighter">
            <ScrubLines stageRef={stageRef} lines={[
              { text: 'No Shop.', className: 'block text-[15vw] md:text-[6.5vw]' },
              { text: 'No Wait.', className: 'block text-[15vw] md:text-[6.5vw] text-red-600' },
            ]} />
          </h2>
          <Reveal delay={200}>
            <div className="text-white/50 mt-8 max-w-md text-base md:text-lg leading-relaxed">
              We show up, we fix it right, you get your day back — full synthetic oil, high quality brakes, honest diagnostics, and pricing you know upfront, right at your location.
            </div>
          </Reveal>
        </div>
        <Reveal delay={100}>
          <div className="grid grid-cols-2 gap-1 md:gap-6 md:pl-0 md:pr-0">
            <div data-develop className="relative aspect-[3/5] overflow-hidden bg-white/5">
              <img
                src="/opt/rotor-new-install-640.webp"
                alt="New rotor and hub installed on a mobile brake job"
                className="sd-zoom absolute inset-0 w-full h-full object-cover"
                loading="lazy"
                decoding="async"
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
              />
            </div>
            <div data-develop className="relative aspect-[3/5] overflow-hidden bg-white/5">
              <img
                src="/opt/caliper-new-pads-640.webp"
                alt="Caliper with fresh brake pads reinstalled"
                className="sd-zoom absolute inset-0 w-full h-full object-cover"
                loading="lazy"
                decoding="async"
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
              />
            </div>
          </div>
        </Reveal>
      </div>
    </Stage>
  );
}

function Nav({ openBooking }: { openBooking: () => void }) {
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 60);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const links = [
    { label: 'Services', href: '#services' },
    { label: 'Why Us', href: '#why' },
    { label: 'Service Area', href: '#area' },
    { label: 'Waiting Room', href: '/games' },
    { label: 'Contact', href: '#footer' },
  ];

  return (
    <header className={`fixed top-0 left-0 right-0 z-50 transition-all duration-300 ${scrolled ? 'bg-[#0f0f0f] shadow-lg shadow-black/50' : 'bg-transparent'}`}>
      <div className="max-w-7xl mx-auto px-5 md:px-8 flex items-center justify-between h-16 md:h-20">
        <a href="#hero" className="flex-shrink-0">
          <Logo className="vt-logo h-10 md:h-12 w-auto drop-shadow-[0_2px_10px_rgba(220,38,38,0.25)]" sizes="(min-width: 768px) 200px, 164px" />
        </a>
        <nav className="hidden md:flex items-center gap-8">
          {links.map((l) => (
            <a key={l.label} href={l.href} className="text-sm font-semibold uppercase tracking-wide transition-colors duration-200 text-white hover:text-red-400">{l.label}</a>
          ))}
          <button onClick={openBooking} className="btn-primary text-xs px-8 py-4">Book a Visit</button>
        </nav>
        <button className="md:hidden p-1 text-white transition-colors" onClick={() => setMenuOpen(v => !v)} aria-label="Toggle menu">
          {/* Icon morph: the bars turn into the X (both drawn, crossfaded and rotated). */}
          <span className="icon-morph" data-on={menuOpen || undefined}><Menu className="w-6 h-6 a" /><X className="w-6 h-6 b" /></span>
        </button>
      </div>
      {menuOpen && (
        <div className="md:hidden bg-[#0f0f0f] border-b border-gray-800 px-5 py-5 flex flex-col gap-4">
          {links.map((l) => (
            <a key={l.label} href={l.href} className="text-white text-base font-semibold uppercase tracking-wide transition-colors hover:text-red-400" onClick={() => setMenuOpen(false)}>{l.label}</a>
          ))}
          <div className="mt-2"><button onClick={() => { openBooking(); setMenuOpen(false); }} className="btn-primary text-xs px-8 py-4">Book a Visit</button></div>
        </div>
      )}
    </header>
  );
}

// The first open appointment (tomorrow on), from the same booked times and
// blacked-out days the booking form reads. Nothing shows if it can't load.
function useNextOpening() {
  const [v, setV] = useState<{ date: string; time: string; openDays: number } | null>(null);
  useEffect(() => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' });
    const post = (action: string, args = {}) => fetch('/api-customer', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...args }),
    }).then(r => (r.ok ? r.json() : Promise.reject(r.status)));
    Promise.all([
      post('booked-slots-range', { from: addDays(today, 1), to: addDays(today, 21) }),
      post('blackout-dates').catch(() => []),
    ]).then(([takenByDate, blackout]) => {
      const first = nextOpening({ today, takenByDate, blackout });
      // Days in the next 7 that still have any opening: shown only when it's
      // really tight (2 or fewer), never invented (owner, 2026-12-30).
      const openDays = Array.from({ length: 7 }, (_, i) => addDays(today, i + 1))
        .filter(d => nextOpening({ today: addDays(d, -1), takenByDate, blackout, days: 1 })?.date === d).length;
      setV(first ? { ...first, openDays } : null);
    })
      .catch(() => {});
  }, []);
  return v;
}
function openingLabel({ date, time }: { date: string; time: string }) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' });
  if (date === addDays(today, 1)) return `Tomorrow, ${time}`;
  const d = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  return `${d}, ${time}`;
}

function Hero({ openBooking }: { openBooking: () => void }) {
  const reviews = useGoogleReviews();
  const opening = useNextOpening();
  const h1Ref = useRef<HTMLHeadingElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);
  const sparks = useSparks();
  // Engine start: as "MECHANIC." lands the headline turns over (a short shake),
  // the red glow flares, then breathes slowly like an idling engine.
  useEffect(() => {
    if (reducedMotion() || !h1Ref.current || !glowRef.current) return;
    const glow = glowRef.current;
    const tl = gsap.timeline({ delay: 1.0 });
    // The period of "MECHANIC." throws a burst of grinder sparks.
    tl.add(() => {
      const words = h1Ref.current?.querySelectorAll('.word-inner');
      const last = words?.[words.length - 1] as HTMLElement | undefined;
      const c = sparks.ref.current;
      if (!last || !c) return;
      const r = last.getBoundingClientRect(), cr = c.getBoundingClientRect();
      const fs = parseFloat(getComputedStyle(last).fontSize);
      const x = r.right - cr.left - fs * 0.08, y = r.bottom - cr.top - fs * 0.12;
      sparks.emit(x, y, 70, { dir: 1, spread: 0.4, up: 1.4 });
      sparks.emit(x, y, 25, { dir: -1, spread: 0.4, up: 1.1 });
    }, 0.05);
    tl.to(h1Ref.current, { keyframes: [{ x: -4 }, { x: 4 }, { x: -3 }, { x: 2 }, { x: 0 }], duration: 0.32, ease: 'none' }, 0)
      .fromTo(glow, { opacity: 0.6, scale: 1 }, { opacity: 1, scale: 1.08, duration: 0.14, ease: 'power2.out' }, 0)
      .to(glow, { opacity: 0.75, scale: 1, duration: 0.7, ease: 'power2.inOut' })
      .add(() => { gsap.set(glow, { clearProps: 'opacity,transform' }); glow.classList.add('hero-idle'); });
    return () => { tl.kill(); };
  }, []);
  return (
    <section id="hero" className="relative min-h-screen flex items-center bg-dark overflow-hidden pt-28 pb-16">
      <canvas ref={sparks.ref} aria-hidden="true" className="absolute inset-0 w-full h-full pointer-events-none z-20" />
      <div
        ref={glowRef}
        className="absolute inset-0"
        style={{ background: 'radial-gradient(ellipse 80% 60% at 30% 30%, rgba(220,38,38,0.16), transparent 70%), linear-gradient(180deg, #0f0f0f 0%, #141414 45%, #0f0f0f 100%)' }}
      />
      <div className="relative z-10 w-full">
        <div className="max-w-[1500px] mx-auto px-5 md:px-10">
          <div className="text-red-400 text-xs font-bold uppercase tracking-[0.18em] md:tracking-[0.3em] mb-4 md:mb-6">Get It Done Garage · Flagstaff, AZ</div>
          <h1 ref={h1Ref} className="text-white font-black uppercase leading-[0.82] tracking-tighter">
            <AnimatedWords as="div" text="Flagstaff" className="block text-[16vw] md:text-[9.5vw]" />
            <AnimatedWords as="div" text="Mobile" className="block text-[16vw] md:text-[9.5vw]" delay={0.1} />
            <AnimatedWords as="div" text="Mechanic." className="block text-[16vw] md:text-[9.5vw] text-red-600" delay={0.2} />
          </h1>
          <div className="mt-8 md:mt-12 flex flex-col md:flex-row md:items-end justify-between gap-8">
            <Reveal delay={700}>
              <div className="text-white/60 text-base md:text-xl max-w-md leading-relaxed">We come to you — Flagstaff, Bellemont, Kachina, Fort Valley &amp; beyond. Honest pricing, expert work, no shop wait. Car care at 7,000 feet.</div>
            </Reveal>
            <Reveal delay={850}>
              {/* Next opening: real availability, tap to book. Height is held
                  while it loads so the buttons don't jump. */}
              <div className="min-h-[2rem] mb-3 flex md:justify-end">
                {opening && (
                  <button onClick={openBooking} className="inline-flex items-center gap-2.5 text-white/85 text-[15px] hover:text-white">
                    <span className="relative flex w-2.5 h-2.5">
                      <span className="absolute inset-0 rounded-full bg-green-400 opacity-75 animate-ping motion-reduce:hidden" />
                      <span className="relative w-2.5 h-2.5 rounded-full bg-green-400" />
                    </span>
                    <span>Next opening: <span className="font-bold text-white">{openingLabel(opening)}</span>
                      {opening.openDays <= 2 && <span className="block text-amber-300 text-sm font-semibold">Only {opening.openDays} {opening.openDays === 1 ? 'day' : 'days'} left with openings this week</span>}</span>
                  </button>
                )}
              </div>
              <div className="flex flex-col sm:flex-row gap-4 flex-shrink-0">
                <button onClick={openBooking} className="btn-primary text-sm px-8 py-4">Book a Visit</button>
                <a href={`tel:${PHONE}`} className="btn-outline text-sm px-8 py-4 max-md:hidden"><Phone className="w-4 h-4" />Call Now</a>
              </div>
            </Reveal>
          </div>
          {/* Phones: one clear, centered invitation to the reviews (social proof
              before asking for the booking). The rating line holds its height
              while it loads, so nothing jumps. */}
          <Reveal delay={950}>
            <a href="#reviews-mobile" className="md:hidden mt-10 flex flex-col items-center text-center active:opacity-70">
              <span className="text-yellow-400 text-2xl tracking-[0.2em] leading-none">★★★★★</span>
              <span className="mt-3 text-white text-lg font-bold">See what neighbors have to say</span>
              <span className="mt-1 text-white/60 text-sm min-h-[1.25rem]">{reviews?.rating != null ? `${reviews.rating.toFixed(1)} stars · ${reviews.totalReviews} Google reviews${reviews.newLast30 > 0 ? ` · ${reviews.newLast30} new in 30 days` : ''}` : ''}</span>
              <ChevronDown className="mt-2 w-6 h-6 text-red-500 animate-bounce" aria-hidden="true" />
            </a>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

function ServiceCard({ s, onBookService }: { s: typeof services[0]; onBookService: (id: string) => void }) {
  const [open, setOpen] = useState(false);

  // Public price policy: only oil change and diagnostics show a price; these are quoted free.
  const suspensionItems = ['Front struts (pair)', 'Rear shocks (pair)', 'Control arms', 'Tie rods', 'CV axles'];
  const brakeItems = ['Brake pads only (per axle)', 'Brake pads + rotors (per axle)', 'Full service: pads, rotors + fluid flush (per axle)'];
  const audioItems = ['Head unit replacement', 'Speaker replacement (pair)', 'Head unit install (customer-supplied)', '4-channel amp install', 'Monoblock + subwoofer install', 'Full sound system (head unit, speakers, 4ch amp, mono amp, sub)'];

  const dropdownItems = s.id === 'suspension' ? suspensionItems : s.id === 'brakes' ? brakeItems : s.id === 'audio' ? audioItems : null;

  return (
    <div data-spot className="spot h-full p-6 bg-white/5 border border-white/10 border-l-4 border-l-red-600 hover:bg-white/10 hover:border-red-600/40 hover:-translate-y-1 hover:shadow-[0_10px_40px_-10px_rgba(220,38,38,0.35)] transition-all duration-300 flex flex-col">
      <div className="flex items-start justify-between mb-2">
        <h3 className="text-white font-bold text-lg tracking-tight">{s.title}</h3>
        {s.badge && <span className="text-[11px] font-black uppercase tracking-widest bg-red-600 text-white px-2 py-0.5 ml-2 flex-shrink-0">{s.badge}</span>}
      </div>
      <div className="text-white/60 text-sm leading-relaxed flex-1">{s.desc}</div>

      {dropdownItems && (
        <div className="mt-4">
          <button
            onClick={() => setOpen(v => !v)}
            className="text-xs text-red-400 font-bold uppercase tracking-widest flex items-center gap-2 hover:text-red-300 transition-colors"
          >
            {open ? '▲' : '▼'} {s.id === 'audio' ? 'View Audio Packages' : 'View Options'}
          </button>
          {open && (
            <div className="mt-3 space-y-2">
              {dropdownItems.map((item) => (
                <div key={item} className="bg-black/30 border border-white/10 px-3 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                  <span className="text-white text-xs font-semibold">{item}</span>
                  <span className="text-red-400 text-xs font-bold">Free estimate</span>
                </div>
              ))}
              {s.id === 'audio' && (
                <div className="text-gray-400 text-[11px] mt-1">* Parts may need to be sourced — lead times vary. Deposit required for full system builds. You can also supply your own parts.</div>
              )}
            </div>
          )}
        </div>
      )}

      {SERVICE_PAGES.find(p => p.serviceId === s.id) && (
        <a href={SERVICE_PAGES.find(p => p.serviceId === s.id)!.path} className="mt-4 text-xs text-white/60 hover:text-white underline underline-offset-4">{s.title} details &amp; pricing →</a>
      )}
      <button data-book
        onClick={() => onBookService(s.id)}
        className="mt-5 w-full bg-red-600 hover:bg-red-500 text-white text-xs font-bold uppercase tracking-widest py-2.5 px-4 transition-colors duration-200"
      >
        Book a Visit
      </button>
    </div>
  );
}

function QuickQuoteForm() {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [year, setYear] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [engine, setEngine] = useState('');
  const [issue, setIssue] = useState('');
  const [hp, setHp] = useState(''); // honeypot — hidden from real users via CSS
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const sending = useRef(false); // instant double-submit guard (state updates too late for a fast double-click)

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !phone.trim() || sending.current) return;
    sending.current = true;
    setStatus('sending');
    try {
      const res = await fetch('/api-customer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'quick-quote', name, phone, year, make, model, engine, issue, hp }),
      });
      if (!res.ok) throw new Error('Request failed');
      const data = await res.json().catch(() => null);
      if (data?.saved && data.id) trackLead(CONVERSION.quickQuote, data.id); // only when the lead row was really saved
      setStatus('sent');
    } catch {
      sending.current = false; // let them try again
      setStatus('error');
    }
  }

  if (status === 'sent') {
    return (
      <section className="py-12 bg-dark border-t border-white/5">
        <div className="max-w-xl mx-auto px-5 text-center">
          <div className="mb-4"><SentCheck size={60} /></div>
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-2">Got It</div>
          <div className="text-white text-xl font-bold mb-1">Thanks, {name.split(' ')[0]}!</div>
          <div className="text-white/60 text-sm">We'll text you back shortly — usually same day.</div>
        </div>
      </section>
    );
  }

  return (
    <section className="py-16 md:py-20 bg-dark border-t border-white/5">
      <div className="max-w-xl mx-auto px-5 md:px-8">
        <div className="text-center mb-8">
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-2">Not Ready To Book Yet?</div>
          <div className="text-3xl md:text-4xl font-extrabold text-white tracking-tight">Get a Fast Quote</div>
          <div className="text-white/50 text-sm mt-2">Tell us what's going on — we'll text you back, usually same day.</div>
        </div>
        <form onSubmit={submit} className="bg-white/5 border border-white/10 p-6 md:p-8 space-y-4">
          {/* Honeypot — invisible to real users, bots tend to fill every field */}
          <input type="text" value={hp} onChange={e => setHp(e.target.value)} tabIndex={-1} autoComplete="off"
            style={{ position: 'absolute', left: '-9999px', width: '1px', height: '1px', opacity: 0 }} aria-hidden="true" />
          <input
            type="text" placeholder="Your name" value={name} onChange={e => setName(e.target.value)} required
            className="w-full bg-black/30 border border-white/15 text-white placeholder-white/30 px-4 py-3 text-sm outline-none focus:border-red-600 transition-colors"
          />
          <input
            type="tel" placeholder="Phone number" value={phone} onChange={e => setPhone(e.target.value)} required
            className="w-full bg-black/30 border border-white/15 text-white placeholder-white/30 px-4 py-3 text-sm outline-none focus:border-red-600 transition-colors"
          />
          <div className="grid grid-cols-2 gap-3">
            <input
              type="text" placeholder="Year" value={year} onChange={e => setYear(e.target.value)}
              className="w-full bg-black/30 border border-white/15 text-white placeholder-white/30 px-4 py-3 text-sm outline-none focus:border-red-600 transition-colors"
            />
            <input
              type="text" placeholder="Make" value={make} onChange={e => setMake(e.target.value)}
              className="w-full bg-black/30 border border-white/15 text-white placeholder-white/30 px-4 py-3 text-sm outline-none focus:border-red-600 transition-colors"
            />
            <input
              type="text" placeholder="Model" value={model} onChange={e => setModel(e.target.value)}
              className="w-full bg-black/30 border border-white/15 text-white placeholder-white/30 px-4 py-3 text-sm outline-none focus:border-red-600 transition-colors"
            />
            <input
              type="text" placeholder="Engine size (e.g. 2.4L)" value={engine} onChange={e => setEngine(e.target.value)}
              className="w-full bg-black/30 border border-white/15 text-white placeholder-white/30 px-4 py-3 text-sm outline-none focus:border-red-600 transition-colors"
            />
          </div>
          <textarea
            placeholder="What's going on with your vehicle?" value={issue} onChange={e => setIssue(e.target.value)} rows={3}
            className="w-full bg-black/30 border border-white/15 text-white placeholder-white/30 px-4 py-3 text-sm outline-none focus:border-red-600 transition-colors resize-none"
          />
          <button type="submit" disabled={status === 'sending'} className="btn-primary w-full text-xs py-4 disabled:opacity-40">
            {status === 'sending' ? 'Sending…' : 'Text Me A Quote'}
          </button>
          {status === 'error' && <div className="text-red-400 text-xs text-center">Something went wrong — call or text us directly at {PHONE} instead.</div>}
        </form>
      </div>
    </section>
  );
}

function Services({ onBookService }: { onBookService: (id: string) => void }) {
  const sparks = useSparks();
  // Tap a tile: it presses in, throws a small puff of sparks from your finger,
  // then the quote form opens with that service picked.
  function tapTile(e: React.MouseEvent, id: string) {
    const c = sparks.ref.current;
    if (c && !reducedMotion()) {
      const cr = c.getBoundingClientRect();
      sparks.emit(e.clientX - cr.left, e.clientY - cr.top, 22, { spread: 0.3, up: 1.2 });
      setTimeout(() => onBookService(id), 260);
    } else onBookService(id);
  }
  return (
    <section id="services" className="py-20 md:py-28 bg-dark">
      <div className="max-w-7xl mx-auto px-5 md:px-8">
        <div className="mb-12 md:mb-16">
          <Reveal>
            <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-3">What We Offer</div>
            <div className="text-white font-black uppercase tracking-tighter leading-[0.85] text-[14vw] md:text-[6vw]"><Shine>Services</Shine></div>
            <div className="text-white/50 text-base mt-4 max-w-xl">Everything handled at your home, office, or wherever you're parked in the Flagstaff area.</div>
          </Reveal>
        </div>
        {/* Phones: scannable tiles, one tap starts a quote for that service.
            Public price policy: only oil and diagnostics show a price. */}
        <div className="sm:hidden relative -mx-5 border-y border-white/10 divide-y divide-white/10">
          <canvas ref={sparks.ref} aria-hidden="true" className="absolute inset-x-0 -top-10 w-full h-[calc(100%+5rem)] pointer-events-none z-20" />
          {services.map((s, i) => (
            <Reveal key={s.id} delay={i * 50}>
            <button onClick={(e) => tapTile(e, s.id)}
              className="w-full text-left px-5 py-5 flex items-center gap-4 active:bg-white/10 transition-colors duration-150">
              <span className="flex-1 min-w-0">
                <span className="block text-white font-bold text-lg leading-tight">{s.title}</span>
                <span className="block text-red-400 text-sm font-bold mt-0.5">{MOBILE_SERVICE_PRICE[s.id] ?? 'Free estimate'}</span>
              </span>
              <span className="flex-shrink-0 text-white/40 text-2xl leading-none" aria-hidden="true">›</span>
            </button>
            </Reveal>
          ))}
        </div>
        <a href="/auto-repair-flagstaff" className="sm:hidden block mt-4 text-sm text-white/70 underline underline-offset-4">Everything we fix, with prices →</a>
        <div className="hidden sm:grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {services.map((s, i) => (
            <Reveal key={s.id} delay={(i % 3) * 90}>
              <ServiceCard s={s} onBookService={onBookService} />
            </Reveal>
          ))}
        </div>
        <div className="mt-12 text-center">
          <div className="text-white/50 text-sm mb-6">Don't see what you need? Call us — we handle virtually all automotive repair.</div>
          <a href={`tel:${PHONE}`} className="btn-primary inline-flex gap-2 items-center text-xs"><Phone className="w-4 h-4" />{PHONE}</a>
        </div>
      </div>
    </section>
  );
}

// "Auto repair in Flagstaff": what we fix (with prices), real job photos, how a
// visit works and three FAQs. Content lives in shared/site-pages.js (also pre-rendered).
function AutoRepair() {
  return (
    <section id="auto-repair" className="py-20 md:py-28 bg-dark border-t border-white/5">
      <div className="max-w-7xl mx-auto px-5 md:px-8">
        <Reveal>
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-3">Auto Repair · Flagstaff, AZ</div>
          <h2 className="text-white font-extrabold tracking-tight text-[2.5rem] leading-[1.05] md:text-5xl max-w-3xl">{AUTO_REPAIR.heading}</h2>
          <div className="text-white/60 text-base mt-4 max-w-2xl leading-relaxed">{AUTO_REPAIR.intro}</div>
          <a href="/auto-repair-flagstaff" className="inline-block mt-4 text-sm text-red-400 hover:text-red-300 underline underline-offset-4">Everything we repair, with prices →</a>
        </Reveal>
        {/* The service boxes and photos that were here repeated the Services
            tiles and the Before & After set; the text below stays for Google. */}
        <div className="grid md:grid-cols-2 gap-10 mt-6 md:mt-12">
          <div>
            {/* Phones skip the list: the 4-step story right below shows the same visit. */}
            <h3 className="text-white font-bold text-xl mb-4 max-md:hidden">How a repair visit works</h3>
            <ol className="space-y-4 max-md:hidden">
              {HOW_IT_WORKS.map((s, i) => (
                <li key={s.title} className="flex gap-4">
                  <span className="text-red-600 font-extrabold text-2xl leading-none w-6 flex-shrink-0">{i + 1}</span>
                  <div><div className="text-white font-semibold text-sm">{s.title}</div><div className="text-white/60 text-sm leading-relaxed">{s.text}</div></div>
                </li>
              ))}
            </ol>
            <a href="/case-studies" className="inline-block md:mt-6 text-xs text-white/60 hover:text-white underline underline-offset-4">See real repair jobs from around Flagstaff →</a>
          </div>
          {/* Phones skip these three: the FAQ further down covers the same ground. */}
          <div className="space-y-3 max-md:hidden">
            {AUTO_REPAIR.faq.map(f => (
              <details key={f.q} className="bg-white/5 border border-white/10 px-5 py-4 group">
                <summary className="text-white font-semibold text-sm md:text-base cursor-pointer list-none flex justify-between gap-4">{f.q}<span className="text-red-500 text-xl leading-none group-open:rotate-45 transition-transform">+</span></summary>
                <div className="text-white/60 text-sm leading-relaxed mt-3">{f.a}</div>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function WhyUs() {
  const reasons = WHY_US;
  return (
    <section id="why" className="pt-4 pb-20 md:pb-28 bg-dark">
      <div className="max-w-7xl mx-auto px-5 md:px-8">
        <div className="mb-10 md:mb-14">
          <Reveal>
            <div className="text-red-400 text-xs font-bold uppercase tracking-[0.25em] mb-3">The GID Difference</div>
            <div className="text-white font-black uppercase tracking-tighter leading-[0.85] text-[14vw] md:text-[6vw]"><Shine>Why Us</Shine></div>
          </Reveal>
        </div>
        <div className="md:hidden -mx-5 mb-8">
          <SwipeRail label="Why GID Garage">
            {reasons.map(t => (
              <div key={t.title} className="snap-start [scroll-snap-stop:always] flex-shrink-0 w-[82%] bg-white/5 border border-white/10 border-t-2 border-t-red-600 p-6">
                <div className="text-red-600 font-black text-6xl tracking-tighter leading-none mb-5">{t.n}</div>
                <h3 className="text-white font-bold text-2xl mb-2 tracking-tight">{t.title}</h3>
                <div className="text-white/70 leading-relaxed text-[15px]">{t.desc}</div>
              </div>
            ))}
          </SwipeRail>
        </div>
        <div className="hidden md:grid grid-cols-3 gap-8 mb-8">
          {reasons.map((t, i) => (
            <Reveal key={t.title} delay={i * 100}>
              <div className="bg-white/5 border border-white/10 p-5 md:p-8 flex gap-4 md:block hover:border-red-600/30 hover:bg-white/10 hover:-translate-y-1 transition-all duration-300">
                <div className="text-red-600 font-extrabold text-3xl md:text-5xl tracking-tight md:mb-4 flex-shrink-0 leading-none"><span className="hidden md:inline">( </span>{t.n}<span className="hidden md:inline"> )</span></div>
                <div>
                  <h3 className="text-white font-bold text-lg md:text-xl mb-1.5 md:mb-3 tracking-tight">{t.title}</h3>
                  <div className="text-white/70 leading-relaxed text-sm">{t.desc}</div>
                </div>
              </div>
            </Reveal>
          ))}
        </div>

        {/* Hours of Operation */}
        <div className="mt-8 bg-white/5 border border-white/10 border-l-4 border-l-red-600 p-6 md:p-8 max-w-2xl mx-auto">
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-3">Hours of Operation</div>
          <div className="grid grid-cols-2 gap-x-8 gap-y-2">
            <div>
              <div className="text-white font-bold text-sm">Monday – Friday</div>
              <div className="text-white/60 text-sm">1:30 PM – 8:00 PM</div>
            </div>
            <div>
              <div className="text-white font-bold text-sm">Saturday – Sunday</div>
              <div className="text-white/60 text-sm">5:00 AM – 8:00 PM</div>
              <div className="text-white/60 text-xs mt-0.5">By appointment only</div>
            </div>
          </div>
          <div className="text-white/60 text-xs mt-3">Appointments required. Book online for tomorrow or later.</div>
        </div>
      </div>
    </section>
  );
}

// "From the Garage": photos picked automatically every day from finished jobs
// (/garage-photos, shared/garage-gallery.js), newest first, topped up with the
// hand-picked shots below. Desktop shows 8 tiles and swaps one every few
// seconds; phones get a swipe row that moves on by itself until touched.
// Never a license plate, VIN, person, house or screen.
const GARAGE_SHOTS = [
  { src: 'rav4shocks.jpg', caption: 'Front strut assembly, ready to install' },
  { src: 'magnaride.jpg', caption: 'Adaptive suspension strut' },
  { src: 'afba.jpg', caption: 'Cabin air filter — old vs. new' },
  { src: '/photos/home-oil-change.webp', caption: 'Full synthetic oil change' },
  { src: '/photos/home-radiator-hose.webp', caption: 'Radiator hose replacement' },
  { src: '/photos/home-spark-plugs.webp', caption: 'Spark plugs — old vs. new' },
].map(s => ({ ...s, src: s.src.startsWith('/') ? s.src : img(s.src) }));
const TILES = 8;

function RealJobsStrip() {
  const [shots, setShots] = useState(GARAGE_SHOTS);
  useEffect(() => {
    fetch('/garage-photos').then(r => (r.ok ? r.json() : [])).then((picked: { src: string; caption: string }[]) => {
      if (Array.isArray(picked) && picked.length) setShots([...picked, ...GARAGE_SHOTS]);
    }).catch(() => {});
  }, []);

  // Desktop: TILES on screen; every 4s one tile (in turn, scattered) crossfades to the next
  // unseen photo. The new photo is downloaded first, then fades in over the old one (1.6s),
  // so there's never a dark gap or a half-loaded image.
  type Slot = { cur: number; prev: number | null };
  const [slots, setSlots] = useState<Slot[]>(() => Array.from({ length: TILES }, (_, i) => ({ cur: i, prev: null })));
  const nextPhoto = useRef(TILES);
  const broken = useRef(new Set<number>()); // photos that failed to load are skipped from then on
  const swapNow = useRef<(slot: number) => void>(() => {});
  useEffect(() => { setSlots(Array.from({ length: Math.min(TILES, shots.length) }, (_, i) => ({ cur: i, prev: null }))); nextPhoto.current = TILES; }, [shots]);
  useEffect(() => {
    if (shots.length <= TILES || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const order = [0, 5, 2, 7, 4, 1, 6, 3];
    const bad = broken.current;
    let turn = 0, live = true, onScreen: number[] = [];
    setSlots(cur => { onScreen = cur.map(s => s.cur); return cur; });
    const swap = (slot: number, tries: number) => {
      let n = nextPhoto.current % shots.length;
      for (let k = 0; k < shots.length && (onScreen.includes(n) || bad.has(n)); k++) n = (n + 1) % shots.length;
      nextPhoto.current = n + 1;
      if (onScreen.includes(n) || bad.has(n)) return;
      onScreen = onScreen.map((v, i) => (i === slot ? n : v)); // reserved now, so two swaps never pick the same photo
      const pre = new Image();
      pre.onload = () => {
        if (!live) return;
        setSlots(now => now.map((s, i) => (i === slot ? { cur: n, prev: s.cur } : s)));
      };
      pre.onerror = () => { bad.add(n); if (live && tries > 0) swap(slot, tries - 1); };
      pre.src = shots[n].src;
    };
    swapNow.current = slot => swap(slot, 3);
    const t = setInterval(() => { if (!document.hidden) swap(order[turn++ % order.length], 3); }, 4000);
    return () => { live = false; clearInterval(t); swapNow.current = () => {}; };
  }, [shots]);

  const hide = (e: React.SyntheticEvent<HTMLImageElement>) => { (e.currentTarget.closest('[data-shot]') as HTMLElement | null)?.style.setProperty('display', 'none'); };
  return (
    <section className="bg-dark border-t border-white/5 py-16 md:py-20">
      <div className="md:hidden">
        <div className="px-5 mb-5">
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-1">From the Garage</div>
          <div className="text-white text-4xl font-extrabold tracking-tight leading-[1.05]">Real jobs, real parts</div>
          <div className="text-white/50 text-sm mt-1">Recent work from around Flagstaff.</div>
        </div>
        <div data-develop><SwipeRail label="Recent job photos">
          {shots.slice(0, 16).map(s => (
            <figure key={s.src} data-shot className="snap-start flex-shrink-0 w-[82%] relative aspect-[4/5] overflow-hidden bg-white/5">
              <img src={s.src} alt={s.caption} className="w-full h-full object-cover" loading="lazy" decoding="async" onError={hide} />
              <figcaption className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/90 to-transparent pt-8 pb-3 px-3 text-white text-sm font-semibold">{s.caption}</figcaption>
            </figure>
          ))}
        </SwipeRail></div>
      </div>
      <div className="hidden md:block max-w-7xl mx-auto px-5 md:px-8">
        <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-6 text-center">From the Garage</div>
        <div className="grid grid-cols-4 gap-3">
          {slots.map((slot, i) => {
            const s = shots[slot.cur];
            const before = slot.prev != null ? shots[slot.prev] : null;
            if (!s) return null;
            return (
              <Reveal key={i} delay={i * 80}>
                <figure data-shot data-develop className="relative aspect-square overflow-hidden group bg-white/5">
                  {before && <img src={before.src} alt="" aria-hidden className="absolute inset-0 w-full h-full object-cover" />}
                  <img key={slot.cur} src={s.src} alt={s.caption} loading={before ? 'eager' : 'lazy'} decoding="async"
                    onError={e => { e.currentTarget.style.opacity = '0'; broken.current.add(slot.cur); swapNow.current(i); }}
                    className={`absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-105 ${before ? 'garage-fade' : ''}`} />
                  <figcaption className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/85 to-transparent pt-8 pb-2.5 px-3 text-white text-xs font-semibold opacity-0 group-hover:opacity-100 transition-opacity duration-500">{s.caption}</figcaption>
                </figure>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}

// Every number here is real and derived from data already on the page —
// no invented stats.
function StatsBar() {
  const stats = [
    { value: String(SERVICE_AREAS.length), label: 'Flagstaff-Area Communities Served' },
    { value: '30 Days', label: 'Limited Workmanship Warranty' },
    { value: '100%', label: 'Full Synthetic Oil, Every Time' },
    { value: '7 Days', label: 'Open Every Day of the Week' },
  ];
  return (
    <section className="bg-black border-y border-white/10 py-12 md:py-16">
      <div className="max-w-6xl mx-auto px-5 md:px-8 grid grid-cols-2 md:grid-cols-4 gap-8 text-center">
        {stats.map((s, i) => (
          <Reveal key={s.label} delay={i * 80}>
            <div>
              <div className="text-red-600 font-extrabold text-4xl md:text-5xl tracking-tight"><RatchetNumber value={s.value} delay={i * 0.15} /></div>
              <div className="text-white/50 text-xs md:text-sm uppercase tracking-widest mt-2">{s.label}</div>
            </div>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

// Real before/after pairs from GID jobs, framed alike so the wipe lines up.
const BEFORE_AFTER = [
  { label: 'Rotor', before: '/photos/brake-rotor-before.webp', after: '/photos/brake-rotor-after.webp', caption: 'Worn, rusted rotor → new rotor on the same wheel' },
  { label: 'RAV4 rotor', before: '/photos/brake-rav4-worn-rotor.webp', after: '/photos/brake-rav4-new-rotor.webp', caption: 'Toyota RAV4 rear rotor, before and after' },
  { label: 'Strut', before: '/photos/susp-crv-old-strut.webp', after: '/photos/susp-crv-new-strut.webp', caption: 'Honda CR-V front strut: original → new' },
  { label: 'Oil filter', before: '/photos/oil-old-filter.webp', after: '/photos/oil-new-filter.webp', caption: 'Old oil filter → new Mobil 1 filter' },
];

function BeforeAfterSlider() {
  const [pos, setPos] = useState(0);
  const [pair, setPair] = useState(0);
  const stageRef = useRef<HTMLElement>(null);
  const dragged = useRef(false);
  // Held on screen while scrolling wipes the first pair; once they drag or
  // pick another pair, it's theirs.
  // Phones start the wipe while it slides in, so it moves the whole way instead of freezing first.
  useStageProgress(stageRef, p => { if (!dragged.current) setPos(Math.round(p * 100)); }, isPhone() ? 0.6 : 0);
  // Picking a pair replays its wipe (with sparks) on its own.
  const wipe = useRef(0);
  function choosePair(i: number) {
    dragged.current = true;
    setPair(i);
    cancelAnimationFrame(wipe.current);
    if (reducedMotion()) { setPos(100); return; }
    lastPos.current = 0; // the reset to 0 isn't a grind, so no sparks for it
    setPos(0);
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0 - 250) / 1300);
      if (t > 0) setPos(Math.round(100 * (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2)));
      if (t < 1) wipe.current = requestAnimationFrame(step);
    };
    wipe.current = requestAnimationFrame(step);
  }
  useEffect(() => () => cancelAnimationFrame(wipe.current), []);
  // The wipe line is a grinder: moving it throws sparks off the rust, spraying
  // away from the direction it's travelling.
  const sparks = useSparks();
  const boxRef = useRef<HTMLDivElement>(null);
  const lastPos = useRef(pos);
  useEffect(() => {
    const moved = pos - lastPos.current;
    lastPos.current = pos;
    const box = boxRef.current, c = sparks.ref.current;
    if (!moved || !box || !c || pos >= 100) return;
    const r = box.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const x = r.left - cr.left + (1 - pos / 100) * r.width;
    const y = r.top - cr.top + r.height * (0.35 + Math.random() * 0.3);
    sparks.emit(x, y, Math.min(45, Math.abs(moved) * 5), { dir: moved > 0 ? 1 : -1, spread: 3 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos]);
  const cur = BEFORE_AFTER[pair];

  return (
    <Stage stageRef={stageRef} id="before-after" hold="90vh" phoneHold="40vh" className="bg-dark border-t border-white/5" innerClassName="pt-20 pb-8 md:py-12">
      <canvas ref={sparks.ref} aria-hidden="true" className="absolute inset-0 w-full h-full pointer-events-none z-20" />
      <div className="max-w-3xl mx-auto px-5 md:px-8">
        <div className="text-center mb-5">
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-2">Real Work, Real Results</div>
          <div className="text-4xl md:text-5xl font-extrabold text-white tracking-tight"><Shine>Before &amp; After</Shine></div>
          <div className="text-white/50 text-sm md:text-base mt-2">Real jobs — scroll, drag, or pick another.</div>
        </div>
        {/* Pair picker */}
        <div className="flex justify-center gap-2 mb-4 flex-wrap" role="tablist" aria-label="Before and after jobs">
          {BEFORE_AFTER.map((b, i) => (
            <button key={b.label} role="tab" aria-selected={i === pair} onClick={() => choosePair(i)}
              className={`px-3 py-1.5 text-xs font-bold uppercase tracking-wider border transition-colors ${i === pair ? 'bg-red-600 border-red-600 text-white' : 'border-white/15 text-white/70 hover:border-red-600/60 hover:text-white'}`}>
              {b.label}
            </button>
          ))}
        </div>
        <Reveal>
          {/* Tall box to match the photos (no cropping), sized to fit the screen while held. */}
          <div ref={boxRef} className="relative select-none border border-white/10 overflow-hidden bg-white/5 mx-auto"
            style={{ aspectRatio: '3 / 4', width: 'min(100%, calc((100svh - 300px) * 0.75))' }}>
            <img key={cur.before} src={cur.before} alt={`Before: ${cur.caption}`} className="absolute inset-0 w-full h-full object-cover" draggable={false} loading="lazy" decoding="async" />
            <div className="absolute inset-0 overflow-hidden" style={{ clipPath: `inset(0 0 0 ${100 - pos}%)` }}>
              <img key={cur.after} src={cur.after} alt={`After: ${cur.caption}`} className="absolute inset-0 w-full h-full object-cover" draggable={false} loading="lazy" decoding="async" />
            </div>
            <div className="absolute top-0 bottom-0 w-0.5 bg-red-600 pointer-events-none" style={{ left: `${100 - pos}%` }} />
            <div
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-10 h-10 rounded-full bg-red-600 text-white flex items-center justify-center text-sm font-bold shadow-lg pointer-events-none"
              style={{ left: `${100 - pos}%` }}
            >
              ↔
            </div>
            <input
              type="range" min={0} max={100} value={100 - pos}
              onChange={(e) => { dragged.current = true; cancelAnimationFrame(wipe.current); setPos(100 - Number(e.target.value)); }}
              aria-label="Drag to compare before and after"
              className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
            />
            <span className="absolute top-3 left-3 bg-black/60 text-white text-[11px] font-bold uppercase tracking-widest px-2 py-1 pointer-events-none">Before</span>
            <span className="absolute top-3 right-3 bg-black/60 text-white text-[11px] font-bold uppercase tracking-widest px-2 py-1 pointer-events-none">After</span>
          </div>
          <div className="text-center text-white/60 text-sm mt-3">{cur.caption}</div>
        </Reveal>
      </div>
    </Stage>
  );
}

// ── GOOGLE REVIEWS ───────────────────────────────────────────────────────────
const GBP_REVIEW_URL = 'https://g.page/r/CdERSypGqVdlEBM';
// Same listing, but this one drops straight into the write-a-review box
// instead of the plain Business Profile page — already used in the
// post-service review-request email.
const GBP_WRITE_REVIEW_URL = 'https://g.page/r/CdERSypGqVdlEAI/review';

// gidgarage.com/review — short link to hand out in person / on receipts,
// bounces straight to the Google review popup.
function ReviewRedirect() {
  useEffect(() => {
    window.location.replace(GBP_WRITE_REVIEW_URL);
  }, []);
  return null;
}

// Stars fill in gold one by one when they come into view.
function Stars({ rating }: { rating: number }) {
  const [ref, seen] = useInViewOnce<HTMLDivElement>('0px 0px -10% 0px');
  return (
    <div ref={ref} className={`flex gap-0.5 ${seen ? 'stars-on' : ''}`}>
      {[1, 2, 3, 4, 5].map(i => (
        <span key={i} className={`star-anim ${i <= Math.round(rating) ? 'is-gold' : ''}`} style={{ transitionDelay: `${(i - 1) * 110}ms` }}>★</span>
      ))}
    </div>
  );
}

// One /google-reviews request per page load, shared by the hero rating line,
// the phone review strip and the reviews section.
let reviewsPromise: Promise<any> | null = null;
function useGoogleReviews() {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    reviewsPromise ??= fetch(`${location.hostname.endsWith('.gid-garage.pages.dev') ? 'https://gidgarage.com' : ''}/google-reviews`).then(r => r.json()).catch(() => null);
    let live = true;
    reviewsPromise.then(d => { if (live) setData(d); });
    return () => { live = false; };
  }, []);
  return data?.configured && data.reviews?.length ? data : null;
}

// Phones only: proof right after the opening pitch, swiped sideways, instead
// of 11 screens down. Desktop keeps the full section further down.
function MobileReviewStrip({ openBooking }: { openBooking: () => void }) {
  const data = useGoogleReviews();
  if (!data) return null;
  return (
    <section className="md:hidden bg-dark border-t border-white/5 py-12">
      <div id="reviews-mobile" className="px-5 flex items-end justify-between gap-4 mb-5">
        <Reveal>
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-1">Google Reviews</div>
          <div className="text-white text-[2.25rem] leading-[1.05] font-extrabold tracking-tight"><Shine>Neighbors say it best</Shine></div>
        </Reveal>
        {data.rating != null && (
          <div className="text-right flex-shrink-0">
            <div className="text-white text-2xl font-extrabold leading-none">{data.rating.toFixed(1)}</div>
            <div className="text-yellow-400 text-xs mt-1">★★★★★</div>
          </div>
        )}
      </div>
      <SwipeRail label="Google reviews">
        {data.reviews.map((r: any, i: number) => (
          <Reveal key={i} delay={i * 110} className="snap-start [scroll-snap-stop:always] flex-shrink-0 w-[82%]">
          <div className="h-full bg-white/5 border border-white/10 p-5 flex flex-col">
            <Stars rating={r.rating} />
            <div className="text-white/80 text-sm leading-relaxed mt-3 flex-1 line-clamp-5">“{r.text}”</div>
            <div className="mt-4 text-white text-xs font-bold">{r.author} <span className="text-white/50 font-normal">· {r.relativeTime}</span></div>
          </div>
          </Reveal>
        ))}
      </SwipeRail>
      <div className="px-5 mt-6">
        <button onClick={openBooking} className="btn-primary w-full text-sm py-4">Book a Visit</button>
        <a href={GBP_REVIEW_URL} target="_blank" rel="noopener noreferrer" className="block mt-4 text-center text-white/60 text-sm underline underline-offset-4">
          Read all {data.totalReviews ?? ''} reviews on Google{data.newLast30 > 0 ? ` (${data.newLast30} new in the last 30 days)` : ''}
        </a>
      </div>
    </section>
  );
}

function GoogleReviewsSection() {
  const data = useGoogleReviews();

  // No aggregateRating in the structured data: these ratings come from Google itself,
  // and Google's rules don't allow marking up reviews taken from another site (2026-12-31).

  // Not configured yet, or nothing to show — don't render a broken/empty section
  if (!data) return null;

  // Phones get MobileReviewStrip near the top instead.
  return (
    <section className="hidden md:block py-20 md:py-28 bg-dark border-t border-white/5">
      <div className="max-w-7xl mx-auto px-5 md:px-8">
        <div className="text-center mb-10">
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-2">Google Reviews</div>
          <div className="text-4xl md:text-5xl font-extrabold text-white tracking-tight mb-3"><Shine>What Customers Say</Shine></div>
          {data.rating != null && (
            <div className="flex items-center justify-center gap-2">
              <Stars rating={data.rating} />
              <span className="text-white font-bold">{data.rating.toFixed(1)}</span>
              {data.totalReviews != null && <span className="text-white/60 text-sm">({data.totalReviews} reviews{data.newLast30 > 0 ? `, ${data.newLast30} in the last 30 days` : ''})</span>}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {data.reviews.slice(0, 3).map((r: any, i: number) => (
            <div key={i} className="bg-white/5 border border-white/10 p-6 flex flex-col">
              <Stars rating={r.rating} />
              <div className="text-white/70 text-sm leading-relaxed mt-3 flex-1 line-clamp-6">{r.text}</div>
              <div className="mt-4 pt-4 border-t border-white/10 flex items-center justify-between">
                <span className="text-white text-xs font-bold">{r.author}</span>
                <span className="text-white/60 text-[11px]">{r.relativeTime}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="text-center mt-8">
          <a href={GBP_REVIEW_URL} target="_blank" rel="noopener noreferrer" className="text-red-400 hover:text-red-300 text-sm font-bold underline underline-offset-4">
            See all reviews on Google →
          </a>
        </div>
      </div>
    </section>
  );
}

// ── SERVICE AREA MAP ─────────────────────────────────────────────────────────
// Real coordinates from Google Maps / Places API
const SERVICE_AREAS = [
  { name: 'Flagstaff',       slug: 'flagstaff',       lat: 35.1983, lng: -111.6513, isHome: true,  miles: 0,
    blurb: 'Home base. Next-day mobile appointments are usually available anywhere in town.' },
  { name: 'Fort Valley',     slug: 'fort-valley',      lat: 35.2300, lng: -111.6800, isHome: false, miles: 2.7,
    blurb: 'Just northwest of downtown — one of our quickest response areas.' },
  { name: 'Kachina Village', slug: 'kachina-village',  lat: 35.0970, lng: -111.6927, isHome: false, miles: 7.4,
    blurb: 'A quick drive south off I-17 — we\'re out to Kachina Village regularly.' },
  { name: 'Mountainaire',    slug: 'mountainaire',     lat: 35.0855, lng: -111.6656, isHome: false, miles: 7.8,
    blurb: 'Right next to Kachina Village along I-17 — easy reach for mobile appointments.' },
  { name: 'Doney Park',      slug: 'doney-park',       lat: 35.2695, lng: -111.5140, isHome: false, miles: 9.2,
    blurb: 'East of Flagstaff off Townsend-Winona Road — a regular stop for us.' },
  { name: 'Bellemont',       slug: 'bellemont',        lat: 35.2381, lng: -111.8335, isHome: false, miles: 10.6,
    blurb: 'Out along old Route 66/I-40 west of town — happy to make the drive.' },
  { name: 'Munds Park',      slug: 'munds-park',       lat: 35.0219, lng: -111.6291, isHome: false, miles: 12.5,
    blurb: 'The I-17 mountain community south of Flagstaff — a straightforward trip down the interstate.' },
  { name: 'Winona',          slug: 'winona',           lat: 35.2045, lng: -111.4051, isHome: false, miles: 13.9,
    blurb: 'East on old Route 66 near Walnut Canyon — we make it out this way regularly.' },
  { name: 'Parks',           slug: 'parks',            lat: 35.2636, lng: -111.9505, isHome: false, miles: 17.0,
    blurb: 'Out I-40 west, past Bellemont — a familiar drive for us.' },
  { name: 'Sedona',          slug: 'sedona',           lat: 34.8697, lng: -111.7610, isHome: false, miles: 28.0,
    blurb: 'Down 89A through Oak Creek Canyon — mobile repair without the drive up to Flagstaff.' },
];

function ServiceMap() {
  // Bounding box for all points
  const lats = SERVICE_AREAS.map(a => a.lat);
  const lngs = SERVICE_AREAS.map(a => a.lng);
  const minLat = Math.min(...lats) - 0.04;
  const maxLat = Math.max(...lats) + 0.04;
  const minLng = Math.min(...lngs) - 0.06;
  const maxLng = Math.max(...lngs) + 0.06;

  const W = 700, H = 420, PAD = 40;

  function project(lat: number, lng: number) {
    const x = PAD + ((lng - minLng) / (maxLng - minLng)) * (W - PAD * 2);
    const y = PAD + ((maxLat - lat) / (maxLat - minLat)) * (H - PAD * 2);
    return { x, y };
  }

  const home = SERVICE_AREAS.find(a => a.isHome)!;
  const { x: hx, y: hy } = project(home.lat, home.lng);

  // When the map comes into view, routes grow out from Flagstaff — nearest
  // towns first — and each town pops in as its route arrives.
  const [svgRef, seen] = useInViewOnce<SVGSVGElement>();
  const t = useTween(seen, 1900);
  const maxMiles = Math.max(...SERVICE_AREAS.map(a => a.miles));
  const arrival = (miles: number) => {
    const local = Math.max(0, Math.min(1, (t - (miles / maxMiles) * 0.55) / 0.4));
    return 1 - Math.pow(1 - local, 3);
  };
  const pop = (done: boolean): React.CSSProperties => ({
    transformBox: 'fill-box', transformOrigin: 'center',
    transform: done ? 'scale(1)' : 'scale(0)', opacity: done ? 1 : 0,
    transition: 'transform .45s cubic-bezier(.34,1.56,.64,1), opacity .2s',
  });

  return (
    <section id="area" className="py-20 md:py-28 bg-dark border-t border-white/5">
      <div className="max-w-7xl mx-auto px-5 md:px-8">
        <div className="text-center mb-10">
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-2">Service Area</div>
          <div className="text-4xl md:text-5xl font-extrabold text-white tracking-tight"><Shine>Flagstaff &amp; Surrounding Communities</Shine></div>
          <div className="text-white/50 text-base mt-3 max-w-xl mx-auto">We serve the greater Flagstaff region. Not sure if you're in range? Just call.</div>
        </div>

        {/* Distance cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-8">
          {SERVICE_AREAS.map(area => {
            const Card = (
              <>
                {area.isHome && <div className="w-2 h-2 bg-red-600 rounded-full mx-auto mb-1.5 animate-pulse" />}
                <div className={`text-xs font-bold ${area.isHome ? 'text-red-400' : 'text-white'}`}>{area.name}</div>
                <div className="text-white/60 text-[11px] mt-0.5">{area.isHome ? 'Home Base' : `~${area.miles} mi`}</div>
              </>
            );
            return area.isHome ? (
              <div key={area.name} className="p-3 text-center border border-red-600 bg-red-600/10">{Card}</div>
            ) : (
              <a key={area.name} href={`/service-area#${area.slug}`} className="p-3 text-center border border-white/10 bg-white/5 hover:border-red-600/50 hover:bg-white/10 transition-colors">{Card}</a>
            );
          })}
        </div>

        <div className="hidden md:block bg-white/5 border border-white/10 p-4 overflow-x-auto">
          <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="svc-map w-full max-w-2xl mx-auto" xmlns="http://www.w3.org/2000/svg">
            {/* Lines from home to each area */}
            {SERVICE_AREAS.filter(a => !a.isHome).map(area => {
              const { x, y } = project(area.lat, area.lng);
              const k = arrival(area.miles);
              return (
                <line key={area.name} x1={hx} y1={hy} x2={hx + (x - hx) * k} y2={hy + (y - hy) * k}
                  stroke={k < 1 ? '#dc2626' : '#dc262660'} strokeWidth="1.5" strokeDasharray="4 4" style={{ transition: 'stroke .6s' }} />
              );
            })}

            {/* Service area nodes */}
            {SERVICE_AREAS.map(area => {
              const { x, y } = project(area.lat, area.lng);
              if (area.isHome) return (
                <g key={area.name}>
                  <circle cx={x} cy={y} r="10" fill="#dc2626" opacity="0.25" />
                  <circle cx={x} cy={y} r="6" fill="#dc2626" />
                  <circle cx={x} cy={y} r="2.5" fill="white" />
                  <text className="map-home" x={x} y={y - 14} textAnchor="middle" fill="#dc2626" fontSize="10" fontFamily="sans-serif" fontWeight="bold">GID Garage</text>
                  <text className="map-town" x={x} y={y - 4} textAnchor="middle" fill="#dc2626" fontSize="9" fontFamily="sans-serif" dy="20">Flagstaff</text>
                </g>
              );
              return (
                <g key={area.name} style={pop(arrival(area.miles) >= 1)}>
                  <circle cx={x} cy={y} r="6" fill="#374151" stroke="#dc262660" strokeWidth="1.5" />
                  <circle cx={x} cy={y} r="3" fill="#9ca3af" />
                  <text className="map-town" x={x} y={y - 12} textAnchor="middle" fill="#9ca3af" fontSize="10" fontFamily="sans-serif">{area.name}</text>
                  <text className="map-town" x={x} y={y + 18} textAnchor="middle" fill="#6b7280" fontSize="9" fontFamily="sans-serif">~{area.miles}mi</text>
                </g>
              );
            })}

            {/* Legend */}
            <g className="map-legend">
              <circle cx={PAD + 8} cy={H - 18} r="5" fill="#dc2626" />
              <text x={PAD + 18} y={H - 14} fill="#dc2626" fontSize="10" fontFamily="sans-serif">GID Garage HQ</text>
              <circle cx={PAD + 120} cy={H - 18} r="4" fill="#374151" stroke="#dc262660" strokeWidth="1.5" />
              <text x={PAD + 130} y={H - 14} fill="#9ca3af" fontSize="10" fontFamily="sans-serif">Service Area</text>
            </g>
          </svg>
        </div>
      </div>
    </section>
  );
}

function BookingSection({ openBooking }: { openBooking: () => void }) {
  return (
    <section id="booking" className="hidden md:block py-20 md:py-28 bg-dark border-t border-white/5">
      <div className="max-w-2xl mx-auto px-5 md:px-8 text-center">
        <div className="text-4xl md:text-5xl font-extrabold text-white tracking-tight mb-4">Book a Visit</div>
        <div className="text-white/50 text-base mb-2">
          Pick a time that works for you, or{' '}
          <a href={`tel:${PHONE}`} className="text-red-500 hover:text-red-400 font-semibold transition-colors underline underline-offset-2">call {PHONE}</a>{' '}
          to chat with us first.
        </div>
        <div className="text-white/60 text-xs mb-8">Mon–Fri 1:30–8 PM · Sat–Sun 5 AM–8 PM</div>
        <button onClick={openBooking} className="btn-primary text-xs px-8 py-4">Book a Visit</button>
      </div>
    </section>
  );
}

// ── FAQ ───────────────────────────────────────────────────────────────────────
const FAQ_ITEMS = [
  { q: 'Do you actually come to me?', a: 'Yes — GID Garage is 100% mobile. Home, work, roadside, wherever your vehicle is, that\'s where we work on it.' },
  { q: 'What areas do you cover?', a: `Flagstaff and the surrounding communities — ${SERVICE_AREAS.filter(a => !a.isHome).map(a => a.name).join(', ')}. Not sure if you're in range? Just call or text — ${PHONE}.` },
  { q: 'How fast can you get to me?', a: 'Next-day appointments are usually available, depending on the schedule. Text us your details and we\'ll give you a real answer, not a runaround.' },
  { q: 'What kind of work do you do?', a: 'Oil changes, brakes, diagnostics, suspension, and most general maintenance and repair. A few specialty jobs — wheel alignments, A/C system work, transmission overhauls, welding — we\'ll point you to a shop that specializes in it, no charge for the honesty.' },
  { q: 'How do I pay?', a: 'Tap-to-pay in person, or a secure payment link sent to your phone — whatever\'s easiest for you.' },
  { q: 'Do I need to be there while you work?', a: 'Not necessarily — as long as we can access the vehicle and get in touch if anything comes up, plenty of customers have us come by while they\'re at work or running errands.' },
];

const FAQ_PHONE = 4; // phones show the top questions; the rest are one tap away
function FAQ() {
  const [open, setOpen] = useState<number | null>(0);
  const [all, setAll] = useState(false);
  return (
    <section id="faq" className="py-20 md:py-28 bg-dark border-t border-white/5">
      <div className="max-w-3xl mx-auto px-5 md:px-8">
        <div className="text-center mb-10">
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-2">FAQ</div>
          <div className="text-4xl md:text-5xl font-extrabold text-white tracking-tight">Common Questions</div>
        </div>
        <div className="space-y-3">
          {FAQ_ITEMS.map((item, i) => (
            <div key={i} className={`bg-white/5 border border-white/10 overflow-hidden ${i >= FAQ_PHONE && !all ? 'max-md:hidden' : ''}`}>
              <button
                onClick={() => setOpen(open === i ? null : i)}
                aria-expanded={open === i}
                className="w-full flex items-center justify-between text-left px-5 py-4"
              >
                <span className="text-white font-semibold text-sm md:text-base pr-4">{item.q}</span>
                <span className={`text-red-500 text-xl flex-shrink-0 transition-transform ${open === i ? 'rotate-45' : ''}`}>+</span>
              </button>
              <div className={`grid transition-[grid-template-rows] duration-300 ease-out ${open === i ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
                <div className="overflow-hidden">
                  <div className={`px-5 pb-4 text-white/60 text-sm leading-relaxed transition-opacity duration-300 ${open === i ? 'opacity-100' : 'opacity-0'}`}>{item.a}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
        {!all && FAQ_ITEMS.length > FAQ_PHONE && (
          <button onClick={() => setAll(true)} className="md:hidden mt-4 w-full border border-white/15 text-white text-sm font-semibold py-3.5 active:bg-white/10">
            {FAQ_ITEMS.length - FAQ_PHONE} more questions
          </button>
        )}
      </div>
    </section>
  );
}

function ContactBar({ openBooking }: { openBooking: () => void }) {
  return (
    <section className="bg-red-600 py-12">
      <div className="max-w-7xl mx-auto px-5 md:px-8 flex flex-col md:flex-row items-center justify-between gap-6 text-center md:text-left">
        <div>
          <div className="text-white text-sm uppercase tracking-widest font-semibold mb-1">Ready to Get Started?</div>
          <h3 className="text-white text-2xl md:text-3xl font-extrabold tracking-tight">We Come to You, Flagstaff.</h3>
        </div>
        <div className="flex flex-col sm:flex-row gap-4">
          <button data-book onClick={openBooking} className="inline-flex items-center justify-center bg-white text-red-600 hover:bg-gray-100 font-bold uppercase tracking-wide text-xs px-8 py-4 transition-colors">Book a Visit</button>
          <a href={`tel:${PHONE}`} className="inline-flex items-center justify-center gap-2 border-2 border-white text-white font-bold px-7 py-3 text-sm uppercase tracking-wide hover:bg-white/10 transition-colors duration-200"><Phone className="w-4 h-4" />{PHONE}</a>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer id="footer" className="bg-dark border-t border-gray-800 py-12">
      <div className="max-w-7xl mx-auto px-5 md:px-8">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-8 mb-8">
          <div>
            <Logo className="h-14 w-auto mb-4" sizes="230px" />
            <div className="text-white/70 text-sm max-w-xs leading-relaxed">Mobile automotive repair and car audio in Flagstaff, AZ. Honest work. Fair prices. We come to you.</div>
            <div className="text-white/50 text-xs mt-2 leading-relaxed">Based in Flagstaff, AZ · Serving Sedona, Munds Park, Parks, Bellemont, Kachina Village, Fort Valley, Doney Park, Winona &amp; Mountainaire</div>
          </div>
          <div className="flex flex-col gap-3">
            <div className="text-white/50 text-xs uppercase tracking-widest font-semibold mb-1">Hours</div>
            <div className="text-white/70 text-sm">Mon–Fri: 1:30 PM – 8:00 PM</div>
            <div className="text-white/70 text-sm">Sat–Sun: 5:00 AM – 8:00 PM</div>
            <div className="border-t border-gray-800 pt-3 mt-1">
              <a href={`tel:${PHONE}`} className="flex items-center gap-3 text-white/70 hover:text-white transition-colors group">
                <Phone className="w-4 h-4 text-red-600 group-hover:scale-110 transition-transform" />
                <span className="text-sm font-medium">{PHONE}</span>
              </a>
              <a href={`mailto:${EMAIL}`} className="flex items-center gap-3 text-white/70 hover:text-white transition-colors group mt-2">
                <Mail className="w-4 h-4 text-red-600 group-hover:scale-110 transition-transform" />
                <span className="text-sm font-medium">{EMAIL}</span>
              </a>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-2.5 md:flex md:flex-col md:gap-2">
            <div className="col-span-2 text-white text-xs uppercase tracking-widest font-semibold mb-1">Quick Links</div>
            {[{ label: 'Services', href: '#services' }, { label: 'Why GID Garage', href: '#why' }, { label: 'Service Area', href: '#area' }, { label: 'Book a Visit', href: '#booking' }].map((l) => (
              <a key={l.label} href={l.href} className="text-white/60 hover:text-white text-sm transition-colors">{l.label}</a>
            ))}
            {SERVICE_PAGES.map(p => <a key={p.path} href={p.path} className="text-white/60 hover:text-white text-sm transition-colors">{p.label}</a>)}
            <a href="/service-area" className="text-white/60 hover:text-white text-sm transition-colors">Areas We Serve</a>
            <a href="/case-studies" className="text-white/60 hover:text-white text-sm transition-colors">Real Jobs</a>
            <a href="/terms" className="text-white/60 hover:text-white text-sm transition-colors">Terms of Service</a>
            <a href="/privacy" className="text-white/60 hover:text-white text-sm transition-colors">Privacy Policy</a>
            <a href="/admin" className="col-span-2 text-gray-400 hover:text-white text-xs transition-colors mt-2">Admin ↗</a>
          </div>
        </div>
        <div className="border-t border-gray-800 pt-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-white/50 text-xs">
          <div>&copy; 2026 GID Garage. All rights reserved.</div>
          <a href="https://www.google.com/preferences/favorites?q=gidgarage.com" target="_blank" rel="noopener" className="hover:text-white transition-colors">Add GID Garage to your Google favorites</a>
          <div>Flagstaff, Arizona</div>
        </div>
      </div>
    </footer>
  );
}

// Phones: slides up once the hero is scrolled past, so the first screen has one
// Book button, not two (owner, 2026-12-30).
function StickyMobileCTA({ openBooking }: { openBooking: () => void }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const hero = document.getElementById('hero');
    if (!hero) { setShow(true); return; }
    const io = new IntersectionObserver(([e]) => setShow(e.intersectionRatio < 0.35), { threshold: [0, 0.35, 1] });
    io.observe(hero);
    return () => io.disconnect();
  }, []);
  return (
    <div className={`md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0f0f0f] border-t border-white/10 flex transition-transform duration-300 ${show ? 'translate-y-0' : 'translate-y-full'}`} style={{ paddingBottom: 'env(safe-area-inset-bottom)' }} aria-hidden={!show}>
      <a href={`tel:${PHONE}`} className="flex-1 flex items-center justify-center gap-2 py-3.5 text-white font-bold text-sm border-r border-white/10 active:bg-white/10">
        <Phone className="w-4 h-4" /> Call
      </a>
      <button data-book onClick={openBooking} className="flex-1 flex items-center justify-center gap-2 py-3.5 bg-red-600 text-white font-bold text-sm active:bg-red-700">
        <MessageCircle className="w-4 h-4" /> Book a Visit
      </button>
    </div>
  );
}

function CancelPage({ bookingId, token }: { bookingId: string; token: string }) {
  const [state, setState] = useState<'verifying' | 'ready' | 'invalid' | 'cancelling' | 'done' | 'error'>('verifying');
  const [booking, setBooking] = useState<any>(null);

  useEffect(() => {
    async function verify() {
      try {
        const { verifyCancelToken } = await import('./BookingWidget');
        const result = await verifyCancelToken(bookingId, token);
        if (!result || !result.valid || !result.booking) { setState('invalid'); return; }
        if (result.booking.status === 'cancelled' || result.booking.job_status === 'CANCELLED') { setState('done'); return; }
        // Work already started/finished: the server refuses, so don't offer the button.
        if (['IN_PROGRESS', 'COMPLETED', 'INVOICED', 'PAID'].includes(result.booking.job_status)) { setState('invalid'); return; }
        setBooking(result.booking);
        setState('ready');
      } catch {
        setState('invalid');
      }
    }
    verify();
  }, [bookingId, token]);

  async function confirmCancel() {
    setState('cancelling');
    try {
      const { deleteLocalBooking, sendCancellationNotification } = await import('./BookingWidget');
      deleteLocalBooking(bookingId);
      const result = await apiPost('cancel', { id: bookingId, token });
      const cancelled = result?.booking ?? booking;
      if (cancelled) await sendCancellationNotification(cancelled);
      setState('done');
    } catch {
      setState('error');
    }
  }

  const dateStr = booking ? new Date(booking.date + 'T12:00:00').toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
  }) : '';

  return (
    <div className="min-h-screen bg-dark flex items-center justify-center px-4">
      <div className="w-full max-w-md text-center">
        <a href="/" className="flex justify-center mb-8">
          <Logo className="h-12 w-auto" sizes="200px" />
        </a>

        {state === 'verifying' && (
          <div className="text-gray-500 text-sm uppercase tracking-wider font-bold">Verifying your link…</div>
        )}

        {state === 'invalid' && (
          <>
            <div className="text-4xl mb-4">⚠️</div>
            <h1 className="text-2xl font-black text-white mb-3">Invalid or Expired Link</h1>
            <div className="text-gray-500 text-sm mb-6">This cancellation link is no longer valid. If you need to cancel, please call us directly.</div>
            <a href={`tel:480-757-0476`} className="btn-primary text-xs px-8 py-4 inline-block">Call Us</a>
          </>
        )}

        {state === 'ready' && booking && (
          <>
            <div className="text-4xl mb-4">📅</div>
            <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-2">Cancel Appointment</div>
            <h1 className="text-2xl font-black text-white mb-6">Are you sure?</h1>
            <div className="bg-gray-900 border border-gray-800 p-5 mb-6 text-left space-y-2">
              <div className="flex justify-between border-b border-gray-800 pb-2">
                <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">Name</span>
                <span className="text-white text-sm">{booking.fname} {booking.lname}</span>
              </div>
              <div className="flex justify-between border-b border-gray-800 pb-2">
                <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">Date</span>
                <span className="text-white text-sm">{dateStr}</span>
              </div>
              <div className="flex justify-between border-b border-gray-800 pb-2">
                <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">Time</span>
                <span className="text-white text-sm">{booking.time}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">Vehicle</span>
                <span className="text-white text-sm">{booking.vehicle}</span>
              </div>
            </div>
            <div className="text-gray-600 text-xs mb-6">Cancellations within 24 hours of your appointment may incur a fee.</div>
            <div className="flex gap-3">
              <a href="/" className="flex-1 border border-gray-700 text-gray-400 hover:border-white hover:text-white text-xs font-bold uppercase tracking-wider py-3 transition-colors text-center">Keep It</a>
              <button onClick={confirmCancel} className="flex-1 bg-red-700 hover:bg-red-600 text-white text-xs font-bold uppercase tracking-wider py-3 transition-colors">Yes, Cancel</button>
            </div>
          </>
        )}

        {state === 'cancelling' && (
          <div className="text-gray-500 text-sm uppercase tracking-wider font-bold">Cancelling your appointment…</div>
        )}

        {state === 'done' && (
          <>
            <div className="text-4xl mb-4">✓</div>
            <h1 className="text-2xl font-black text-white mb-3">Appointment Cancelled</h1>
            <div className="text-gray-500 text-sm mb-6">Your appointment has been cancelled. We've sent a confirmation to your email.</div>
            <a href="/" className="btn-primary text-xs px-8 py-4 inline-block">Back to Site</a>
          </>
        )}

        {state === 'error' && (
          <>
            <div className="text-4xl mb-4">⚠️</div>
            <h1 className="text-2xl font-black text-white mb-3">Something Went Wrong</h1>
            <div className="text-gray-500 text-sm mb-6">We couldn't cancel your appointment. Please call us and we'll take care of it.</div>
            <a href={`tel:480-757-0476`} className="btn-primary text-xs px-8 py-4 inline-block">Call Us</a>
          </>
        )}
      </div>
    </div>
  );
}

function PrivacyPolicyPage() {
  return (
    <div className="bg-dark text-dark min-h-screen font-sans">
      <main className="max-w-3xl mx-auto px-6 py-16">
        <a href="/" className="text-orange-500 text-sm font-bold">← Back to GID Garage</a>
        <h1 className="text-3xl md:text-4xl font-black text-white mt-6 mb-2">Privacy Policy</h1>
        <div className="text-gray-400 text-sm mb-10">Last updated: November 6, 2026</div>

        <div className="space-y-8 text-gray-300 text-sm leading-relaxed">
          <section>
            <h2 className="text-white font-bold text-lg mb-2">1. Who We Are</h2>
            <div>GID Garage ("we," "us," "our") is a mobile mechanic business operated by Echiverri Holdings LLC, serving Flagstaff, Arizona and the surrounding area. This policy explains what information we collect, how we use it, who we share it with, and the choices you have. It applies to gidgarage.com, our booking and admin tools, and any lead forms we run on third-party platforms (including Meta/Facebook/Instagram, Google, and Nextdoor).</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">2. Information We Collect</h2>
            <div className="mb-2">We collect information you provide directly, including:</div>
            <ul className="list-disc pl-5 space-y-1">
              <li>Name, phone number, email address, and service address</li>
              <li>Vehicle information (year, make, model, mileage, and VIN or license plate where provided)</li>
              <li>Details about the issue or service you're requesting</li>
              <li>Payment and billing information (cards are processed by our payment providers, Bluevine and Stripe — see Section 5; we never store full card numbers and keep only details such as the last 4 digits and transaction IDs)</li>
              <li>Photos, video, and audio recordings of you, your vehicle, and the work area and visible exterior of the service location, including from phones, body cameras, and dash cameras (see our <a href="/terms" className="text-orange-500 underline underline-offset-2">Terms of Service</a>, Section 13)</li>
              <li>Diagnostic scan data and other information read from your vehicle during service</li>
              <li>Communications between you and us (texts, emails, calls, and recordings of calls and conversations)</li>
              <li>Reviews, testimonials, and feedback you give us or post publicly</li>
            </ul>
            <div className="mt-2">We also automatically collect limited technical information when you visit our site or interact with our booking tools, such as IP address, browser type, device type, and general usage/error data (see Section 4).</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">3. How We Use Your Information</h2>
            <div className="mb-2">We use your information to:</div>
            <ul className="list-disc pl-5 space-y-1">
              <li>Provide quotes, schedule and perform vehicle services, and process payments</li>
              <li>Contact you about your appointment, estimate, or invoice</li>
              <li>Send appointment reminders, service follow-ups, and review requests</li>
              <li>Maintain records for warranty, accounting, and legal purposes</li>
              <li>Improve our services, train our team, and troubleshoot technical issues</li>
              <li>Document our work and protect our business, including for safety, insurance, payment disputes, and legal claims</li>
              <li>Advertise our business, including publishing photos, video, audio, testimonials, and job write-ups as described in Section 13 of our <a href="/terms" className="text-orange-500 underline underline-offset-2">Terms of Service</a>, where you can also read how to opt out</li>
            </ul>
            <div className="mt-2">We do not sell your personal information. We do not send you promotional text messages without your separate permission.</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">4. Cookies, Tracking & Analytics</h2>
            <div className="mb-2"><strong className="text-white">Website analytics (Microsoft Clarity).</strong> On our public marketing pages (the home page, service pages, service area, case studies, and policy pages), we use Microsoft Clarity to understand how visitors use the site and improve it. Clarity captures how you use those pages, such as clicks, scrolling, mouse movement, and page views, through first- and third-party cookies and similar technologies, and may create session replays and heatmaps. Text you type into our booking and quote forms is masked so it is not recorded. This data is processed by Microsoft; see the <a href="https://privacy.microsoft.com/privacystatement" target="_blank" rel="noopener noreferrer" className="text-orange-500 underline underline-offset-2">Microsoft Privacy Statement</a>. Clarity is not used on estimate, invoice, payment, or admin pages. You can block or delete these cookies in your browser settings, or use a browser extension that blocks analytics scripts, without affecting your ability to book.</div>
            <div className="mb-2">We do not use advertising trackers on gidgarage.com: there is no Meta Pixel or Google Analytics, and we do not build advertising profiles of visitors or sell visitor data. Otherwise we use only what the site needs to work: Cloudflare may set security cookies to protect the site from abuse, your browser may store small settings locally (for example, a booking form you started), and Sentry receives technical error reports so we can fix bugs.</div>
            <div>When you electronically sign an estimate, we record your device's IP address (looked up through the ipify service) along with your signature and the time, as evidence of your approval. If you respond to one of our ads on Meta (Facebook/Instagram), Google, or Nextdoor, that platform's own privacy policy and tracking apply on its site and lead forms. If we add other analytics or advertising tracking to our website, we will update this policy first.</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">5. Third Parties We Work With</h2>
            <div className="mb-2">We use trusted service providers to operate our business. Each only receives the information needed to perform its function:</div>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong className="text-white">Stripe</strong> — card payment processing and card storage (we do not store full card numbers ourselves)</li>
              <li><strong className="text-white">Bluevine</strong> — our business bank account and the payment links on our invoices (Bluevine processes those payments, including card and Apple Pay details)</li>
              <li><strong className="text-white">Microsoft (Clarity)</strong> — website usage analytics on our public pages (see Section 4)</li>
              <li><strong className="text-white">Supabase</strong> — secure database hosting for booking and job records</li>
              <li><strong className="text-white">Cloudflare</strong> — website hosting, security, and photo/file storage (R2)</li>
              <li><strong className="text-white">Sentry</strong> — technical error monitoring (no personal data used for advertising)</li>
              <li><strong className="text-white">Zoho (Mail and Books) / Brevo</strong> — our email inbox, sending transactional emails (booking confirmations, receipts, notifications), and bookkeeping</li>
              <li><strong className="text-white">Google</strong> — Google Voice for our business calls and texts; Google Maps services to calculate driving distance to your service address; and our Google Business Profile, where you can choose to leave a review</li>
              <li><strong className="text-white">Anthropic (Claude AI)</strong> — powers our internal business assistant (see "AI tools" below)</li>
              <li><strong className="text-white">Deepgram and Cartesia</strong> — speech-to-text and text-to-speech for our internal voice assistant, which can include customer names and job details the owner speaks</li>
              <li><strong className="text-white">Telegram</strong> — private reminders and job notifications sent to the owner, which can include your name and appointment details</li>
              <li><strong className="text-white">NHTSA (U.S. Department of Transportation)</strong> — decoding a vehicle VIN to its year, make, model, and engine (the VIN only)</li>
              <li><strong className="text-white">CarAPI and FaxVIN</strong> — looking up a vehicle's year, make, model, and VIN from its license plate (the plate and state only, not your name or contact details)</li>
              <li><strong className="text-white">Meta, Google, Nextdoor</strong> — advertising platforms, when you submit a lead form or message us through them</li>
            </ul>
            <div className="mt-3 mb-1"><strong className="text-white">AI tools.</strong> We use an AI assistant (Claude, by Anthropic) inside our own admin tools to help run the business, for example to summarize a job from its notes, parts, and payments, look up records, or draft a reply for the owner to review. To do that, details from your job and messages (such as your name, vehicle, the work requested, and job notes) are sent to Anthropic for processing. Job summaries are written without your address, phone number, or email. The AI only acts when the owner asks it to and does not make decisions about you on its own. Before the AI records a payment or sends you an email or message, the owner confirms it.</div>
            <div className="mt-2">These providers are contractually or by policy restricted from using your data for their own purposes beyond providing their service to us. We do not sell or rent your information to marketers or data brokers.</div>
            <div className="mt-2"><strong className="text-white">Other disclosures.</strong> We may also share information with our employees and contractors who work on your job; with suppliers when ordering parts; with our accountants, lawyers, and insurers; with payment providers to respond to a payment dispute; with government authorities or others when required by law or needed to protect our rights, safety, or property; and with a buyer or successor if the business is sold or transferred. Content we publish for marketing appears on our website and on social media and advertising platforms, where those platforms' own policies apply.</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">6. How We Contact You</h2>
            <div>By providing your phone number or email, you consent to be contacted by GID Garage via phone call, text message (SMS), or email regarding your service request, appointment, quote, invoice, or related follow-up. These are service messages about your job; we do not send promotional text messages without your separate permission. <strong className="text-white">Message and data rates may apply. Message frequency varies. Reply STOP to a text at any time to opt out of SMS messages, or contact us using the information in Section 12.</strong> Opting out of texts will not affect your ability to receive service — you can still reach us or be reached by phone or email.</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">7. Data Retention</h2>
            <div>We retain customer and job information for as long as needed to provide our services, comply with tax and legal recordkeeping obligations (typically at least the period required by Arizona state law), maintain warranty history, and protect against claims. Photos, video, and audio may be kept as long as they remain useful for those purposes or for marketing as described in our Terms of Service. You may request earlier deletion of non-essential records at any time (see Section 9).</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">8. Data Security</h2>
            <div>We use industry-standard measures to protect your information, including encrypted connections (HTTPS), restricted admin access behind authentication, and secure third-party processors for payments (Stripe) and data storage (Supabase, Cloudflare). No method of transmission or storage is 100% secure, but we work to protect your data appropriately for a small business handling personal and payment information.</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">9. Your Rights & Choices</h2>
            <div className="mb-2">Depending on where you live, you may have rights to access, correct, delete, or limit use of your personal information (for example, under the California Consumer Privacy Act if you are a California resident). To exercise any of these rights, contact us using the information below. We will respond within a reasonable time and will not discriminate against you for exercising these rights.</div>
            <div>You may also opt out of marketing/promotional texts or emails at any time — this will not affect your ability to book or receive service from us.</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">10. Children's Privacy</h2>
            <div>Our services are intended for adults (18+) seeking vehicle repair services. We do not knowingly collect personal information from children.</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">11. Changes to This Policy</h2>
            <div>We may update this policy from time to time to reflect changes in our practices or legal requirements. The "Last updated" date at the top of this page will reflect the most recent revision.</div>
          </section>

          <section>
            <h2 className="text-white font-bold text-lg mb-2">12. Contact Us</h2>
            <div>Questions about this policy, or want your information corrected or removed? Contact us at <a href="mailto:info@gidgarage.com" className="text-orange-500 underline underline-offset-2">info@gidgarage.com</a> or call or text 480-757-0476. Use of our services is also governed by our <a href="/terms" className="text-orange-500 underline underline-offset-2">Terms of Service</a>.</div>
          </section>
        </div>
      </main>
    </div>
  );
}

// Terms of Service. Fees, warranty and venue match the terms customers sign on
// every estimate (shared/estimate-terms.js); the signed estimate wins on conflict.
function TermsOfServicePage() {
  // Invoices link to /terms#warranty; the section only exists once React renders.
  useEffect(() => { if (location.hash) document.querySelector(location.hash)?.scrollIntoView(); }, []);
  const h2 = 'text-white font-bold text-lg mb-2';
  const strong = 'text-white';
  const link = 'text-orange-500 underline underline-offset-2';
  return (
    <div className="bg-dark text-dark min-h-screen font-sans">
      <main className="max-w-3xl mx-auto px-6 py-16">
        <a href="/" className="text-orange-500 text-sm font-bold">← Back to GID Garage</a>
        <h1 className="text-3xl md:text-4xl font-black text-white mt-6 mb-2">Terms of Service</h1>
        <div className="text-gray-400 text-sm mb-10">Last updated: November 6, 2026</div>

        <div className="space-y-8 text-gray-300 text-sm leading-relaxed">
          <section>
            <h2 className={h2}>1. Agreement to These Terms</h2>
            <div className="mb-2">These Terms of Service ("Terms") are a binding agreement between you and Echiverri Holdings LLC, doing business as GID Garage ("GID Garage," "we," "us," "our"), a mobile mechanic business serving Flagstaff, Arizona and the surrounding area. They apply when you use gidgarage.com, request a quote, book an appointment, sign an estimate, pay an invoice, or receive any service from us.</div>
            <div>By doing any of those things, you agree to these Terms and to our <a href="/privacy" className={link}>Privacy Policy</a>. If you do not agree, please do not use our website or services. <strong className={strong}>If these Terms conflict with an estimate you sign, the signed estimate controls for that job.</strong></div>
          </section>

          <section>
            <h2 className={h2}>2. Eligibility and Authority Over the Vehicle</h2>
            <div>You must be at least 18 years old to book or authorize service. By requesting service, you confirm that you own the vehicle or are authorized by its owner to request and approve repairs, and that you have permission to have the work done at the service location (for example, from a landlord, HOA, employer, or property owner). You are responsible for any fees, fines, or claims resulting from work performed at a location where it is not permitted.</div>
          </section>

          <section>
            <h2 className={h2}>3. Quotes, Estimates, and Approval of Work</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>Prices shown on our website (including "starting at" prices) and quotes given before we inspect the vehicle are estimates only and may change based on your vehicle's actual condition, parts pricing, and availability.</li>
              <li>The price for a job is the amount on the estimate you approve. <strong className={strong}>We will not perform work beyond the approved estimate without your approval.</strong> If we find additional needed work, we will contact you first; if we cannot reach you, we may pause the job until we do.</li>
              <li>Diagnostic results and recommendations, including "next visit" recommendations, are covered in Section 7.</li>
              <li>Recall information we show comes from public U.S. government (NHTSA) data and is provided for your convenience only. Confirm open recalls with a dealer.</li>
            </ul>
          </section>

          <section>
            <h2 className={h2}>4. Appointments and Your Responsibilities</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>Appointment times may be adjusted, and we will contact you to confirm details.</li>
              <li>The vehicle must be accessible at the scheduled time, on a flat, stable surface with enough room to work safely, and you must provide keys and any needed access (gate codes, parking permission).</li>
              <li>Please remove valuables from the vehicle. We are not responsible for personal items left inside.</li>
              <li>Keep children, pets, and bystanders away from the work area while we work.</li>
              <li>We may decline, stop, or reschedule work if conditions are unsafe (for example, extreme weather, poor lighting, unstable ground, or an unsafe environment). If we arrive and cannot safely or lawfully work, a trip fee may apply.</li>
              <li>You authorize us to operate the vehicle as needed to perform and verify the service, including short test drives.</li>
              <li>Work may be performed by GID Garage's owner, employees, or independent contractors.</li>
              <li>We may decline or end service for any lawful reason. If we end a job early, you pay only for work completed and parts already purchased for it.</li>
              <li>Parts we remove are disposed of or recycled, and any core or scrap value belongs to us, unless your estimate says otherwise or you ask to keep them before work begins.</li>
            </ul>
          </section>

          <section>
            <h2 className={h2}>5. Payment</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong className={strong}>Payment is due in full when the work is completed</strong>, unless we agree otherwise in writing. Payments are made through the payment link on your invoice or another method we accept. Payment processors (such as Bluevine or Stripe) handle card details; we do not store full card numbers.</li>
              <li>For jobs that require special-order parts, we may require a deposit before ordering. Deposits for parts are non-refundable once the parts are ordered.</li>
              <li>If you choose to give us a card to keep on file, you authorize us to charge it for the agreed amount when the job is complete. We will tell you the final amount before charging it.</li>
              <li>Returned payments, and chargebacks or disputed charges for work that was performed, are subject to a $35 processing fee. Unpaid balances may be referred for collection, and you agree to pay reasonable collection costs and attorney's fees to the extent permitted by Arizona law.</li>
              <li>Applicable sales tax is added to taxable parts and services as shown on your estimate and invoice.</li>
            </ul>
          </section>

          <section>
            <h2 className={h2}>6. Cancellations, Rescheduling, and No-Shows</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>Please cancel or reschedule at least 24 hours before your appointment by calling or texting 480-757-0476 or using the cancellation link in your confirmation.</li>
              <li>Late cancellations (less than 24 hours' notice) and no-shows may be subject to a cancellation fee of up to 50% of the quoted service cost, to cover technician time, travel, and the reserved appointment.</li>
              <li>If parts were already ordered or purchased for your job, you are responsible for their cost, especially special-order or non-returnable parts.</li>
              <li>We may cancel or reschedule an appointment because of weather, safety, parts availability, illness, or other circumstances outside our control. If we cancel, you will not be charged a cancellation fee.</li>
            </ul>
          </section>

          <section id="warranty">
            <h2 className={h2}>7. 30-Day Limited Workmanship Warranty</h2>
            <div className="space-y-5">
              {WARRANTY_POLICY.map(part => (
                <div key={part.title}>
                  <h3 className="text-white font-semibold mb-1">{part.title}</h3>
                  {part.intro && <div className="mb-1">{part.intro}</div>}
                  <ul className="list-disc pl-5 space-y-1">{part.items.map(item => <li key={item}>{item}</li>)}</ul>
                  {part.outro && <div className="mt-1">{part.outro}</div>}
                </div>
              ))}
              <div className="uppercase text-white">{WARRANTY_DISCLAIMER}</div>
            </div>
          </section>

          <section>
            <h2 className={h2}>8. {OLDER_VEHICLES.title}</h2>
            <div className="mb-1">{OLDER_VEHICLES.intro}</div>
            <ul className="list-disc pl-5 space-y-1 mb-2">{OLDER_VEHICLES.examples.map(item => <li key={item}>{item}</li>)}</ul>
            <ul className="list-disc pl-5 space-y-1">
              {OLDER_VEHICLES.notes.map(item => <li key={item}>{item}</li>)}
              <li>We dispose of used fluids and parts responsibly under local rules. We are not responsible for fluid stains or contamination that existed before our visit, and we take reasonable care to protect your property during the job.</li>
            </ul>
          </section>

          <section>
            <h2 className={h2}>9. Limitation of Liability</h2>
            <div className="uppercase text-white mb-2">To the fullest extent permitted by law, and except as stated in the next paragraph, GID Garage will not be liable for any indirect, incidental, special, consequential, or punitive damages, including loss of use of the vehicle, rental or towing costs, lost wages or profits, or inconvenience, arising from our services or this website. Our total liability for any claim relating to a job is limited to the amount you paid us for that job.</div>
            <div>These limits do not apply to bodily injury, or to gross negligence, willful misconduct, fraud, or any other liability or consumer right that cannot be limited or waived under applicable law. If any part of this section cannot be enforced, the rest applies to the extent the law allows.</div>
          </section>

          <section>
            <h2 className={h2}>10. Your Responsibility for Information You Give Us</h2>
            <div>You agree that the information you provide (including your identity, authority over the vehicle, permission to work at the service location, and the vehicle's known problems) is accurate. To the extent permitted by law, you agree to indemnify and hold GID Garage harmless from claims, losses, and costs, including reasonable attorney's fees, arising from false information you provided or from your violation of these Terms.</div>
          </section>

          <section>
            <h2 className={h2}>11. Electronic Signatures and Records</h2>
            <div>You agree that estimates, authorizations, invoices, and receipts may be provided and signed electronically, and that your electronic signature (including your typed name) has the same legal effect as a handwritten signature under the federal E-SIGN Act and the Arizona Electronic Transactions Act. When you sign, we record your name, the date and time, and your device's IP address as evidence of your approval. You may request a copy of any signed document at any time.</div>
          </section>

          <section>
            <h2 className={h2}>12. Communications</h2>
            <div>By giving us your phone number or email, you agree that we may contact you by call, text message, or email about your quote, appointment, estimate, invoice, warranty, or follow-up (including a request to review our service). Message and data rates may apply; message frequency varies. Reply STOP to opt out of texts at any time. See our <a href="/privacy" className={link}>Privacy Policy</a> for details.</div>
          </section>

          <section>
            <h2 className={h2}>13. Photos, Video, Audio, and Testimonials</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong className={strong}>Consent to recording.</strong> You consent to GID Garage photographing, filming, and recording audio of you, your vehicle, and the work area and visible exterior of the service location (including driveways, garages, and parking areas) before, during, and after service, using phones, body cameras, dash cameras, or similar devices. You also consent to us recording our conversations and phone calls with you.</li>
              <li><strong className={strong}>Records and evidence.</strong> We may keep and use these recordings for job records, warranty, safety, training, quality control, payment disputes, insurance claims, and legal evidence, and may share them with our insurers, lawyers, payment providers, and government authorities for those purposes. Recording for these purposes is part of how we provide service. If you do not want it, tell us before work begins, and we may decline the job.</li>
              <li><strong className={strong}>Marketing license.</strong> You grant GID Garage a non-exclusive, perpetual, worldwide, royalty-free license to use, edit, and publish those photos, videos, and recordings, including your image and voice, in advertising, on our website, and on social media, without payment to you. GID Garage owns the photos, videos, and recordings it makes.</li>
              <li><strong className={strong}>What we will not do.</strong> We will not record inside private living areas of a home (such as bedrooms and bathrooms). Without your separate permission, we will not publish your full name, address or house number, phone number, email, license plate, or VIN, or images of minors. We will not present you as endorsing something you did not endorse.</li>
              <li><strong className={strong}>Opting out of marketing use.</strong> To opt out, tell us in writing before work begins, and we will not use your recordings for marketing. If you ask later, we will stop new uses and make reasonable efforts to remove the content from channels we control, but we cannot recall anything already published or shared by others.</li>
              <li><strong className={strong}>Other people.</strong> Your consent covers you. Please let anyone else who will be at the service location know that we may record. Anyone else can tell us they do not want to be recorded, and we will not use their image or voice for marketing without their own permission.</li>
              <li><strong className={strong}>Reviews and testimonials.</strong> You grant us a non-exclusive license to quote and share reviews and testimonials you give us or post publicly about GID Garage, accurately and with your first name and last initial. <strong className={strong}>Nothing in these Terms limits your right to post an honest review or to speak about your experience with us, good or bad.</strong></li>
              <li><strong className={strong}>Job write-ups.</strong> We may publish case studies and examples describing the vehicle, symptoms, work performed, and results, without your full name or contact details.</li>
            </ul>
          </section>

          <section>
            <h2 className={h2}>14. Use of Our Website</h2>
            <div>You agree not to misuse the website, including by submitting false bookings, attempting to access admin areas or other customers' information, interfering with the site's operation, or scraping it with automated tools. Website content (text, photos, logos) belongs to GID Garage and may not be copied for commercial use without permission. We may change, suspend, or discontinue any part of the website, and prices and service offerings may change at any time without notice.</div>
          </section>

          <section>
            <h2 className={h2}>15. Disputes and Governing Law</h2>
            <div className="mb-2">If you have a concern about our work or a charge, please contact us first at 480-757-0476 or <a href="mailto:info@gidgarage.com" className={link}>info@gidgarage.com</a>. Most issues can be resolved quickly and informally, and, to the extent permitted by law, you agree to give us 30 days to try to resolve a dispute before starting a legal proceeding or a payment dispute with your card issuer. This does not limit any legal right you have that cannot be waived.</div>
            <div>These Terms and any dispute relating to our services or this website are governed by the laws of the State of Arizona, without regard to its conflict-of-law rules. Any legal proceeding will be brought in the courts located in Coconino County, Arizona (including the justice court for small claims), and you and we consent to that venue.</div>
            <div className="mt-2">To the extent permitted by law, any claim relating to our services, other than a claim for bodily injury, must be filed within one year after the date of the service.</div>
          </section>

          <section>
            <h2 className={h2}>16. General Terms</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong className={strong}>Whole agreement.</strong> These Terms, our Privacy Policy, and any estimate you sign are the entire agreement between you and us about our services.</li>
              <li><strong className={strong}>Severability.</strong> If any part of these Terms is found unenforceable, it will be enforced to the maximum extent allowed and the rest of the Terms remain in effect.</li>
              <li><strong className={strong}>Transfer.</strong> We may transfer these Terms and the rights in them, including the rights in Section 13, to a successor or buyer of the business. You may not transfer them without our written agreement.</li>
              <li><strong className={strong}>Survival.</strong> Sections on payment, warranty, liability, recordings, and disputes continue to apply after your job is finished.</li>
              <li><strong className={strong}>No waiver.</strong> If we do not enforce a provision, that is not a waiver of our right to enforce it later.</li>
              <li><strong className={strong}>Events beyond our control.</strong> We are not responsible for delays or failures caused by weather, parts shortages, supplier delays, illness, accidents, road closures, or other events beyond our reasonable control.</li>
              <li><strong className={strong}>Changes.</strong> We may update these Terms from time to time. The version posted here, with its "Last updated" date, applies to services booked after that date. The terms in effect when you sign an estimate apply to that job.</li>
            </ul>
          </section>

          <section>
            <h2 className={h2}>17. Contact Us</h2>
            <div>GID Garage (Echiverri Holdings LLC) · Flagstaff, Arizona · Call or text <a href="tel:4807570476" className={link}>480-757-0476</a> · <a href="mailto:info@gidgarage.com" className={link}>info@gidgarage.com</a></div>
          </section>
        </div>
      </main>
    </div>
  );
}

export default function App() {
  const [bookingServiceId, setBookingServiceId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(window.location.pathname === '/bookings');

  const params = new URLSearchParams(window.location.search);
  const cancelId = params.get('cancel');
  const cancelToken = params.get('token');
  const isAdmin = window.location.pathname === '/admin' || window.location.hash === '#admin';
  const isJarvis = window.location.pathname === '/jarvis';
  // The tech phone app — under /jarvis so Cloudflare Access protects it.
  const isTech = window.location.pathname.replace(/\/+$/, '') === '/jarvis/tech';
  // Josh's live call transcript — also under /jarvis.
  const isLiveCall = window.location.pathname.replace(/\/+$/, '') === '/jarvis/phone';
  // Case Studies tool: draft, preview and publish real jobs (owner, 2026-12-18).
  const isCaseStudio = window.location.pathname.replace(/\/+$/, '') === '/jarvis/case-studies';
  const isPromptGenerator = window.location.pathname === '/prompt';
  const isHelperPay = window.location.pathname.replace(/\/+$/, '') === '/admin/pay';
  const isEstimate = window.location.pathname === '/estimate';
  const isInvoice = window.location.pathname === '/invoice';
  const isInspection = window.location.pathname === '/inspection';
  const isPPI = window.location.pathname === '/ppi';
  const isGames = window.location.pathname === '/games';
  const isGameRedeem = window.location.pathname === '/game-redeem';
  const isServiceArea = window.location.pathname === '/service-area' || window.location.pathname.startsWith('/service-area/');
  const servicePage = pageForPath(window.location.pathname);
  const caseStudy = caseStudyForPath(window.location.pathname);
  const isCaseStudies = window.location.pathname.replace(/\/+$/, '') === '/case-studies';
  const isPrivacy = window.location.pathname === '/privacy';
  const isTerms = window.location.pathname.replace(/\/+$/, '') === '/terms';
  const isReview = window.location.pathname === '/review';

  // Lenis is a marketing-site polish feature — never touch admin, ops
  // (estimate/invoice/PPI), games, or the cancel flow.
  const isAdminOrOps = isAdmin || isHelperPay || isJarvis || isTech || isLiveCall || isCaseStudio || isEstimate || isInvoice || isInspection || isPPI || isGames || isGameRedeem || (!!cancelId && !!cancelToken);
  useSmoothScroll(!isAdminOrOps);

  // Utility/account pages (quotes, invoices, games, cancellations, admin) aren't
  // content pages — indexing them creates thin/duplicate results that dilute
  // the pages we actually want ranking. Keep home, service-area, and privacy indexable.
  useEffect(() => {
    const shouldNoindex = isEstimate || isInvoice || isInspection || isTech || isLiveCall || isCaseStudio || isHelperPay || isPPI || isGames || isGameRedeem || isReview || isAdmin || isJarvis || isPromptGenerator || (!!cancelId && !!cancelToken);
    let meta = document.querySelector('meta[name="robots"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'robots');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', shouldNoindex ? 'noindex, nofollow' : 'index, follow');
  }, [isEstimate, isInvoice, isInspection, isTech, isLiveCall, isCaseStudio, isHelperPay, isPPI, isGames, isGameRedeem, isReview, isAdmin, isJarvis, isPromptGenerator, cancelId, cancelToken]);

  function handleBookService(id: string) {
    setBookingServiceId(id);
    setModalOpen(true);
  }

  function openBooking() {
    setBookingServiceId(null);
    setModalOpen(true);
  }

  if (isAdmin) return <Suspense fallback={null}><AdminSchedule /></Suspense>;
  if (isHelperPay) return <Suspense fallback={null}><HelperPayPage /></Suspense>;
  if (isJarvis) return <Suspense fallback={null}><JarvisPage /></Suspense>;
  if (isPromptGenerator) return <Suspense fallback={null}><PromptGenerator /></Suspense>;
  if (isEstimate) return <Suspense fallback={null}><EstimatePage /></Suspense>;
  if (isTech) return <Suspense fallback={null}><TechApp /></Suspense>;
  if (isLiveCall) return <Suspense fallback={null}><LiveCall /></Suspense>;
  if (isCaseStudio) return <Suspense fallback={null}><CaseStudyStudio /></Suspense>;
  if (isInvoice) return <Suspense fallback={null}><InvoicePage /></Suspense>;
  if (isInspection) return <Suspense fallback={null}><InspectionPage /></Suspense>;
  if (isPPI) return <Suspense fallback={null}><PPIPage /></Suspense>;
  if (isGames) return <Suspense fallback={null}><GamesPage /></Suspense>;
  if (isGameRedeem) return <GameRedeem />;
  if (isServiceArea) return <Suspense fallback={null}><AreasPage /></Suspense>;
  if (servicePage) return <Suspense fallback={null}><ServicePage page={servicePage} /></Suspense>;
  if (caseStudy) return <Suspense fallback={null}><CaseStudyPage cs={caseStudy} /></Suspense>;
  if (isCaseStudies) return <Suspense fallback={null}><CaseStudiesIndex /></Suspense>;
  if (isPrivacy) return <PrivacyPolicyPage />;
  if (isTerms) return <TermsOfServicePage />;
  if (isReview) return <ReviewRedirect />;
  if (cancelId && cancelToken) return <CancelPage bookingId={cancelId} token={cancelToken} />;

  return (
    <div className="public-site bg-dark text-dark min-h-screen font-sans pb-16 md:pb-0">
      <div className="grain-overlay" />
      <Nav openBooking={openBooking} />
      <Hero openBooking={openBooking} />
      <MobileReviewStrip openBooking={openBooking} />
      <MissionStatement />
      <QuickQuoteForm />
      <Services onBookService={handleBookService} />
      <ServiceMarquee />
      <AutoRepair />
      <FourBeats />
      <WhyUs />
      <PhotoWipe src="/photos/susp-crv-struts.webp" alt="Old and new struts side by side" line="Old part out. New part in." />
      <RealJobsStrip />
      <StatsBar />
      <BeforeAfterSlider />
      <GoogleReviewsSection />
      <ServiceMap />
      <BookingSection openBooking={openBooking} />
      <FAQ />
      <ContactBar openBooking={openBooking} />
      <Footer />
      {!modalOpen && <StickyMobileCTA openBooking={openBooking} />}
      <Tach />
      <BookSparks />
      {modalOpen && (
        <Suspense fallback={null}>
          <BookingWidget
            autoOpen
            preselectedService={bookingServiceId ?? undefined}
            onClose={() => { setModalOpen(false); setBookingServiceId(null); }}
          />
        </Suspense>
      )}
    </div>
  );
}
