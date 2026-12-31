// ── GID GARAGE JOB OPS ──────────────────────────────────────────────────────
// Drop this file into src/ alongside BookingWidget.tsx
// In App.tsx, add the EstimatePage route and Jobs tab to AdminSchedule
// ────────────────────────────────────────────────────────────────────────────

import { VocabularySettings } from './VocabularySettings';
import { JobAISummary } from './JobAISummary';
import { useState, useEffect, useRef, useMemo, Fragment } from 'react';
import type { PointerEvent as RPointerEvent, KeyboardEvent as RKeyboardEvent } from 'react';
import { decodeVin, cleanVin, cleanPlate, vinCheckDigitOk } from './vinDecode';
import { resolvePeriodWindow, collectedRevenue, netProfit, laborPaid, cardRevenue, ownerTakeHome, jobContribution, moneyEntriesForJob, jobFromRow, phoenixDateParts, phoenixYmd } from '../shared/business-metrics.js';
import { lineQty, lineRate, linePrice, withLine, lineText, withCost, withType, isCostLine, lineCost, PARTS_MARKUP } from '../shared/line-items.js';
import { isAwaitingPayment, isCancelled, statusChangeFields } from '../shared/business-rules.js';
import { ratesForDate } from '../shared/mileage.js';
import { ESTIMATE_TERMS_CORE, ESTIMATE_TERMS_EXTENDED, estimateTermsFor } from '../shared/estimate-terms.js';
import { DIAGNOSTIC_SHORT, WARRANTY_SHORT } from '../shared/warranty-policy.js';
import { NextVisitCheck } from './nextVisit/NextVisitCheck';
import { useDocViewer, DocViewerModal } from './DocViewer';
import { NextVisitInvoice, NextVisitReport } from './nextVisit/NextVisitPublic';
import { ChecklistSettings } from './nextVisit/ChecklistSettings';
import type { NextVisit } from '../shared/next-visit.js';
import { slotMinutes } from '../shared/booking-slots.js';
import { ScheduleDayPicker } from './ScheduleDayPicker';
import { toast, collapseThen } from './toast';

// Emails now sent server-side — BREVO_API_KEY removed from client bundle
const STRIPE_PK = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string;

const R2 = (import.meta.env.VITE_R2_PUBLIC_URL as string | undefined)?.replace(/\/$/, '') ?? '';
function img(filename: string) { return R2 ? `${R2}/${filename}` : `/${filename}`; }

// Vehicle mileage is stored as a raw digit string (e.g. "98000") — this
// adds thousands separators for display only: "98000" -> "98,000".
function fmtMileage(m: string | number | null | undefined): string {
  if (m === null || m === undefined || m === '') return '';
  const n = Number(String(m).replace(/[^0-9]/g, ''));
  return Number.isFinite(n) ? n.toLocaleString() : String(m);
}

// Phone numbers are stored as raw digits (e.g. "4807570476") — this
// formats a 10-digit US number for display as "(480)-757-0476". Anything
// that isn't a clean 10-digit number (extensions, partial input, etc.)
// is returned unchanged rather than mangled.
function fmtPhone(p: string | null | undefined): string {
  if (!p) return '';
  const digits = p.replace(/[^0-9]/g, '');
  if (digits.length === 10) return `(${digits.slice(0, 3)})-${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (digits.length === 11 && digits[0] === '1') return `(${digits.slice(1, 4)})-${digits.slice(4, 7)}-${digits.slice(7)}`;
  return p;
}

// ── In-app document/image viewer ─────────────────────────────────────────
// Photos/scans/receipts used to open via <a target="_blank">, which counts
// as a real navigation. On mobile home-screen installs (and some desktop
// back gestures) that navigation replaces the current page instead of
// opening a true new tab, so swiping/clicking "back" lands on the very
// first history entry — the admin job list — instead of returning into
// the job panel. Viewing inline means no navigation ever happens, so
// back/swipe-back just closes the viewer and you're still on the job.
// Click-to-copy value — copies text to clipboard and flashes a
// "Copied!" confirmation for a moment. Falls back to a manual
// textarea-select copy if the async Clipboard API isn't available.
function CopyableField({ value, className }: { value: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function handleCopy() {
    if (!value) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
      } else {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus(); ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1400);
    } catch { /* clipboard denied — silently ignore */ }
  }

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  return (
    <button
      type="button"
      onClick={handleCopy}
      title="Click to copy"
      className={`no-print relative inline-flex items-center gap-1.5 text-left hover:text-red-400 transition-colors cursor-pointer group ${className || ''}`}
    >
      <span>{value}</span>
      <span className={`text-xs transition-opacity ${copied ? 'opacity-100 text-emerald-400' : 'opacity-0 group-hover:opacity-60'}`}>
        {copied ? '✓' : '⧉'}
      </span>
      {copied && (
        <span className="absolute -top-6 left-0 bg-emerald-900/90 border border-emerald-700 text-emerald-300 text-xs font-bold uppercase tracking-wider px-2 py-1 whitespace-nowrap animate-[fadeIn_0.15s_ease-out]">
          Copied to clipboard
        </span>
      )}
    </button>
  );
}

const lineMoney = (n: number) => (n === 0 ? 'FREE' : n < 0 ? `-$${Math.abs(n).toFixed(2)}` : `$${n.toFixed(2)}`);
// Customer-facing line: item, qty, unit price, line total, all one size. Labor is one
// price (hours are never shown), so it reads qty 1 at its total.
function LineHead({ pad = 'px-4' }: { pad?: string }) {
  return (
    <div className={`flex gap-2 ${pad} pt-1 pb-1 text-gray-600 text-xs font-bold uppercase tracking-widest`}>
      <span className="flex-1">Item</span><span className="w-8 text-center">Qty</span><span className="w-20 text-right">Each</span><span className="w-24 text-right">Total</span>
    </div>
  );
}
function LineRow({ item, pad = 'px-4 py-2' }: { item: LineItem; pad?: string }) {
  const labor = item.type === 'labor';
  const q = labor ? 1 : lineQty(item);
  const each = labor ? item.amount : lineRate(item);
  return (
    <div className={`flex items-baseline gap-2 ${pad}`}>
      <span className="flex-1 min-w-0 break-words text-gray-300 text-sm">{item.label}</span>
      <span className="w-8 text-center text-gray-400 text-sm tabular-nums flex-shrink-0">{q}</span>
      <span className="w-20 text-right text-gray-400 text-sm font-mono flex-shrink-0 whitespace-nowrap">{lineMoney(each)}</span>
      <span className={`w-24 text-right text-sm font-mono font-bold flex-shrink-0 whitespace-nowrap ${item.amount === 0 ? 'text-gray-600' : 'text-white'}`}>{lineMoney(item.amount)}</span>
    </div>
  );
}

// Reorder estimate lines by dragging the ☰ handle (pointer events, so a finger works
// on a phone), or with the arrow keys when the handle has focus.
function useLineReorder(setItems: (f: (prev: LineItem[]) => LineItem[]) => void) {
  const [dragId, setDragId] = useState<string | null>(null);
  const move = (id: string, to: (from: number, len: number) => number) => setItems(prev => {
    const from = prev.findIndex(x => x.id === id);
    const t = from < 0 ? -1 : to(from, prev.length);
    if (from < 0 || t < 0 || t >= prev.length || t === from) return prev;
    const next = [...prev];
    const [m] = next.splice(from, 1);
    next.splice(t, 0, m);
    return next;
  });
  const handle = (id: string) => ({
    'aria-label': 'Drag to reorder (or use the arrow keys)',
    title: 'Drag to reorder',
    onPointerDown: (e: RPointerEvent<HTMLButtonElement>) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); setDragId(id); },
    onPointerMove: (e: RPointerEvent<HTMLButtonElement>) => {
      if (dragId !== id) return;
      const rows = Array.from(e.currentTarget.closest('[data-line-list]')?.querySelectorAll<HTMLElement>('[data-line-row]') ?? []);
      const over = rows.findIndex(r => { const b = r.getBoundingClientRect(); return e.clientY >= b.top && e.clientY < b.bottom; });
      if (over >= 0) move(id, () => over);
    },
    onPointerUp: () => setDragId(null),
    onPointerCancel: () => setDragId(null),
    onKeyDown: (e: RKeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'ArrowUp') { e.preventDefault(); move(id, f => f - 1); }
      if (e.key === 'ArrowDown') { e.preventDefault(); move(id, f => f + 1); }
    },
  });
  return { dragId, handle };
}
const DRAG_HANDLE = 'touch-none select-none cursor-grab active:cursor-grabbing text-gray-500 hover:text-white text-lg leading-none px-1.5 py-1 flex-shrink-0';

// Free safety-recall check (NHTSA via /api/customer 'recalls'), model-wide for the job's VIN.
function RecallCheck({ jobId, vin }: { jobId: string; vin?: string }) {
  const [r, setR] = useState<{ vehicle: string; recalls: { campaign: string; component: string; summary: string }[] } | null>(null);
  useEffect(() => {
    if (!vin || vin.length !== 17) return;
    apiPost('recalls', { id: jobId }).then(setR).catch(() => {});
  }, [jobId, vin]);
  if (!r) return null;
  const n = r.recalls.length;
  return (
    <div className="bg-white/5 border border-white/10 px-4 sm:px-6 py-4 flex flex-col gap-2">
      <div className="text-gray-500 text-xs font-bold uppercase tracking-widest">Free safety recall check</div>
      {n === 0
        ? <div className="text-green-400 text-sm">✓ No safety recalls on file for the {r.vehicle}.</div>
        : <>
            <div className="text-amber-300 text-sm font-bold">⚠ {n} safety recall{n === 1 ? '' : 's'} on file for the {r.vehicle}</div>
            {r.recalls.slice(0, 5).map(x => (
              <div key={x.campaign} className="text-gray-300 text-sm"><b className="text-white">{x.component}</b> — {x.summary.length > 160 ? `${x.summary.slice(0, 160)}…` : x.summary}</div>
            ))}
            <div className="text-gray-400 text-xs">Recall repairs are free at any dealer. Some may already be done on your vehicle: check yours by VIN at <a className="underline" href="https://www.nhtsa.gov/recalls" target="_blank" rel="noopener noreferrer">nhtsa.gov/recalls</a>.</div>
          </>}
    </div>
  );
}

function loadStripe(publishableKey: string): Promise<any> {
  return new Promise((resolve) => {
    if ((window as any).Stripe) { resolve((window as any).Stripe(publishableKey)); return; }
    const script = document.createElement('script');
    script.src = 'https://js.stripe.com/v3/';
    script.onload = () => resolve((window as any).Stripe!(publishableKey));
    document.head.appendChild(script);
  });
}

// ── AZ TPT — Flagstaff combined rate. Default below is used until the saved
// rate loads from Supabase (see initTaxRate()); editable in Hub → Taxes.
let TAX_RATE = 0.09386; // 9.386%
function setTaxRate(rate: number) { if (rate > 0 && rate < 1) TAX_RATE = rate; }
// Other screens that reuse the job panels (/jarvis) load the live rate the
// same way the Jobs tab does, so estimate math never runs on the fallback.
export async function syncTaxRate() {
  const data: any = await adminPost('get-tax-rate');
  if (data?.taxRate) setTaxRate(Number(data.taxRate));
}
function taxRatePercentLabel(rate: number = TAX_RATE): string { return (rate * 100).toFixed(3); }
// AZ TPT does NOT apply to labor or the mobile service/travel fee. Everything else
// (parts, flat service charges, misc add-on lines) is taxable. calcTax(subtotal) is a
// legacy fallback that taxes the whole amount; prefer taxFromItems() with line items.
const TAX_EXEMPT_TYPES: LineItem['type'][] = ['labor', 'mobile', 'discount'];
function calcTax(subtotal: number) { return Math.round(subtotal * TAX_RATE * 100) / 100; }

// Convert "14:30" (native <input type="time"> value) → "2:30 PM" (display format used everywhere else).
// Returns '' if the input was cleared, so callers can decide how to handle "no time set"
// instead of silently saving something like "NaN:00 AM".
function to12h(t: string): string {
  if (!t) return '';
  const [hStr, mStr] = t.split(':');
  const h = parseInt(hStr, 10);
  const m = mStr ?? '00';
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${period}`;
}
// Convert "2:30 PM" → "14:30" so the native time input can show the current value.
// Returns '' for anything that isn't a real time (e.g. "TBD", blank) — so the
// input shows empty/unset instead of silently defaulting to 12:00 PM.
function from12h(t: string): string {
  const m = t.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return '';
  let h = parseInt(m[1], 10);
  const min = m[2];
  const period = m[3].toUpperCase();
  if (period === 'PM' && h !== 12) h += 12;
  if (period === 'AM' && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${min}`;
}

// External leads and any job without a set time get "TBD" — reads badly
// stitched into a sentence like "we'll see you on {date} at TBD.", so callers
// use this instead of interpolating job.time directly.
function apptTimeLabel(time: string): string {
  return time && time !== 'TBD' ? ` at ${time}` : ' (time TBD — we\'ll confirm with you)';
}
function taxableAmount(items?: LineItem[] | null): number {
  if (!items || items.length === 0) return 0;
  return items.filter(i => !TAX_EXEMPT_TYPES.includes(i.type)).reduce((s, i) => s + (i.amount || 0), 0);
}
// Tax computed from line items — labor and mobile fee are exempt.
function taxFromItems(items?: LineItem[] | null): number {
  return Math.round(taxableAmount(items) * TAX_RATE * 100) / 100;
}
// Total = full subtotal (all line items) + tax on the taxable portion.
function totalFromItems(subtotal: number, items?: LineItem[] | null): number {
  return Math.round((subtotal + taxFromItems(items)) * 100) / 100;
}
// What the customer was quoted, as they saw it: pre-tax subtotal (invoice, else
// estimate) + the job's stored tax (fallback: tax on the taxable line items).
// estimate_amount / invoice_amount are PRE-TAX — never show them alone as "the price".
function quotedTotals(job: { invoiceAmount: number | null; estimateAmount: number | null; taxAmount: number | null; lineItems?: LineItem[] | null }) {
  const subtotal = job.invoiceAmount ?? job.estimateAmount;
  if (subtotal == null) return null;
  const tax = job.taxAmount ?? taxFromItems(job.lineItems);
  return { subtotal, tax, total: Math.round((subtotal + tax) * 100) / 100 };
}

// ── TYPES ────────────────────────────────────────────────────────────────────

export type JobStatus =
  | 'BOOKED'
  | 'ESTIMATE_SENT'
  | 'SIGNED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'INVOICED'
  | 'PAID'
  | 'CANCELLED';

export interface LineItem {
  id: string;
  label: string;
  amount: number; // LINE TOTAL (rate × qty) — every total and tax path sums this
  type: 'mobile' | 'labor' | 'parts' | 'fixed' | 'other' | 'discount';
  qty?: number;   // hours on a labor line, count on a parts line; absent = 1 (shared/line-items.js)
  rate?: number;  // unit price
  cost?: number;  // taxable lines: owner's unit cost; rate = cost × PARTS_MARKUP (private, stripped from customer pages)
}

// A search box with an × that clears it and puts the cursor back for a new query.
function ClearableSearch({ value, onChange, placeholder, className, wrapClassName = '' }: { value: string; onChange: (v: string) => void; placeholder: string; className: string; wrapClassName?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className={`relative ${wrapClassName}`}>
      <input ref={ref} type="text" value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} className={`${className} w-full pr-9`} />
      {value && (
        <button type="button" aria-label="Clear search" onClick={() => { onChange(''); ref.current?.focus(); }}
          className="absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center text-gray-500 hover:text-white text-lg leading-none">×</button>
      )}
    </div>
  );
}

// The $ box on a taxable line (parts / Tax ticked) is the owner's cost; the price
// follows at × PARTS_MARKUP (grey hint). Labor, mobile and discount show their price.
function CostHint({ item }: { item: LineItem }) {
  if (!isCostLine(item)) return null;
  return <span className="basis-full text-gray-500 text-xs font-mono">${lineCost(item).toFixed(2)} × {PARTS_MARKUP} = ${lineRate(item).toFixed(2)} each · taxable</span>;
}

export interface JobPhoto {
  id: string;
  key?: string;
  url?: string;
  /** @deprecated legacy base64 photos saved before the R2 upload fix — kept only for backward-compat rendering of old records */
  dataUrl?: string;
  note: string;
  takenAt: string;
}

// job_videos also holds labeled links (kind: 'link', note = the label), so links
// need no new column; every reader splits them with isJobLink.
// Photos/videos added elsewhere (the phone, the Tech app) while a panel is open: add the
// ones that are NEW on the server since the panel last looked (`seen`), keeping local order
// and unsaved notes. One already seen is never re-added, so a delete made here can't come
// back from a refresh that raced the save.
// ponytail: additions only; a photo deleted on another device stays here until reopen.
function useServerAdditions<T extends { id?: string; key?: string }>(entityId: string, server: T[] | undefined, set: (f: (cur: T[]) => T[]) => void) {
  const seen = useRef<{ id: string; ids: Set<string | undefined> } | null>(null);
  useEffect(() => {
    const idOf = (x: T) => x.id || x.key;
    const ids = new Set((server || []).map(idOf));
    const before = seen.current?.id === entityId ? seen.current.ids : null;
    seen.current = { id: entityId, ids };
    if (!before) return; // first look at this job: the panel's own sync loads it
    const fresh = (server || []).filter(x => !before.has(idOf(x)));
    if (fresh.length) set(cur => { const have = new Set(cur.map(idOf)); const add = fresh.filter(x => !have.has(idOf(x))); return add.length ? [...cur, ...add] : cur; });
  }, [entityId, server]);
}

export interface JobVideo {
  id: string;
  key?: string;
  url?: string;
  note: string;
  takenAt: string;
  kind?: 'link';
}
export const isJobLink = (v: JobVideo) => v.kind === 'link';
// Only http(s) links; a bare "youtu.be/x" gets https:// in front.
export function cleanLinkUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch { return null; }
}

export interface Payment {
  id: string;
  amount: number;
  method: string;
  note: string;
  at: string;
  stripeId?: string;
}

export interface PartsReceipt {
  key: string;
  url: string;
  name: string;
  type: string;
  uploadedAt: string;
  readTotal?: number;   // total the AI read off the receipt (read-receipt)
  readStore?: string;
  readAddress?: string;
  readDate?: string | null;
  addedToCost?: boolean; // its total was added to the job's parts cost
  runMiles?: number;     // parts run logged to Mileage from this receipt (log-parts-run)
}

// A receipt as the AI reader wants it: PDFs as they are, photos (HEIC too,
// where the browser can open it) shrunk to a 1600px JPEG.
async function receiptForAI(file: Blob): Promise<{ mediaType: string; data: string }> {
  const b64 = (blob: Blob) => new Promise<string>((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] || '');
    r.onerror = () => bad(new Error('Could not read the file'));
    r.readAsDataURL(blob);
  });
  if (file.type === 'application/pdf') return { mediaType: 'application/pdf', data: await b64(file) };
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => {
      const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("This photo format can't be read here. Try a JPG or a screenshot."));
      i.src = url;
    });
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    const jpg = await new Promise<Blob>((ok, bad) => c.toBlob(b => (b ? ok(b) : bad(new Error('Could not convert the photo'))), 'image/jpeg', 0.85));
    return { mediaType: 'image/jpeg', data: await b64(jpg) };
  } finally { URL.revokeObjectURL(url); }
}

const aiError = (e: any) => { let m = e?.message || 'Could not read it'; try { m = JSON.parse(m).error || m; } catch { /* plain text */ } return m; };

// 📷 next to a field: take a photo, the AI reads it (read-photo), onRead fills the field.
export interface LeadRead { fname: string; lname: string; phone: string; email: string; vehicle: string; issue: string; when: string }
export function SnapButton({ kind, label, onRead }: { kind: 'vin' | 'odometer' | 'lead'; label: string; onRead: (r: { vin?: string; miles?: number } & Partial<LeadRead>) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <span className="inline-flex flex-col items-end">
      <button type="button" onClick={() => ref.current?.click()} disabled={busy}
        className="text-xs font-bold uppercase tracking-wider text-sky-400 hover:text-sky-300 disabled:opacity-50 transition-colors">
        {busy ? 'Reading…' : `📷 ${label}`}
      </button>
      {/* A lead is a screenshot, so it opens the photo library instead of the camera. */}
      <input ref={ref} type="file" accept="image/*" capture={kind === 'lead' ? undefined : 'environment'} className="hidden"
        onChange={async e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setBusy(true); setErr('');
          try { onRead(await adminPost('read-photo', { kind, ...(await receiptForAI(file)) })); }
          catch (x) { setErr(aiError(x)); }
          setBusy(false);
        }} />
      {err && <span className="text-red-400 text-xs normal-case tracking-normal font-normal text-right max-w-[220px]">{err}</span>}
    </span>
  );
}

export interface Job {
  id: string;
  service: string;
  date: string;
  time: string;
  fname: string;
  lname: string;
  phone: string;
  email: string;
  vehicle: string;
  vin: string;
  licensePlate: string;
  plateState: string;
  mileage: string;
  serviceAddress: string;
  // Links this job to a single customer file (see customers_migration.sql).
  // Null on jobs created before the customers-table migration ran, or on
  // any job saved before this field existed — those fall back to the old
  // per-job-only behavior until backfilled.
  customerId: string | null;
  // True when the service date was never actually agreed on — an External
  // Lead created with "Don't know yet" checked. `date` still holds a real,
  // parseable placeholder (creation day) so every date.toLocaleDateString()
  // call across the app keeps working; this flag is what actually says
  // "don't trust that date," drives the TBD tab, and clears itself the
  // first time the job is saved with a real date through the normal edit form.
  dateTbd: boolean;
  notes: string;
  garageNotes: string;
  status: string;
  jobStatus: JobStatus;
  createdAt: string;
  // estimate
  estimateAmount: number | null;
  estimateNotes: string;
  lineItems: LineItem[];
  taxAmount: number | null;
  taxRateSnapshot: number | null;
  // signing
  preExistingDamage: string;
  customerAgreed: boolean;
  customerSignature: string;
  signedAt: string | null;
  signedIp: string;
  // payment
  invoiceAmount: number | null;
  stripeTransactionId: string;
  stripeCustomerId: string;
  stripeLast4: string;
  paidAt: string | null;
  adjustmentReason: string;
  adjustmentAmount: number | null;
  // review tracking — when the customer is confirmed to have left a Google
  // review (marked manually, since there's no automated GBP review API
  // wired up). Excludes them from future review-request follow-up emails —
  // for this job, and for any other job under the same email, since asking
  // an already-reviewed repeat customer again is just annoying.
  reviewLeftAt: string | null;
  // how many times the invoice email has been sent, and when last — surfaced
  // on the Payment tab so it's obvious whether a customer was ever notified
  invoiceSentCount: number;
  invoiceLastSentAt: string | null;
  // partial / manual payments — running total + history, separate from the
  // full Stripe-charge flow so cash/check/Zelle/family-discount payments can
  // be recorded against an invoice without marking the whole job PAID.
  amountPaid: number | null;
  payments: Payment[];
  // parts cost + receipts — admin-only, used for the net profit calculator
  partsCost: number | null;
  partsReceipts: PartsReceipt[];
  // photos
  jobPhotos: JobPhoto[];
  jobVideos: JobVideo[];
  adminPhotos: { key: string; url: string; name: string; note: string }[];
  // pre/post health scan documents (optional links shown on the invoice)
  preScan: ScanDoc | null;
  postScan: ScanDoc | null;
  // optional external payment link (e.g. pay.bluevine.com/...) shown on the
  // customer invoice as a "Pay Now" button, instead of/alongside card-on-file
  paymentLink: string | null;
  // inspection
  inspectionData: InspectionData | null;
  // Fleet link (fleet_migration.sql; FLEET_PLAN.md). Null on retail jobs.
  fleetId?: string | null;
  fleetVehicleId?: string | null;
  fleetNumber?: number | null;
  fleetName?: string | null;
  fleetUnit?: string | null;
}

export interface ScanDoc {
  key?: string;
  url: string;
  name: string;
}

interface TireReading {
  fl: string; fr: string; rl: string; rr: string;
}
interface DtcCode {
  id: string;
  code: string;
  plan: string;
}
interface InspectionData {
  tirePressure: TireReading;
  tireTread: TireReading;
  dtcCodes: DtcCode[];
  // Next-visit check (src/nextVisit/NextVisitCheck.tsx); kept when tires/codes are saved.
  nextVisit?: NextVisit;
}

// ── PRE-PURCHASE INSPECTION (PrePI) ───────────────────────────────────────────
// A standalone flow, separate from the job pipeline — someone doesn't have
// to become a booked job to get a PPI. Lives in its own `ppi_inspections`
// table so it can't collide with revenue/job-status accounting.
export type PPIItemStatus = 'pass' | 'fail' | 'na' | '';

export interface PPIPhoto {
  key: string;
  url: string;
  name: string;
}

export interface PPIChecklistItem {
  id: string;
  category: string;
  label: string;
  status: PPIItemStatus;
  note: string;
  photos: PPIPhoto[];
}

export interface PPIRecord {
  id: string;
  name: string;
  vin: string;
  fname: string;
  lname: string;
  phone: string;
  email: string;
  vehicle: string;
  checklist: PPIChecklistItem[];
  overallNotes: string;
  status: 'DRAFT' | 'COMPLETE';
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

// Standard categories/items covered on almost any pre-purchase inspection. The
// checklist and the "what we check" summary on the estimate both read this list.
const PPI_CHECKLIST_GROUPS: [string, string[]][] = [
    ['Exterior', ['Body panels / paint condition', 'Frame / unibody rust or damage', 'Glass — cracks or chips', 'Lights (head/tail/turn/brake)', 'Tires — tread depth & wear pattern', 'Wheels — bends, cracks, curb rash']],
    ['Under Hood', ['Engine oil level & condition', 'Coolant level & condition', 'Brake fluid', 'Power steering fluid', 'Transmission fluid', 'Belts & hoses', 'Battery & terminals', 'Visible leaks']],
    ['Engine & Drivetrain', ['Engine starts & idles smoothly', 'Unusual noises (knock, tick, whine)', 'Exhaust smoke (color/amount)', 'Transmission shifts smoothly', 'Check engine / warning lights', 'Scan for stored DTC codes']],
    ['Undercarriage', ['Frame rust / structural damage', 'Exhaust system condition', 'Suspension components', 'CV axles / boots', 'Fluid leaks (oil, trans, coolant)']],
    ['Brakes', ['Front pad/rotor thickness', 'Rear pad/rotor (or drum) condition', 'Brake pedal feel', 'Parking brake function']],
    ['Steering & Suspension', ['Steering play / alignment feel', 'Shocks/struts — bounce test', 'Ball joints / tie rods', 'Wheel bearings (noise/play)']],
    ['Electrical', ['Battery charging system', 'All interior lights function', 'Power windows/locks/mirrors', 'HVAC — heat & A/C function', 'Infotainment / backup camera']],
    ['Interior', ['Seats & upholstery condition', 'Dash & warning lights at startup', 'Odometer matches disclosures', 'Airbag warning light off', 'Seatbelts function correctly']],
    ['Test Drive', ['Acceleration feels normal', 'Braking — straight, no pulling', 'Steering — no wander/pull', 'Transmission shift quality', 'Unusual noises at speed']],
];
// Regenerated fresh (new ids each call) so multiple in-progress PPIs never share item ids.
function defaultPPIChecklist(): PPIChecklistItem[] {
  let seq = 0;
  return PPI_CHECKLIST_GROUPS.flatMap(([category, items]) =>
    items.map(label => ({ id: `ppi-${Date.now()}-${seq++}`, category, label, status: '' as PPIItemStatus, note: '', photos: [] as PPIPhoto[] }))
  );
}

function mapPPI(row: any): PPIRecord {
  const rawChecklist = Array.isArray(row.checklist) ? row.checklist : (typeof row.checklist === 'string' ? JSON.parse(row.checklist || '[]') : []);
  return {
    id: row.id,
    name: row.name || '',
    vin: row.vin || '',
    fname: row.fname || '',
    lname: row.lname || '',
    phone: row.phone || '',
    email: row.email || '',
    vehicle: row.vehicle || '',
    checklist: rawChecklist.map((it: any) => ({ photos: [], note: '', status: '', ...it })),
    overallNotes: row.overall_notes || '',
    status: row.status === 'COMPLETE' ? 'COMPLETE' : 'DRAFT',
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || '',
    completedAt: row.completed_at || null,
  };
}

async function listAllPPIs(): Promise<PPIRecord[]> {
  const rows = await adminPost('list-ppi', {});
  return (rows || []).map(mapPPI);
}
async function insertPPI(row: Record<string, any>): Promise<PPIRecord> {
  const inserted = await adminPost('insert-ppi', { row });
  return mapPPI(inserted);
}
async function patchPPI(id: string, fields: Record<string, any>): Promise<void> {
  await adminPost('patch-ppi', { id, fields });
}
async function sendPPIEmail(record: PPIRecord, toEmail: string): Promise<void> {
  await adminPost('send-ppi', { record, toEmail });
}
// Reuses the same R2 upload endpoint job/admin photos go through — folders
// under bookings/{ppiId}/... same as a normal job's admin photos would.
// Phone photos are 2-8 MB; customers open PPI reports on weak signal. Shrink to a
// 1600px JPEG before upload; if the browser can't read the photo, upload it as is.
async function shrinkForUpload(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>(ok => c.toBlob(ok, 'image/jpeg', 0.8));
    return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; } finally { URL.revokeObjectURL(url); }
}
async function uploadPPIPhoto(ppiId: string, original: File): Promise<PPIPhoto> {
  const file = await shrinkForUpload(original);
  const formData = new FormData();
  formData.append('file', file, file.name);
  formData.append('bookingId', ppiId);
  const res = await fetch('/admin-upload-photo', { method: 'POST', body: formData });
  if (!res.ok) throw new Error(await res.text());
  const data = await res.json() as any;
  return { key: data.key, url: data.url, name: file.name };
}
export async function getPPIPublic(id: string): Promise<PPIRecord | null> {
  const row = await apiPost('get-ppi', { id });
  return row ? mapPPI(row) : null;
}

// ── SUPABASE HELPERS ─────────────────────────────────────────────────────────


// ── ERROR MONITORING ─────────────────────────────────────────────────────────
// Sentry reporter lives in its own small file so the crash catcher every
// page loads (ErrorBoundary) doesn't pull this whole admin module along.
import { reportError, SENTRY_DSN } from './reportError';
export { reportError };

// Catches anything that slips past a local try/catch — installed once per
// page (admin dashboard + the public invoice/pay page).
function useGlobalErrorReporting(context: Record<string, any> = {}) {
  useEffect(() => {
    if (!SENTRY_DSN) return;
    const onError = (e: ErrorEvent) => reportError(e.error ?? e.message, { source: 'window.onerror', ...context });
    const onRejection = (e: PromiseRejectionEvent) => reportError(e.reason, { source: 'unhandledrejection', ...context });
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
}

// ── SECURE WORKER HELPERS ────────────────────────────────────────────────────
// Admin ops -> /admin-api/data (service key, behind Cloudflare Access).
// Customer ops (estimate/invoice view + e-sign) -> /api/customer (self-validating).
export async function adminPost(action: string, args: Record<string, any> = {}) {
  const res = await fetch('/admin-api-data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...args }),
  });
  if (!res.ok) {
    const e = await res.text();
    const err = new Error(e) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

// Cloudflare occasionally can't reach the Pages Function origin at all —
// shows up as a raw Cloudflare-branded 502 ("Host: Error" on their
// diagnostic page) rather than a JSON error from our own try/catch, which
// means the function never ran and nothing was written. Safe to silently
// retry ONLY for actions that just re-apply the same fields (PATCH), never
// for actions that create or charge something (insert/find-or-create/charge)
// where a retried request could duplicate a customer or a payment.
async function adminPostIdempotent(action: string, args: Record<string, any> = {}, retries = 2) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await adminPost(action, args);
    } catch (e: any) {
      const isGatewayError = e?.status === 502 || e?.status === 503 || e?.status === 504;
      if (attempt >= retries || !isGatewayError) throw e;
      await new Promise(r => setTimeout(r, 600 * (attempt + 1)));
    }
  }
}

// find-or-create-customer isn't safe to blindly retry — retrying an
// unrelated create could insert a duplicate customer. But when a phone
// number is present, the backend's own phone+name lookup (see
// find-or-create-customer in admin-api-data.js) will find the row a prior
// attempt already created before it tries to insert again, so a retry is
// safe in that case and unsafe otherwise (no phone/email means nothing on
// the backend can prove a retry's insert already happened).
async function findOrCreateCustomerSafe(fields: Record<string, any>) {
  const canRetry = !!(fields.phone || '').replace(/\D/g, '');
  return adminPostIdempotent('find-or-create-customer', fields, canRetry ? 2 : 0);
}

async function apiPost(action: string, args: Record<string, any> = {}) {
  const res = await fetch('/api-customer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...args }),
  });
  if (!res.ok) { const e = await res.text(); throw new Error(e); }
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

// One malformed stored value must not break every job screen: fall back to empty.
function parseJson<T>(v: unknown, fallback: T): T {
  if (v == null || v === '') return fallback;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}

function mapJob(b: any): Job {
  return {
    id: b.id,
    service: b.service,
    date: b.date,
    time: b.time,
    fname: b.fname,
    lname: b.lname,
    phone: b.phone,
    email: b.email,
    vehicle: b.vehicle,
    vin: b.vin || '',
    licensePlate: b.license_plate || '',
    plateState: b.plate_state || '',
    mileage: b.mileage || '',
    serviceAddress: b.service_address || '',
    customerId: b.customer_id || null,
    dateTbd: !!b.date_tbd,
    notes: b.notes || '',
    garageNotes: b.garage_notes || '',
    status: b.status,
    jobStatus: (b.job_status as JobStatus) || 'BOOKED',
    createdAt: b.created_at,
    estimateAmount: b.estimate_amount ?? null,
    estimateNotes: b.estimate_notes || '',
    lineItems: parseJson(b.line_items, []),
    taxAmount: b.tax_amount ?? null,
    taxRateSnapshot: b.tax_rate_snapshot ?? null,
    preExistingDamage: b.pre_existing_damage || '',
    customerAgreed: b.customer_agreed || false,
    customerSignature: b.customer_signature || '',
    signedAt: b.signed_at || null,
    signedIp: b.signed_ip || '',
    invoiceAmount: b.invoice_amount ?? null,
    stripeTransactionId: b.stripe_transaction_id || '',
    stripeCustomerId: b.stripe_customer_id || '',
    stripeLast4: b.stripe_last4 || '',
    paidAt: b.paid_at || null,
    adjustmentReason: b.adjustment_reason || '',
    adjustmentAmount: b.adjustment_amount ?? null,
    reviewLeftAt: b.review_left_at || null,
    invoiceSentCount: b.invoice_sent_count ?? 0,
    invoiceLastSentAt: b.invoice_last_sent_at ?? null,
    amountPaid: b.amount_paid ?? null,
    payments: parseJson(b.payments, []),
    partsCost: b.parts_cost ?? null,
    partsReceipts: parseJson(b.parts_receipts, []),
    jobPhotos: parseJson(b.job_photos, []),
    jobVideos: parseJson(b.job_videos, []),
    adminPhotos: parseJson(b.admin_photos, []),
    preScan: parseJson(b.pre_scan, null),
    postScan: parseJson(b.post_scan, null),
    paymentLink: b.payment_link || null,
    inspectionData: parseJson(b.inspection_data, null),
    fleetId: b.fleet_id ?? null,
    fleetVehicleId: b.fleet_vehicle_id ?? null,
    fleetNumber: b.fleet_accounts?.company_number ?? null,
    fleetName: b.fleet_accounts?.name ?? null,
    fleetUnit: b.fleet_vehicles?.unit_number ?? null,
  };
}

async function writePaymentEvent(
  bookingId: string,
  eventType: 'paid' | 'declined',
  amount?: number,
  errorMessage?: string
) {
  try {
    await adminPost('write-payment-event', {
      booking_id: bookingId,
      event_type: eventType,
      amount: amount ?? null,
      error_message: errorMessage ?? null,
    });
  } catch { /* non-critical */ }
}

export async function getAllJobs(): Promise<Job[]> {
  // Previously filtered out status === 'cancelled' here, which meant any
  // booking cancelled from the schedule/calendar (which sets status, not
  // just job_status) vanished from the Jobs tab entirely — unreachable even
  // via the "Cancelled" filter. Job-level filtering (by job_status) already
  // handles hiding cancelled jobs by default; don't also filter by the raw
  // booking status here, or cancelled jobs become permanently invisible.
  const data = (await adminPost('list-bookings') || []);
  return data.map(mapJob);
}

// ADMIN read (behind Cloudflare Access)
export async function getJobById(id: string): Promise<Job | null> {
  const row = await adminPost('get-booking', { id });
  return row ? mapJob(row) : null;
}

// PUBLIC read for the customer-facing estimate / invoice pages
export async function getJobByIdPublic(id: string): Promise<Job | null> {
  const row = await apiPost('get-job', { id });
  if (!row) return null;
  if (row.currentTaxRate) setTaxRate(Number(row.currentTaxRate));
  return mapJob(row);
}

// ADMIN mutations (behind Cloudflare Access)
export async function patchJob(id: string, fields: Record<string, any>) {
  await adminPostIdempotent('patch-booking', { id, fields });
}

// ── BREVO: SEND ESTIMATE EMAIL ────────────────────────────────────────────────

async function sendEstimateEmail(job: Job, shopAvg: number = 0) {
  try { await adminPost('send-estimate', { job, shopAvg }); }
  catch (e) { console.error('Estimate email failed:', e); }
}


// ── BREVO: SEND INVOICE EMAIL ─────────────────────────────────────────────────
// Single chokepoint for every "send invoice" call site (Mark Invoiced, Mark
// Paid, Charge Card on File, Record Payment-fully-paid) — also bumps and
// persists invoice_sent_count / invoice_last_sent_at so the Payment tab can
// show whether (and how many times) the customer was actually notified.
async function sendInvoiceEmail(job: Job): Promise<{ count: number; lastSentAt: string } | null> {
  const count = (job.invoiceSentCount || 0) + 1;
  const lastSentAt = new Date().toISOString();
  try {
    await adminPost('send-invoice', { job });
    await patchJob(job.id, { invoice_sent_count: count, invoice_last_sent_at: lastSentAt });
    return { count, lastSentAt };
  } catch (e) {
    console.error('Invoice email failed:', e);
    return null;
  }
}

// ── BREVO: SEND RECEIPT EMAIL ─────────────────────────────────────────────────

async function sendReceiptEmail(job: Job, adjustmentReason?: string, adjustmentAmount?: number) {
  try { await adminPost('send-receipt', { job, adjustmentReason, adjustmentAmount }); }
  catch (e) { console.error('Receipt email failed:', e); }
}

// ── BREVO: SEND DECLINE EMAIL ─────────────────────────────────────────────────

async function sendDeclineEmail(job: Job, declineReason?: string) {
  try { await adminPost('send-decline', { job, reason: declineReason }); }
  catch (e) { console.error('Decline email failed:', e); }
}

// ── CYA TERMS ────────────────────────────────────────────────────────────────

// Wording and versions live in shared/estimate-terms.js.
const CYA_TERMS = [...ESTIMATE_TERMS_CORE, ...ESTIMATE_TERMS_EXTENDED];

// ── SHARED PRINT STYLES ───────────────────────────────────────────────────────
// Used by InvoicePage, EstimatePage, PPIPage, and the admin Signed Document
// viewer. The on-screen UI is a dark theme, which is wrong for printed paper
// (wastes ink, and if the browser's "print background graphics" option is
// off — the default in most browsers — light-on-dark text disappears
// entirely onto a white page). Rather than force the dark theme to print
// (the old approach, and the actual cause of "printing isn't clean"), this
// flips anything wrapped in .print-doc to plain black-on-white for print
// only, regardless of which Tailwind color utility classes it's using
// on-screen, and normalizes the page to a standard letter-size sheet.
const PRINT_DOC_STYLES = `
  @page { margin: 0.35in 0.4in; size: letter; }
  html, body, #root { background: #ffffff !important; }
  .no-print { display: none !important; }
  .print-full { max-width: 100% !important; width: 100% !important; margin: 0 !important; padding: 0 !important; }
  .print-banner { max-height: 48px !important; width: auto !important; display: block !important; }
  table { page-break-inside: avoid; }
  .page-break-avoid { page-break-inside: avoid; }
  .print-doc, .print-doc * {
    background: transparent !important;
    color: #111 !important;
    border-color: #ccc !important;
    box-shadow: none !important;
    text-shadow: none !important;
  }
  .print-doc { background: #ffffff !important; }
  /* Full-screen fixed overlays (e.g. the Signed Document modal) don't paginate
     correctly when printed — force them back into normal document flow. */
  .print-modal-reset {
    position: static !important;
    inset: auto !important;
    background: #ffffff !important;
    overflow: visible !important;
    height: auto !important;
    max-height: none !important;
    display: block !important;
    padding: 0 !important;
  }
  .print-modal-inner {
    max-width: 100% !important;
    max-height: none !important;
    margin: 0 !important;
    overflow: visible !important;
  }
`;

// ── SERVICE NAME RESOLUTION ───────────────────────────────────────────────────

const SERVICE_NAMES: Record<string, string> = {
  oil:        'Oil Change',
  ppi:        'Pre-Purchase Inspection',
  brakes:     'Brakes',
  diag:       'Diagnostics',
  suspension: 'Suspension',
  audio:      'Car Audio',
  full:       'Full Service',
  other:      'General Inquiry',
  quote:      'Quick Quote',
};

const BRAKE_LABELS: Record<string, string> = {
  pads:        'Brake Pads Only',
  pads_rotors: 'Brake Pads + Rotors',
  full:        'Full Brake Service (Pads + Rotors + Fluid Flush)',
};

const AUDIO_LABELS: Record<string, string> = {
  head_unit_replacement: 'Head Unit Replacement',
  speaker_replacement:   'Speaker Replacement (pair)',
  head_unit_install:     'Head Unit Install (Customer-Supplied)',
  '4ch_amp_install':     '4-Channel Amp Install',
  mono_amp_install:      'Monoblock + Subwoofer Install',
  full_system:           'Full Sound System',
};

export function resolveServiceName(service: string, notes: string): string {
  const base = SERVICE_NAMES[service] ?? service;
  if (service === 'brakes') {
    const match = notes.match(/Brake service: ([^|]+)/);
    if (match) return `Brakes — ${BRAKE_LABELS[match[1].trim()] ?? match[1].trim()}`;
  }
  if (service === 'suspension') {
    const match = notes.match(/Suspension: ([^|]+)/);
    if (match) return `Suspension — ${match[1].trim()}`;
  }
  if (service === 'audio') {
    const match = notes.match(/Audio package: ([^|]+)/);
    if (match) return `Car Audio — ${AUDIO_LABELS[match[1].trim()] ?? match[1].trim()}`;
  }
  return base;
}

// ── JOB STATUS CONFIG ─────────────────────────────────────────────────────────

const STATUS_CONFIG: Record<JobStatus, { label: string; color: string; bg: string }> = {
  BOOKED:         { label: 'Booked',          color: 'text-blue-400',   bg: 'bg-blue-900/30' },
  ESTIMATE_SENT:  { label: 'Estimate Sent',   color: 'text-yellow-400', bg: 'bg-yellow-900/30' },
  SIGNED:         { label: 'Signed',          color: 'text-purple-400', bg: 'bg-purple-900/30' },
  IN_PROGRESS:    { label: 'In Progress',     color: 'text-orange-400', bg: 'bg-orange-900/30' },
  COMPLETED:      { label: 'Completed',       color: 'text-green-400',  bg: 'bg-green-900/30' },
  INVOICED:       { label: 'Invoiced',        color: 'text-teal-400',   bg: 'bg-teal-900/30' },
  PAID:           { label: 'Paid',            color: 'text-emerald-400',bg: 'bg-emerald-900/30' },
  CANCELLED:      { label: 'Cancelled',       color: 'text-gray-500',   bg: 'bg-gray-800/30' },
};

function StatusBadge({ status }: { status: JobStatus }) {
  const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.BOOKED;
  return (
    <span className={`text-xs font-bold uppercase tracking-widest px-2.5 py-1 ${cfg.bg} ${cfg.color}`}>
      {cfg.label}
    </span>
  );
}

// ── PRICING CONSTANTS ─────────────────────────────────────────────────────────

const LABOR_RATE = 110;
const MOBILE_FEE = 25;

// One per estimate (replaced the old quote calculator): book labor time for this car
// (vehicle field / VIN, matched to year, make, model and engine) and this job's scope
// notes (suggest-labor-hours, the same AI call as Next-Visit), and the price that
// time comes to at LABOR_RATE. The owner can still change it after "Use".
function suggestedLaborPrice(hours: number) {
  return Math.round((hours * LABOR_RATE) / 5) * 5;
}
// "Use" leaves ONE labor line, "Labor" at the total (hours in its hrs box, never shown to customers), in place of every
// other labor line (the PPI fee line is kept).
function withLaborTime(items: LineItem[], hours: number, price: number, skipLabel?: string): LineItem[] {
  const isLabor = (li: LineItem) => li.type === 'labor' && li.label !== skipLabel;
  const at = items.findIndex(isLabor);
  const line: LineItem = withLine({ id: `li-${Date.now()}-labor`, label: 'Labor', amount: 0, type: 'labor' as const }, { qty: hours, rate: price });
  const rest = items.filter(li => !isLabor(li));
  const pos = at < 0 ? rest.length : items.slice(0, at).filter(li => !isLabor(li)).length;
  return [...rest.slice(0, pos), line, ...rest.slice(pos)];
}
function LaborHint({ vin, vehicle, scope, onUse }: { vin?: string; vehicle?: string; scope: string; onUse: (hours: number, price: number) => void }) {
  const [s, setS] = useState<{ hours: number; low: number; high: number; reason: string; matched?: string; vehicle?: string; tasks?: { name: string; hours: number }[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function ask() {
    setErr('');
    if (!scope.trim()) { setErr('Write the scope notes first.'); return; }
    if (!vin && !(vehicle || '').trim()) { setErr('Add the vehicle first.'); return; }
    setBusy(true);
    try {
      const res = await fetch('/admin-api-data', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'suggest-labor-hours', vin, vehicle, service: scope }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.error) throw new Error(body.error || `HTTP ${res.status}`);
      setS(body);
      setOpen(true);
    } catch (e: any) { setErr(e?.message || 'Could not get labor time.'); }
    setBusy(false);
  }
  const price = s ? suggestedLaborPrice(s.hours) : 0;
  const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const btn = 'border border-sky-700 text-sky-300 hover:border-sky-400 hover:text-white text-xs font-bold uppercase tracking-wider px-3 py-1.5 transition-colors disabled:opacity-50';
  return (
    <div className="basis-full text-sm leading-snug">
      <div className="flex flex-wrap items-center gap-2">
        {!s ? (
          <button onClick={ask} disabled={busy} className={btn}>{busy ? 'Looking up labor time…' : '⏱ Book labor time & price'}</button>
        ) : (
          <>
            <button onClick={() => setOpen(true)} className={btn}>Open Breakdown</button>
            <span className="text-gray-300"><span className="text-white font-bold">{s.hours} h</span> × ${LABOR_RATE}/hr = <span className="text-white font-bold">${price}</span></span>
            <button onClick={() => onUse(s.hours, price)} className="border border-sky-600 text-sky-300 hover:bg-sky-600 hover:text-white text-xs font-bold uppercase tracking-wider px-3 py-1.5 transition-colors">Use</button>
            <button onClick={ask} disabled={busy} className="text-gray-500 hover:text-white text-xs">{busy ? 'Looking up…' : 'Redo'}</button>
          </>
        )}
        {err && <span className="text-red-400 text-sm">{err}</span>}
      </div>

      {open && s && (
        <div className="fixed inset-0 z-[300] bg-black/80 flex items-center justify-center p-4" onClick={() => setOpen(false)}>
          <div className="bg-[#111] border border-gray-700 w-full max-w-lg max-h-[90vh] overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <div className="text-sky-400 text-xs font-bold uppercase tracking-widest">Labor Breakdown</div>
                <div className="text-white text-lg font-black">{s.matched || s.vehicle}</div>
              </div>
              <button onClick={() => setOpen(false)} className="text-gray-500 hover:text-white text-2xl leading-none">×</button>
            </div>

            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1">Scope</div>
            <div className="text-gray-300 text-sm whitespace-pre-wrap mb-4 max-h-32 overflow-y-auto">{scope}</div>

            <table className="w-full text-sm mb-4">
              <thead>
                <tr className="text-gray-500 text-xs uppercase tracking-wider text-left">
                  <th className="font-bold pb-2">Operation</th>
                  <th className="font-bold pb-2 text-right">Hours</th>
                  <th className="font-bold pb-2 text-right">At ${LABOR_RATE}/hr</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {(s.tasks?.length ? s.tasks : [{ name: 'All work in scope', hours: s.hours }]).map((t, i) => (
                  <tr key={i}>
                    <td className="py-2 pr-2 text-gray-200">{t.name}</td>
                    <td className="py-2 text-right text-gray-300 font-mono">{t.hours}</td>
                    <td className="py-2 text-right text-gray-300 font-mono">{money(t.hours * LABOR_RATE)}</td>
                  </tr>
                ))}
                <tr className="border-t border-gray-600">
                  <td className="py-2 text-white font-bold">Total labor</td>
                  <td className="py-2 text-right text-white font-bold font-mono">{s.hours}</td>
                  <td className="py-2 text-right text-white font-bold font-mono">{money(s.hours * LABOR_RATE)}</td>
                </tr>
              </tbody>
            </table>

            <div className="space-y-1 text-sm text-gray-400 mb-5">
              <div>Suggested price, rounded to $5: <span className="text-white font-bold">${price}</span></div>
              {(s.low !== s.hours || s.high !== s.hours) && (
                <div>Range: {s.low}–{s.high} h = {money(s.low * LABOR_RATE)}–{money(s.high * LABOR_RATE)}</div>
              )}
              {s.reason && <div className="text-gray-500">{s.reason}</div>}
              <div className="text-gray-600 text-xs pt-1">AI estimate in the style of a labor guide, not a published guide. Labor only: parts are priced separately.</div>
            </div>

            <div className="flex gap-2">
              <button onClick={() => { onUse(s.hours, price); setOpen(false); }} className="flex-1 bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold uppercase tracking-widest py-3 transition-colors">Use {s.hours} h · ${price}</button>
              <button onClick={() => setOpen(false)} className="border border-gray-700 text-gray-400 hover:text-white text-sm font-bold uppercase tracking-widest px-4 py-3 transition-colors">Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── PHOTO PANEL ───────────────────────────────────────────────────────────────

// Photo / video notes save themselves 3s after typing (same useAutoSave as Scope
// Notes). The save always goes to the job the notes were typed on (`key`), even if
// another job is opened before it fires. Paused while an upload is running, since
// the upload saves the list itself.
function useNotesAutoSave<T>(key: string, items: T[], paused: boolean, save: (key: string, items: T[]) => Promise<void>) {
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const value = JSON.stringify(items);
  const latest = useRef(value); latest.current = value;
  const keyRef = useRef(key); keyRef.current = key;
  useEffect(() => { setDirty(false); setStatus('idle'); }, [key]);
  async function run(k: string, v: string) {
    if (k === keyRef.current) setStatus('saving');
    try {
      await save(k, JSON.parse(v));
      if (k === keyRef.current && latest.current === v) { setDirty(false); setStatus('saved'); }
    } catch (e) {
      if (k === keyRef.current) setStatus('error');
      throw e;
    }
  }
  useAutoSave(key, value, dirty && !paused, run);
  return {
    status: dirty && status !== 'saving' && status !== 'error' ? 'pending' as const : status,
    edited: () => { setDirty(true); setStatus('idle'); },
    retry: () => { void run(key, value).catch(() => {}); },
  };
}

function NotesSaveStatus({ notes }: { notes: ReturnType<typeof useNotesAutoSave> }) {
  const { status, retry } = notes;
  if (status === 'error') return <button type="button" onClick={retry} className="mt-3 w-full border border-red-800 text-red-400 hover:bg-red-900/20 text-xs font-bold uppercase tracking-wider py-2.5">Couldn't save notes · tap to retry</button>;
  return <div className="mt-3 text-center text-gray-600 text-xs">{status === 'saving' || status === 'pending' ? 'Saving notes…' : status === 'saved' ? '✓ Notes saved' : 'Notes save automatically'}</div>;
}

function AdminPhotoPanel({ entityId, onSave, initialPhotos, onPhotosChange }: {
  entityId: string;
  onSave: (id: string, photos: { key: string; url: string; name: string; note: string }[]) => Promise<void>;
  initialPhotos: { key: string; url: string; name: string; note: string }[];
  onPhotosChange?: (photos: { key: string; url: string; name: string; note: string }[]) => void;
}) {
  const [photos, setPhotos] = useState(initialPhotos);
  const viewer = useDocViewer();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const prevEntityId = useRef(entityId);

  // The job list is now slim (no photos, for load speed) — a job panel can
  // mount with an empty initialPhotos before the full record arrives a beat
  // later. useState only reads its initial value once, so without this the
  // panel would stay stuck showing no photos even after the real data lands.
  // Re-sync on a job switch, or when we mounted empty and data has now caught up.
  useEffect(() => {
    if (entityId !== prevEntityId.current) {
      prevEntityId.current = entityId;
      setPhotos(initialPhotos);
    } else if (photos.length === 0 && initialPhotos.length > 0) {
      setPhotos(initialPhotos);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityId, initialPhotos]);
  useServerAdditions(entityId, initialPhotos, setPhotos);

  async function savePhotosToDb(updated: typeof photos) {
    try {
      await onSave(entityId, updated);
      onPhotosChange?.(updated);
    } catch {}
  }

  // Resize + re-encode in the browser before upload, same as the customer
  // photo panel. Phone camera photos are often 3-8MB uploaded full-res over
  // cell signal in a driveway, which is why admin uploads felt much slower
  // than the customer-facing panel. Caps the longest edge at 2000px (higher
  // than the customer panel's 1600px, since VIN/plate photos need to stay
  // legible) and re-encodes as JPEG q0.85. Skips HEIC/non-standard types the
  // canvas can't decode — those still upload full-size.
  function compressPhoto(file: File, maxDim = 2000, quality = 0.85): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width > height) { height = Math.round((height * maxDim) / width); width = maxDim; }
            else { width = Math.round((width * maxDim) / height); height = maxDim; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) { reject(new Error('Canvas not supported')); return; }
          ctx.drawImage(img, 0, 0, width, height);
          canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Compression failed')), 'image/jpeg', quality);
        };
        img.onerror = () => reject(new Error('Image failed to load'));
        img.src = reader.result as string;
      };
      reader.onerror = () => reject(new Error('File read failed'));
      reader.readAsDataURL(file);
    });
  }

  // Upload a whole batch with a local accumulator. Previously each file called
  // handleUpload separately and built `[...photos, newPhoto]` from the same
  // stale render-time `photos`, so every save overwrote the last one and only
  // one photo survived.
  async function handleUploadMany(files: File[]) {
    if (!files.length) return;
    setUploading(true);
    setUploadError(null);
    let current = photos;
    for (const file of files) {
      try {
        const isHeic = /heic|heif/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
        const isImage = /^image\//.test(file.type) && !isHeic;
        let uploadBody: Blob = file;
        let uploadName = file.name;
        if (isImage) {
          try {
            uploadBody = await compressPhoto(file);
            uploadName = file.name.replace(/\.\w+$/, '') + '.jpg';
          } catch {
            // Fall back to the original file if compression fails for any reason.
          }
        }
        const formData = new FormData();
        formData.append('file', uploadBody, uploadName);
        formData.append('bookingId', entityId);
        const res = await fetch('/admin-upload-photo', { method: 'POST', body: formData });
        if (!res.ok) throw new Error(await res.text());
        const data = await res.json() as any;
        const newPhoto = { key: data.key, url: data.url, name: uploadName, note: '' };
        current = [...current, newPhoto];
        setPhotos(current);
        await savePhotosToDb(current); // save after each so progress is never lost mid-batch
      } catch (e: any) {
        setUploadError(e.message ?? 'Upload failed');
      }
    }
    setUploading(false);
  }

  function updateNote(key: string, note: string) {
    setPhotos(prev => prev.map(p => p.key === key ? { ...p, note } : p));
    notes.edited();
  }
  const entityRef = useRef(entityId); entityRef.current = entityId;
  const notes = useNotesAutoSave(entityId, photos, uploading, async (id, list) => {
    await onSave(id, list);
    if (entityRef.current === id) onPhotosChange?.(list);
  });

  async function deletePhoto(key: string) {
    const updated = photos.filter(p => p.key !== key);
    setPhotos(updated);
    await savePhotosToDb(updated);
  }

  return (
    <div className="border-t border-gray-800 pt-4 mt-2">
      <div className="text-yellow-600 text-xs font-bold uppercase tracking-widest mb-1">🔒 Admin Photos</div>
      <div className="text-gray-600 text-xs mb-3">Internal records only — VIN plate, license plate, damage, documentation. Not visible to customer.</div>

      <input ref={fileRef} type="file" accept="image/*" multiple className="hidden"
        onChange={async e => {
          const files = Array.from(e.target.files || []);
          await handleUploadMany(files);
          e.target.value = '';
        }}
      />
      <button onClick={() => fileRef.current?.click()} disabled={uploading}
        className={`w-full border border-dashed border-gray-700 text-gray-500 hover:border-yellow-700 hover:text-yellow-600 text-xs font-bold uppercase tracking-wider py-3 transition-colors ${uploading ? 'opacity-50 cursor-not-allowed' : ''}`}>
        {uploading ? '⏳ Uploading…' : '+ Upload Photos'}
      </button>
      {uploadError && <div className="text-red-400 text-xs mt-2">{uploadError}</div>}

      {photos.length > 0 && (
        <div className="mt-3 space-y-3">
          {photos.map(p => (
            <div key={p.key} className="bg-gray-900 border border-gray-800">
              <div className="relative">
                <button onClick={() => viewer.open({ url: p.url, name: p.name })} className="block w-full">
                  <img src={p.url} alt={p.name} className="w-full max-h-48 object-cover" />
                </button>
                <button onClick={() => deletePhoto(p.key)}
                  className="absolute top-2 right-2 w-7 h-7 bg-black/70 text-red-500 hover:bg-red-900/80 flex items-center justify-center text-sm transition-colors">×</button>
                <span className="absolute bottom-2 left-2 text-xs text-gray-400 bg-black/60 px-1.5 py-0.5">{p.name}</span>
              </div>
              <div className="p-2">
                {editingNote === p.key ? (
                  <input
                    autoFocus
                    type="text"
                    value={p.note}
                    onChange={e => updateNote(p.key, e.target.value)}
                    onBlur={() => setEditingNote(null)}
                    onKeyDown={e => e.key === 'Enter' && setEditingNote(null)}
                    placeholder="Add a note…"
                    className="w-full bg-gray-800 border border-gray-700 text-white text-xs px-2.5 py-1.5 outline-none focus:border-yellow-700 placeholder-gray-600 transition-colors"
                  />
                ) : (
                  <button
                    onClick={() => setEditingNote(p.key)}
                    className="w-full text-left text-xs text-gray-400 hover:text-gray-200 transition-colors whitespace-pre-wrap break-words"
                  >
                    {p.note || <span className="italic text-gray-600">+ Add a note…</span>}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {photos.length > 0 && (
        <NotesSaveStatus notes={notes} />
      )}
      <DocViewerModal doc={viewer.doc} onClose={viewer.close} />
    </div>
  );
}

export function PartsCostPanel({ job, onUpdate }: { job: Job; onUpdate: (j: Job) => void }) {
  const [costInput, setCostInput] = useState(job.partsCost != null ? String(job.partsCost) : '');
  const [savingCost, setSavingCost] = useState(false);
  const [costSaved, setCostSaved] = useState(false);
  const [receipts, setReceiptsState] = useState(job.partsReceipts || []);
  const receiptsRef = useRef(receipts);
  const setReceipts = (next: PartsReceipt[]) => { receiptsRef.current = next; setReceiptsState(next); };
  const [reading, setReading] = useState<Record<string, string>>({}); // key -> 'busy' | error text
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const viewer = useDocViewer();
  const fileRef = useRef<HTMLInputElement>(null);
  const prevJobId = useRef(job.id);

  // Re-sync local state when switching to a different job's panel.
  useEffect(() => {
    if (job.id !== prevJobId.current) {
      prevJobId.current = job.id;
      setCostInput(job.partsCost != null ? String(job.partsCost) : '');
      setReceipts(job.partsReceipts || []);
      setCostSaved(false);
    } else if (receipts.length === 0 && (job.partsReceipts || []).length > 0) {
      setReceipts(job.partsReceipts || []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, job.partsReceipts]);

  async function saveCost() {
    const amt = costInput.trim() === '' ? null : Math.round(parseFloat(costInput) * 100) / 100;
    if (costInput.trim() !== '' && (amt === null || isNaN(amt) || amt < 0)) return;
    setSavingCost(true);
    try {
      await patchJob(job.id, { parts_cost: amt });
      onUpdate({ ...job, partsCost: amt });
      setCostSaved(true);
    } finally {
      setSavingCost(false);
    }
  }

  async function saveReceiptsToDb(updated: PartsReceipt[]) {
    await patchJob(job.id, { parts_receipts: JSON.stringify(updated) });
    onUpdate({ ...job, partsReceipts: updated });
  }

  // Batch upload with a local accumulator (see AdminPhotoPanel): per-file
  // calls all read the same stale `receipts`, so only the last one was kept.
  async function handleUploadMany(files: File[]) {
    if (!files.length) return;
    setUploading(true);
    setUploadError(null);
    let current = receipts;
    for (const file of files) {
      try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('bookingId', job.id);
        const res = await fetch('/admin-upload-photo', { method: 'POST', body: formData });
        if (!res.ok) throw new Error(await res.text());
        const data = await res.json() as any;
        const newReceipt: PartsReceipt = {
          key: data.key,
          url: data.url,
          name: file.name,
          type: file.type || '',
          uploadedAt: new Date().toISOString(),
        };
        current = [...current, newReceipt];
        setReceipts(current);
        await saveReceiptsToDb(current);
        readInto(newReceipt.key, file);
      } catch (e: any) {
        setUploadError(e.message ?? 'Upload failed');
      }
    }
    setUploading(false);
  }

  // AI reads the receipt total; the owner adds it with one tap (addToCost).
  async function readInto(key: string, file?: Blob) {
    setReading(prev => ({ ...prev, [key]: 'busy' }));
    try {
      const r = receiptsRef.current.find(x => x.key === key);
      const blob = file || await (await fetch(r!.url)).blob();
      const out = await adminPost('read-photo', { kind: 'receipt', ...(await receiptForAI(blob)) }) as { total: number; store: string; address?: string; date?: string | null };
      const next = receiptsRef.current.map(x => x.key === key ? { ...x, readTotal: out.total, readStore: out.store, readAddress: out.address || '', readDate: out.date ?? null } : x);
      setReceipts(next);
      // Straight to the DB: this finishes later, and onUpdate with this panel's
      // older `job` could undo a parts cost typed meanwhile.
      await patchJob(job.id, { parts_receipts: JSON.stringify(next) });
      setReading(prev => { const n = { ...prev }; delete n[key]; return n; });
      // The drive to that store goes into Mileage by itself (shared/mileage.js partsRunPlan).
      const run = await adminPost('log-parts-run', { jobId: job.id, key }).catch(() => null) as { miles?: number } | null;
      if (run?.miles) {
        const withRun = receiptsRef.current.map(x => x.key === key ? { ...x, runMiles: run.miles } : x);
        setReceipts(withRun);
        await patchJob(job.id, { parts_receipts: JSON.stringify(withRun) });
      }
    } catch (e) {
      setReading(prev => ({ ...prev, [key]: aiError(e) }));
    }
  }

  async function addToCost(key: string) {
    const r = receiptsRef.current.find(x => x.key === key);
    if (!r?.readTotal || r.addedToCost) return;
    const amt = Math.round(((parseFloat(costInput) || 0) + r.readTotal) * 100) / 100;
    const next = receiptsRef.current.map(x => x.key === key ? { ...x, addedToCost: true } : x);
    await patchJob(job.id, { parts_cost: amt, parts_receipts: JSON.stringify(next) });
    setReceipts(next);
    setCostInput(String(amt));
    setCostSaved(true);
    onUpdate({ ...job, partsCost: amt, partsReceipts: next });
  }

  async function deleteReceipt(key: string) {
    const updated = receipts.filter(r => r.key !== key);
    setReceipts(updated);
    await saveReceiptsToDb(updated);
  }

  function isViewableImage(r: PartsReceipt) {
    const isImg = /^image\//.test(r.type) || /\.(jpe?g|png|gif|webp)$/i.test(r.name);
    const isHeic = /heic|heif/i.test(r.type) || /\.hei[cf]$/i.test(r.name);
    return isImg && !isHeic;
  }
  function fileIcon(r: PartsReceipt) {
    if (/\.pdf$/i.test(r.name) || /pdf/i.test(r.type)) return '📄';
    if (/heic|heif/i.test(r.type) || /\.hei[cf]$/i.test(r.name)) return '🖼️';
    return '📎';
  }

  const totalPaid = job.amountPaid || (job.jobStatus === 'PAID' ? (job.invoiceAmount || 0) + (job.taxAmount || 0) : 0);
  const partsCostVal = job.partsCost || 0;
  const taxCollected = job.taxAmount || 0;
  // Net Profit = what you actually keep: total paid minus the sales tax
  // collected (that's owed to AZ, not income) minus parts cost.
  const netProfit = Math.round((totalPaid - taxCollected - partsCostVal) * 100) / 100;

  return (
    <div className="border-t border-gray-800 pt-4 mt-2">
      <div className="text-yellow-600 text-xs font-bold uppercase tracking-widest mb-1">🔒 Parts Cost & Profit</div>
      <div className="text-gray-600 text-xs mb-3">Admin only — never shown to the customer.</div>

      <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Amount Paid for Parts</label>
      <div className="flex gap-2 mb-1">
        <div className="flex items-center gap-1 bg-gray-900 border border-gray-700 px-2.5 flex-1">
          <span className="text-gray-500 text-xs font-bold">$</span>
          <input
            type="number"
            min="0"
            step="0.01"
            value={costInput}
            onChange={e => { setCostInput(e.target.value); setCostSaved(false); }}
            placeholder="0.00"
            className="bg-transparent text-white py-2 text-sm font-mono w-full outline-none placeholder-gray-700"
          />
        </div>
        <button aria-busy={!!savingCost}
          onClick={saveCost}
          disabled={savingCost}
          className={`px-4 text-xs font-bold uppercase tracking-wider border transition-colors ${
            costSaved ? 'border-emerald-800 text-emerald-600' : 'border-yellow-700 text-yellow-600 hover:bg-yellow-900/20'
          }`}
        >
          {savingCost ? 'Saving…' : costSaved ? '✓ Saved' : 'Save'}
        </button>
      </div>

      {/* Receipt upload */}
      <input ref={fileRef} type="file" accept="image/*,.heic,.heif,application/pdf,.pdf" multiple className="hidden"
        onChange={async e => {
          const files = Array.from(e.target.files || []);
          await handleUploadMany(files);
          e.target.value = '';
        }}
      />
      <button onClick={() => fileRef.current?.click()} disabled={uploading}
        className={`w-full mt-3 border border-dashed border-gray-700 text-gray-500 hover:border-yellow-700 hover:text-yellow-600 text-xs font-bold uppercase tracking-wider py-3 transition-colors ${uploading ? 'opacity-50 cursor-not-allowed' : ''}`}>
        {uploading ? '⏳ Uploading…' : '+ Upload Parts Receipt (HEIC, JPG, PDF)'}
      </button>
      {uploadError && <div className="text-red-400 text-xs mt-2">{uploadError}</div>}

      {receipts.length > 0 && (
        <div className="mt-3 space-y-2">
          {receipts.map(r => (
            <div key={r.key} className="flex items-center gap-2 bg-gray-900 border border-gray-800 p-2">
              {isViewableImage(r) ? (
                <button onClick={() => viewer.open({ url: r.url, name: r.name })} className="flex-shrink-0">
                  <img src={r.url} alt={r.name} className="w-10 h-10 object-cover" />
                </button>
              ) : (
                <span className="w-10 h-10 flex items-center justify-center text-lg flex-shrink-0 bg-gray-800">{fileIcon(r)}</span>
              )}
              <span className="flex-1 min-w-0 text-xs">
                <span className="block text-gray-400 truncate">{r.name}</span>
                {reading[r.key] === 'busy' ? <span className="text-gray-500">Reading receipt…</span>
                  : r.addedToCost ? <span className="text-emerald-500">✓ ${r.readTotal?.toFixed(2)} added to parts cost{r.runMiles ? ` · 🚗 ${r.runMiles} mi parts run logged` : ''}</span>
                  : r.readTotal ? (
                    <button onClick={() => addToCost(r.key)} className="mt-1 border border-yellow-700 text-yellow-500 hover:bg-yellow-900/20 font-bold px-2 py-1 text-left">
                      {r.readStore ? `${r.readStore} · ` : ''}${r.readTotal.toFixed(2)} — Add to parts cost
                    </button>
                  ) : null}
                {r.readTotal && !r.addedToCost && r.runMiles ? <span className="block text-sky-400">🚗 {r.runMiles} mi parts run logged</span> : null}
                {reading[r.key] === 'busy' || r.addedToCost || r.readTotal ? null : reading[r.key] ? (
                    <span className="text-red-400">{reading[r.key]} <button onClick={() => readInto(r.key)} className="underline">Try again</button></span>
                  ) : (
                    <button onClick={() => readInto(r.key)} className="text-yellow-600 hover:text-yellow-400 font-bold">Read total</button>
                  )}
              </span>
              <button onClick={() => viewer.open({ url: r.url, name: r.name })}
                className="text-xs font-bold uppercase tracking-wider text-gray-500 hover:text-yellow-500 flex-shrink-0 transition-colors">View</button>
              <button onClick={() => deleteReceipt(r.key)}
                className="text-gray-600 hover:text-red-500 transition-colors flex-shrink-0" title="Delete">×</button>
            </div>
          ))}
        </div>
      )}

      {/* Net profit calculator */}
      <div className="mt-4 border border-gray-800 bg-gray-900/40 p-3 space-y-1.5">
        <div className="flex justify-between text-xs">
          <span className="text-gray-500">Total Paid (by customer)</span>
          <span className="text-emerald-400 font-mono">${totalPaid.toFixed(2)}</span>
        </div>
        <div className="flex justify-between text-xs">
          <span className="text-gray-500">Sales Tax Collected (owed to AZ, not income)</span>
          <span className="text-gray-400 font-mono">-${taxCollected.toFixed(2)}</span>
        </div>
        <div className="flex justify-between text-xs">
          <span className="text-gray-500">Parts Cost</span>
          <span className="text-red-400 font-mono">-${partsCostVal.toFixed(2)}</span>
        </div>
        <div className="flex justify-between text-sm pt-1.5 border-t border-gray-800">
          <span className="text-gray-300 font-bold uppercase tracking-wider text-xs">Net Profit</span>
          <span className={`font-mono font-black ${netProfit >= 0 ? 'text-emerald-400' : 'text-red-500'}`}>${netProfit.toFixed(2)}</span>
        </div>
      </div>
      <DocViewerModal doc={viewer.doc} onClose={viewer.close} />
    </div>
  );
}

export function PhotoPanel({ job, onUpdate }: { job: Job; onUpdate: (j: Job) => void }) {
  const [photos, setPhotos] = useState<JobPhoto[]>(job.jobPhotos || []);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState<string | null>(null);
  const [migrating, setMigrating] = useState(false);
  const migratingRef = useRef(false);
  const prevJobId = useRef(job.id);

  // Same fix as AdminPhotoPanel: the job list is slim (no photos) for load
  // speed, so this panel can mount before the full record (with real photos)
  // arrives. Catch up once it does, without clobbering in-progress local edits.
  useEffect(() => {
    if (job.id !== prevJobId.current) {
      prevJobId.current = job.id;
      setPhotos(job.jobPhotos || []);
      migratingRef.current = false;
    } else if (photos.length === 0 && (job.jobPhotos || []).length > 0) {
      setPhotos(job.jobPhotos || []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, job.jobPhotos]);
  useServerAdditions(job.id, job.jobPhotos, setPhotos);

  async function persist(updated: JobPhoto[]) {
    await patchJob(job.id, { job_photos: JSON.stringify(updated) });
    onUpdate({ ...job, jobPhotos: updated });
  }

  async function uploadBlob(blob: Blob, filename: string): Promise<{ key: string; url: string }> {
    const formData = new FormData();
    formData.append('file', blob, filename);
    formData.append('bookingId', job.id);
    const res = await fetch('/customer-upload-photo', { method: 'POST', body: formData });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  // One-time cleanup for older jobs: photos saved before the R2 fix have the
  // full-resolution image base64-encoded directly into this DB row. Resending
  // that bloat on every save (e.g. clicking "Save Notes") is what caused saves
  // to hang/502 — even after this fix, *existing* jobs still had that old data
  // sitting in job_photos. Migrate any legacy base64 photo to R2 in the
  // background, replacing the inline base64 with a small {key,url} reference
  // so future saves stay small. Runs whenever `photos` changes (not just on
  // mount) since this panel can mount empty before the full job record — the
  // one with the actual legacy photos — arrives a beat later.
  useEffect(() => {
    const legacy = photos.filter(p => p.dataUrl && !p.url);
    if (!legacy.length || migratingRef.current) return;
    migratingRef.current = true;

    (async () => {
      setMigrating(true);
      let current = photos;
      for (const photo of legacy) {
        try {
          const blob = await (await fetch(photo.dataUrl as string)).blob();
          const { key, url } = await uploadBlob(blob, `${photo.id}.jpg`);
          current = current.map(p => p.id === photo.id ? { id: p.id, key, url, note: p.note, takenAt: p.takenAt } : p);
          setPhotos(current);
          await persist(current);
        } catch {
          // Leave this one as legacy base64 if migration fails (e.g. offline) —
          // it'll just be retried next time the panel loads.
        }
      }
      setMigrating(false);
      migratingRef.current = false;
    })();
  }, [photos]);

  // Resize + re-encode in the browser before upload. Phone camera photos are
  // often 3-8MB each — uploading them full-res (and previously, as base64 text
  // crammed into one DB column) is what made multi-photo saves hang. Capping
  // the longest edge at 1600px and re-encoding as JPEG q0.8 keeps each upload
  // small and fast while still looking sharp on the estimate/invoice page.
  function compressImage(file: File, maxDim = 1600, quality = 0.8): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width > height) { height = Math.round((height * maxDim) / width); width = maxDim; }
            else { width = Math.round((width * maxDim) / height); height = maxDim; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) { reject(new Error('Canvas not supported')); return; }
          ctx.drawImage(img, 0, 0, width, height);
          canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Compression failed')), 'image/jpeg', quality);
        };
        img.onerror = () => reject(new Error('Image failed to load'));
        img.src = reader.result as string;
      };
      reader.onerror = () => reject(new Error('File read failed'));
      reader.readAsDataURL(file);
    });
  }

  async function handleCapture(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;

    setUploading(true);
    setUploadError(null);
    let current = photos;

    for (const file of files) {
      try {
        const compressed = await compressImage(file);
        const safeName = file.name.replace(/\.\w+$/, '') + '.jpg';
        const { key, url } = await uploadBlob(compressed, safeName);
        const newPhoto: JobPhoto = {
          id: crypto.randomUUID(),
          key,
          url,
          note: '',
          takenAt: new Date().toISOString(),
        };
        current = [...current, newPhoto];
        setPhotos(current);
        await persist(current); // save after each photo so progress is never lost mid-batch
      } catch (err: any) {
        setUploadError(err.message ?? 'Upload failed — try again');
      }
    }

    setUploading(false);
  }

  function updateNote(id: string, note: string) {
    setPhotos(prev => prev.map(p => p.id === id ? { ...p, note } : p));
    notes.edited();
  }
  const jobRef = useRef(job); jobRef.current = job;
  const notes = useNotesAutoSave(job.id, photos, uploading || migrating, async (id, list) => {
    await patchJob(id, { job_photos: JSON.stringify(list) });
    if (jobRef.current.id === id) onUpdate({ ...jobRef.current, jobPhotos: list });
  });

  async function deletePhoto(id: string) {
    const updated = photos.filter(p => p.id !== id);
    setPhotos(updated);
    await persist(updated);
  }

  return (
    <div className="space-y-4">
      {/* Capture buttons — two separate so library is always accessible */}
      <div className="grid grid-cols-2 gap-2">
        <label className={`flex flex-col items-center justify-center gap-1.5 bg-gray-800 border-2 border-dashed border-gray-600 hover:border-red-600 text-gray-400 hover:text-white py-4 transition-colors ${uploading || migrating ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
          <span className="text-xl">📷</span>
          <span className="text-xs font-bold uppercase tracking-widest">Camera</span>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            disabled={uploading || migrating}
            className="hidden"
            onChange={handleCapture}
          />
        </label>
        <label className={`flex flex-col items-center justify-center gap-1.5 bg-gray-800 border-2 border-dashed border-gray-600 hover:border-red-600 text-gray-400 hover:text-white py-4 transition-colors ${uploading || migrating ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
          <span className="text-xl">🖼️</span>
          <span className="text-xs font-bold uppercase tracking-widest">Library</span>
          <input
            type="file"
            accept="image/*"
            multiple
            disabled={uploading || migrating}
            className="hidden"
            onChange={handleCapture}
          />
        </label>
      </div>
      <div className="text-gray-700 text-xs text-center">
        {migrating ? '⏳ Optimizing older photos…' : uploading ? '⏳ Uploading…' : 'Add notes per photo after uploading'}
      </div>
      {uploadError && <div className="text-red-400 text-xs text-center">{uploadError}</div>}

      {/* Photo grid */}
      {photos.length === 0 && (
        <div className="text-center py-8 text-gray-700 text-sm">No photos yet</div>
      )}

      <div className="space-y-3">
        {photos.map((photo) => (
          <div key={photo.id} className="bg-gray-900 border border-gray-800">
            <div className="relative">
              <img src={photo.url || photo.dataUrl} alt="Job photo" className="w-full max-h-48 object-cover" />
              <button
                onClick={() => deletePhoto(photo.id)}
                className="absolute top-2 right-2 w-7 h-7 bg-black/70 text-red-500 hover:bg-red-900/80 flex items-center justify-center text-sm transition-colors"
              >×</button>
              <span className="absolute bottom-2 left-2 text-xs text-gray-400 bg-black/60 px-1.5 py-0.5">
                {new Date(photo.takenAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Phoenix' })}
              </span>
            </div>
            <div className="p-3">
              {editingNote === photo.id ? (
                <div className="flex gap-2">
                  <input
                    autoFocus
                    type="text"
                    value={photo.note}
                    onChange={e => updateNote(photo.id, e.target.value)}
                    onBlur={() => setEditingNote(null)}
                    onKeyDown={e => e.key === 'Enter' && setEditingNote(null)}
                    placeholder="Add a note…"
                    className="flex-1 bg-gray-800 border border-gray-600 text-white px-2 py-1.5 text-xs focus:border-red-600 outline-none"
                  />
                </div>
              ) : (
                <button
                  onClick={() => setEditingNote(photo.id)}
                  className="w-full text-left text-xs text-gray-500 hover:text-gray-300 transition-colors"
                >
                  {photo.note || <span className="italic">+ Add note…</span>}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {photos.length > 0 && (
        <NotesSaveStatus notes={notes} />
      )}
    </div>
  );
}

// ── VIDEO PANEL (customer-facing — shown on the invoice page) ───────────────
const MAX_VIDEO_BYTES = 80 * 1024 * 1024; // 80MB safety cap — matches customer-upload-video.js

export function VideoPanel({ job, onUpdate }: { job: Job; onUpdate: (j: Job) => void }) {
  const [videos, setVideos] = useState<JobVideo[]>(job.jobVideos || []);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState<string | null>(null);
  const prevJobId = useRef(job.id);

  // Same slim/full record sync fix used by PhotoPanel — job list is slim
  // (no videos, for load speed), so this panel can mount before the full
  // record arrives a beat later.
  useEffect(() => {
    if (job.id !== prevJobId.current) {
      prevJobId.current = job.id;
      setVideos(job.jobVideos || []);
    } else if (videos.length === 0 && (job.jobVideos || []).length > 0) {
      setVideos(job.jobVideos || []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, job.jobVideos]);
  useServerAdditions(job.id, job.jobVideos, setVideos);

  async function persist(updated: JobVideo[]) {
    await patchJob(job.id, { job_videos: JSON.stringify(updated) });
    onUpdate({ ...job, jobVideos: updated });
  }

  async function handleCapture(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;

    setUploading(true);
    setUploadError(null);
    let current = videos;

    for (const file of files) {
      if (file.size > MAX_VIDEO_BYTES) {
        setUploadError(`${file.name} is too large (80MB max)`);
        continue;
      }
      try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('bookingId', job.id);
        const res = await fetch('/customer-upload-video', { method: 'POST', body: formData });
        if (!res.ok) throw new Error(await res.text());
        const { key, url } = await res.json() as any;
        const newVideo: JobVideo = {
          id: crypto.randomUUID(),
          key,
          url,
          note: '',
          takenAt: new Date().toISOString(),
        };
        current = [...current, newVideo];
        setVideos(current);
        await persist(current); // save after each video so progress is never lost mid-batch
      } catch (err: any) {
        setUploadError(err.message ?? 'Upload failed — try again');
      }
    }

    setUploading(false);
  }

  function updateNote(id: string, note: string) {
    setVideos(prev => prev.map(v => v.id === id ? { ...v, note } : v));
    notes.edited();
  }
  const jobRef = useRef(job); jobRef.current = job;
  const notes = useNotesAutoSave(job.id, videos, uploading, async (id, list) => {
    await patchJob(id, { job_videos: JSON.stringify(list) });
    if (jobRef.current.id === id) onUpdate({ ...jobRef.current, jobVideos: list });
  });

  async function deleteVideo(id: string) {
    const updated = videos.filter(v => v.id !== id);
    setVideos(updated);
    await persist(updated);
  }

  const clips = videos.filter(v => !isJobLink(v));
  const links = videos.filter(isJobLink);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState('');
  async function addLink() {
    const url = cleanLinkUrl(linkUrl);
    if (!url) { setLinkError('Enter a web address (https://…).'); return; }
    const updated = [...videos, { id: crypto.randomUUID(), kind: 'link' as const, url, note: linkLabel.trim() || url, takenAt: new Date().toISOString() }];
    setVideos(updated); setLinkLabel(''); setLinkUrl(''); setLinkError('');
    await persist(updated);
  }

  return (
    <div className="space-y-4">
      {/* Capture buttons — two separate so library is always accessible */}
      <div className="grid grid-cols-2 gap-2">
        <label className={`flex flex-col items-center justify-center gap-1.5 bg-gray-800 border-2 border-dashed border-gray-600 hover:border-red-600 text-gray-400 hover:text-white py-4 transition-colors ${uploading ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
          <span className="text-xl">🎥</span>
          <span className="text-xs font-bold uppercase tracking-widest">Camera</span>
          <input
            type="file"
            accept="video/*"
            capture="environment"
            multiple
            disabled={uploading}
            className="hidden"
            onChange={handleCapture}
          />
        </label>
        <label className={`flex flex-col items-center justify-center gap-1.5 bg-gray-800 border-2 border-dashed border-gray-600 hover:border-red-600 text-gray-400 hover:text-white py-4 transition-colors ${uploading ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
          <span className="text-xl">📁</span>
          <span className="text-xs font-bold uppercase tracking-widest">Library</span>
          <input
            type="file"
            accept="video/*"
            multiple
            disabled={uploading}
            className="hidden"
            onChange={handleCapture}
          />
        </label>
      </div>
      <div className="text-gray-700 text-xs text-center">
        {uploading ? '⏳ Uploading…' : 'Up to 80MB per video — add notes after uploading'}
      </div>
      {uploadError && <div className="text-red-400 text-xs text-center">{uploadError}</div>}

      {/* Video list */}
      {clips.length === 0 && (
        <div className="text-center py-8 text-gray-700 text-sm">No videos yet</div>
      )}

      <div className="space-y-3">
        {clips.map((video) => (
          <div key={video.id} className="bg-gray-900 border border-gray-800">
            <div className="relative">
              <video src={video.url} controls className="w-full max-h-48 bg-black" />
              <button
                onClick={() => deleteVideo(video.id)}
                className="absolute top-2 right-2 w-7 h-7 bg-black/70 text-red-500 hover:bg-red-900/80 flex items-center justify-center text-sm transition-colors"
              >×</button>
              <span className="absolute bottom-2 left-2 text-xs text-gray-400 bg-black/60 px-1.5 py-0.5">
                {new Date(video.takenAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Phoenix' })}
              </span>
            </div>
            <div className="p-3">
              {editingNote === video.id ? (
                <div className="flex gap-2">
                  <input
                    autoFocus
                    type="text"
                    value={video.note}
                    onChange={e => updateNote(video.id, e.target.value)}
                    onBlur={() => setEditingNote(null)}
                    onKeyDown={e => e.key === 'Enter' && setEditingNote(null)}
                    placeholder="Add a note…"
                    className="flex-1 bg-gray-800 border border-gray-600 text-white px-2 py-1.5 text-xs focus:border-red-600 outline-none"
                  />
                </div>
              ) : (
                <button
                  onClick={() => setEditingNote(video.id)}
                  className="w-full text-left text-xs text-gray-500 hover:text-gray-300 transition-colors"
                >
                  {video.note || <span className="italic">+ Add note…</span>}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {clips.length > 0 && (
        <NotesSaveStatus notes={notes} />
      )}

      {/* Links — shown to the customer after the videos */}
      <div className="border-t border-gray-800 pt-4">
        <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">🔗 Links</div>
        <div className="space-y-2 mb-3">
          {links.map(link => (
            <div key={link.id} className="flex items-center gap-2 bg-gray-900 border border-gray-800 px-3 py-2">
              <a href={link.url} target="_blank" rel="noopener noreferrer" className="flex-1 min-w-0">
                <span className="block text-white text-sm font-bold truncate">{link.note}</span>
                <span className="block text-gray-500 text-xs truncate">{link.url}</span>
              </a>
              <button onClick={() => deleteVideo(link.id)} className="text-gray-500 hover:text-red-500 text-lg px-1" title="Remove link">×</button>
            </div>
          ))}
          {links.length === 0 && <div className="text-gray-700 text-sm">No links yet</div>}
        </div>
        <div className="space-y-2">
          <input value={linkLabel} onChange={e => setLinkLabel(e.target.value)} placeholder="Label (e.g. Part you need)"
            className="w-full bg-gray-800 border border-gray-600 text-white px-3 py-2 text-sm focus:border-red-600 outline-none" />
          <div className="flex gap-2">
            <input value={linkUrl} onChange={e => { setLinkUrl(e.target.value); setLinkError(''); }} onKeyDown={e => e.key === 'Enter' && addLink()}
              placeholder="https://…" inputMode="url"
              className="flex-1 min-w-0 bg-gray-800 border border-gray-600 text-white px-3 py-2 text-sm focus:border-red-600 outline-none" />
            <button onClick={addLink} disabled={!linkUrl.trim()}
              className="bg-gray-700 hover:bg-gray-600 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest px-4 transition-colors">Add</button>
          </div>
          {linkError && <div className="text-red-400 text-xs">{linkError}</div>}
        </div>
      </div>
    </div>
  );
}



// ── INSPECTION PANEL (admin — tire pressure, tread, DTC codes) ───────────────

const EMPTY_TIRES: TireReading = { fl: '', fr: '', rl: '', rr: '' };
const TIRE_POSITIONS = [
  { key: 'fl', label: 'FL' },
  { key: 'fr', label: 'FR' },
  { key: 'rl', label: 'RL' },
  { key: 'rr', label: 'RR' },
] as const;

export function InspectionPanel({ job, onUpdate }: { job: Job; onUpdate: (j: Job) => void }) {
  const init = job.inspectionData ?? { tirePressure: { ...EMPTY_TIRES }, tireTread: { ...EMPTY_TIRES }, dtcCodes: [] };
  const [pressure, setPressure] = useState<TireReading>({ ...init.tirePressure });
  const [tread, setTread] = useState<TireReading>({ ...init.tireTread });
  const [codes, setCodes] = useState<DtcCode[]>(init.dtcCodes.length ? init.dtcCodes : []);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(true);
  const prevJobId = useRef(job.id);

  // The job list is slim (no inspection data, for load speed), so this panel
  // can mount before the full record arrives a beat later. Catch up once it
  // does — but only while `saved` is still true, i.e. the admin hasn't
  // started entering readings yet, so we never clobber unsaved local edits.
  useEffect(() => {
    const isNewJob = job.id !== prevJobId.current;
    if (isNewJob) prevJobId.current = job.id;
    if (isNewJob || saved) {
      const data = job.inspectionData ?? { tirePressure: { ...EMPTY_TIRES }, tireTread: { ...EMPTY_TIRES }, dtcCodes: [] };
      setPressure({ ...data.tirePressure });
      setTread({ ...data.tireTread });
      setCodes(data.dtcCodes.length ? data.dtcCodes : []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, job.inspectionData]);

  function markDirty() { setSaved(false); }

  function addCode() {
    setCodes(prev => [...prev, { id: crypto.randomUUID(), code: '', plan: '' }]);
    markDirty();
  }
  function removeCode(id: string) { setCodes(prev => prev.filter(c => c.id !== id)); markDirty(); }
  function updateCode(id: string, field: 'code' | 'plan', val: string) {
    setCodes(prev => prev.map(c => c.id === id ? { ...c, [field]: val } : c));
    markDirty();
  }

  async function save() {
    setSaving(true);
    // Keep everything else in the record (the next-visit check lives here too).
    const inspectionData: InspectionData = { ...(job.inspectionData || {}), tirePressure: pressure, tireTread: tread, dtcCodes: codes };
    await patchJob(job.id, { inspection_data: JSON.stringify(inspectionData) });
    onUpdate({ ...job, inspectionData });
    setSaving(false);
    setSaved(true);
  }

  const TireGrid = ({ label, values, onChange }: { label: string; values: TireReading; onChange: (k: keyof TireReading, v: string) => void }) => (
    <div>
      <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-2">{label}</div>
      <div className="grid grid-cols-2 gap-2">
        {TIRE_POSITIONS.map(({ key, label: pos }) => (
          <div key={key} className="flex items-center gap-2 bg-gray-900 border border-gray-800 px-3 py-2">
            <span className="text-gray-600 text-xs font-bold w-6 flex-shrink-0">{pos}</span>
            <input
              type="text"
              inputMode="decimal"
              value={values[key]}
              onChange={e => { onChange(key, e.target.value); markDirty(); }}
              placeholder="—"
              className="flex-1 bg-transparent text-white text-sm font-mono outline-none min-w-0"
            />
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      <TireGrid
        label="Tire Pressure (PSI)"
        values={pressure}
        onChange={(k, v) => setPressure(prev => ({ ...prev, [k]: v }))}
      />
      <TireGrid
        label="Tire Tread Depth (32nds)"
        values={tread}
        onChange={(k, v) => setTread(prev => ({ ...prev, [k]: v }))}
      />

      {/* DTC Codes */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <div className="text-gray-500 text-xs font-bold uppercase tracking-widest">Diagnostic Codes (DTC)</div>
          <button onClick={addCode} className="text-xs font-bold text-red-500 hover:text-red-400 uppercase tracking-widest">+ Add Code</button>
        </div>
        {codes.length === 0 && (
          <div className="text-gray-700 text-xs italic py-3 text-center">No codes — tap + Add Code to log one</div>
        )}
        <div className="space-y-3">
          {codes.map(c => (
            <div key={c.id} className="bg-gray-900 border border-gray-800 p-3 space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={c.code}
                  onChange={e => updateCode(c.id, 'code', e.target.value.toUpperCase())}
                  placeholder="e.g. P0420"
                  className="bg-gray-800 border border-gray-700 text-white text-sm font-mono px-3 py-1.5 w-32 outline-none focus:border-red-600"
                />
                <button onClick={() => removeCode(c.id)} className="ml-auto text-gray-700 hover:text-red-500 text-lg leading-none transition-colors">×</button>
              </div>
              <textarea
                value={c.plan}
                onChange={e => updateCode(c.id, 'plan', e.target.value)}
                placeholder="Plan to fix / replace — explain what this code means and how you'll address it…"
                rows={3}
                className="w-full bg-gray-800 border border-gray-700 text-white text-sm px-3 py-2 outline-none focus:border-red-600 resize-none"
              />
            </div>
          ))}
        </div>
      </div>

      <button aria-busy={!!saving}
        onClick={save}
        disabled={saving || saved}
        className="w-full bg-gray-700 hover:bg-gray-600 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest py-3 transition-colors"
      >
        {saving ? 'Saving…' : saved ? '✓ Saved' : 'Save Inspection Data'}
      </button>

      <div className="border-t border-gray-800 pt-6">
        <NextVisitCheck job={job} onSaved={d => onUpdate({ ...job, inspectionData: d as unknown as InspectionData })} />
      </div>
    </div>
  );
}

// Saves a text field `ms` after typing stops — only that one field, no reload,
// so photos and other edits on screen stay put. `key` is the job id: switching
// jobs saves the previous job's pending text first, and leaving saves right away.
export function useAutoSave(key: string, value: string, dirty: boolean, save: (key: string, value: string) => Promise<void>, ms = 3000) {
  const saveRef = useRef(save); saveRef.current = save;
  const pending = useRef<{ key: string; value: string } | null>(null);
  useEffect(() => {
    const p = pending.current;
    if (p && p.key !== key) void saveRef.current(p.key, p.value).catch(e => console.warn('Autosave failed', e));
    pending.current = null;
    if (!dirty) return;
    pending.current = { key, value };
    const t = setTimeout(() => { pending.current = null; void saveRef.current(key, value).catch(e => console.warn('Autosave failed', e)); }, ms);
    return () => clearTimeout(t);
  }, [key, value, dirty, ms]);
  useEffect(() => () => { const p = pending.current; if (p) void saveRef.current(p.key, p.value).catch(() => {}); }, []);
}

// Helper payouts (/admin/pay) — net profit subtracts them on the day paid.
// [] until pay_migration.sql has run (the server answers [] then).
export type HelperPayout = { paid_on: string; amount: number; owner_draw?: boolean };
export function useHelperPayouts(): HelperPayout[] {
  const [payouts, setPayouts] = useState<HelperPayout[]>([]);
  useEffect(() => { adminPost('pay-payouts').then((r: unknown) => setPayouts(Array.isArray(r) ? r as HelperPayout[] : []), () => {}); }, []);
  return payouts;
}

// License plate box for Job Overview, New Job and the Tech app. "Free Lookup" opens
// FaxVIN in the owner's browser (it has a human check, so nothing here can read the
// result): copy the VIN from that page into the VIN box. "Look Up" is the paid
// automatic lookup and only shows once its keys are set in Cloudflare.
let plateAutoReady: Promise<boolean> | null = null;
const plateAuto = () => (plateAutoReady ??= adminPost('plate-lookup-status').then((r: any) => !!r?.ready, () => false));

export function PlateLookup({ plate, state, vin, onChange, onFound }: {
  plate: string; state: string; vin: string;
  onChange: (plate: string, state: string) => void;
  onFound: (vin: string, vehicle: string) => void;
}) {
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string; use?: { vin: string; vehicle: string } } | null>(null);
  useEffect(() => { void plateAuto().then(setAuto); }, []);
  const ready = plate.length >= 2 && state.length === 2;

  async function lookUp() {
    setBusy(true);
    setMsg(null);
    try {
      const d = await adminPost('plate-lookup', { plate, state });
      if (d?.error) { setMsg({ kind: 'err', text: d.error }); return; }
      const found = cleanVin(d.vin || '');
      // A VIN already on the job is never replaced without asking.
      if (found && vin && found !== vin) {
        setMsg({ kind: 'warn', text: `Plate shows VIN ${found} (${d.vehicle}), which doesn't match this job.`, use: { vin: found, vehicle: d.vehicle } });
        return;
      }
      setMsg({ kind: 'ok', text: `Found ${d.vehicle}${d.cached ? ' (saved lookup, no charge)' : ''}` });
      onFound(found, d.vehicle);
    } catch (e: any) {
      setMsg({ kind: 'err', text: e?.message ?? 'Plate lookup failed.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-1">
        <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider">License Plate</label>
        <span className="flex items-center gap-3">
          {ready && (
            <a href={`https://www.faxvin.com/license-plate-lookup/decoding?plate=${encodeURIComponent(plate)}&state=${encodeURIComponent(state)}`} target="_blank" rel="noopener noreferrer"
              onClick={() => setMsg({ kind: 'ok', text: 'Copy the VIN from that page and paste it in the VIN box.' })}
              className="text-xs font-bold uppercase tracking-wider text-red-500 hover:text-red-400 transition-colors">Free Lookup ↗</a>
          )}
          {auto && (
            <button type="button" onClick={lookUp} disabled={busy || !ready}
              className="text-xs font-bold uppercase tracking-wider text-red-500 hover:text-red-400 disabled:text-gray-700 disabled:cursor-not-allowed transition-colors">
              {busy ? 'Looking up…' : 'Look Up'}
            </button>
          )}
        </span>
      </div>
      <div className="flex gap-2">
        <input type="text" value={plate} onChange={e => { setMsg(null); onChange(cleanPlate(e.target.value), state); }} placeholder="ABC1234" maxLength={8} aria-label="License plate"
          className="flex-1 min-w-0 bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors font-mono" />
        <input type="text" value={state} onChange={e => { setMsg(null); onChange(plate, e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2)); }} placeholder="AZ" aria-label="Plate state"
          className="w-14 bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors font-mono text-center" />
      </div>
      {msg && (
        <div className={`text-xs mt-1 ${msg.kind === 'ok' ? 'text-emerald-500' : msg.kind === 'warn' ? 'text-yellow-500' : 'text-red-400'}`}>
          {msg.text}
          {msg.use && (
            <button type="button" onClick={() => { const u = msg.use; setMsg(null); if (u) onFound(u.vin, u.vehicle); }}
              className="ml-2 underline text-gray-500 hover:text-gray-300">Use it</button>
          )}
        </div>
      )}
    </div>
  );
}

// ── ESTIMATE PANEL (inside admin job detail) ──────────────────────────────────

export function EstimatePanel({ job, onUpdate }: { job: Job; onUpdate: (j: Job) => void }) {
  const [lineItems, setLineItems] = useState<LineItem[]>(job.lineItems?.length ? job.lineItems : [
    { id: 'mobile', label: 'Mobile Service Fee', amount: MOBILE_FEE, type: 'mobile' },
  ]);
  const [notes, setNotes] = useState(job.estimateNotes);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const alreadySent = job.jobStatus === 'ESTIMATE_SENT' || job.jobStatus === 'SIGNED' || job.jobStatus === 'IN_PROGRESS' || job.jobStatus === 'COMPLETED' || job.jobStatus === 'INVOICED' || job.jobStatus === 'PAID';
  const estimateUrl = `https://gidgarage.com/estimate?id=${job.id}`;
  function copyEstimateLink() {
    navigator.clipboard.writeText(estimateUrl).then(() => {
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    }).catch(() => alert(`Couldn't copy automatically — here's the link:\n\n${estimateUrl}`));
  }
  const prevJobId = useRef(job.id);
  const hasLocalEdits = useRef(false);
  // Scope notes save themselves 3s after typing (same field the Tech app edits).
  const jobRef = useRef(job); jobRef.current = job;
  const notesDirty = prevJobId.current === job.id && (notes || '') !== (job.estimateNotes || '');
  useAutoSave(job.id, notes || '', notesDirty, async (id, v) => {
    await patchJob(id, { estimate_notes: v });
    if (jobRef.current.id === id) onUpdate({ ...jobRef.current, estimateNotes: v });
  });

  // The job list is slim (no line items, for load speed), so this panel can
  // mount before the full record arrives a beat later. Catch up once it does,
  // unless the admin has already started editing the estimate themselves.
  useEffect(() => {
    if (job.id !== prevJobId.current) {
      prevJobId.current = job.id;
      hasLocalEdits.current = false;
      setLineItems(job.lineItems?.length ? job.lineItems : [{ id: 'mobile', label: 'Mobile Service Fee', amount: MOBILE_FEE, type: 'mobile' }]);
      setNotes(job.estimateNotes);
    } else if (!hasLocalEdits.current && job.lineItems?.length) {
      setLineItems(job.lineItems);
      setNotes(job.estimateNotes);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, job.lineItems, job.estimateNotes]);


  const total = lineItems.reduce((s, i) => s + i.amount, 0);
  const [rawAmounts, setRawAmounts] = useState<Record<string, string>>({});

  // Line items save themselves 3s after the last edit, same as scope notes
  // (same fields as Save Draft; never touches status or the signature).
  const itemsJson = JSON.stringify(lineItems);
  const itemsDirty = prevJobId.current === job.id && hasLocalEdits.current && itemsJson !== JSON.stringify(job.lineItems ?? []);
  useAutoSave(job.id, itemsJson, itemsDirty, async (id, v) => {
    const items = JSON.parse(v) as LineItem[];
    const amount = items.reduce((sum, i) => sum + i.amount, 0);
    const tax = taxFromItems(items);
    await patchJob(id, { estimate_amount: amount, line_items: v, tax_amount: tax, tax_rate_snapshot: TAX_RATE });
    if (jobRef.current.id === id) onUpdate({ ...jobRef.current, estimateAmount: amount, lineItems: items, taxAmount: tax, taxRateSnapshot: TAX_RATE });
  });


  function updateLineItemLabel(id: string, label: string) {
    hasLocalEdits.current = true;
    setLineItems(prev => prev.map(i => i.id === id ? { ...i, label } : i));
  }

  function updateLineItemAmount(id: string, amountStr: string) {
    hasLocalEdits.current = true;
    const n = parseFloat(amountStr) || 0;
    setLineItems(prev => prev.map(i => i.id !== id ? i : isCostLine(i) ? withCost(i, n) : withLine(i, { rate: n })));
  }
  const [rawQty, setRawQty] = useState<Record<string, string>>({});
  function setLineQty(id: string, qty: number) {
    hasLocalEdits.current = true;
    setLineItems(prev => prev.map(i => i.id === id ? withLine(i, { qty }) : i));
  }

  const { dragId, handle } = useLineReorder(f => { hasLocalEdits.current = true; setLineItems(f); });

  function updateLineItemTaxable(id: string, taxable: boolean) {
    hasLocalEdits.current = true;
    setLineItems(prev => prev.map(i => {
      if (i.id !== id) return i;
      // Toggle type between taxable (parts/other/fixed) and exempt (labor/mobile)
      const newType = taxable
        ? (i.type === 'labor' || i.type === 'mobile' ? 'parts' : i.type)
        : (i.id === 'mobile' ? 'mobile' : 'labor');
      return withType(i, newType);
    }));
  }

  function removeLineItem(id: string) {
    hasLocalEdits.current = true;
    setLineItems(prev => prev.filter(i => i.id !== id));
  }

  function addLineItem() {
    hasLocalEdits.current = true;
    setLineItems(prev => [...prev, { id: crypto.randomUUID(), label: '', amount: 0, type: 'other' }]);
  }

  // A failed save used to leave the button stuck on "Saving…" with no message.
  const [actionError, setActionError] = useState<string | null>(null);
  async function saveEstimate() {
    setSaving(true);
    setActionError(null);
    try {
      await patchJob(job.id, {
        estimate_amount: total,
        estimate_notes: notes,
        line_items: JSON.stringify(lineItems),
        tax_amount: taxFromItems(lineItems),
        tax_rate_snapshot: TAX_RATE,
      });
      onUpdate({ ...job, estimateAmount: total, estimateNotes: notes, lineItems, taxAmount: taxFromItems(lineItems), taxRateSnapshot: TAX_RATE });
    } catch (e) {
      setActionError(`Couldn't save: ${(e as Error)?.message || 'network error'}. Your changes are still on screen; try again.`);
    } finally {
      setSaving(false);
    }
  }

  async function sendEstimate() {
    if (!total || !job.email) return;
    setSending(true);
    setActionError(null);
    try { await sendEstimateInner(); }
    catch (e) { setActionError(`Couldn't send: ${(e as Error)?.message || 'network error'}. Your changes are still on screen; try again.`); }
    finally { setSending(false); }
  }
  async function sendEstimateInner() {
    await patchJob(job.id, {
      estimate_amount: total,
      estimate_notes: notes,
      line_items: JSON.stringify(lineItems),
      job_status: 'ESTIMATE_SENT',
      tax_amount: taxFromItems(lineItems),
      tax_rate_snapshot: TAX_RATE,
    });
    const updated = { ...job, estimateAmount: total, estimateNotes: notes, lineItems, jobStatus: 'ESTIMATE_SENT' as JobStatus, taxAmount: taxFromItems(lineItems), taxRateSnapshot: TAX_RATE };
    await sendEstimateEmail(updated);
    onUpdate(updated);
    setSent(true);
  }

  const canSend = total > 0 && !!job.email;

  return (
    <div className="space-y-5">
      {/* Estimate link — always accessible regardless of how job was created */}
      <div className="flex items-center gap-2 bg-gray-800/50 border border-gray-700 px-3 py-2">
        <span className="text-gray-500 text-xs font-bold uppercase tracking-wider flex-shrink-0">Link</span>
        <code className="text-gray-400 text-xs flex-1 truncate">{estimateUrl}</code>
        <button
          onClick={copyEstimateLink}
          className="text-xs font-bold uppercase tracking-wider px-2.5 py-1 flex-shrink-0 transition-colors border border-gray-600 text-gray-300 hover:border-white hover:text-white"
        >
          {linkCopied ? '✓ Copied' : 'Copy'}
        </button>
      </div>

      <LaborHint
        vin={job.vin} vehicle={job.vehicle} scope={notes || ''}
        onUse={(hours, price) => {
          hasLocalEdits.current = true;
          setLineItems(prev => withLaborTime(prev, hours, price));
          setRawQty({}); setRawAmounts({});
        }}
      />

      {/* Line items editor */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <label className="text-gray-500 text-xs font-bold uppercase tracking-widest">Line Items</label>
          <button onClick={addLineItem} className="text-xs text-gray-500 hover:text-white transition-colors">+ Add Line</button>
        </div>
        <div className="space-y-1.5" data-line-list>
          {lineItems.map(item => {
            const isTaxable = !['labor', 'mobile'].includes(item.type);
            return (
              <div key={item.id} data-line-row className={`border bg-gray-900/40 p-2 space-y-2 ${dragId === item.id ? 'border-red-600 opacity-70' : 'border-gray-800'}`}>
                <div className="flex items-center gap-1.5">
                  <button type="button" className={DRAG_HANDLE} {...handle(item.id)}>☰</button>
                  <input
                    type="text"
                    value={item.label}
                    onChange={e => updateLineItemLabel(item.id, e.target.value)}
                    placeholder="Description"
                    className="flex-1 min-w-0 bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-sm focus:border-red-600 outline-none disabled:opacity-50"
                  />
                  <button onClick={() => removeLineItem(item.id)} aria-label="Remove line" className="text-gray-600 hover:text-red-500 text-lg leading-none transition-colors w-6 flex-shrink-0">×</button>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pl-8">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={item.type === 'labor' ? 'Hours' : 'Quantity'}
                      value={rawQty[item.id] ?? String(lineQty(item))}
                      onChange={e => {
                        if (!/^[0-9]*\.?[0-9]*$/.test(e.target.value)) return;
                        setRawQty(prev => ({ ...prev, [item.id]: e.target.value }));
                        const n = parseFloat(e.target.value);
                        if (n > 0) setLineQty(item.id, n);
                      }}
                      onBlur={() => setRawQty(prev => { const next = { ...prev }; delete next[item.id]; return next; })}
                      className="w-14 bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-sm font-mono focus:border-red-600 outline-none"
                    />
                    <span className="text-gray-500 text-xs font-bold uppercase">{item.type === 'labor' ? 'hrs' : 'qty'}</span>
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-gray-500 text-sm">$</span>
                    <input
                      type="number"
                      aria-label={item.type === 'labor' ? 'Labor total' : isCostLine(item) ? 'Your cost each' : 'Price each'}
                      value={rawAmounts[item.id] ?? (isCostLine(item) ? lineCost(item) : linePrice(item))}
                      onChange={e => {
                        setRawAmounts(prev => ({ ...prev, [item.id]: e.target.value }));
                        const n = parseFloat(e.target.value);
                        if (!isNaN(n)) updateLineItemAmount(item.id, e.target.value);
                      }}
                      onBlur={e => {
                        // Only what was typed re-prices: tabbing through an old line never shifts it.
                        if (rawAmounts[item.id] === undefined) return;
                        if (e.target.value === '') {
                          setRawAmounts(prev => { const next = { ...prev }; delete next[item.id]; return next; });
                          return;
                        }
                        const n = parseFloat(e.target.value) || 0;
                        updateLineItemAmount(item.id, String(n));
                        setRawAmounts(prev => { const next = { ...prev }; delete next[item.id]; return next; });
                      }}
                      className="w-24 bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-sm font-mono focus:border-red-600 outline-none disabled:opacity-50"
                    />
                    <span className="text-gray-500 text-xs font-bold uppercase">{item.type === 'labor' ? 'total' : isCostLine(item) ? 'cost each' : 'each'}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer" title={isTaxable ? 'Taxable' : 'Tax exempt'}>
                    <input
                      type="checkbox"
                      checked={isTaxable}
                      onChange={e => updateLineItemTaxable(item.id, e.target.checked)}
                      className="accent-yellow-500 w-3.5 h-3.5 disabled:opacity-30"
                    />
                    <span className={`text-xs font-bold ${isTaxable ? 'text-yellow-600' : 'text-gray-600'}`}>Tax</span>
                  </label>
                  <span className="ml-auto text-white text-sm font-mono font-bold whitespace-nowrap">{item.amount < 0 ? "-" : ""}${Math.abs(item.amount).toFixed(2)}</span>
                  <CostHint item={item} />
                </div>
              </div>
            );
          })}
        </div>

        {/* Subtotal + Tax + Total */}
        <div className="border-t border-gray-700 mt-3 pt-3 space-y-1.5">
          <div className="flex justify-between">
            <span className="text-gray-500 text-xs uppercase tracking-wider">Subtotal</span>
            <span className="text-gray-300 text-xs font-mono">${total.toFixed(2)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500 text-xs uppercase tracking-wider">AZ TPT ({taxRatePercentLabel()}%)</span>
            <span className="text-yellow-500 text-xs font-mono">${taxFromItems(lineItems).toFixed(2)}</span>
          </div>
          <div className="flex justify-between border-t border-gray-700 pt-1.5">
            <span className="text-gray-400 text-xs font-bold uppercase tracking-wider">Total</span>
            <span className="text-white text-sm font-black">${totalFromItems(total, lineItems).toFixed(2)}</span>
          </div>
        </div>
      </div>

      {/* Alignment clause — shown for suspension jobs */}
      {(job.service === 'suspension' || job.notes?.toLowerCase().includes('strut') || job.notes?.toLowerCase().includes('tie rod') || job.notes?.toLowerCase().includes('control arm')) && (
        <div className="bg-yellow-950/30 border border-yellow-800/50 px-3 py-3">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={notes.includes('GID Garage does not perform alignments')}
              onChange={e => {
                const clause = 'Note: GID Garage does not perform alignments. After this suspension service, an alignment is recommended to ensure proper tire wear and vehicle handling. Please plan to visit an alignment shop following your appointment.';
                setNotes(prev => e.target.checked
                  ? (prev ? prev + '\n\n' + clause : clause)
                  : prev.replace(/\n\nNote: GID Garage does not perform alignments.*$/s, '').replace(/^Note: GID Garage does not perform alignments.*$/s, '').trim()
                );
              }}
              className="accent-yellow-500 mt-0.5 flex-shrink-0"
            />
            <div>
              <div className="text-yellow-400 text-xs font-bold">⚠️ Add Alignment Disclaimer</div>
              <div className="text-yellow-200/60 text-xs mt-0.5">Adds to scope notes that you don't do alignments and one is recommended after this service.</div>
            </div>
          </label>
        </div>
      )}

      {/* Scope notes */}
      <div>
        <label className="text-gray-500 text-xs font-bold uppercase tracking-widest block mb-1">Scope Notes <span className="text-gray-700 normal-case font-normal">(shown to customer · saves automatically{notesDirty ? '' : notes ? ' · ✓ saved' : ''})</span></label>
        <textarea
          value={notes}
          onChange={e => { hasLocalEdits.current = true; setNotes(e.target.value); }}
          rows={8}
          placeholder="e.g. Full synthetic oil change, inspect brakes while on site…"
          className="bg-gray-800 border border-gray-700 text-white px-3 py-2 text-sm w-full focus:border-red-600 outline-none resize-y min-h-[10rem] [field-sizing:content]"
        />
      </div>

      {/* CYA terms */}
      <div className="bg-gray-800/50 border border-gray-700 p-3">
        <div className="text-gray-600 text-xs font-bold uppercase tracking-widest mb-2">Terms included</div>
        <ul className="space-y-1">
          {CYA_TERMS.map((t, i) => (
            <li key={i} className="text-gray-500 text-xs flex gap-2">
              <span className="text-red-700 font-bold flex-shrink-0">✓</span> {t}
            </li>
          ))}
        </ul>
      </div>

      <div className="flex gap-3 flex-wrap">
        <button aria-busy={!!saving} onClick={saveEstimate} disabled={saving}
          className="border border-gray-600 text-gray-400 hover:border-white hover:text-white text-xs font-bold uppercase tracking-widest px-4 py-2 transition-colors disabled:opacity-40">
          {saving ? 'Saving…' : 'Save Draft'}
        </button>
        <span className="self-center text-gray-600 text-xs">{itemsDirty ? 'Line items saving…' : 'Line items save automatically'}</span>
        <button aria-busy={!!sending} onClick={sendEstimate} disabled={!canSend || sending}
          className="bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest px-6 py-2 transition-colors">
          {sending ? 'Sending…' : sent ? '✓ Sent!' : alreadySent ? `↺ Resend to ${job.email}` : `Send to ${job.email}`}
        </button>
        {alreadySent && (
          <button
            onClick={async () => {
              await patchJob(job.id, { customer_agreed: false, customer_signature: '', signed_at: null, job_status: 'ESTIMATE_SENT' });
              onUpdate({ ...job, customerAgreed: false, customerSignature: '', signedAt: null, jobStatus: 'ESTIMATE_SENT', lineItems, estimateAmount: total, estimateNotes: notes });
            }}
            className="border border-yellow-700 text-yellow-600 hover:border-yellow-500 hover:text-yellow-400 text-xs font-bold uppercase tracking-widest px-4 py-2 transition-colors"
          >
            ✏️ Revise Quote
          </button>
        )}
      </div>
      {actionError && <div className="text-red-400 text-xs">{actionError}</div>}
      <EmailQuickEdit job={job} onUpdate={onUpdate} />
    </div>
  );
}


// Inline "or change email" box — lets you fix a bad email address right where
// you're about to send, instead of backing out to Edit Appointment first.
function EmailQuickEdit({ job, onUpdate }: { job: Job; onUpdate: (j: Job) => void }) {
  const [value, setValue] = useState(job.email || '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => { setValue(job.email || ''); }, [job.id, job.email]);

  const trimmed = value.trim();
  const dirty = !!trimmed && trimmed !== job.email;

  async function save() {
    if (!dirty) return;
    setSaving(true);
    try {
      await patchJob(job.id, { email: trimmed });
      onUpdate({ ...job, email: trimmed });
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e: any) {
      await reportError(e, { source: 'EmailQuickEdit', jobId: job.id });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex items-center gap-2 mt-1.5">
      <input
        type="email"
        value={value}
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') save(); }}
        placeholder="or change email…"
        className="bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-xs flex-1 focus:border-red-600 outline-none"
      />
      <button
        onClick={save}
        disabled={saving || !dirty}
        className="text-xs font-bold uppercase tracking-wider text-gray-400 hover:text-white border border-gray-600 hover:border-white px-2.5 py-1.5 transition-colors disabled:opacity-40 flex-shrink-0"
      >
        {saving ? '…' : saved ? '✓ Saved' : 'Save'}
      </button>
    </div>
  );
}


// ── PAYMENT PANEL ─────────────────────────────────────────────────────────────

// Marks whether this customer has actually left a Google review — no GBP
// review API is wired up, so this is a manual toggle Michael flips when he
// sees one come in. Excludes the job (and, via email match, this customer's
// other jobs) from future review-request follow-up emails.
function ReviewStatusToggle({ job, onUpdate }: { job: Job; onUpdate: (j: Job) => void }) {
  const [saving, setSaving] = useState(false);
  const reviewed = !!job.reviewLeftAt;

  async function toggle() {
    setSaving(true);
    const value = reviewed ? null : new Date().toISOString();
    try {
      await patchJob(job.id, { review_left_at: value });
      onUpdate({ ...job, reviewLeftAt: value });
    } catch (e: any) {
      await reportError(e, { source: 'ReviewStatusToggle', jobId: job.id });
    }
    setSaving(false);
  }

  return (
    <button aria-busy={!!saving}
      onClick={toggle}
      disabled={saving}
      className={`w-full flex items-center justify-center gap-2 text-xs font-bold uppercase tracking-wider py-2 mt-1 border transition-colors disabled:opacity-40 ${
        reviewed
          ? 'border-emerald-700 text-emerald-400 bg-emerald-900/20 hover:bg-emerald-900/10'
          : 'border-gray-700 text-gray-500 hover:text-gray-300 hover:border-gray-500'
      }`}
      title={reviewed ? 'Customer confirmed to have left a review — click to undo' : 'Mark that this customer left a Google review'}
    >
      {saving ? 'Saving…' : reviewed
        ? `⭐ Review Left${job.reviewLeftAt ? ' — ' + new Date(job.reviewLeftAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Phoenix' }) : ''}`
        : '☆ Mark Review Left'}
    </button>
  );
}

export function PaymentPanel({ job, onUpdate, onRequote }: { job: Job; onUpdate: (j: Job) => void; onRequote?: () => void }) {
  const [invoiceAmt, setInvoiceAmt] = useState(job.invoiceAmount?.toString() ?? job.estimateAmount?.toString() ?? '');
  const [stripeId, setStripeId] = useState(job.stripeTransactionId);
  const [saving, setSaving] = useState(false);
  const [charging, setCharging] = useState(false);
  const [chargeError, setChargeError] = useState<string | null>(null);
  const [chargeConfirm, setChargeConfirm] = useState(false);
  const [adjustmentReason, setAdjustmentReason] = useState('');
  const [paymentAmt, setPaymentAmt] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [paymentNote, setPaymentNote] = useState('');
  const [paymentStripeId, setPaymentStripeId] = useState('');
  const [recordingPayment, setRecordingPayment] = useState(false);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [editAmt, setEditAmt] = useState('');
  const [editMethod, setEditMethod] = useState('Cash');
  const [editNote, setEditNote] = useState('');
  const [editStripeId, setEditStripeId] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [invoiceLinkCopied, setInvoiceLinkCopied] = useState(false);
  const invoiceUrl = `https://gidgarage.com/invoice?id=${job.id}`;
  function copyInvoiceLink() {
    navigator.clipboard.writeText(invoiceUrl).then(() => {
      setInvoiceLinkCopied(true);
      setTimeout(() => setInvoiceLinkCopied(false), 2000);
    }).catch(() => alert(`Couldn't copy automatically — here's the link:\n\n${invoiceUrl}`));
  }

  const hasCardOnFile = !!job.stripeCustomerId;
  const finalAmount = parseFloat(invoiceAmt) || job.estimateAmount || 0;

  // Tax is always the original tax from line items — price adjustments are
  // pre-tax discounts, they do NOT change what tax was calculated on.
  const originalTax = job.taxAmount ?? (job.lineItems?.length ? taxFromItems(job.lineItems) : calcTax(job.estimateAmount || 0));
  function taxForAmount(_amount: number): number {
    return originalTax;
  }
  function totalForAmount(amount: number): number {
    return Math.round((amount + originalTax) * 100) / 100;
  }

  const amountPaidSoFar = job.amountPaid || 0;
  const totalDue = totalForAmount(finalAmount);
  const balanceDue = Math.max(0, Math.round((totalDue - amountPaidSoFar) * 100) / 100);

  // Record a manual/partial payment (cash, check, Zelle, family-friend discount,
  // etc.) without going through the full Stripe charge flow. Multiple payments
  // can be recorded against the same invoice; once they sum to the total due,
  // the job is automatically marked PAID.
  async function recordPayment() {
    const amt = parseFloat(paymentAmt);
    if (!amt || amt <= 0) return;
    setRecordingPayment(true);
    setRecordError(null);
    try {
      const newPayment: Payment = {
        id: crypto.randomUUID(),
        amount: Math.round(amt * 100) / 100,
        method: paymentMethod,
        note: paymentNote,
        at: new Date().toISOString(),
        ...(paymentStripeId.trim() ? { stripeId: paymentStripeId.trim() } : {}),
      };
      const updatedPayments = [...(job.payments || []), newPayment];
      const newAmountPaid = Math.round(((job.amountPaid || 0) + newPayment.amount) * 100) / 100;
      const isNowFullyPaid = newAmountPaid >= totalDue - 0.01;

      const fields: Record<string, any> = {
        payments: JSON.stringify(updatedPayments),
        amount_paid: newAmountPaid,
        invoice_amount: finalAmount,
        tax_amount: taxForAmount(finalAmount),
      tax_rate_snapshot: TAX_RATE,
      };
      if (isNowFullyPaid) {
        fields.job_status = 'PAID';
        fields.status = 'completed';
        fields.paid_at = new Date().toISOString();
        if (!job.stripeTransactionId) fields.stripe_transaction_id = newPayment.stripeId || `Manual — ${paymentMethod}`;
      } else if (job.jobStatus !== 'INVOICED' && job.jobStatus !== 'COMPLETED') {
        fields.job_status = 'INVOICED';
      }

      await patchJob(job.id, fields);

      const updated: Job = {
        ...job,
        payments: updatedPayments,
        amountPaid: newAmountPaid,
        invoiceAmount: finalAmount,
        taxAmount: taxForAmount(finalAmount),
        jobStatus: (fields.job_status as JobStatus) ?? job.jobStatus,
        status: fields.status ?? job.status,
        paidAt: fields.paid_at ?? job.paidAt,
        stripeTransactionId: fields.stripe_transaction_id ?? job.stripeTransactionId,
      };

      if (isNowFullyPaid) {
        if (job.jobStatus !== 'INVOICED' && job.jobStatus !== 'COMPLETED') {
          const inv = await sendInvoiceEmail(updated);
          if (inv) { updated.invoiceSentCount = inv.count; updated.invoiceLastSentAt = inv.lastSentAt; }
        }
        await sendReceiptEmail(updated);
      }

      onUpdate(updated);
      setPaymentAmt('');
      setPaymentNote('');
      setPaymentStripeId('');
    } catch (e: any) {
      await reportError(e, { source: 'recordPayment', jobId: job.id, amount: paymentAmt });
      setRecordError(e.message ?? 'Failed to record payment');
    }
    setRecordingPayment(false);
  }

  // Shared by edit + delete: recompute amount_paid from the full payments
  // array and reconcile job status both directions — an edit can push a job
  // to fully paid, or pull a previously-PAID job back under the total if the
  // amount was corrected downward.
  async function applyPaymentsUpdate(updatedPayments: Payment[]) {
    const newAmountPaid = Math.round(updatedPayments.reduce((s, p) => s + p.amount, 0) * 100) / 100;
    const wasFullyPaid = job.jobStatus === 'PAID';
    const isNowFullyPaid = newAmountPaid > 0 && newAmountPaid >= totalDue - 0.01;

    const fields: Record<string, any> = {
      payments: JSON.stringify(updatedPayments),
      amount_paid: newAmountPaid,
    };
    if (isNowFullyPaid && !wasFullyPaid) {
      fields.job_status = 'PAID';
      fields.status = 'completed';
      fields.paid_at = job.paidAt ?? new Date().toISOString();
    } else if (!isNowFullyPaid && wasFullyPaid) {
      // Correction dropped the total below what's owed — revert so the balance shows correctly
      fields.job_status = 'INVOICED';
      fields.paid_at = null;
    }

    await patchJob(job.id, fields);

    const updated: Job = {
      ...job,
      payments: updatedPayments,
      amountPaid: newAmountPaid,
      jobStatus: (fields.job_status as JobStatus) ?? job.jobStatus,
      status: fields.status ?? job.status,
      paidAt: fields.paid_at !== undefined ? fields.paid_at : job.paidAt,
    };
    onUpdate(updated);
    return updated;
  }

  function startEditPayment(p: Payment) {
    setEditingPaymentId(p.id);
    setEditAmt(p.amount.toString());
    setEditMethod(p.method);
    setEditNote(p.note);
    setEditStripeId(p.stripeId || '');
    setEditError(null);
  }

  async function saveEditPayment() {
    const amt = parseFloat(editAmt);
    if (!amt || amt <= 0 || !editingPaymentId) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      const updatedPayments = (job.payments || []).map(p => p.id !== editingPaymentId ? p : {
        id: p.id,
        amount: Math.round(amt * 100) / 100,
        method: editMethod,
        note: editNote,
        at: p.at,
        ...(editStripeId.trim() ? { stripeId: editStripeId.trim() } : {}),
      });
      await applyPaymentsUpdate(updatedPayments);
      setEditingPaymentId(null);
    } catch (e: any) {
      setEditError(e.message ?? 'Failed to save changes');
    }
    setSavingEdit(false);
  }

  async function deletePayment(id: string) {
    if (!window.confirm('Delete this payment record? This cannot be undone.')) return;
    setEditError(null);
    try {
      const updatedPayments = (job.payments || []).filter(p => p.id !== id);
      await applyPaymentsUpdate(updatedPayments);
    } catch (e: any) {
      setEditError(e.message ?? 'Failed to delete payment');
    }
  }

  // Single payment line — read view, or an inline edit form when this row is
  // the one currently being edited. Shared by both the "Balance Due" summary
  // and the fully-paid "Payments Received" history below.
  function renderPaymentRow(p: Payment, amountColorClass: string) {
    if (editingPaymentId === p.id) {
      return (
        <div key={p.id} className="bg-gray-900 border border-gray-700 p-3 space-y-2">
          <div className="flex gap-2">
            <div className="flex items-center gap-1 bg-gray-800 border border-gray-700 px-2">
              <span className="text-gray-500 text-xs font-bold">$</span>
              <input
                type="number"
                value={editAmt}
                onChange={e => setEditAmt(e.target.value)}
                className="bg-transparent text-white py-1.5 text-xs font-mono w-20 outline-none"
              />
            </div>
            <select
              value={editMethod}
              onChange={e => setEditMethod(e.target.value)}
              className="bg-gray-800 border border-gray-700 text-white px-1.5 text-xs outline-none focus:border-yellow-700 flex-1"
            >
              <option>Cash</option>
              <option>Check</option>
              <option>Zelle</option>
              <option>Venmo</option>
              <option>CashApp</option>
              <option>Card (Tap to Pay)</option>
              <option>Other</option>
            </select>
          </div>
          <input
            type="text"
            value={editNote}
            onChange={e => setEditNote(e.target.value)}
            placeholder="Note"
            className="w-full bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-xs outline-none focus:border-yellow-700 placeholder-gray-600"
          />
          <input
            type="text"
            value={editStripeId}
            onChange={e => setEditStripeId(e.target.value)}
            placeholder="Stripe Transaction ID (optional)"
            className="w-full bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-xs font-mono outline-none focus:border-yellow-700 placeholder-gray-600"
          />
          {editError && <div className="text-red-400 text-xs">{editError}</div>}
          <div className="flex gap-2">
            <button onClick={() => setEditingPaymentId(null)} className="flex-1 border border-gray-600 text-gray-400 text-xs font-bold py-1.5 hover:border-white hover:text-white transition-colors">Cancel</button>
            <button aria-busy={!!savingEdit} onClick={saveEditPayment} disabled={savingEdit || !editAmt || parseFloat(editAmt) <= 0} className="flex-1 bg-yellow-700 hover:bg-yellow-600 disabled:opacity-40 text-white text-xs font-bold py-1.5 transition-colors">
              {savingEdit ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      );
    }
    return (
      <div key={p.id} className="flex justify-between items-start text-xs gap-3 group">
        <span className="text-gray-400">
          {p.method}{p.note ? ` — ${p.note}` : ''}
          {p.stripeId && <span className="block text-gray-600 font-mono text-xs">{p.stripeId}</span>}
        </span>
        <div className="flex items-center gap-2 flex-shrink-0">
          <span className={`${amountColorClass} font-mono`}>${p.amount.toFixed(2)}</span>
          <button onClick={() => startEditPayment(p)} className="text-gray-600 hover:text-yellow-500 transition-colors" title="Edit">✎</button>
          <button onClick={() => deletePayment(p.id)} className="text-gray-600 hover:text-red-500 transition-colors" title="Delete">×</button>
        </div>
      </div>
    );
  }

  const CHARGEABLE_STATUSES: JobStatus[] = ['COMPLETED', 'INVOICED', 'IN_PROGRESS', 'SIGNED'];

  async function chargeCardOnFile() {
    if (!hasCardOnFile || !finalAmount) return;
    if (!CHARGEABLE_STATUSES.includes(job.jobStatus)) return;
    const chargedAmount = finalAmount; // snapshot before any await — prevents mid-flight edits
    const amountToCharge = amountPaidSoFar > 0 ? balanceDue : totalForAmount(chargedAmount);
    setCharging(true);
    setChargeError(null);
    try {
      const res = await fetch('/admin-charge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: job.stripeCustomerId,
          amountCents: Math.round(amountToCharge * 100),
          subtotal: chargedAmount,
          taxAmount: taxForAmount(chargedAmount), taxRateSnapshot: job.taxRateSnapshot ?? TAX_RATE,
          description: `GID Garage — ${job.service} — ${job.vehicle}`,
          bookingId: job.id,
        }),
      });
      const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` })) as any;
      // already_paid = idempotent success — treat it as paid
      if ((!res.ok || data.error) && data.error !== 'already_paid') throw new Error(data.error ?? `HTTP ${res.status}`);
      if (data.error === 'already_paid') {
        const alreadyPaidAmount = data.amount ?? chargedAmount;
        const paidAt = job.paidAt ?? new Date().toISOString();
        // The server-side charge already succeeded on a prior attempt (that's
        // why we're in this branch), but that first attempt's response never
        // made it back to append this charge to job.payments — so revenue-by-
        // month tracking (which sums job.payments) would silently miss it for
        // any job that already had a prior partial payment. Log it now so the
        // record matches what actually got charged.
        const alreadyLogged = (job.payments || []).some(p => p.stripeId === data.chargeId);
        const updatedPayments = alreadyLogged ? (job.payments || []) : [...(job.payments || []), {
          id: crypto.randomUUID(),
          amount: amountToCharge,
          method: 'Card (Stripe)',
          note: amountPaidSoFar > 0 ? 'Remaining balance' : '',
          at: paidAt,
          stripeId: data.chargeId,
        } as Payment];
        const updated = {
          ...job,
          invoiceAmount: alreadyPaidAmount,
          taxAmount: taxForAmount(chargedAmount), taxRateSnapshot: job.taxRateSnapshot ?? TAX_RATE,
          stripeTransactionId: data.chargeId,
          paidAt,
          jobStatus: 'PAID' as JobStatus,
          status: 'completed',
          amountPaid: totalForAmount(alreadyPaidAmount),
          payments: updatedPayments,
        };
        if (!alreadyLogged) {
          await adminPost('patch-booking', { id: job.id, fields: {
            amount_paid: updated.amountPaid,
            payments: JSON.stringify(updatedPayments),
          }});
        }
        onUpdate(updated);
        setCharging(false);
        setChargeConfirm(false);
        return;
      }

      // Re-fetch from Supabase to confirm the Worker's DB write actually landed (fix #3)
      const confirmedJob = await getJobById(job.id);
      const paidAt = confirmedJob?.paidAt ?? new Date().toISOString();
      const confirmedAmount = confirmedJob?.invoiceAmount ?? chargedAmount;

      // Send receipt email
      const adjustmentAmt = job.estimateAmount ? (chargedAmount - job.estimateAmount) : 0;
      const hasAdjustment = Math.abs(adjustmentAmt) > 0.01;
      // If this job already had partial payments recorded, this charge is only
      // covering the remainder — log it as its own payment entry so revenue-by-
      // month tracking (which sums job.payments, not just paidAt) actually sees
      // this charge instead of only the earlier partial entries.
      const updatedPayments = [...(job.payments || []), {
            id: crypto.randomUUID(),
            amount: amountToCharge,
            method: 'Card (Stripe)',
            note: amountPaidSoFar > 0 ? 'Remaining balance' : '',
            at: paidAt,
            stripeId: data.chargeId,
          } as Payment];
      const updated = {
        ...job,
        invoiceAmount: confirmedAmount,
        taxAmount: taxForAmount(chargedAmount), taxRateSnapshot: job.taxRateSnapshot ?? TAX_RATE,
        stripeTransactionId: data.chargeId,
        paidAt,
        jobStatus: 'PAID' as JobStatus,
        status: 'completed',
        adjustmentReason: hasAdjustment && adjustmentReason ? adjustmentReason : '',
        adjustmentAmount: hasAdjustment ? adjustmentAmt : null,
        amountPaid: totalForAmount(confirmedAmount), // card charge covers whatever balance remained — invoice is now fully reconciled
        payments: updatedPayments,
      };
      // Persist adjustment + reconciled amount_paid to Supabase so InvoicePage can show it
      await adminPost('patch-booking', { id: job.id, fields: {
        ...(hasAdjustment ? { adjustment_reason: adjustmentReason || '', adjustment_amount: adjustmentAmt } : {}),
        amount_paid: updated.amountPaid,
        payments: JSON.stringify(updatedPayments),
      }});
      await writePaymentEvent(job.id, 'paid', confirmedAmount);
      await sendReceiptEmail(updated, adjustmentReason || undefined, hasAdjustment ? adjustmentAmt : undefined);
      const inv = await sendInvoiceEmail(updated); // formal invoice document
      if (inv) { updated.invoiceSentCount = inv.count; updated.invoiceLastSentAt = inv.lastSentAt; }
      onUpdate(updated);
    } catch (e: any) {
      await writePaymentEvent(job.id, 'declined', chargedAmount, e.message ?? 'Charge failed');
      await reportError(e, { source: 'chargeCardOnFile', jobId: job.id, amount: chargedAmount });
      setChargeError(e.message ?? 'Charge failed. Try again or use manual entry.');
      // Send decline email to customer
      try {
        await sendDeclineEmail({ ...job, invoiceAmount: chargedAmount }, e.message);
      } catch (_) { /* don't block UI on email failure */ }
    }
    setCharging(false);
    setChargeConfirm(false);
  }

  async function markPaid() {
    if (!stripeId) return;
    setSaving(true);
    setChargeError(null);
    const paidAt = new Date().toISOString();
    const reconciledAmountPaid = totalForAmount(finalAmount); // manual entry covers whatever balance remained
    try {
      let invoiceBump: { count: number; lastSentAt: string } | null = null;
      if (job.jobStatus !== 'INVOICED') {
        await patchJob(job.id, { job_status: 'INVOICED', invoice_amount: finalAmount, tax_amount: taxForAmount(finalAmount), tax_rate_snapshot: job.taxRateSnapshot ?? TAX_RATE });
        invoiceBump = await sendInvoiceEmail({ ...job, jobStatus: 'INVOICED' as JobStatus, invoiceAmount: finalAmount, taxAmount: taxForAmount(finalAmount) });
      }
      // Same reasoning as chargeCardOnFile — if there were prior partial
      // payments, log this manual entry's remaining-balance amount so
      // revenue-by-month tracking actually sees it.
      const updatedPayments = [...(job.payments || []), {
            id: crypto.randomUUID(),
            amount: balanceDue,
            method: 'Manual Entry',
            note: amountPaidSoFar > 0 ? 'Remaining balance' : '',
            at: paidAt,
            stripeId,
          } as Payment];
      await patchJob(job.id, {
        invoice_amount: finalAmount,
        tax_amount: taxForAmount(finalAmount),
      tax_rate_snapshot: job.taxRateSnapshot ?? TAX_RATE,
        stripe_transaction_id: stripeId,
        paid_at: paidAt,
        job_status: 'PAID',
        status: 'completed',
        amount_paid: reconciledAmountPaid,
        payments: JSON.stringify(updatedPayments),
      });
      const paidJob = {
        ...job, invoiceAmount: finalAmount, taxAmount: taxForAmount(finalAmount), taxRateSnapshot: job.taxRateSnapshot ?? TAX_RATE, stripeTransactionId: stripeId, paidAt, jobStatus: 'PAID' as JobStatus, status: 'completed', amountPaid: reconciledAmountPaid, payments: updatedPayments,
        ...(invoiceBump ? { invoiceSentCount: invoiceBump.count, invoiceLastSentAt: invoiceBump.lastSentAt } : {}),
      };
      onUpdate(paidJob);
      // Send receipt email so customer gets confirmation even when paid manually
      await sendReceiptEmail(paidJob);
    } catch (e: any) {
      // This is the Tap to Pay / payment-link close-out path — previously any
      // failure here (bad network, Supabase hiccup, etc.) threw unhandled
      // with no feedback at all, silently leaving the job un-closed.
      await reportError(e, { source: 'markPaid', jobId: job.id, amount: finalAmount, stripeId });
      setChargeError(e.message ?? 'Failed to mark paid. Try again.');
    }
    setSaving(false);
  }

  // Fallback for jobs marked PAID before per-row payment tracking existed (or
  // any PAID job whose payments array is empty for another reason) — lets a
  // refund or mistaken "mark paid" be reversed even without a granular
  // payment record to edit/delete individually via renderPaymentRow.
  const [undoingPayment, setUndoingPayment] = useState(false);
  async function undoFullPayment() {
    if (!window.confirm('Remove this payment and revert the job to Invoiced? Use this for a refund or a mistaken "mark paid". This cannot be undone.')) return;
    setUndoingPayment(true);
    try {
      await patchJob(job.id, {
        job_status: 'INVOICED',
        paid_at: null,
        amount_paid: 0,
        stripe_transaction_id: '',
      });
      onUpdate({
        ...job,
        jobStatus: 'INVOICED' as JobStatus,
        paidAt: null,
        amountPaid: 0,
        stripeTransactionId: '',
      });
    } finally {
      setUndoingPayment(false);
    }
  }

  async function markInvoiced() {
    setSaving(true);
    await patchJob(job.id, { job_status: 'INVOICED', invoice_amount: finalAmount, tax_amount: taxForAmount(finalAmount), tax_rate_snapshot: job.taxRateSnapshot ?? TAX_RATE });
    let updated = { ...job, jobStatus: 'INVOICED' as JobStatus, invoiceAmount: finalAmount, taxAmount: taxForAmount(finalAmount), taxRateSnapshot: job.taxRateSnapshot ?? TAX_RATE };
    const inv = await sendInvoiceEmail(updated);
    if (inv) updated = { ...updated, invoiceSentCount: inv.count, invoiceLastSentAt: inv.lastSentAt };
    onUpdate(updated);
    setSaving(false);
  }

  const [resending, setResending] = useState(false);
  // Manual resend — covers the "marked paid before invoice ever went out" gap,
  // and any other case where the customer needs the invoice re-emailed.
  async function resendInvoice() {
    setResending(true);
    const inv = await sendInvoiceEmail(job);
    if (inv) onUpdate({ ...job, invoiceSentCount: inv.count, invoiceLastSentAt: inv.lastSentAt });
    setResending(false);
  }

  if (job.jobStatus === 'PAID') {
    return (
      <div className="bg-emerald-900/20 border border-emerald-800 p-5 space-y-2">
        <div className="text-emerald-400 text-sm font-bold uppercase tracking-widest">✓ Paid</div>
        <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1">Total Charged</div>
        <div className="text-white text-3xl font-black">${((job.invoiceAmount || 0) + (job.taxAmount || 0)).toFixed(2)}</div>
        <div className="flex justify-between text-xs mt-3">
          <span className="text-gray-600">Subtotal</span>
          <span className="text-gray-400 font-mono">${(job.invoiceAmount || 0).toFixed(2)}</span>
        </div>
        <div className="flex justify-between text-xs">
          <span className="text-gray-600">AZ TPT ({taxRatePercentLabel(job.taxRateSnapshot ?? TAX_RATE)}%)</span>
          <span className="text-yellow-600 font-mono">${(job.taxAmount || 0).toFixed(2)}</span>
        </div>
        {job.payments?.length > 0 ? (
          <div className="mt-3 pt-3 border-t border-emerald-800/50 space-y-1.5">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1">Payments Received</div>
            {job.payments.map(p => renderPaymentRow(p, 'text-emerald-400'))}
          </div>
        ) : (
          <button onClick={undoFullPayment} disabled={undoingPayment}
            className="mt-3 w-full border border-red-900 text-red-700 hover:border-red-600 hover:text-red-400 text-xs font-bold uppercase tracking-wider py-2 transition-colors disabled:opacity-40">
            {undoingPayment ? 'Reverting…' : '↩ Remove Payment / Refund'}
          </button>
        )}
        <div className="text-gray-500 text-xs font-mono">{job.stripeTransactionId}</div>
        <div className="text-gray-600 text-xs">{job.paidAt ? new Date(job.paidAt).toLocaleString('en-US', { timeZone: 'America/Phoenix' }) : ''}</div>
        <a
          href={invoiceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="block w-full text-center border border-emerald-700 text-emerald-400 hover:bg-emerald-900/40 text-xs font-bold uppercase tracking-widest py-2 transition-colors mt-2"
        >
          🧾 View / Print Invoice
        </a>
        <div className="flex items-center gap-2 bg-black/20 border border-emerald-800/50 px-3 py-2 mt-2">
          <span className="text-emerald-700 text-xs font-bold uppercase tracking-wider flex-shrink-0">Link</span>
          <code className="text-emerald-300/70 text-xs flex-1 truncate">{invoiceUrl}</code>
          <button
            onClick={copyInvoiceLink}
            className="text-xs font-bold uppercase tracking-wider px-2.5 py-1 flex-shrink-0 transition-colors border border-emerald-700 text-emerald-400 hover:bg-emerald-900/40"
          >
            {invoiceLinkCopied ? '✓ Copied' : 'Copy'}
          </button>
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className={`text-xs ${job.invoiceSentCount ? 'text-emerald-700' : 'text-yellow-600'}`}>
            {job.invoiceSentCount
              ? `📧 Invoice emailed ${job.invoiceSentCount}× — last sent ${job.invoiceLastSentAt ? new Date(job.invoiceLastSentAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Phoenix' }) : ''}`
              : '⚠️ Invoice email never sent to this customer'}
          </div>
          <button aria-busy={!!resending}
            onClick={resendInvoice}
            disabled={resending || !job.email}
            className="text-xs font-bold uppercase tracking-wider text-emerald-600 hover:text-emerald-300 underline flex-shrink-0 disabled:opacity-40"
          >
            {resending ? 'Sending…' : job.invoiceSentCount ? 'Resend' : 'Send Now'}
          </button>
        </div>
        <EmailQuickEdit job={job} onUpdate={onUpdate} />
        <ReviewStatusToggle job={job} onUpdate={onUpdate} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Invoice link — always accessible regardless of how job was created */}
      <div className="flex items-center gap-2 bg-gray-800/50 border border-gray-700 px-3 py-2">
        <span className="text-gray-500 text-xs font-bold uppercase tracking-wider flex-shrink-0">Link</span>
        <code className="text-gray-400 text-xs flex-1 truncate">{invoiceUrl}</code>
        <button
          onClick={copyInvoiceLink}
          className="text-xs font-bold uppercase tracking-wider px-2.5 py-1 flex-shrink-0 transition-colors border border-gray-600 text-gray-300 hover:border-white hover:text-white"
        >
          {invoiceLinkCopied ? '✓ Copied' : 'Copy'}
        </button>
      </div>
      <div className="flex items-center justify-between gap-2 -mt-1">
        <div className={`text-xs ${job.invoiceSentCount ? 'text-gray-600' : 'text-yellow-600'}`}>
          {job.invoiceSentCount
            ? `📧 Invoice emailed ${job.invoiceSentCount}× — last sent ${job.invoiceLastSentAt ? new Date(job.invoiceLastSentAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Phoenix' }) : ''}`
            : '⚠️ Invoice email never sent to this customer'}
        </div>
        <button aria-busy={!!resending}
          onClick={resendInvoice}
          disabled={resending || !job.email}
          className="text-xs font-bold uppercase tracking-wider text-gray-500 hover:text-white underline flex-shrink-0 disabled:opacity-40"
        >
          {resending ? 'Sending…' : job.invoiceSentCount ? 'Resend' : 'Send Now'}
        </button>
      </div>
      <EmailQuickEdit job={job} onUpdate={onUpdate} />

      <div>
        <label className="text-gray-500 text-xs font-bold uppercase tracking-widest block mb-1">Final Invoice Amount</label>
        <div className="flex items-center gap-2">
          <span className="text-gray-500 text-lg font-bold">$</span>
          <input
            type="number"
            value={invoiceAmt}
            onChange={e => setInvoiceAmt(e.target.value)}
            placeholder={job.estimateAmount?.toString() ?? '0.00'}
            className="bg-gray-800 border border-gray-700 text-white px-3 py-2 text-sm font-mono w-36 focus:border-red-600 outline-none"
          />
          {job.estimateAmount && <span className="text-gray-600 text-xs">Estimate was ${job.estimateAmount.toFixed(2)} + tax (${totalForAmount(job.estimateAmount).toFixed(2)} total)</span>}
        </div>
        {finalAmount > 0 && (
          <div className="mt-2 space-y-0.5">
            {job.estimateAmount && Math.abs(finalAmount - job.estimateAmount) > 0.01 && (
              <div className="flex justify-between text-xs text-indigo-400">
                <span>Price adjustment</span>
                <span className="font-mono">{finalAmount < job.estimateAmount ? '-' : '+'}${Math.abs(finalAmount - job.estimateAmount).toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between text-xs">
              <span className="text-gray-600">AZ TPT ({taxRatePercentLabel()}%)</span>
              <span className="text-yellow-600 font-mono">+${taxForAmount(finalAmount).toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-xs border-t border-gray-800 pt-1">
              <span className="text-gray-400 font-bold uppercase tracking-wider">Customer total</span>
              <span className="text-white font-black font-mono">${totalForAmount(finalAmount).toFixed(2)}</span>
            </div>
          </div>
        )}
      </div>

      {/* Adjustment reason — shown when amount differs from estimate */}
      {job.estimateAmount && Math.abs(finalAmount - (job.estimateAmount || 0)) > 0.01 && (
        <div>
          <label className="text-gray-500 text-xs font-bold uppercase tracking-widest block mb-1">Adjustment Reason</label>
          <input
            type="text"
            value={adjustmentReason}
            onChange={e => setAdjustmentReason(e.target.value)}
            placeholder="e.g. Waived mobile fee, Reduced labor, Loyalty discount"
            className="bg-gray-800 border border-gray-700 text-white px-3 py-2 text-sm w-full focus:border-indigo-500 outline-none"
          />
          <div className="text-gray-700 text-xs mt-1">Shown on the customer receipt as a line item</div>
        </div>
      )}

      {/* Partial payment summary + history — shown once any manual payment has been recorded */}
      {amountPaidSoFar > 0 && (
        <div className="bg-yellow-900/10 border border-yellow-800/50 p-4 space-y-2">
          <div className="flex justify-between text-sm">
            <span className="text-gray-400 font-bold uppercase tracking-wider text-xs">Amount Paid</span>
            <span className="text-emerald-400 font-mono font-bold">${amountPaidSoFar.toFixed(2)}</span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-gray-400 font-bold uppercase tracking-wider text-xs">Balance Due</span>
            <span className="text-yellow-400 font-mono font-bold">${balanceDue.toFixed(2)}</span>
          </div>
          {job.payments?.length > 0 && (
            <div className="pt-2 border-t border-yellow-800/30 space-y-1">
              {job.payments.map(p => renderPaymentRow(p, 'text-gray-400'))}
            </div>
          )}
        </div>
      )}

      {/* Record a Payment — cash, check, Zelle, family-friend discount, etc.
          Use this for any payment that didn't come through Stripe, full or partial. */}
      <div className="bg-gray-900 border border-gray-700 p-4 space-y-3">
        <div className="text-gray-400 text-xs font-bold uppercase tracking-widest">Record a Payment</div>
        <div className="text-gray-600 text-xs">For cash, check, Zelle, Venmo, or any payment not run through Stripe. Can be partial — balance carries forward.</div>
        <div className="flex gap-2">
          <div className="flex items-center gap-1.5 bg-gray-800 border border-gray-700 px-3">
            <span className="text-gray-500 text-sm font-bold">$</span>
            <input
              type="number"
              value={paymentAmt}
              onChange={e => setPaymentAmt(e.target.value)}
              placeholder={balanceDue ? balanceDue.toFixed(2) : '0.00'}
              className="bg-transparent text-white py-2 text-sm font-mono w-24 outline-none"
            />
          </div>
          <select
            value={paymentMethod}
            onChange={e => setPaymentMethod(e.target.value)}
            className="bg-gray-800 border border-gray-700 text-white px-2 text-sm outline-none focus:border-yellow-700"
          >
            <option>Cash</option>
            <option>Check</option>
            <option>Zelle</option>
            <option>Venmo</option>
            <option>CashApp</option>
            <option>Card (Tap to Pay)</option>
            <option>Other</option>
          </select>
        </div>
        <input
          type="text"
          value={paymentNote}
          onChange={e => setPaymentNote(e.target.value)}
          placeholder="Note (e.g. Family friend — partial payment)"
          className="w-full bg-gray-800 border border-gray-700 text-white px-3 py-2 text-sm outline-none focus:border-yellow-700 placeholder-gray-600"
        />
        <input
          type="text"
          value={paymentStripeId}
          onChange={e => setPaymentStripeId(e.target.value)}
          placeholder="Stripe Transaction ID (optional — ch_xxx or pi_xxx, e.g. for Tap to Pay)"
          className="w-full bg-gray-800 border border-gray-700 text-white px-3 py-2 text-sm font-mono outline-none focus:border-yellow-700 placeholder-gray-600"
        />
        {recordError && <div className="text-red-400 text-xs">{recordError}</div>}
        <button
          onClick={recordPayment}
          disabled={!paymentAmt || parseFloat(paymentAmt) <= 0 || recordingPayment}
          className="w-full bg-yellow-700 hover:bg-yellow-600 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest py-2.5 transition-colors"
        >
          {recordingPayment ? 'Recording…' : `Record $${paymentAmt ? parseFloat(paymentAmt).toFixed(2) : '0.00'} Payment`}
        </button>
      </div>

      {/* Card on file — primary payment method */}
      {hasCardOnFile ? (
        <div className="bg-gray-900 border border-gray-700 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-gray-400 text-xs font-bold uppercase tracking-widest mb-0.5">Card on File</div>
              <div className="text-white text-sm font-mono">•••• •••• •••• {job.stripeLast4 || '****'}</div>
            </div>
            <span className="text-emerald-400 text-xs font-bold">✓ Saved</span>
          </div>
          {chargeError && <div className="text-red-400 text-xs">{chargeError}</div>}
          {!chargeConfirm ? (
            <button
              onClick={() => setChargeConfirm(true)}
              disabled={!finalAmount || charging || !CHARGEABLE_STATUSES.includes(job.jobStatus)}
              className="w-full bg-emerald-700 hover:bg-emerald-600 disabled:opacity-40 text-white text-sm font-bold uppercase tracking-widest py-3 transition-colors"
            >
              💳 Charge ${(amountPaidSoFar > 0 ? balanceDue : totalForAmount(finalAmount)).toFixed(2)} to Card on File
              {amountPaidSoFar > 0 ? ' (Remaining Balance)' : ''}
            </button>
          ) : (
            <div className="space-y-2">
              <div className="text-yellow-400 text-xs font-bold">Confirm charge of ${(amountPaidSoFar > 0 ? balanceDue : totalForAmount(finalAmount)).toFixed(2)} to •••• {job.stripeLast4}?</div>
              <div className="text-gray-600 text-xs">
                {amountPaidSoFar > 0
                  ? `Remaining balance after $${amountPaidSoFar.toFixed(2)} already paid`
                  : `${finalAmount.toFixed(2)} subtotal + ${taxForAmount(finalAmount).toFixed(2)} tax`}
              </div>
              <div className="flex gap-2">
                <button onClick={() => setChargeConfirm(false)} className="flex-1 border border-gray-600 text-gray-400 text-xs font-bold py-2 hover:border-white hover:text-white transition-colors">Cancel</button>
                <button onClick={chargeCardOnFile} disabled={charging} className="flex-1 bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold py-2 transition-colors disabled:opacity-40">
                  {charging ? 'Charging...' : 'Yes, Charge Now'}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-gray-900/50 border border-gray-800 px-4 py-3">
          <div className="text-gray-500 text-xs">No card on file — use manual entry below or Tap to Pay.</div>
        </div>
      )}

      {/* Manual fallback */}
      <details className="group" open={!hasCardOnFile}>
        <summary className="text-gray-600 text-xs font-bold uppercase tracking-widest cursor-pointer hover:text-gray-400 transition-colors list-none">
          {hasCardOnFile ? "▸ Manual Entry / Tap to Pay" : "Manual Entry / Tap to Pay"}
        </summary>
        <div className="mt-3 space-y-3">
          <div>
            <label className="text-gray-500 text-xs font-bold uppercase tracking-widest block mb-1">Stripe Transaction ID</label>
            <input
              type="text"
              value={stripeId}
              onChange={e => setStripeId(e.target.value)}
              placeholder="ch_xxxxxxxx or pi_xxxxxxxx"
              className="bg-gray-800 border border-gray-700 text-white px-3 py-2 text-sm font-mono w-full focus:border-red-600 outline-none"
            />
            <div className="text-gray-700 text-xs mt-1">Paste from Stripe dashboard or Tap to Pay receipt</div>
          </div>
          <div className="flex gap-3 flex-wrap">
            <button onClick={markInvoiced} disabled={saving || job.jobStatus === 'INVOICED'}
              className="border border-gray-600 text-gray-400 hover:border-white hover:text-white text-xs font-bold uppercase tracking-widest px-4 py-2 transition-colors disabled:opacity-40">
              Mark Invoiced
            </button>
            <button aria-busy={!!saving} onClick={markPaid} disabled={!stripeId || saving}
              className="bg-emerald-700 hover:bg-emerald-600 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest px-6 py-2 transition-colors">
              {saving ? 'Saving…' : '✓ Mark Paid'}
            </button>
          </div>
        </div>
      </details>

      {onRequote && (
        <button
          onClick={async () => {
            await patchJob(job.id, { customer_agreed: false, customer_signature: '', signed_at: null, job_status: 'ESTIMATE_SENT' });
            onRequote();
          }}
          className="border border-yellow-700 text-yellow-600 hover:border-yellow-500 hover:text-yellow-400 text-xs font-bold uppercase tracking-widest px-4 py-2 transition-colors"
        >
          ✏️ Revise Quote
        </button>
      )}
    </div>
  );
}

// ── SIGNED DOCUMENT VIEWER ───────────────────────────────────────────────────

function SignedDocSection({ job }: { job: Job }) {
  const [open, setOpen] = useState(false);
  const signedDate = job.signedAt
    ? new Date(job.signedAt).toLocaleString('en-US', { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Phoenix' })
    : 'Unknown';
  const quoted = quotedTotals(job);

  return (
    <>
      <div className="bg-purple-900/20 border border-purple-800 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="text-purple-400 text-xs font-bold uppercase tracking-widest">✓ Estimate Signed</div>
            <div className="text-white text-sm font-bold">{job.customerSignature}</div>
            {job.preExistingDamage && <div className="text-gray-400 text-xs">Pre-existing damage: {job.preExistingDamage}</div>}
            {job.signedAt && <div className="text-gray-600 text-xs">{signedDate}</div>}
            {job.signedIp && <div className="text-gray-700 text-xs font-mono">IP: {job.signedIp}</div>}
          </div>
          <button
            onClick={() => setOpen(true)}
            className="flex-shrink-0 border border-purple-700 text-purple-400 hover:border-purple-400 hover:text-purple-300 text-xs font-bold uppercase tracking-wider px-3 py-1.5 transition-colors"
          >
            Open Doc
          </button>
        </div>
      </div>

      {open && (
        <div className="fixed inset-0 z-[200] bg-black/90 overflow-y-auto flex items-start justify-center p-4 print-modal-reset" onClick={() => setOpen(false)}>
          <style>{`@media print { ${PRINT_DOC_STYLES} }`}</style>
          <div className="bg-[#0f0f0f] border border-gray-700 w-full max-w-lg my-4 relative print-modal-inner print-doc" onClick={e => e.stopPropagation()}>
            <div className="sticky top-0 bg-[#0f0f0f] border-b border-gray-800 px-6 py-4 flex items-center justify-between z-10 no-print">
              <div>
                <div className="text-purple-400 text-xs font-bold uppercase tracking-widest">Signed Document</div>
                <h3 className="text-white font-black text-base mt-0.5">{job.fname} {job.lname}</h3>
              </div>
              <button onClick={() => setOpen(false)} className="text-gray-500 hover:text-white text-2xl leading-none transition-colors">×</button>
            </div>
            {/* Print-only header — the sticky one above is hidden when printing */}
            <div className="hidden print:block px-6 pt-6">
              <div className="text-xs font-bold uppercase tracking-widest">Signed Document</div>
              <h3 className="font-black text-base mt-0.5">{job.fname} {job.lname}</h3>
            </div>

            <div className="px-6 py-5 space-y-5">
              {/* Job summary */}
              <div className="divide-y divide-white/10 border border-white/10">
                {[
                  ['Vehicle', job.vehicle],
                  ['Service', resolveServiceName(job.service, job.notes)],
                  ['Appointment', job.dateTbd ? 'TBD — to be scheduled' : `${new Date(job.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}${apptTimeLabel(job.time)}`],
                  ...(quoted ? [['Subtotal', `$${quoted.subtotal.toFixed(2)}`], ['AZ TPT (tax)', `$${quoted.tax.toFixed(2)}`], ['Quoted Total', `$${quoted.total.toFixed(2)}`]] : []),
                ].map(([label, val]) => (
                  <div key={label} className="flex justify-between px-4 py-2.5 gap-4">
                    <span className="text-gray-500 text-xs font-bold uppercase tracking-wider flex-shrink-0">{label}</span>
                    <span className="text-white text-sm text-right">{val}</span>
                  </div>
                ))}
              </div>

              {/* Line items */}
              {job.lineItems?.length > 0 && (
                <div className="border border-white/10 divide-y divide-white/5">
                  <div className="text-gray-600 text-xs font-bold uppercase tracking-widest px-4 py-2">Itemized</div>
                  <LineHead pad="px-4" />{job.lineItems.map(item => <LineRow key={item.id} item={item} pad="px-4 py-2" />)}
                </div>
              )}

              {/* Scope notes */}
              {job.estimateNotes && (
                <div className="bg-white/5 border-l-4 border-red-600 px-4 py-3">
                  <div className="text-gray-400 text-sm leading-relaxed whitespace-pre-wrap">{job.estimateNotes}</div>
                </div>
              )}

              {/* Terms agreed to */}
              <div className="bg-white/5 border border-white/10 p-4">
                <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Terms Agreed To</div>
                <ul className="space-y-2">
                  {estimateTermsFor(job).all.map((t, i) => (
                    <li key={i} className="text-gray-400 text-xs flex gap-2">
                      <span className="text-green-600 font-bold flex-shrink-0">✓</span> {t}
                    </li>
                  ))}
                </ul>
              </div>

              {/* Pre-existing damage */}
              {job.preExistingDamage && (
                <div className="bg-yellow-900/20 border border-yellow-800 px-4 py-3">
                  <div className="text-yellow-500 text-xs font-bold uppercase tracking-widest mb-1">Pre-Existing Damage Noted</div>
                  <div className="text-gray-300 text-sm">{job.preExistingDamage}</div>
                </div>
              )}

              {/* Signature block */}
              <div className="bg-purple-900/20 border border-purple-800 px-4 py-4">
                <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-2">Electronic Signature</div>
                <div className="text-white text-lg font-bold" style={{ fontFamily: 'Georgia, serif', fontStyle: 'italic' }}>{job.customerSignature}</div>
                <div className="text-gray-600 text-xs mt-1">{signedDate}</div>
                <div className="text-gray-700 text-xs mt-2">Signed electronically under the Uniform Electronic Transactions Act (UETA). This constitutes a legally binding agreement.</div>
              </div>

              <button
                onClick={() => window.open(`https://gidgarage.com/estimate?id=${job.id}&print=1`, '_blank', 'noopener,noreferrer')}
                className="no-print w-full border border-gray-700 text-gray-400 hover:border-white hover:text-white text-xs font-bold uppercase tracking-widest py-3 transition-colors"
              >
                🖨 Print / Save as PDF
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ── PRE/POST HEALTH SCAN UPLOAD ─────────────────────────────────────────────
// Optional link upload — admin attaches a pre-service and/or post-service
// health scan document (PDF or image export from a scan tool). Stored in R2
// under scans/{bookingId}/{stage}-..., served publicly so it can show up as
// a link on the customer invoice.
function ScanUploadBox({ job, stage, onUpdate }: { job: Job; stage: 'pre' | 'post'; onUpdate: (j: Job) => void }) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'upload' | 'link'>('upload');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkName, setLinkName] = useState('');
  const [savingLink, setSavingLink] = useState(false);
  const doc = stage === 'pre' ? job.preScan : job.postScan;
  const label = stage === 'pre' ? 'Pre-Scan' : 'Post-Scan';
  const viewer = useDocViewer();

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('bookingId', job.id);
      formData.append('stage', stage);
      const res = await fetch('/admin-upload-scan', { method: 'POST', body: formData });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json() as { key: string; url: string; name: string };
      const field = stage === 'pre' ? 'pre_scan' : 'post_scan';
      await patchJob(job.id, { [field]: JSON.stringify(data) });
      onUpdate({ ...job, ...(stage === 'pre' ? { preScan: data } : { postScan: data }) });
    } catch (e: any) {
      setError(e.message ?? 'Upload failed');
    }
    setUploading(false);
  }

  async function handleSaveLink() {
    const url = linkUrl.trim();
    if (!url) return;
    setSavingLink(true);
    setError(null);
    try {
      // eslint-disable-next-line no-new
      new URL(url); // throws on garbage input before it ever hits the DB
      const data: ScanDoc = { url, name: linkName.trim() || `${label} Report` };
      const field = stage === 'pre' ? 'pre_scan' : 'post_scan';
      await patchJob(job.id, { [field]: JSON.stringify(data) });
      onUpdate({ ...job, ...(stage === 'pre' ? { preScan: data } : { postScan: data }) });
      setLinkUrl('');
      setLinkName('');
    } catch {
      setError('Enter a valid link (must start with https://)');
    }
    setSavingLink(false);
  }

  async function handleRemove() {
    const field = stage === 'pre' ? 'pre_scan' : 'post_scan';
    await patchJob(job.id, { [field]: null });
    onUpdate({ ...job, ...(stage === 'pre' ? { preScan: null } : { postScan: null }) });
    setMode('upload');
  }

  return (
    <div className="bg-gray-900 border border-gray-800 p-3">
      <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-2">{stage === 'pre' ? '🔍' : '✅'} {label}</div>
      {doc ? (
        <div className="space-y-2">
          <button onClick={() => viewer.open({ url: doc.url, name: doc.name })} className="block text-indigo-400 hover:text-indigo-300 text-xs truncate underline text-left">
            {doc.name}
          </button>
          <button onClick={handleRemove} className="text-gray-600 hover:text-red-500 text-xs font-bold uppercase tracking-wider transition-colors">
            Remove
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          {/* Upload vs. paste-a-link toggle */}
          <div className="flex gap-1">
            <button onClick={() => setMode('upload')} className={`flex-1 text-xs font-bold uppercase tracking-wider py-1.5 border transition-colors ${mode === 'upload' ? 'bg-yellow-800/40 border-yellow-700 text-yellow-500' : 'border-gray-700 text-gray-600 hover:text-gray-400'}`}>
              Upload File
            </button>
            <button aria-busy={!!uploading} onClick={() => setMode('link')} className={`flex-1 text-xs font-bold uppercase tracking-wider py-1.5 border transition-colors ${mode === 'link' ? 'bg-yellow-800/40 border-yellow-700 text-yellow-500' : 'border-gray-700 text-gray-600 hover:text-gray-400'}`}>
              Paste Link
            </button>
          </div>

          {mode === 'upload' ? (
            <label className={`flex items-center justify-center gap-1.5 border-2 border-dashed border-gray-700 hover:border-yellow-700 text-gray-500 hover:text-yellow-600 py-3 transition-colors ${uploading ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
              <span className="text-xs font-bold uppercase tracking-wider">{uploading ? 'Uploading…' : `+ Upload ${label}`}</span>
              <input type="file" accept="application/pdf,image/*" disabled={uploading} className="hidden" onChange={handleUpload} />
            </label>
          ) : (
            <div className="space-y-1.5">
              <input
                type="text"
                value={linkUrl}
                onChange={e => setLinkUrl(e.target.value)}
                placeholder="https://…"
                className="w-full bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-xs outline-none focus:border-yellow-700 placeholder-gray-600"
              />
              <input
                type="text"
                value={linkName}
                onChange={e => setLinkName(e.target.value)}
                placeholder={`Label (optional — e.g. "${label} Report")`}
                className="w-full bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-xs outline-none focus:border-yellow-700 placeholder-gray-600"
              />
              <button aria-busy={!!savingLink}
                onClick={handleSaveLink}
                disabled={!linkUrl.trim() || savingLink}
                className="w-full bg-yellow-700 hover:bg-yellow-600 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-wider py-1.5 transition-colors"
              >
                {savingLink ? 'Saving…' : 'Save Link'}
              </button>
            </div>
          )}
        </div>
      )}
      {error && <div className="text-red-400 text-xs mt-1">{error}</div>}
      <DocViewerModal doc={viewer.doc} onClose={viewer.close} />
    </div>
  );
}

// ── PAYMENT LINK (e.g. pay.bluevine.com) ─────────────────────────────────────
// Optional external payment link — admin pastes a Bluevine (or other) pay
// link here; it shows up as a "Pay Now" button on the customer invoice page,
// letting the customer pay without card-on-file / Stripe.
function PaymentLinkBox({ job, onUpdate }: { job: Job; onUpdate: (j: Job) => void }) {
  const [editing, setEditing] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    const url = linkUrl.trim();
    if (!url) return;
    setSaving(true);
    setError(null);
    try {
      // eslint-disable-next-line no-new
      new URL(url); // throws on garbage input before it ever hits the DB
      await patchJob(job.id, { payment_link: url });
      onUpdate({ ...job, paymentLink: url });
      setEditing(false);
      setLinkUrl('');
    } catch {
      setError('Enter a valid link (must start with https://)');
    }
    setSaving(false);
  }

  async function handleRemove() {
    await patchJob(job.id, { payment_link: null });
    onUpdate({ ...job, paymentLink: null });
  }

  return (
    <div className="bg-gray-900 border border-gray-800 p-3">
      <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-2">💳 Payment Link</div>
      {job.paymentLink && !editing ? (
        <div className="space-y-2">
          <a href={job.paymentLink} target="_blank" rel="noopener noreferrer" className="block text-indigo-400 hover:text-indigo-300 text-xs truncate underline">
            {job.paymentLink}
          </a>
          <div className="text-gray-600 text-xs">Shown to the customer as a "Pay Now" button on their invoice.</div>
          <div className="flex gap-3">
            <button onClick={() => { setLinkUrl(job.paymentLink || ''); setEditing(true); }} className="text-gray-500 hover:text-gray-300 text-xs font-bold uppercase tracking-wider transition-colors">
              Edit
            </button>
            <button onClick={handleRemove} className="text-gray-600 hover:text-red-500 text-xs font-bold uppercase tracking-wider transition-colors">
              Remove
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <input
            type="text"
            value={linkUrl}
            onChange={e => setLinkUrl(e.target.value)}
            placeholder="https://pay.bluevine.com/…"
            className="w-full bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-xs outline-none focus:border-yellow-700 placeholder-gray-600"
          />
          <div className="flex gap-1.5">
            <button aria-busy={!!saving}
              onClick={handleSave}
              disabled={!linkUrl.trim() || saving}
              className="flex-1 bg-yellow-700 hover:bg-yellow-600 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-wider py-1.5 transition-colors"
            >
              {saving ? 'Saving…' : 'Save Link'}
            </button>
            {editing && (
              <button onClick={() => { setEditing(false); setLinkUrl(''); setError(null); }}
                className="px-3 border border-gray-700 text-gray-400 text-xs font-bold uppercase tracking-wider hover:border-gray-500 transition-colors">
                Cancel
              </button>
            )}
          </div>
          <div className="text-gray-600 text-xs">Paste your pay.bluevine.com link for this customer.</div>
        </div>
      )}
      {error && <div className="text-red-400 text-xs mt-1">{error}</div>}
    </div>
  );
}


function JobMileageBox({ job }: { job: Job }) {
  const [miles, setMiles] = useState('');
  const [savedMiles, setSavedMiles] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const [calcErr, setCalcErr] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    adminPost('list-mileage', { job_id: job.id })
      .then((rows: any[]) => {
        const row = rows?.[0];
        setSavedMiles(row ? Number(row.miles) : null);
        setMiles(row ? String(row.miles) : '');
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [job.id]);

  async function handleAutoCalc() {
    if (!job.serviceAddress) { setCalcErr('No service address on this job.'); return; }
    setCalculating(true);
    setCalcErr(null);
    try {
      const { homeAddress } = await adminPost('get-home-address');
      if (!homeAddress) { setCalcErr('Set your home address in the Mileage tab first.'); setCalculating(false); return; }
      // Raw fetch here (not adminPost) so we can surface status + cf-ray on screen without DevTools.
      const res = await fetch('/admin-api-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'calc-distance', origin: homeAddress, destination: job.serviceAddress }),
      });
      const cfRay = res.headers.get('cf-ray') || 'none';
      const text = await res.text();
      if (!res.ok) {
        let detail = text;
        try { detail = JSON.parse(text)?.error || text; } catch { /* not JSON */ }
        if (/^\s*<!DOCTYPE/i.test(detail) || /^\s*<html/i.test(detail)) detail = '(Cloudflare edge page, no body detail)';
        setCalcErr(`HTTP ${res.status} · cf-ray ${cfRay} · ${detail}`);
        setCalculating(false);
        return;
      }
      const { miles: oneWay } = JSON.parse(text);
      setMiles(String(Math.round(oneWay * 2 * 10) / 10)); // round trip
    } catch (err: any) {
      setCalcErr(`Network error: ${err?.message || 'unknown'}`);
    }
    setCalculating(false);
  }

  async function handleSave() {
    const m = Number(miles);
    if (!m || m <= 0) return;
    setSaving(true);
    try {
      await adminPost('upsert-job-mileage', {
        job_id: job.id,
        fields: {
          date: job.date,
          miles: m,
          purpose: `Job — ${job.serviceAddress || `${job.fname} ${job.lname}`.trim()}`,
          rate_cents_per_mile: ratesForDate(job.date),
        },
      });
      setSavedMiles(m);
    } catch { toast('Mileage not saved. Check signal and tap Log Miles again.', 'error'); }
    setSaving(false);
  }

  return (
    <div className="bg-gray-900 border border-gray-800 p-3">
      <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-2">🚗 Trip Miles <span className="text-gray-700 normal-case tracking-normal font-normal">(internal — not shown to customer)</span></div>
      {loading ? (
        <div className="text-gray-600 text-xs">Loading…</div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex gap-1.5 items-center">
            <input
              type="text"
              inputMode="decimal"
              value={miles}
              onChange={e => setMiles(e.target.value.replace(/[^0-9.]/g, ''))}
              placeholder="Round trip mi"
              className="flex-1 bg-gray-800 border border-gray-700 text-white px-2 py-1.5 text-xs outline-none focus:border-yellow-700 placeholder-gray-600"
            />
            <button
              onClick={handleAutoCalc}
              disabled={calculating || !job.serviceAddress}
              title={!job.serviceAddress ? 'No service address on this job' : 'Auto-calc round trip from your home address'}
              className="border border-gray-700 text-gray-300 hover:border-indigo-600 hover:text-indigo-400 disabled:opacity-30 text-xs font-bold uppercase tracking-wider px-2.5 py-1.5 transition-colors whitespace-nowrap"
            >
              {calculating ? '…' : '📍 Auto-calc'}
            </button>
            <button aria-busy={!!saving}
              onClick={handleSave}
              disabled={!miles || saving}
              className="bg-yellow-700 hover:bg-yellow-600 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-wider px-3 py-1.5 transition-colors whitespace-nowrap"
            >
              {saving ? 'Saving…' : savedMiles != null ? 'Update' : 'Log Miles'}
            </button>
          </div>
          {calcErr && <div className="text-red-400 text-xs break-words">{calcErr}</div>}
        </div>
      )}
      {savedMiles != null && !loading && (
        <div className="text-gray-600 text-xs mt-1.5">Logged in the Mileage tab — counts toward your YTD deduction total.</div>
      )}
    </div>
  );
}



export const JOB_PIPELINE: JobStatus[] = ['BOOKED', 'ESTIMATE_SENT', 'SIGNED', 'IN_PROGRESS', 'COMPLETED', 'INVOICED', 'PAID'];

export function JobDetailPanel({ job: initialJob, onClose, onJobUpdate, backLabel = 'Back', allJobs = [], onSelectJob }: {
  job: Job;
  onClose: () => void;
  onJobUpdate: (j: Job) => void;
  backLabel?: string;
  allJobs?: Job[];
  onSelectJob?: (j: Job) => void;
}) {
  const [job, setJob] = useState(initialJob);
  const [showCustomerFile, setShowCustomerFile] = useState(false);

  // JobsTab opens a job instantly with slim list data, then fetches the full
  // record (photos, line items, payments, inspection data) a beat later and
  // updates its `selected` state — which flows in here as a new `initialJob`.
  // Without this, that full data would arrive but never reach this panel or
  // any of its children, since useState only reads its initial value once.
  useEffect(() => {
    setJob(initialJob);
  }, [initialJob]);

  const [tab, setTab] = useState<'overview' | 'estimate' | 'payment' | 'inspection' | 'ppi'>('overview');
  // Pre-purchase inspection jobs get the PPI checklist where Inspection usually is (owner, 2026-12-18).
  const ppiJob = isPPIJob(job);
  const [editingAppt, setEditingAppt] = useState(false);
  const [apptSaving, setApptSaving] = useState(false);
  const [apptErr, setApptErr] = useState<string | null>(null);
  // Shown when a name/phone/email edit would touch a customer file that has
  // other jobs on it. Nothing is saved until one of the choices is picked.
  const [identityPrompt, setIdentityPrompt] = useState<{ changes: string; others: number; open: number } | null>(null);
  const [editDate, setEditDate] = useState(job.date);
  const [editTime, setEditTime] = useState(job.time);
  const [editFname, setEditFname] = useState(job.fname || '');
  const [editLname, setEditLname] = useState(job.lname || '');
  const [editVehicle, setEditVehicle] = useState(job.vehicle || '');
  const [editVin, setEditVin] = useState(job.vin || '');
  const [vinBusy, setVinBusy] = useState(false);
  const [vinMsg, setVinMsg] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string; undo?: string } | null>(null);
  const vinReq = useRef(0);
  const [editPlate, setEditPlate] = useState(job.licensePlate || '');
  const [editPlateState, setEditPlateState] = useState(job.plateState || 'AZ');
  // The job list has no plate, so "differs from job" could wipe one still loading.
  const plateEdited = useRef(false);
  const [editMileage, setEditMileage] = useState(job.mileage || '');
  const [editServiceAddress, setEditServiceAddress] = useState(job.serviceAddress || '');
  const [editPhone, setEditPhone] = useState(job.phone || '');
  const [editEmail, setEditEmail] = useState(job.email || '');
  // Overview notes ARE the scope notes (estimate_notes): the same field as Estimate → Scope
  // Notes and the Tech app, shown on estimates and invoices. Saved only when edited.
  const [editNotes, setEditNotes] = useState(job.estimateNotes || '');
  const notesEdited = useRef(false);

  function startEditAppt() {
    setEditDate(job.date);
    setEditTime(job.time);
    setEditFname(job.fname || '');
    setEditLname(job.lname || '');
    setEditVehicle(job.vehicle || '');
    setEditVin(job.vin || '');
    setVinMsg(null);
    setEditPlate(job.licensePlate || '');
    setEditPlateState(job.plateState || 'AZ');
    plateEdited.current = false;
    setEditMileage(job.mileage || '');
    setEditServiceAddress(job.serviceAddress || '');
    setEditPhone(job.phone || '');
    setEditEmail(job.email || '');
    setEditNotes(job.estimateNotes || '');
    notesEdited.current = false;
    setApptErr(null);
    setIdentityPrompt(null);
    setEditingAppt(true);
  }

  // VIN -> vehicle. Typing/pasting a full valid VIN overwrites the Vehicle field
  // with the NHTSA decode (year make model engine trim). Undo restores the old text.
  async function runVinDecode(vin: string) {
    const id = ++vinReq.current;
    setVinBusy(true);
    setVinMsg(null);
    const prev = editVehicle;
    try {
      const d = await decodeVin(vin);
      if (id !== vinReq.current) return; // VIN changed while this was in flight
      setEditVehicle(d.full);
      setVinMsg({ kind: 'ok', text: `Vehicle set to ${d.full}`, undo: prev });
    } catch (e: any) {
      if (id !== vinReq.current) return;
      setVinMsg({ kind: 'err', text: e?.message ?? 'VIN lookup failed.' });
    } finally {
      if (id === vinReq.current) setVinBusy(false);
    }
  }

  function onVinInput(raw: string) {
    const vin = cleanVin(raw);
    setEditVin(vin);
    vinReq.current++; // drop any in-flight decode for the old value
    setVinBusy(false);
    setVinMsg(null);
    if (vin.length === 17) {
      if (vinCheckDigitOk(vin)) runVinDecode(vin);
      else setVinMsg({ kind: 'warn', text: 'Check digit fails, likely a typo. Tap Decode to try anyway.' });
    }
  }

  // scope is only set after the "this customer has other jobs" prompt:
  //   'job'      -> change this job's row only; the customer file is untouched
  //   'customer' -> update the customer file (old behavior: open jobs follow)
  //   'move'     -> this job belongs to a different person: attach it to
  //                 their own file (found or created), nobody else changes
  async function saveAppt(scope?: 'job' | 'customer' | 'move') {
    if (!editFname.trim()) { setApptErr('First name is required.'); return; }

    const norm = (v?: string | null) => (v || '').trim();
    const changes: string[] = [];
    const oldName = `${norm(job.fname)} ${norm(job.lname)}`.trim();
    const newName = `${editFname.trim()} ${editLname.trim()}`.trim();
    if (oldName !== newName) changes.push(`Name: ${oldName || 'blank'} → ${newName}`);
    if (norm(job.phone) !== norm(editPhone)) changes.push(`Phone: ${norm(job.phone) || 'blank'} → ${norm(editPhone) || 'blank'}`);
    if (norm(job.email) !== norm(editEmail)) changes.push(`Email: ${norm(job.email) || 'blank'} → ${norm(editEmail) || 'blank'}`);
    const identityChanged = changes.length > 0;
    const otherJobs = job.customerId
      ? allJobs.filter(j => j.customerId === job.customerId && j.id !== job.id)
      : [];
    if (job.customerId && identityChanged && otherJobs.length > 0 && !scope) {
      setIdentityPrompt({ changes: changes.join('   ·   '), others: otherJobs.length, open: otherJobs.filter(j => !j.signedAt).length });
      return;
    }
    setIdentityPrompt(null);

    setApptSaving(true);
    setApptErr(null);
    // Fields that live on the customer file (not per-job): identity only.
    // date/time/notes stay per-job on purpose — those are appointment-specific.
    // vin, vehicle, mileage, and service_address are ALSO per-job, not
    // customer identity — a customer can bring different vehicles to
    // different jobs, and odometer/job-location change every visit — so
    // none of the four may cascade to the customer's other jobs.
    const customerFields = {
      fname: editFname.trim(), lname: editLname.trim(), phone: editPhone, email: editEmail,
    };
    const jobOnlyFields = {
      vin: editVin, vehicle: editVehicle, mileage: editMileage, service_address: editServiceAddress,
      // Only when edited, so saving a job never needs these columns until a plate is used.
      ...(plateEdited.current ? { license_plate: editPlate, plate_state: editPlate ? editPlateState : '' } : {}),
    };
    try {
      let customerId = job.customerId;
      if (customerId) {
        if (scope === 'move') {
          // Different person: resolve (or create) THEIR file and attach only
          // this job to it. The old customer file and its other jobs are
          // never touched.
          const result = await findOrCreateCustomerSafe({ ...customerFields });
          const movedId = result?.customer?.id ?? null;
          if (!movedId) throw new Error('Could not find or create a customer file for this person. Nothing was changed.');
          customerId = movedId;
        } else if (identityChanged && scope !== 'job') {
          // Existing customer file — patch-customer cascades these fields to
          // every other unsigned job under the same file (name/phone/email
          // only). Skipped entirely when identity didn't change: re-sending
          // unchanged values used to overwrite the other jobs' details with
          // this job's copy on every save (even a date-only edit).
          await adminPostIdempotent('patch-customer', { id: customerId, fields: customerFields });
        }
      } else if (editFname.trim()) {
        // Legacy job with no customer file yet (created before the
        // customers-table migration, or before a backfill ran) — resolve or
        // create one now so future edits on this job start syncing too.
        const result = await findOrCreateCustomerSafe({ ...customerFields });
        customerId = result?.customer?.id ?? null;
        if (customerId) await patchJob(job.id, { customer_id: customerId });
      }
      await patchJob(job.id, {
        date: editDate, time: editTime || 'TBD', date_tbd: false, ...customerFields, ...jobOnlyFields, ...(notesEdited.current ? { estimate_notes: editNotes } : {}),
        ...(scope === 'move' && customerId && customerId !== job.customerId ? { customer_id: customerId } : {}),
      });
      handleUpdate({ ...job, date: editDate, time: editTime || 'TBD', dateTbd: false, fname: editFname.trim(), lname: editLname.trim(), vehicle: editVehicle, vin: editVin, ...(plateEdited.current ? { licensePlate: editPlate, plateState: editPlate ? editPlateState : '' } : {}), mileage: editMileage, serviceAddress: editServiceAddress, phone: editPhone, email: editEmail, ...(notesEdited.current ? { estimateNotes: editNotes } : {}), customerId });
      setEditingAppt(false);
    } catch (e: any) {
      const raw = e?.message ?? '';
      const looksLikeHtmlDump = /^\s*<(!DOCTYPE|html)/i.test(raw);
      setApptErr(looksLikeHtmlDump
        ? `Save failed — server didn't respond (${e?.status || '502'}). Try again in a moment.`
        : (raw || 'Save failed. Try again.'));
    } finally {
      setApptSaving(false);
    }
  }

  function handleUpdate(updated: Job) {
    setJob(updated);
    onJobUpdate(updated);
  }

  async function setJobStatus(s: JobStatus) {
    // Cancelling/reopening a job here previously only touched job_status,
    // leaving the booking's own `status` field (what the schedule/calendar
    // view actually filters on) untouched — so a job marked Cancelled from
    // this tab would still show up as a live "confirmed" appointment on the
    // calendar. Keep both fields in sync no matter which side you cancel
    // from, so the appointment and the job always agree.
    await patchJob(job.id, statusChangeFields(job.jobStatus, s));
    handleUpdate({ ...job, jobStatus: s });
  }

  const dateStr = new Date(job.date + 'T12:00:00').toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  });

  const statusIdx = JOB_PIPELINE.indexOf(job.jobStatus);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-end print-modal-reset" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <style>{`@media print { ${PRINT_DOC_STYLES} }`}</style>
      <div
        className="relative h-full w-full max-w-xl bg-gray-950 border-l border-gray-800 overflow-y-auto print-modal-inner print-doc"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 bg-gray-950 border-b border-gray-800 px-4 sm:px-6 py-4 flex items-start justify-between gap-3 z-10">
          <div className="min-w-0 flex-1">
            <div className="text-red-500 text-xs font-bold uppercase tracking-widest mb-0.5">Job Detail</div>
            {job.customerId ? (
              <button
                onClick={() => setShowCustomerFile(true)}
                className="text-white font-black text-lg text-left hover:text-red-400 transition-colors underline decoration-dotted decoration-gray-600 hover:decoration-red-400 underline-offset-4"
                title="View customer file"
              >
                {job.fname} {job.lname}
              </button>
            ) : (
              <h2 className="text-white font-black text-lg">{job.fname} {job.lname}</h2>
            )}
            {/* Service and vehicle on their own lines, each cut to one line (tap shows all) so the Back button always stays on screen. */}
            <div className="text-gray-400 text-sm truncate cursor-pointer" title="Tap to show all" onClick={e => e.currentTarget.classList.toggle('truncate')}>{resolveServiceName(job.service, job.notes)}</div>
            {job.vehicle && <div className="text-gray-500 text-sm truncate cursor-pointer" title="Tap to show all" onClick={e => e.currentTarget.classList.toggle('truncate')}>{job.vehicle}</div>}
            {job.dateTbd ? (
              <div className="text-indigo-400 text-xs font-bold uppercase tracking-wider mt-0.5">Date TBD — not yet scheduled</div>
            ) : (
              <div className="text-gray-600 text-xs mt-0.5">{dateStr}{apptTimeLabel(job.time)}</div>
            )}
          </div>
          <button onClick={onClose} className="no-print flex-shrink-0 text-gray-400 hover:text-white text-xs font-bold uppercase tracking-widest border border-gray-700 hover:border-red-600 px-3 py-2 mt-0.5 transition-colors whitespace-nowrap">← {backLabel}</button>
        </div>

        {/* Pipeline stepper — interactive status control, not useful on paper */}
        <div className="no-print px-6 py-4 border-b border-gray-800 overflow-x-auto scrollbar-none" style={{scrollbarWidth:"none",msOverflowStyle:"none"}}>
          <div className="flex items-center gap-0 min-w-max">
            {JOB_PIPELINE.map((s, i) => {
              const cfg = STATUS_CONFIG[s];
              const done = i < statusIdx;
              const active = i === statusIdx;
              return (
                <div key={s} className="flex items-center">
                  <button
                    onClick={() => setJobStatus(s)}
                    className={`text-xs font-bold uppercase tracking-wider px-2.5 py-1.5 transition-colors whitespace-nowrap ${
                      active ? `${cfg.bg} ${cfg.color} border border-current` :
                      done ? 'text-gray-600 hover:text-gray-400' :
                      'text-gray-700 hover:text-gray-500'
                    }`}
                  >
                    {cfg.label}
                  </button>
                  {i < JOB_PIPELINE.length - 1 && <span className="text-gray-800 mx-1">›</span>}
                </div>
              );
            })}
          </div>
        </div>

        {/* Tabs */}
        <div className="no-print flex border-b border-gray-800">
          {(['overview', 'estimate', 'payment', ppiJob ? 'ppi' : 'inspection'] as const).map(t => (
            <button key={t} onClick={() => setTab(t)}
              className={`text-xs font-bold uppercase tracking-widest px-5 py-3 transition-colors border-b-2 -mb-px ${
                tab === t ? 'border-red-600 text-white' : 'border-transparent text-gray-600 hover:text-gray-300'
              }`}>
              {t === 'overview' ? '📋 Overview' : t === 'estimate' ? '📝 Estimate' : t === 'payment' ? '💳 Payment' : t === 'ppi' ? '🔍 PPI' : '🔍 Inspection'}
            </button>
          ))}
        </div>

        <div className="px-6 py-6">

          {/* OVERVIEW TAB */}
          {tab === 'overview' && (
            <div className="space-y-6">
              <JobAISummary job={job} />
              {/* Pre/Post health scan documents — optional links shown on the customer invoice */}
              <div className="no-print grid grid-cols-2 gap-3">
                <ScanUploadBox job={job} stage="pre" onUpdate={handleUpdate} />
                <ScanUploadBox job={job} stage="post" onUpdate={handleUpdate} />
              </div>

              {/* External payment link (e.g. pay.bluevine.com) — shown to the customer as a Pay Now button */}
              <div className="no-print"><PaymentLinkBox job={job} onUpdate={handleUpdate} /></div>

              {/* Trip mileage for this job — admin/tax use only, never customer-facing */}
              <div className="no-print"><JobMileageBox job={job} /></div>

              {/* Customer & Job info */}
              {!editingAppt ? (
                <div className="space-y-2">
                  {[
                    ['Name', `${job.fname} ${job.lname}`.trim() || '—'],
                    ['Service', resolveServiceName(job.service, job.notes)],
                    ['Date', job.dateTbd ? 'TBD — not yet scheduled' : `${dateStr}${apptTimeLabel(job.time)}`],
                    ['Phone', job.phone],
                    ['Email', job.email],
                  ].map(([label, val]) => (
                    <div key={label} className="flex gap-4 border-b border-gray-800 py-2">
                      <span className="text-gray-600 text-xs font-bold uppercase tracking-wider w-32 flex-shrink-0 pt-0.5">{label}</span>
                      {val && val !== '—'
                        ? <CopyableField value={val} className="text-white text-sm whitespace-pre-wrap" />
                        : <span className="text-white text-sm">—</span>}
                    </div>
                  ))}
                  <div className="flex gap-4 border-b border-gray-800 py-2">
                    <span className="text-gray-600 text-xs font-bold uppercase tracking-wider w-32 flex-shrink-0 pt-0.5">Service Address</span>
                    {job.serviceAddress
                      ? <CopyableField value={job.serviceAddress} className="text-white text-sm whitespace-pre-wrap" />
                      : <span className="text-white text-sm">—</span>}
                  </div>
                  {[
                    ['Vehicle', job.vehicle],
                    ['VIN', job.vin || '—'],
                    ['License Plate', job.licensePlate ? `${job.licensePlate} (${job.plateState || 'AZ'})` : '—'],
                    ['Mileage', job.mileage ? `${fmtMileage(job.mileage)} mi` : '—'],
                    ['Scope Notes', job.estimateNotes || '—'],
                    ...(job.notes && job.notes !== job.estimateNotes ? [["Customer's Request", job.notes]] : []),
                  ].map(([label, val]) => (
                    <div key={label} className="flex gap-4 border-b border-gray-800 py-2">
                      <span className="text-gray-600 text-xs font-bold uppercase tracking-wider w-32 flex-shrink-0 pt-0.5">{label}</span>
                      {val && val !== '—'
                        ? <CopyableField value={val} className="text-white text-sm whitespace-pre-wrap" />
                        : <span className="text-white text-sm">—</span>}
                    </div>
                  ))}
                  <div className="mt-3"><RecallCheck jobId={job.id} vin={job.vin} /></div>
                  <button onClick={startEditAppt}
                    className="no-print w-full border border-gray-700 text-gray-400 hover:border-red-600 hover:text-white text-xs font-bold uppercase tracking-wider py-2.5 mt-2 transition-colors">
                    ✏️ Edit Appointment
                  </button>
                </div>
              ) : (
                <div className="no-print space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">First Name</label>
                      <input type="text" value={editFname} onChange={e => setEditFname(e.target.value)} placeholder="John"
                        className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors" />
                    </div>
                    <div>
                      <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Last Name</label>
                      <input type="text" value={editLname} onChange={e => setEditLname(e.target.value)} placeholder="Smith (optional)"
                        className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Date</label>
                      <input type="date" value={editDate} onChange={e => setEditDate(e.target.value)}
                        className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors" />
                    </div>
                    <div>
                      <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Time</label>
                      <input type="time" value={from12h(editTime)} onChange={e => setEditTime(to12h(e.target.value))}
                        className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Vehicle</label>
                    <input type="text" value={editVehicle} onChange={e => setEditVehicle(e.target.value)} placeholder="Year Make Model Trim Engine"
                      className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors" />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider">VIN</label>
                        <SnapButton kind="vin" label="Snap" onRead={r => r.vin && onVinInput(r.vin)} />
                        <button type="button" onClick={() => runVinDecode(editVin)} disabled={vinBusy || editVin.length !== 17}
                          className="text-xs font-bold uppercase tracking-wider text-red-500 hover:text-red-400 disabled:text-gray-700 disabled:cursor-not-allowed transition-colors">
                          {vinBusy ? 'Decoding…' : 'Decode'}
                        </button>
                      </div>
                      <input type="text" value={editVin} onChange={e => onVinInput(e.target.value)} placeholder="1FTFW1E5..."
                        className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors font-mono" />
                      {vinMsg && (
                        <div className={`text-xs mt-1 ${vinMsg.kind === 'ok' ? 'text-emerald-500' : vinMsg.kind === 'warn' ? 'text-yellow-500' : 'text-red-400'}`}>
                          {vinMsg.text}
                          {vinMsg.kind === 'ok' && vinMsg.undo !== undefined && (
                            <button type="button" onClick={() => { setEditVehicle(vinMsg.undo ?? ''); setVinMsg(null); }}
                              className="ml-2 underline text-gray-500 hover:text-gray-300">Undo</button>
                          )}
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="flex items-start justify-between mb-1">
                        <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider">Mileage</label>
                        <SnapButton kind="odometer" label="Snap" onRead={r => r.miles && setEditMileage(String(r.miles))} />
                      </div>
                      <input type="text" inputMode="numeric" value={fmtMileage(editMileage)} onChange={e => setEditMileage(e.target.value.replace(/[^0-9]/g, ''))} placeholder="98,000"
                        className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors" />
                    </div>
                  </div>
                  <PlateLookup plate={editPlate} state={editPlateState} vin={editVin}
                    onChange={(plate, state) => { plateEdited.current = true; setEditPlate(plate); setEditPlateState(state); }}
                    onFound={(vin, vehicle) => {
                      const prev = editVehicle;
                      if (vehicle) { setEditVehicle(vehicle); setVinMsg({ kind: 'ok', text: `Vehicle set to ${vehicle}`, undo: prev }); }
                      if (vin) onVinInput(vin);
                    }} />
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Phone</label>
                      <input type="tel" value={editPhone} onChange={e => setEditPhone(e.target.value)}
                        className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors" />
                    </div>
                    <div>
                      <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Email</label>
                      <input type="email" value={editEmail} onChange={e => setEditEmail(e.target.value)}
                        className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Service Address</label>
                    <input type="text" value={editServiceAddress} onChange={e => setEditServiceAddress(e.target.value)} placeholder="123 Main St, Flagstaff, AZ"
                      className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors" />
                  </div>
                  <div>
                    <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Scope Notes <span className="normal-case tracking-normal font-normal text-gray-600">(same as Estimate and Tech app)</span></label>
                    <textarea value={editNotes} onChange={e => { notesEdited.current = true; setEditNotes(e.target.value); }} rows={5}
                      className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-red-600 transition-colors resize-none" />
                  </div>
                  {apptErr && <div className="text-red-400 text-xs">{apptErr}</div>}
                  {identityPrompt && (
                    <div className="border border-yellow-700/60 bg-yellow-900/10 p-3 space-y-2">
                      <div className="text-yellow-500 text-xs font-bold uppercase tracking-wider">This customer has other jobs</div>
                      <div className="text-gray-300 text-xs">{identityPrompt.changes}</div>
                      <div className="text-gray-500 text-xs">
                        This customer file has {identityPrompt.others} other job{identityPrompt.others === 1 ? '' : 's'} ({identityPrompt.open} still open). Signed jobs are never changed. Nothing is saved until you pick one.
                      </div>
                      <button onClick={() => saveAppt('job')} disabled={apptSaving}
                        className="w-full text-left border border-gray-700 hover:border-emerald-600 text-gray-200 text-xs font-bold px-3 py-2 transition-colors">
                        Update this job only
                        <span className="block text-gray-500 text-xs font-normal">The customer file and other jobs keep their old details.</span>
                      </button>
                      <button onClick={() => saveAppt('customer')} disabled={apptSaving}
                        className="w-full text-left border border-gray-700 hover:border-yellow-600 text-gray-200 text-xs font-bold px-3 py-2 transition-colors">
                        Update the customer file{identityPrompt.open > 0 ? ` and ${identityPrompt.open} other open job${identityPrompt.open === 1 ? '' : 's'}` : ''}
                        <span className="block text-gray-500 text-xs font-normal">Same person, corrected details (typo, new phone, new email).</span>
                      </button>
                      <button onClick={() => saveAppt('move')} disabled={apptSaving}
                        className="w-full text-left border border-gray-700 hover:border-red-600 text-gray-200 text-xs font-bold px-3 py-2 transition-colors">
                        This is a different person: give this job its own file
                        <span className="block text-gray-500 text-xs font-normal">Only this job moves. The old customer's file is not changed.</span>
                      </button>
                      <button onClick={() => setIdentityPrompt(null)}
                        className="text-gray-500 hover:text-gray-300 text-xs font-bold uppercase tracking-wider transition-colors">
                        Back to editing
                      </button>
                    </div>
                  )}
                  <div className={`flex gap-2 ${identityPrompt ? 'hidden' : ''}`}>
                    <button aria-busy={!!apptSaving} onClick={() => saveAppt()} disabled={apptSaving}
                      className={`flex-1 bg-red-600 hover:bg-red-500 text-white text-xs font-bold uppercase tracking-wider py-2.5 transition-colors ${apptSaving ? 'opacity-50' : ''}`}>
                      {apptSaving ? 'Saving…' : '✓ Save Changes'}
                    </button>
                    <button onClick={() => { setEditingAppt(false); setApptErr(null); setIdentityPrompt(null); }}
                      className="flex-1 border border-gray-700 text-gray-400 text-xs font-bold uppercase tracking-wider py-2.5 hover:border-gray-500 transition-colors">
                      Cancel
                    </button>
                  </div>
                  <div className="text-yellow-600/70 text-xs">⚠️ Customer will not be auto-notified of changes — call or text them manually.</div>
                </div>
              )}

              {/* Signature info if signed */}
              {job.customerAgreed && (
                <SignedDocSection job={job} />
              )}

              {/* Payment summary if paid */}
              {job.jobStatus === 'PAID' && (
                <div className="bg-emerald-900/20 border border-emerald-800 p-4 space-y-1">
                  <div className="text-emerald-400 text-xs font-bold uppercase tracking-widest">✓ Paid</div>
                  <div className="text-white text-2xl font-black">${((job.invoiceAmount || 0) + (job.taxAmount || 0)).toFixed(2)}</div>
                  <div className="text-gray-500 text-xs font-mono">{job.stripeTransactionId}</div>
                </div>
              )}

              {/* Line-item recap — print-only. Overview otherwise has no dollar
                  amounts, so a printed copy would just be contact info with
                  no priced work on it. Skipped when the Paid block above (or
                  SignedDocSection's own itemized list) already covers it. */}
              {job.lineItems?.length > 0 && job.jobStatus !== 'PAID' && !job.customerAgreed && (
                <div className="hidden print:block border border-white/10 divide-y divide-white/5">
                  <div className="text-gray-600 text-xs font-bold uppercase tracking-widest px-4 py-2">Estimate</div>
                  <LineHead pad="px-4" />{job.lineItems.map(item => <LineRow key={item.id} item={item} pad="px-4 py-2" />)}
                  <div className="flex justify-between px-4 py-2">
                    <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">Subtotal</span>
                    <span className="text-white text-sm font-mono">${(job.estimateAmount || 0).toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between px-4 py-2">
                    <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">AZ TPT ({taxRatePercentLabel(job.taxRateSnapshot ?? TAX_RATE)}%)</span>
                    <span className="text-white text-sm font-mono">${taxFromItems(job.lineItems).toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between px-4 py-3">
                    <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">Total</span>
                    <span className="text-white text-lg font-black">${totalFromItems(job.estimateAmount || 0, job.lineItems).toFixed(2)}</span>
                  </div>
                </div>
              )}

              <button
                onClick={() => window.print()}
                className="no-print w-full border border-gray-700 text-gray-400 hover:border-white hover:text-white text-xs font-bold uppercase tracking-wider py-2.5 transition-colors"
              >
                🖨 Print Job Summary
              </button>

              {/* Quick status buttons */}
              <div className="no-print">
                <div className="text-gray-600 text-xs font-bold uppercase tracking-widest mb-3">Quick Actions</div>
                <div className="flex flex-wrap gap-2">
                  {job.jobStatus === 'SIGNED' && (
                    <button onClick={() => setJobStatus('IN_PROGRESS')}
                      className="bg-orange-900/40 border border-orange-800 text-orange-400 text-xs font-bold uppercase tracking-wider px-3 py-2 hover:bg-orange-900/60 transition-colors">
                      → Start Job
                    </button>
                  )}
                  {job.jobStatus === 'IN_PROGRESS' && (
                    <button onClick={() => setJobStatus('COMPLETED')}
                      className="bg-green-900/40 border border-green-800 text-green-400 text-xs font-bold uppercase tracking-wider px-3 py-2 hover:bg-green-900/60 transition-colors">
                      ✓ Mark Complete
                    </button>
                  )}
                  {job.jobStatus === 'BOOKED' && (
                    <button onClick={() => setTab('estimate')}
                      className="bg-yellow-900/40 border border-yellow-800 text-yellow-400 text-xs font-bold uppercase tracking-wider px-3 py-2 hover:bg-yellow-900/60 transition-colors">
                      → Write Estimate
                    </button>
                  )}
                  {(job.jobStatus === 'COMPLETED' || job.jobStatus === 'INVOICED') && (
                    <button onClick={() => setTab('payment')}
                      className="bg-teal-900/40 border border-teal-800 text-teal-400 text-xs font-bold uppercase tracking-wider px-3 py-2 hover:bg-teal-900/60 transition-colors">
                      → Log Payment
                    </button>
                  )}
              {/* Cancel / Reopen — keeps all job info, just moves it out of the active pipeline */}
              {job.jobStatus === 'CANCELLED' ? (
                <button
                  onClick={() => { if (confirm('Reopen this job and move it back to Booked?')) setJobStatus('BOOKED'); }}
                  className="border border-gray-700 text-gray-400 hover:border-gray-500 hover:text-white text-xs font-bold uppercase tracking-wider px-3 py-2 transition-colors"
                >
                  ↺ Reopen Job
                </button>
              ) : (
                <button
                  onClick={() => { if (confirm(`Mark this job for ${job.fname} ${job.lname} as Cancelled? Nothing is deleted — it'll move out of your active job list but all info stays saved.`)) setJobStatus('CANCELLED'); }}
                  className="border border-gray-800 text-gray-600 hover:border-gray-500 hover:text-gray-300 text-xs font-bold uppercase tracking-wider px-3 py-2 transition-colors"
                >
                  ⊘ Mark as Cancelled
                </button>
              )}
              {/* Delete job: kept apart from the everyday buttons (owner, 2026-12-30) */}
              <button title="Deletes the job and everything on it. Mark as Cancelled keeps it"
                onClick={async () => {
                  if (!confirm(`Delete this job for ${job.fname} ${job.lname}? This cannot be undone.`)) return;
                  const res = await fetch('/admin-delete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: job.id }),
                  });
                  if (res.ok) {
                    onJobUpdate({ ...job, status: 'deleted' } as any);
                    onClose();
                    toast(`Job for ${job.fname} ${job.lname} deleted`);
                  } else {
                    toast('Job not deleted. Check signal and tap Delete Job again.', 'error');
                  }
                }}
                className="w-full sm:w-auto mt-2 sm:mt-0 sm:ml-auto border border-red-900 text-red-700 hover:border-red-600 hover:text-red-400 text-xs font-bold uppercase tracking-wider px-3 py-2 transition-colors"
              >
                🗑 Delete Job
              </button>
                </div>
              </div>

              {/* Photos — inline in overview (same as Schedule) */}
              <div className="no-print border-t border-gray-800 pt-4">
                <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">📷 Photos & Documentation</div>
                <PhotoPanel job={job} onUpdate={handleUpdate} />
                <div className="mt-4">
                  <AdminPhotoPanel
                    entityId={job.id}
                    onSave={async (id, photos) => { await patchJob(id, { admin_photos: JSON.stringify(photos) }); }}
                    initialPhotos={job.adminPhotos || []}
                    onPhotosChange={photos => handleUpdate({ ...job, adminPhotos: photos })}
                  />
                </div>
              </div>

              {/* Parts cost, receipts, and net profit calculator — admin only */}
              <div className="no-print"><PartsCostPanel job={job} onUpdate={handleUpdate} /></div>

              {/* Videos — shown to customer on the invoice page */}
              <div className="no-print border-t border-gray-800 pt-4">
                <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">🎥 Videos</div>
                <VideoPanel job={job} onUpdate={handleUpdate} />
              </div>
            </div>
          )}

          {/* ESTIMATE TAB */}
          {tab === 'estimate' && <EstimatePanel job={job} onUpdate={handleUpdate} />}

          {/* PAYMENT TAB */}
          {tab === 'payment' && <PaymentPanel job={job} onUpdate={handleUpdate} onRequote={() => setTab('estimate')} />}



          {/* INSPECTION TAB */}
          {tab === 'inspection' && !ppiJob && <InspectionPanel job={job} onUpdate={handleUpdate} />}
          {tab === 'ppi' && ppiJob && <JobPPITab job={job} />}
        </div>
      </div>

      {showCustomerFile && job.customerId && (
        <CustomerFileModal
          customerId={job.customerId}
          jobs={allJobs}
          onClose={() => setShowCustomerFile(false)}
          onSelectJob={(j) => {
            setShowCustomerFile(false);
            if (onSelectJob) onSelectJob(j);
            else setJob(j);
          }}
        />
      )}
    </div>
  );
}

// ── CUSTOMER FILE MODAL ──────────────────────────────────────────────────────
// Read-only rollup of everything under one customer_id — job history, lifetime
// revenue, vehicles on file. Built from the jobs already loaded client-side
// (no extra fetch) since JobsTab already holds the full list.
// Deterministic accent per customer, from the same translucent-badge language
// already used for status pills elsewhere in this app — just gives each file
// a bit of visual identity instead of being a wall of identical gray rows.
const CUSTOMER_ACCENTS = [
  { text: 'text-blue-400',   bg: 'bg-blue-900/30' },
  { text: 'text-purple-400', bg: 'bg-purple-900/30' },
  { text: 'text-orange-400', bg: 'bg-orange-900/30' },
  { text: 'text-teal-400',   bg: 'bg-teal-900/30' },
  { text: 'text-pink-400',   bg: 'bg-pink-900/30' },
  { text: 'text-cyan-400',   bg: 'bg-cyan-900/30' },
  { text: 'text-amber-400',  bg: 'bg-amber-900/30' },
];
function accentFor(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return CUSTOMER_ACCENTS[hash % CUSTOMER_ACCENTS.length];
}

function CustomerFileModal({ customerId, jobs, onClose, onSelectJob }: {
  // Null for legacy customers that predate the customers-table migration —
  // in that case `jobs` is expected to already be scoped to just this
  // customer (see CustomersTab), since there's no id to filter on.
  customerId: string | null;
  jobs: Job[];
  onClose: () => void;
  onSelectJob: (j: Job) => void;
}) {
  const customerJobs = (customerId ? jobs.filter(j => j.customerId === customerId) : jobs)
    .slice()
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  const [vehicleFilter, setVehicleFilter] = useState<string | null>(null);

  if (customerJobs.length === 0) {
    return (
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="bg-gray-950 border border-gray-800 p-6 max-w-sm text-center">
          <div className="text-gray-400 text-sm mb-4">No jobs found on file for this customer.</div>
          <button onClick={onClose} className="text-xs font-bold uppercase tracking-widest border border-gray-700 hover:border-red-600 px-3 py-2 transition-colors">Close</button>
        </div>
      </div>
    );
  }

  const latest = customerJobs[0];
  const fullName = `${latest.fname} ${latest.lname}`.trim();
  const initials = ((latest.fname?.[0] || '') + (latest.lname?.[0] || '')).toUpperCase() || '?';
  const accent = accentFor(fullName || customerId || '');
  const vehicles = Array.from(new Set(customerJobs.map(j => j.vehicle).filter(Boolean)));
  const filteredJobs = vehicleFilter ? customerJobs.filter(j => j.vehicle === vehicleFilter) : customerJobs;
  // Lifetime collected, with the canonical revenue rule (same as Jarvis Customers).
  const totalRevenue = collectedRevenue(filteredJobs, () => true).total;
  const firstVisit = filteredJobs[filteredJobs.length - 1]?.date;
  const sinceLabel = firstVisit ? new Date(firstVisit + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '—';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <style>{`
        @keyframes cf-modal-in { from { opacity: 0; transform: scale(0.97) translateY(4px); } to { opacity: 1; transform: scale(1) translateY(0); } }
        .cf-modal-in { animation: cf-modal-in 180ms ease-out; }
        @media (prefers-reduced-motion: reduce) { .cf-modal-in { animation: none; } }
      `}</style>
      <div className="cf-modal-in bg-gray-950 border border-gray-800 w-full max-w-lg max-h-[85vh] overflow-y-auto">
        {/* Header */}
        <div className="sticky top-0 bg-gray-950 border-b border-gray-800 px-6 py-4 flex items-start justify-between z-10">
          <div className="flex items-start gap-3 min-w-0">
            <div className={`flex-shrink-0 w-11 h-11 flex items-center justify-center font-black text-sm ${accent.bg} ${accent.text}`}>
              {initials}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-white font-black text-lg truncate">{fullName}</h2>
                {customerJobs.length > 1 && (
                  <span className="text-xs font-bold uppercase tracking-wider text-gray-500 border border-gray-700 px-1.5 py-0.5 flex-shrink-0">Repeat</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 text-gray-500 text-xs mt-0.5">
                {latest.phone && <a href={`tel:${latest.phone}`} className="hover:text-red-400 transition-colors">{latest.phone}</a>}
                {latest.email && <a href={`mailto:${latest.email}`} className="hover:text-red-400 transition-colors">{latest.email}</a>}
              </div>
            </div>
          </div>
          <button onClick={onClose} className="flex-shrink-0 text-gray-400 hover:text-white text-xs font-bold uppercase tracking-widest border border-gray-700 hover:border-red-600 px-3 py-2 mt-0.5 transition-colors">Close</button>
        </div>

        {/* Hero stat — lifetime revenue leads, everything else is supporting context */}
        <div className="px-6 py-5 border-b border-gray-800 flex items-end justify-between gap-4">
          <div>
            <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Lifetime Revenue</div>
            <div className="text-emerald-400 font-black text-4xl leading-none">${totalRevenue.toFixed(0)}</div>
          </div>
          <div className="flex gap-5 flex-shrink-0 pb-0.5">
            <div className="text-right">
              <div className="text-white font-black text-lg leading-none">{filteredJobs.length}</div>
              <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mt-1">Job{filteredJobs.length === 1 ? '' : 's'}</div>
            </div>
            <div className="text-right">
              <div className="text-white font-black text-lg leading-none">{sinceLabel}</div>
              <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mt-1">Since</div>
            </div>
          </div>
        </div>

        {vehicles.length > 0 && (
          <div className="px-6 py-3 border-b border-gray-800">
            <div className="flex items-center justify-between mb-1.5">
              <div className="text-gray-500 text-xs font-bold uppercase tracking-wider">Vehicles on File</div>
              {vehicleFilter && (
                <button onClick={() => setVehicleFilter(null)} className="text-red-400 hover:text-red-300 text-xs font-bold uppercase tracking-wider transition-colors">
                  Clear filter ✕
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {vehicles.length > 1 && (
                <button
                  onClick={() => setVehicleFilter(null)}
                  className={`text-xs font-bold px-2 py-1 border transition-all duration-150 ${!vehicleFilter ? 'bg-red-600 border-red-600 text-white' : 'bg-gray-900 border-gray-800 text-gray-300 hover:border-gray-600'}`}
                >
                  All
                </button>
              )}
              {vehicles.map(v => {
                const active = vehicleFilter === v;
                return (
                  <button
                    key={v}
                    onClick={() => setVehicleFilter(prev => prev === v ? null : v)}
                    title={vehicles.length > 1 ? 'Show only jobs for this vehicle' : undefined}
                    className={`text-xs font-bold px-2 py-1 border transition-all duration-150 ${active ? 'bg-red-600 border-red-600 text-white scale-105' : 'bg-gray-900 border-gray-800 text-gray-300 hover:border-gray-600 hover:text-white'}`}
                  >
                    {v}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Job history — a real timeline, since it's genuinely chronological */}
        <div className="px-6 py-4">
          <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mb-3">
            {vehicleFilter ? `Job History · ${vehicleFilter}` : 'Job History'}
          </div>
          <div className="relative">
            <div className="absolute left-[5px] top-1.5 bottom-1.5 w-px bg-gray-800" />
            <div className="space-y-4">
              {filteredJobs.length === 0 && (
                <div className="text-gray-600 text-xs pl-6">No jobs found for this vehicle.</div>
              )}
              {filteredJobs.map(j => {
                const dStr = new Date(j.date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
                const amount = j.amountPaid || j.invoiceAmount || j.estimateAmount;
                const dotColor = STATUS_CONFIG[j.jobStatus].color.replace('text-', 'bg-');
                return (
                  <button
                    key={j.id}
                    onClick={() => onSelectJob(j)}
                    className="relative w-full text-left pl-6 group"
                  >
                    <span className={`absolute left-0 top-1.5 w-[11px] h-[11px] rounded-full ring-4 ring-gray-950 ${dotColor}`} />
                    <div className="flex items-center justify-between gap-3 -mt-0.5 px-3 py-2 group-hover:bg-gray-900/60 transition-colors">
                      <div className="min-w-0">
                        <div className="text-white text-sm font-bold truncate group-hover:text-red-400 transition-colors">{resolveServiceName(j.service, j.notes)}</div>
                        <div className="text-gray-500 text-xs truncate">{j.vehicle} · {dStr}</div>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {amount ? <span className="text-gray-400 text-xs font-bold">${amount.toFixed(0)}</span> : null}
                        <StatusBadge status={j.jobStatus} />
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── CUSTOMERS TAB ────────────────────────────────────────────────────────────
// A full-tab customer directory — replaces the old "History" tab. Aggregates
// every job by customer (falls back to name+phone matching for pre-migration
// jobs with no customerId, same as findDuplicateGroups above) and gives each
// customer a real profile card: lifetime revenue, visit count, last seen.
// Clicking a card opens the existing CustomerFileModal / JobDetailPanel combo.

interface CustomerAgg {
  key: string;
  customerId: string | null;
  fname: string;
  lname: string;
  phone: string;
  email: string;
  vehicles: string[];
  jobs: Job[];
  totalRevenue: number;
  jobCount: number;
  firstVisit: string;
  lastVisit: string;
  lastStatus: JobStatus;
}

function aggregateCustomers(jobs: Job[]): CustomerAgg[] {
  const map = new Map<string, CustomerAgg>();
  for (const j of jobs) {
    if (j.fleetId) continue; // fleet companies live under Fleet, not Customers (FLEET_PLAN.md)
    const key = j.customerId || `nm:${normStr(j.fname)}|${normStr(j.lname)}|${(j.phone || '').replace(/\D/g, '')}`;
    let c = map.get(key);
    if (!c) {
      c = {
        key, customerId: j.customerId, fname: j.fname, lname: j.lname,
        phone: j.phone, email: j.email, vehicles: [], jobs: [],
        totalRevenue: 0, jobCount: 0, firstVisit: j.date, lastVisit: j.date,
        lastStatus: j.jobStatus,
      };
      map.set(key, c);
    }
    c.jobs.push(j);
    c.jobCount += 1;
    if (j.vehicle && !c.vehicles.includes(j.vehicle)) c.vehicles.push(j.vehicle);
    if (j.date > c.lastVisit) { c.lastVisit = j.date; c.lastStatus = j.jobStatus; }
    if (j.date < c.firstVisit) c.firstVisit = j.date;
    // Prefer the most recently-entered contact info on the aggregate.
    if (j.date >= c.lastVisit) { c.phone = j.phone || c.phone; c.email = j.email || c.email; }
  }
  for (const c of map.values()) {
    c.jobs.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    // Lifetime collected, canonical rule (same as Jarvis Customers).
    c.totalRevenue = collectedRevenue(c.jobs, () => true).total;
  }
  return Array.from(map.values());
}

// Simple ease-out count-up for the header stats — no library, just a RAF loop.
function useCountUp(target: number, durationMs = 900) {
  const [value, setValue] = useState(0);
  useEffect(() => {
    let raf: number;
    const start = performance.now();
    const from = 0;
    function tick(now: number) {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(from + (target - from) * eased);
      if (t < 1) raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]); // eslint-disable-line react-hooks/exhaustive-deps
  return value;
}

type CustomerSort = 'recent' | 'revenue' | 'visits' | 'az';

export function CustomersTab() {
  useGlobalErrorReporting({ page: 'admin-customers' });
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<CustomerSort>('recent');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<Job | null>(null);

  useEffect(() => {
    let hadCache = false;
    try {
      const cached = localStorage.getItem(JOBS_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as Job[];
        if (Array.isArray(parsed) && parsed.length) { setJobs(parsed); setLoading(false); hadCache = true; }
      }
    } catch { /* ignore corrupt cache */ }
    getAllJobs()
      .then(data => { setJobs(data); setLoadError(null); setLoading(false); })
      .catch(err => {
        console.error('Failed to load jobs for customers tab:', err);
        if (!hadCache) { setLoadError('Could not load customers. The admin data service may be unreachable.'); setLoading(false); }
      });
  }, []);

  const customers = useMemo(() => aggregateCustomers(jobs.filter(j => j.jobStatus !== 'CANCELLED')), [jobs]);

  const filtered = useMemo(() => {
    const q = normStr(search);
    let list = !q ? customers : customers.filter(c => {
      const hay = `${c.fname} ${c.lname} ${c.phone} ${c.email} ${c.vehicles.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
    list = [...list];
    switch (sort) {
      case 'revenue': list.sort((a, b) => b.totalRevenue - a.totalRevenue); break;
      case 'visits':  list.sort((a, b) => b.jobCount - a.jobCount); break;
      case 'az':      list.sort((a, b) => `${a.fname} ${a.lname}`.localeCompare(`${b.fname} ${b.lname}`)); break;
      default:        list.sort((a, b) => b.lastVisit.localeCompare(a.lastVisit));
    }
    return list;
  }, [customers, search, sort]);

  const totalRevenueAll = useMemo(() => customers.reduce((s, c) => s + c.totalRevenue, 0), [customers]);
  const repeatCount = useMemo(() => customers.filter(c => c.jobCount > 1).length, [customers]);
  const topRevenueKey = useMemo(() => {
    let best: CustomerAgg | null = null;
    for (const c of customers) if (!best || c.totalRevenue > best.totalRevenue) best = c;
    return best?.totalRevenue ? best.key : null;
  }, [customers]);

  const statCustomers = useCountUp(customers.length);
  const statRevenue = useCountUp(totalRevenueAll);
  const statRepeatPct = useCountUp(customers.length ? (repeatCount / customers.length) * 100 : 0);

  function handleJobUpdate(updated: Job) {
    if ((updated as any).status === 'deleted') {
      setJobs(prev => prev.filter(j => j.id !== updated.id));
      setSelected(null);
      return;
    }
    setJobs(prev => prev.map(j => j.id === updated.id ? updated : j));
    setSelected(prev => (prev && prev.id === updated.id ? updated : prev)); // a late autosave never reopens a closed job
  }

  const openCustomer = filtered.find(c => c.key === openKey) || customers.find(c => c.key === openKey);

  return (
    <div className="max-w-6xl mx-auto py-4 px-3 sm:px-6">
      <style>{`
        @keyframes cust-card-in {
          from { opacity: 0; transform: translateY(10px) scale(0.98); }
          to   { opacity: 1; transform: translateY(0) scale(1); }
        }
        .cust-card { animation: cust-card-in 360ms cubic-bezier(0.16, 1, 0.3, 1) both; }
        @keyframes cust-stat-pop {
          0%   { opacity: 0; transform: scale(0.85); }
          60%  { opacity: 1; transform: scale(1.04); }
          100% { opacity: 1; transform: scale(1); }
        }
        .cust-stat { animation: cust-stat-pop 420ms cubic-bezier(0.34, 1.56, 0.64, 1) both; }
        @keyframes cust-vip-ring {
          0%, 100% { box-shadow: 0 0 0 0 rgba(251, 191, 36, 0.45); }
          50%      { box-shadow: 0 0 0 6px rgba(251, 191, 36, 0); }
        }
        .cust-vip { animation: cust-vip-ring 2.2s ease-out infinite; }
        @media (prefers-reduced-motion: reduce) { .cust-card, .cust-stat, .cust-vip { animation: none; } }
      `}</style>

      <div className="flex items-center justify-between mb-5">
        <div>
          <div className="text-red-500 text-xs font-bold uppercase tracking-widest mb-0.5">Admin · GID Garage</div>
          <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight">Customers</h2>
        </div>
      </div>

      {/* Stat strip */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3 mb-6">
        <div className="cust-stat bg-gray-900 border border-gray-800 px-4 py-3" style={{ animationDelay: '0ms' }}>
          <div className="text-white font-black text-2xl sm:text-3xl leading-none">{Math.round(statCustomers)}</div>
          <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mt-1">Customers</div>
        </div>
        <div className="cust-stat bg-gray-900 border border-gray-800 px-4 py-3" style={{ animationDelay: '60ms' }}>
          <div className="text-emerald-400 font-black text-2xl sm:text-3xl leading-none">${statRevenue.toFixed(0)}</div>
          <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mt-1">Lifetime Revenue</div>
        </div>
        <div className="cust-stat bg-gray-900 border border-gray-800 px-4 py-3" style={{ animationDelay: '120ms' }}>
          <div className="text-amber-400 font-black text-2xl sm:text-3xl leading-none">{statRepeatPct.toFixed(0)}%</div>
          <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mt-1">Repeat Rate</div>
        </div>
      </div>

      {/* Search + sort */}
      <div className="flex flex-col sm:flex-row gap-2 mb-5">
        <ClearableSearch
          value={search}
          onChange={setSearch}
          placeholder="Search name, phone, email, vehicle…"
          wrapClassName="flex-1"
          className="bg-gray-900 border border-gray-800 focus:border-red-600 outline-none text-white text-sm px-3 py-2.5 transition-colors placeholder:text-gray-600"
        />
        <div className="flex gap-1 bg-gray-900 border border-gray-800 p-1 flex-shrink-0">
          {(['recent', 'revenue', 'visits', 'az'] as const).map(s => (
            <button
              key={s}
              onClick={() => setSort(s)}
              className={`text-xs font-bold uppercase tracking-wider px-2.5 py-1.5 transition-colors ${sort === s ? 'bg-red-600 text-white' : 'text-gray-500 hover:text-gray-300'}`}
            >
              {s === 'recent' ? 'Recent' : s === 'revenue' ? 'Top $' : s === 'visits' ? 'Most Visits' : 'A–Z'}
            </button>
          ))}
        </div>
      </div>

      {loading && (
        <div className="text-center py-20 text-gray-600 font-bold uppercase tracking-wider text-sm">Loading customers…</div>
      )}

      {!loading && loadError && (
        <div className="text-center py-20">
          <div className="text-red-400 text-sm mb-3">{loadError}</div>
        </div>
      )}

      {!loading && !loadError && filtered.length === 0 && (
        <div className="text-center py-20 text-gray-600 font-bold uppercase tracking-wider text-sm">
          {search ? 'No customers match that search' : 'No customers yet'}
        </div>
      )}

      {!loading && !loadError && filtered.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filtered.map((c, i) => {
            const fullName = `${c.fname} ${c.lname}`.trim() || 'Unknown';
            const initials = ((c.fname?.[0] || '') + (c.lname?.[0] || '')).toUpperCase() || '?';
            const accent = accentFor(fullName || c.key);
            const isVip = c.key === topRevenueKey;
            const dotColor = STATUS_CONFIG[c.lastStatus]?.color.replace('text-', 'bg-') ?? 'bg-gray-600';
            const lastStr = c.lastVisit ? new Date(c.lastVisit + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
            return (
              <button
                key={c.key}
                onClick={() => setOpenKey(c.key)}
                style={{ animationDelay: `${Math.min(i, 14) * 35}ms` }}
                className={`cust-card group text-left bg-gray-900 border p-4 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-black/40 ${isVip ? 'border-amber-700/60 cust-vip' : 'border-gray-800 hover:border-red-700/60'}`}
              >
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`flex-shrink-0 w-10 h-10 flex items-center justify-center font-black text-sm transition-transform duration-200 group-hover:scale-110 ${accent.bg} ${accent.text}`}>
                      {initials}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <div className="text-white font-bold text-sm truncate">{fullName}</div>
                        {isVip && <span className="text-amber-400 text-xs">👑</span>}
                      </div>
                      <div className="text-gray-500 text-xs truncate">{c.phone || c.email || 'no contact on file'}</div>
                    </div>
                  </div>
                  {c.jobCount > 1 && (
                    <span className="flex-shrink-0 text-xs font-bold uppercase tracking-wider text-gray-500 border border-gray-700 px-1.5 py-0.5">Repeat</span>
                  )}
                </div>

                <div className="flex items-end justify-between gap-2">
                  <div>
                    <div className="text-emerald-400 font-black text-xl leading-none group-hover:text-emerald-300 transition-colors">${c.totalRevenue.toFixed(0)}</div>
                    <div className="text-gray-600 text-xs font-bold uppercase tracking-wider mt-1">Lifetime</div>
                  </div>
                  <div className="text-right">
                    <div className="flex items-center gap-1.5 justify-end">
                      <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                      <div className="text-gray-300 text-xs font-bold">{c.jobCount} job{c.jobCount === 1 ? '' : 's'}</div>
                    </div>
                    <div className="text-gray-600 text-xs mt-1">Last {lastStr}</div>
                  </div>
                </div>

                {c.vehicles.length > 0 && (
                  <div className="text-gray-600 text-xs truncate mt-2.5 pt-2.5 border-t border-gray-800">{c.vehicles.join(' · ')}</div>
                )}
              </button>
            );
          })}
        </div>
      )}

      {openCustomer && (
        <CustomerFileModal
          customerId={openCustomer.customerId}
          jobs={openCustomer.customerId ? jobs : openCustomer.jobs}
          onClose={() => setOpenKey(null)}
          onSelectJob={(j) => { setOpenKey(null); setSelected(j); }}
        />
      )}

      {selected && (
        <JobDetailPanel
          job={selected}
          onClose={() => setSelected(null)}
          onJobUpdate={handleJobUpdate}
          allJobs={jobs}
          onSelectJob={setSelected}
        />
      )}
    </div>
  );
}

// ── JOBS TAB (pipeline board) ─────────────────────────────────────────────────


// ── ADD JOB MODAL ────────────────────────────────────────────────────────────
const ADD_JOB_SERVICES = [
  { id: 'oil',        label: 'Oil Change' },
  { id: 'brakes',     label: 'Brakes' },
  { id: 'diag',       label: 'Diagnostics' },
  { id: 'suspension', label: 'Suspension' },
  { id: 'audio',      label: 'Car Audio' },
  { id: 'full',       label: 'Full Service' },
  { id: 'other',      label: 'Other / Custom' },
];
const PPI_LINE_LABEL = 'Pre-Purchase Inspection';
const SERVICE_ICONS: Record<string, string> = {
  oil: '🛢️', brakes: '🔧', diag: '💻', suspension: '🚗',
  audio: '🔊', full: '✅', other: '💬', ppi: '🔍', battery: '🔋',
};

// ── EXTERNAL LEAD → INSTANT ESTIMATE LINK ───────────────────────────────────
// Standalone path for customers who didn't book through the site (Yelp, Nextdoor,
// word of mouth, etc). Creates a job with no date/time requirement, then surfaces
// the estimate link immediately so it can be copied straight into a text or DM.
// Does not touch AddJobModal or the normal booking pipeline.
// External leads are, by definition, unsigned — nothing has been agreed to yet,
// so this flow only ever produces an Estimate. Invoicing happens later, through
// the normal job pipeline (Payment tab), once the customer has actually signed.
export function ExternalLeadModal({ onClose, onAdded, jobs, inspection = false }: { onClose: () => void; onAdded: (job: Job) => void; jobs: Job[]; inspection?: boolean }) {
  // Step 1: contact + vehicle (with previous-customer search/autofill). Step 2:
  // service date. Step 3: line item builder (same math as EstimatePanel).
  // Step 4: done — copy link or send.
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const [createdJob, setCreatedJob] = useState<Job | null>(null);
  const [copied, setCopied] = useState(false);
  const [sendTo, setSendTo] = useState('');
  const [sending, setSending] = useState(false);
  const [sentOk, setSentOk] = useState(false);
  const backdropDown = useRef(false);

  const [f, setF] = useState({
    fname: '', lname: '', phone: '', email: '',
    vehicle: '', vin: '', plate: '', plateState: 'AZ', service: inspection ? 'ppi' : 'other', notes: '', address: '',
    date: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' }),
    time: '',
  });
  // Phone is genuinely required for most leads (it's how the shop follows
  // up), but forcing a real value when it's truly unknown pushed people to
  // type in a placeholder like "0" — and a placeholder shared across
  // multiple unrelated customers is exactly what caused separate people's
  // jobs to get merged into one customer file (see the Aug 2026 Mark
  // Hartley / Julie Heal / Timothy Pagliarulo incident). This checkbox is
  // the honest way to say "don't have it" — leaves phone blank instead of
  // faking a number, which the customer-matching logic already treats
  // safely (blank phone just falls back to name+email matching).
  const [phoneUnknown, setPhoneUnknown] = useState(false);
  const [ppiDraftFailed, setPpiDraftFailed] = useState(false);
  // Service date is often genuinely unknown at estimate time — the lead
  // hasn't committed yet, or you haven't talked scheduling. Forcing a real
  // date here just meant picking one at random (defaults to today), which
  // is misleading on the schedule. This is the honest alternative: skip the
  // date, still build and send the estimate, and the job shows up under the
  // TBD tab instead of cluttering today's actual jobs until it's confirmed.
  const [dateUnknown, setDateUnknown] = useState(false);

  // ── Previous-customer search: step 1 matches by IDENTITY (name/phone/
  // email/address) only — vehicle is deliberately excluded here so the same
  // person doesn't show up as multiple rows. Picking a match clears the
  // vehicle field and surfaces that person's known vehicles as a separate
  // step 2 (chips below), instead of jumping straight to one vehicle.
  const [custQuery, setCustQuery] = useState('');
  const [custPickerOpen, setCustPickerOpen] = useState(false);
  const [selectedVehicles, setSelectedVehicles] = useState<{ label: string; vin: string }[]>([]);
  // Set to the chip's label when the VIN was auto-filled from a previous job.
  // If the vehicle text is then edited to something else, the VIN is cleared
  // so a VIN can never end up attached to a different car by accident.
  const [vinAutoFor, setVinAutoFor] = useState<string | null>(null);
  const priorIdentities = useMemo(() => {
    const byIdentity = new Map<string, { fname: string; lname: string; phone: string; email: string; address: string; createdAt: string; vehicles: Map<string, { label: string; vin: string; createdAt: string }> }>();
    for (const j of jobs) {
      const custKey = (j.phone || '').replace(/\D/g, '') || `${j.fname}|${j.lname}|${j.email}`;
      if (!custKey) continue;
      let entry = byIdentity.get(custKey);
      if (!entry) {
        entry = { fname: j.fname || '', lname: j.lname || '', phone: j.phone || '', email: j.email || '', address: j.serviceAddress || '', createdAt: j.createdAt || '', vehicles: new Map() };
        byIdentity.set(custKey, entry);
      }
      // Keep identity fields (name/phone/email/address) from whichever job is most recent.
      if ((j.createdAt || '') > entry.createdAt) {
        entry.fname = j.fname || entry.fname;
        entry.lname = j.lname || entry.lname;
        entry.phone = j.phone || entry.phone;
        entry.email = j.email || entry.email;
        entry.address = j.serviceAddress || entry.address;
        entry.createdAt = j.createdAt || entry.createdAt;
      }
      const vehicle = (j.vehicle || '').trim();
      if (vehicle) {
        // Key by description + VIN so two different cars that share a
        // description stay separate instead of one VIN overwriting the other.
        const vin = cleanVin(j.vin || '');
        const vKey = `${vehicle.toLowerCase()}|${vin}`;
        const vExisting = entry.vehicles.get(vKey);
        if (!vExisting || (j.createdAt || '') > vExisting.createdAt) {
          entry.vehicles.set(vKey, { label: vehicle, vin, createdAt: j.createdAt || '' });
        }
      }
    }
    return Array.from(byIdentity.values())
      .map(e => {
        const all = Array.from(e.vehicles.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        // Drop a VIN-less entry when the same description already has a VIN
        // on file, and collapse repeats of the same VIN into one chip.
        const labelsWithVin = new Set(all.filter(v => v.vin).map(v => v.label.toLowerCase()));
        const seenVins = new Set<string>();
        const vehicles: { label: string; vin: string }[] = [];
        for (const v of all) {
          if (!v.vin && labelsWithVin.has(v.label.toLowerCase())) continue;
          if (v.vin) { if (seenVins.has(v.vin)) continue; seenVins.add(v.vin); }
          vehicles.push({ label: v.label, vin: v.vin });
        }
        return { fname: e.fname, lname: e.lname, phone: e.phone, email: e.email, address: e.address, vehicles };
      })
      .sort((a, b) => (a.fname + a.lname).localeCompare(b.fname + b.lname));
  }, [jobs]);

  const custMatches = useMemo(() => {
    const q = custQuery.trim().toLowerCase();
    if (!q) return [];
    return priorIdentities.filter(c =>
      `${c.fname} ${c.lname}`.toLowerCase().includes(q) ||
      c.phone.toLowerCase().includes(q) ||
      c.email.toLowerCase().includes(q) ||
      c.address.toLowerCase().includes(q)
    ).slice(0, 8);
  }, [priorIdentities, custQuery]);

  function pickCustomer(c: { fname: string; lname: string; phone: string; email: string; address: string; vehicles: { label: string; vin: string }[] }) {
    // Step 1 result: fills identity only. Vehicle is left blank on purpose —
    // step 2 (chips) or manual typing decides the vehicle for THIS job.
    setF(p => ({ ...p, fname: c.fname, lname: c.lname, phone: c.phone, email: c.email, address: c.address, vehicle: '', vin: '' }));
    setVinAutoFor(null);
    setFieldErr({});
    setCustQuery(`${c.fname} ${c.lname}`.trim());
    setCustPickerOpen(false);
    setSelectedVehicles(c.vehicles);
  }

  function pickVehicle(v: { label: string; vin: string }) {
    setF(p => ({ ...p, vehicle: v.label, vin: v.vin }));
    setVinAutoFor(v.vin ? v.label : null);
    setFieldErr(p => ({ ...p, vehicle: '' }));
  }

  const [lineItems, setLineItems] = useState<LineItem[]>([
    ...(inspection ? [{ id: `li-${Date.now()}-ppi`, label: PPI_LINE_LABEL, amount: 0, type: 'labor' } as LineItem] : []),
    { id: `li-${Date.now()}`, label: 'Mobile Service Fee', amount: 25, type: 'mobile' },
  ]);
  const [rawAmounts, setRawAmounts] = useState<Record<string, string>>({});

  // Same free decode as the job editor, for a VIN pasted in or found from a plate.
  function fillVehicleFromVin(vin: string) {
    if (vin.length === 17 && vinCheckDigitOk(vin)) decodeVin(vin).then(d => setF(p => (p.vin === vin ? { ...p, vehicle: d.full } : p)), () => {});
  }

  function set(k: string, v: string) {
    const divergesFromAutoVin = k === 'vehicle' && vinAutoFor !== null && v !== vinAutoFor;
    setF(p => ({ ...p, [k]: v, ...(divergesFromAutoVin ? { vin: '' } : {}) }));
    if (divergesFromAutoVin) setVinAutoFor(null);
    setFieldErr(p => ({ ...p, [k]: '' }));
  }

  function addLine() {
    setLineItems(prev => [...prev, { id: `li-${Date.now()}-${prev.length}`, label: '', amount: 0, type: 'parts' }]);
  }
  function updateLine(id: string, field: 'label' | 'amount' | 'type', value: string) {
    setLineItems(prev => prev.map(li => li.id !== id ? li
      : field === 'amount' ? (isCostLine(li) ? withCost(li, parseFloat(value) || 0) : withLine(li, { rate: parseFloat(value) || 0 }))
      : field === 'type' ? withType(li, value as LineItem['type'])
      : { ...li, [field]: value }
    ));
  }
  const [rawQty, setRawQty] = useState<Record<string, string>>({});
  function setLineQty(id: string, qty: number) {
    setLineItems(prev => prev.map(li => li.id === id ? withLine(li, { qty }) : li));
  }
  const { dragId, handle } = useLineReorder(setLineItems);
  function removeLine(id: string) {
    setLineItems(prev => prev.filter(li => li.id !== id));
    setRawAmounts(prev => { const next = { ...prev }; delete next[id]; return next; });
  }

  const subtotal = lineItems.reduce((s, i) => s + (i.amount || 0), 0);
  const tax = taxFromItems(lineItems);
  const total = subtotal + tax;

  function validateStep1(): boolean {
    const errs: Record<string, string> = {};
    if (!f.fname)   errs.fname   = 'Required';
    if (!phoneUnknown && !f.phone) errs.phone = 'Required';
    if (!f.vehicle) errs.vehicle = 'Required';
    setFieldErr(errs);
    return Object.keys(errs).length === 0;
  }

  async function handleCreate() {
    if (inspection && lineItems.some(li => li.label === PPI_LINE_LABEL && !li.amount)) {
      setErr('Enter the inspection price first.');
      return;
    }
    setSaving(true);
    setErr(null);
    const id = `GID-${Date.now()}`;
    const now = new Date();
    const tag = inspection ? `[${PPI_LINE_LABEL}]` : '[External lead]';
    const notesStr = f.notes ? `${tag} ${f.notes}` : tag;
    const row: Record<string, any> = {
      id,
      service: f.service,
      service_icon: SERVICE_ICONS[f.service] ?? '🔧',
      date: f.date, // picked in step 2 — defaults to today (America/Phoenix) but can be moved
      time: dateUnknown ? 'TBD' : (f.time || 'TBD'),
      date_tbd: dateUnknown,
      fname: f.fname,
      lname: f.lname,
      phone: f.phone,
      email: f.email,
      vehicle: f.vehicle,
      service_address: f.address,
      notes: notesStr,
      garage_notes: '',
      status: 'confirmed',
      job_status: 'ESTIMATE_SENT',
      created_at: now.toISOString(),
      line_items: JSON.stringify(lineItems),
      tax_amount: tax,
      tax_rate_snapshot: TAX_RATE,
      estimate_amount: subtotal,
      estimate_notes: notesStr,
      ...(f.vin ? { vin: f.vin } : {}),
      ...(f.plate ? { license_plate: f.plate, plate_state: f.plateState } : {}),
    };
    try {
      // Resolve to a single customer file (matches on phone digits, else
      // name+email — see find-or-create-customer). This is what makes VIN/
      // phone edits made later, from any job, show up everywhere for this
      // customer. A picked prior-customer (pickCustomer below) already has
      // a stable identity, so this either finds that same file again or
      // creates a fresh one for a genuinely new lead.
      try {
        const custResult = await adminPost('find-or-create-customer', {
          fname: f.fname, lname: f.lname, phone: f.phone, email: f.email, vehicle: f.vehicle, service_address: f.address,
        });
        if (custResult?.customer?.id) row.customer_id = custResult.customer.id;
      } catch {
        // Non-fatal — worst case this job just doesn't have a customer_id
        // yet and behaves like a pre-migration job until edited once.
      }
      const inserted = await adminPost('insert-booking', { row });
      const job = mapJob(inserted ?? row);
      if (inspection) {
        // The checklist waits under PrePI, already filled in with this customer and car.
        try {
          await insertPPI({
            id: `PPI-${id}`, name: '', vin: f.vin, fname: f.fname, lname: f.lname, phone: f.phone, email: f.email, vehicle: f.vehicle,
            checklist: JSON.stringify(defaultPPIChecklist()), overall_notes: '', status: 'DRAFT', updated_at: now.toISOString(),
          });
        } catch { setPpiDraftFailed(true); }
      }
      setCreatedJob(job);
      setSendTo(f.email || '');
      onAdded(job);
      setStep(4);
    } catch (e: any) {
      setErr(e.message ?? 'Save failed. Try again.');
    } finally {
      setSaving(false);
    }
  }

  const docUrl = createdJob ? `https://gidgarage.com/estimate?id=${createdJob.id}` : '';

  function copyLink() {
    navigator.clipboard.writeText(docUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => alert(`Couldn't copy automatically — here's the link:\n\n${docUrl}`));
  }

  async function handleSendEmail() {
    if (!createdJob || !sendTo) return;
    setSending(true);
    try {
      const job = { ...createdJob, email: sendTo };
      await adminPost('send-estimate', { job, shopAvg: 0 });
      setSentOk(true);
    } catch (e: any) {
      setErr(e.message ?? 'Send failed. Try again.');
    } finally {
      setSending(false);
    }
  }

  const inp = (k: string, label: string, type = 'text', placeholder = '', disabled = false) => (
    <div>
      <label className={`block text-xs font-bold uppercase tracking-wider mb-1 ${fieldErr[k] ? 'text-red-500' : 'text-gray-500'}`}>{label}</label>
      <input
        type={type}
        placeholder={placeholder}
        value={(f as any)[k]}
        onChange={e => set(k, e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (validateStep1()) setStep(2); } }}
        disabled={disabled}
        className={`w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${fieldErr[k] ? 'border-red-500' : 'border-gray-700 focus:border-red-600'}`}
      />
      {fieldErr[k] && <div className="text-red-500 text-xs mt-0.5">{fieldErr[k]}</div>}
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-[9999] bg-black/80 flex items-center justify-center p-4"
      onMouseDown={e => { backdropDown.current = e.target === e.currentTarget; }}
      onClick={e => { if (e.target === e.currentTarget && backdropDown.current) onClose(); backdropDown.current = false; }}
    >
      <div className="bg-[#0f0f0f] border border-gray-800 w-full max-w-2xl p-5 sm:p-7 relative overflow-y-auto overflow-x-hidden max-h-[90vh]">
        <button onClick={onClose} className="absolute top-4 right-4 w-8 h-8 border border-gray-700 text-gray-500 hover:border-red-600 hover:text-white flex items-center justify-center transition-colors">✕</button>
        <div className="w-8 h-1 bg-indigo-500 mb-4" />

        {/* STEP 1 — contact + vehicle */}
        {step === 1 && (
          <>
            <h2 className="text-xl font-black text-white mb-1">{inspection ? PPI_LINE_LABEL : 'External Lead'}</h2>
            {inspection && <div className="text-gray-500 text-xs mb-5">Creates an estimate the buyer signs before the inspection. It lists what we check, and the checklist waits under PrePI.</div>}
            <div className={`text-gray-500 text-xs mb-5 ${inspection ? 'hidden' : ''}`}>Yelp, Nextdoor, word of mouth — anyone who didn't book through the site. No appointment time needed yet. This always creates an Estimate — nothing's signed yet, so there's nothing to invoice.</div>

            <div className="space-y-3">
              {!inspection && (
                <div className="flex items-center justify-between gap-3 border border-gray-800 px-3 py-2">
                  <span className="text-gray-500 text-xs">Meta lead? Screenshot the message and fill everything in.</span>
                  <SnapButton kind="lead" label="Snap Meta lead" onRead={r => {
                    const filled: Record<string, string> = {};
                    for (const k of ['fname', 'lname', 'phone', 'email', 'vehicle'] as const) if (r[k]) filled[k] = r[k] as string;
                    const note = [r.issue, r.when && `Best time: ${r.when}`].filter(Boolean).join('\n');
                    if (note) filled.notes = note;
                    if (filled.phone) setPhoneUnknown(false);
                    setF(p => ({ ...p, ...filled, notes: filled.notes && p.notes ? p.notes : (filled.notes ?? p.notes) }));
                    setFieldErr({});
                  }} />
                </div>
              )}
              <div className="relative">
                <label className="block text-xs font-bold uppercase tracking-wider mb-1 text-gray-500">Search Previous Customers</label>
                <input
                  type="text"
                  value={custQuery}
                  onChange={e => { setCustQuery(e.target.value); setCustPickerOpen(true); setSelectedVehicles([]); }}
                  onFocus={() => setCustPickerOpen(true)}
                  onBlur={() => setTimeout(() => setCustPickerOpen(false), 150)}
                  placeholder="Search by name, phone, email, or address…"
                  className="w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none border border-gray-700 focus:border-indigo-600 transition-colors"
                />
                {custPickerOpen && custMatches.length > 0 && (
                  <div className="absolute z-10 top-full left-0 right-0 mt-1 bg-gray-900 border border-gray-700 max-h-52 overflow-y-auto">
                    {custMatches.map((c, i) => (
                      <button
                        key={i}
                        type="button"
                        onMouseDown={() => pickCustomer(c)}
                        className="w-full text-left px-3 py-2 hover:bg-gray-800 border-b border-gray-800 last:border-b-0 transition-colors"
                      >
                        <div className="text-white text-sm font-bold">{c.fname} {c.lname}</div>
                        <div className="text-gray-500 text-xs">{c.phone}{c.address ? ` · ${c.address}` : ''}{c.vehicles.length > 0 ? ` · ${c.vehicles.length} vehicle${c.vehicles.length > 1 ? 's' : ''} on file` : ''}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                {inp('fname', 'First Name *', 'text', 'John')}
                {inp('lname', 'Last Name', 'text', 'Smith')}
                <div>
                  {inp('phone', phoneUnknown ? 'Phone' : 'Phone *', 'tel', phoneUnknown ? 'No phone on file' : '480-555-0100', phoneUnknown)}
                  <label className="flex items-center gap-1.5 mt-1 text-gray-500 text-xs cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={phoneUnknown}
                      onChange={e => {
                        const checked = e.target.checked;
                        setPhoneUnknown(checked);
                        if (checked) set('phone', '');
                        setFieldErr(p => ({ ...p, phone: '' }));
                      }}
                      className="accent-indigo-600"
                    />
                    Don't have it — leave blank (never enter a placeholder like "0")
                  </label>
                </div>
                {inp('email', 'Email (optional)', 'email', 'customer@email.com')}
              </div>

              {selectedVehicles.length > 0 && (
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider mb-1 text-gray-500">Select Vehicle</label>
                  <div className="flex flex-wrap gap-2">
                    {selectedVehicles.map((v, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => pickVehicle(v)}
                        className={`px-3 py-1.5 text-xs font-bold border transition-colors ${f.vehicle === v.label && f.vin === v.vin ? 'border-indigo-500 text-white bg-indigo-500/10' : 'border-gray-700 text-gray-400 hover:border-gray-500'}`}
                      >
                        {v.label}
                        {v.vin && <span className="ml-1.5 font-mono text-xs font-normal text-gray-500">…{v.vin.slice(-6)}</span>}
                      </button>
                    ))}
                  </div>
                  <div className="text-gray-600 text-xs mt-1">Or type a new vehicle for this customer below.</div>
                </div>
              )}
              {inp('vehicle', 'Vehicle * (Year Make Model Trim)', 'text', '2019 Toyota Camry LE')}
              <div>
                <div className="flex items-start justify-between mb-1">
                  <label className="block text-xs font-bold uppercase tracking-wider text-gray-500">VIN (optional)</label>
                  <SnapButton kind="vin" label="Snap VIN" onRead={r => { if (!r.vin) return; setVinAutoFor(null); set('vin', r.vin); if (!f.vehicle) fillVehicleFromVin(r.vin); }} />
                </div>
                <input
                  type="text"
                  value={f.vin}
                  maxLength={17}
                  placeholder="17 characters"
                  onChange={e => { setVinAutoFor(null); const v = cleanVin(e.target.value); set('vin', v); if (!f.vehicle) fillVehicleFromVin(v); }}
                  className="w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none border border-gray-700 focus:border-red-600 transition-colors font-mono uppercase tracking-wider"
                />
                {vinAutoFor !== null && f.vin && (
                  <div className="text-emerald-500 text-xs mt-0.5">Filled from this vehicle's previous job. Confirm it matches the car.</div>
                )}
                {f.vin.length === 17 && !vinCheckDigitOk(f.vin) && (
                  <div className="text-yellow-500 text-xs mt-0.5">Check digit fails, likely a typo. You can still continue.</div>
                )}
              </div>
              <PlateLookup plate={f.plate} state={f.plateState} vin={f.vin}
                onChange={(plate, plateState) => setF(p => ({ ...p, plate, plateState }))}
                onFound={(vin, vehicle) => {
                  setVinAutoFor(null);
                  setF(p => ({ ...p, vin: vin || p.vin, vehicle: vehicle || p.vehicle }));
                  fillVehicleFromVin(vin);
                }} />
              {inp('address', 'Service Address (optional)', 'text', '123 Main St, Flagstaff, AZ')}

              <div className={inspection ? 'hidden' : ''}>
                <label className="block text-xs font-bold uppercase tracking-wider mb-1 text-gray-500">Service</label>
                <select
                  value={f.service}
                  onChange={e => set('service', e.target.value)}
                  className="w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none border border-gray-700 focus:border-red-600 transition-colors"
                >
                  {ADD_JOB_SERVICES.map(sv => (
                    <option key={sv.id} value={sv.id}>{sv.label}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider mb-1 text-gray-500">Notes</label>
                <textarea
                  value={f.notes}
                  onChange={e => set('notes', e.target.value)}
                  placeholder="What they need, where you found them, anything useful"
                  rows={2}
                  className="w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none border border-gray-700 focus:border-red-600 transition-colors resize-none"
                />
              </div>

              <button
                onClick={() => { if (validateStep1()) setStep(2); }}
                className="w-full bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-bold uppercase tracking-widest py-3 transition-colors mt-2"
              >
                Next — Service Date →
              </button>
            </div>
          </>
        )}

        {/* STEP 2 — service date */}
        {step === 2 && (
          <>
            <h2 className="text-xl font-black text-white mb-1">Service Date</h2>
            <div className="text-gray-500 text-xs mb-5">{f.fname} {f.lname} · {f.vehicle} — pick the day, check what's already on it, then pick a time.</div>

            <label className="flex items-center gap-2.5 mb-4 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={dateUnknown}
                onChange={e => setDateUnknown(e.target.checked)}
                className="w-4 h-4 accent-indigo-600"
              />
              <span className="text-gray-300 text-sm">Don't know yet — send the estimate, figure out timing later</span>
            </label>

            <div className={`transition-opacity ${dateUnknown ? 'opacity-40 pointer-events-none' : ''}`} aria-disabled={dateUnknown}>
              <ScheduleDayPicker jobs={jobs} date={f.date} time={f.time} today={new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' })}
                onDate={d => set('date', d)} onTime={t => set('time', t)} />
            </div>

            {dateUnknown && (
              <div className="text-indigo-400 text-xs mb-5 -mt-3">This job will show up under the <strong>TBD</strong> tab until you set a real date.</div>
            )}

            <div className="flex gap-2">
              <button
                onClick={() => setStep(1)}
                className="flex-shrink-0 border border-gray-700 hover:border-red-600 text-white text-xs font-bold uppercase tracking-widest px-4 py-3 transition-colors"
              >
                ← Back
              </button>
              <button
                onClick={() => setStep(3)}
                className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-bold uppercase tracking-widest py-3 transition-colors"
              >
                Next — Build Estimate →
              </button>
            </div>
          </>
        )}

        {/* STEP 3 — line items, same math as EstimatePanel */}
        {step === 3 && (
          <>
            <h2 className="text-xl font-black text-white mb-1">Build Estimate</h2>
            <div className="text-gray-500 text-xs mb-5">{f.fname} {f.lname} · {f.vehicle} · {f.date}{f.time ? ` at ${f.time}` : ''}</div>

            <div className="mb-4">
              <LaborHint
                vin={f.vin} vehicle={f.vehicle} scope={f.notes}
                onUse={(hours, price) => { setLineItems(prev => withLaborTime(prev, hours, price, PPI_LINE_LABEL)); setRawQty({}); setRawAmounts({}); }}
              />
            </div>

            <div className="space-y-2 mb-3" data-line-list>
              {lineItems.map(item => (
                <div key={item.id} data-line-row className={`border bg-gray-900/40 p-2 space-y-2 ${dragId === item.id ? 'border-red-600 opacity-70' : 'border-gray-800'}`}>
                  <div className="flex items-center gap-1.5">
                    <button type="button" className={DRAG_HANDLE} {...handle(item.id)}>☰</button>
                    <input
                      type="text"
                      value={item.label}
                      onChange={e => updateLine(item.id, 'label', e.target.value)}
                      placeholder="Description"
                      className="flex-1 min-w-0 bg-gray-900 border border-gray-700 text-white text-sm px-2.5 py-2 outline-none focus:border-red-600"
                    />
                    <button onClick={() => removeLine(item.id)} aria-label="Remove line" className="text-gray-600 hover:text-red-500 text-lg leading-none transition-colors w-6 flex-shrink-0">×</button>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pl-8">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={item.type === 'labor' ? 'Hours' : 'Quantity'}
                        value={rawQty[item.id] ?? String(lineQty(item))}
                        onChange={e => {
                          if (!/^[0-9]*\.?[0-9]*$/.test(e.target.value)) return;
                          setRawQty(prev => ({ ...prev, [item.id]: e.target.value }));
                          const n = parseFloat(e.target.value);
                          if (n > 0) setLineQty(item.id, n);
                        }}
                        onBlur={() => setRawQty(prev => { const next = { ...prev }; delete next[item.id]; return next; })}
                        className="w-14 bg-gray-900 border border-gray-700 text-white text-sm px-2 py-2 outline-none focus:border-red-600"
                      />
                      <span className="text-gray-500 text-xs font-bold uppercase">{item.type === 'labor' ? 'hrs' : 'qty'}</span>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span className="text-gray-500 text-sm">$</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={item.type === 'labor' ? 'Labor total' : isCostLine(item) ? 'Your cost each' : 'Price each'}
                        value={rawAmounts[item.id] ?? (isCostLine(item) ? (lineCost(item) ? String(lineCost(item)) : '') : linePrice(item) === 0 ? '' : String(linePrice(item)))}
                        onChange={e => {
                          if (/^-?[0-9]*\.?[0-9]*$/.test(e.target.value)) {
                            setRawAmounts(prev => ({ ...prev, [item.id]: e.target.value }));
                            if (!isNaN(parseFloat(e.target.value))) updateLine(item.id, 'amount', e.target.value);
                          }
                        }}
                        onBlur={e => {
                          if (rawAmounts[item.id] === undefined) return;
                          if (e.target.value === '') {
                            setRawAmounts(prev => { const next = { ...prev }; delete next[item.id]; return next; });
                            return;
                          }
                          const n = parseFloat(e.target.value) || 0;
                          updateLine(item.id, 'amount', String(n));
                          setRawAmounts(prev => { const next = { ...prev }; delete next[item.id]; return next; });
                        }}
                        placeholder="0.00"
                        className="w-24 bg-gray-900 border border-gray-700 text-white text-sm px-2 py-2 outline-none focus:border-red-600"
                      />
                      <span className="text-gray-500 text-xs font-bold uppercase">{item.type === 'labor' ? 'total' : isCostLine(item) ? 'cost each' : 'each'}</span>
                    </label>
                    <select
                      value={item.type}
                      onChange={e => updateLine(item.id, 'type', e.target.value)}
                      aria-label="Line type"
                      className="bg-gray-900 border border-gray-700 text-gray-400 text-xs px-1.5 py-2 outline-none focus:border-red-600"
                    >
                      <option value="mobile">Mobile</option>
                      <option value="labor">Labor</option>
                      <option value="parts">Parts</option>
                      <option value="fixed">Fixed</option>
                      <option value="discount">Discount</option>
                      <option value="other">Other</option>
                    </select>
                    <span className="ml-auto text-white text-sm font-mono font-bold whitespace-nowrap">{item.amount < 0 ? "-" : ""}${Math.abs(item.amount).toFixed(2)}</span>
                    <CostHint item={item} />
                  </div>
                </div>
              ))}
            </div>

            <button onClick={addLine} className="text-xs text-gray-500 hover:text-white transition-colors mb-4">+ Add Line</button>

            <div className="border-t border-gray-800 pt-3 space-y-1 mb-5">
              <div className="flex justify-between text-xs text-gray-500">
                <span>Subtotal</span>
                <span className="font-mono">${subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-xs text-gray-500">
                <span>AZ TPT ({taxRatePercentLabel()}%)</span>
                <span className="font-mono">${tax.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-sm font-bold text-white pt-1">
                <span>Total</span>
                <span className="font-mono">${total.toFixed(2)}</span>
              </div>
            </div>

            {err && <div className="text-red-500 text-xs mb-3">{err}</div>}

            <div className="flex gap-2">
              <button
                onClick={() => setStep(2)}
                className="flex-shrink-0 border border-gray-700 hover:border-red-600 text-white text-xs font-bold uppercase tracking-widest px-4 py-3 transition-colors"
              >
                ← Back
              </button>
              <button
                onClick={handleCreate}
                disabled={saving || lineItems.length === 0}
                className="flex-1 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-bold uppercase tracking-widest py-3 transition-colors"
              >
                {saving ? 'Creating…' : 'Create Estimate'}
              </button>
            </div>
          </>
        )}

        {/* STEP 4 — done — mark paid, copy, or send */}
        {step === 4 && createdJob && (
          <>
            <h2 className="text-xl font-black text-white mb-1">✓ Estimate Ready</h2>
            <div className="text-gray-500 text-xs mb-5">{createdJob.fname} {createdJob.lname} · {createdJob.vehicle} · ${total.toFixed(2)}</div>
            <div className="text-gray-600 text-xs mb-5">Once they sign and you're ready to bill, invoice from the job itself (Payment tab) — not from here.</div>
            {inspection && (
              <div className={`text-xs mb-5 ${ppiDraftFailed ? 'text-yellow-500' : 'text-gray-500'}`}>
                {ppiDraftFailed ? "The estimate is ready, but the checklist didn't save. Start one under PrePI with Blank Checklist." : 'The inspection checklist is saved as a draft under PrePI.'}
              </div>
            )}

            <label className="block text-xs font-bold uppercase tracking-wider mb-1 text-gray-500">Estimate Link</label>
            <div className="flex gap-2 mb-5">
              <input
                readOnly
                value={docUrl}
                onClick={e => (e.target as HTMLInputElement).select()}
                className="flex-1 bg-gray-900 border border-gray-700 text-gray-300 text-xs px-3 py-2.5 outline-none font-mono"
              />
              <button
                onClick={copyLink}
                className={`px-4 py-2.5 text-xs font-bold uppercase tracking-widest transition-colors flex-shrink-0 ${copied ? 'bg-emerald-600 text-white' : 'bg-gray-800 text-white hover:bg-gray-700'}`}
              >
                {copied ? '✓ Copied' : 'Copy'}
              </button>
            </div>

            <label className="block text-xs font-bold uppercase tracking-wider mb-1 text-gray-500">Or send it to an email</label>
            <div className="flex gap-2 mb-2">
              <input
                type="email"
                value={sendTo}
                onChange={e => { setSendTo(e.target.value); setSentOk(false); }}
                placeholder="customer@email.com"
                className="flex-1 bg-gray-900 border border-gray-700 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600"
              />
              <button aria-busy={!!sending}
                onClick={handleSendEmail}
                disabled={sending || !sendTo}
                className={`px-4 py-2.5 text-xs font-bold uppercase tracking-widest transition-colors flex-shrink-0 disabled:opacity-50 ${sentOk ? 'bg-emerald-600 text-white' : 'bg-indigo-600 hover:bg-indigo-500 text-white'}`}
              >
                {sending ? 'Sending…' : sentOk ? '✓ Sent' : 'Send'}
              </button>
            </div>
            {err && <div className="text-red-500 text-xs mb-3">{err}</div>}

            <button
              onClick={onClose}
              className="w-full border border-gray-700 hover:border-red-600 text-white text-sm font-bold uppercase tracking-widest py-3 transition-colors mt-4"
            >
              Done
            </button>
          </>
        )}
      </div>
    </div>
  );
}


// ── PRE-PURCHASE INSPECTION MODAL ─────────────────────────────────────────────
// Standalone flow — not a job. Picker shows every PPI (searchable by name,
// VIN, customer, phone, or email) -> form/checklist with Save & Close
// (resume later) -> Complete -> copy link / send email, mirroring
// ExternalLeadModal's step-3 pattern.
// ── PPI EDITOR ───────────────────────────────────────────────────────────────
// One editor for the PrePI window and the job's PPI tab (owner, 2026-12-18):
// autosaves 1.5s after any change (no Save button), several photos at once,
// big Pass/Fail/N/A buttons, "All pass" per section, progress, and the share
// step (link, email, customer view) right at the bottom.
export const isPPIJob = (job: Job) =>
  job.service === 'ppi' || (job.lineItems || []).some(li => li.label === PPI_LINE_LABEL) || String(job.notes || '').startsWith(`[${PPI_LINE_LABEL}]`);

function ppiRow(rec: PPIRecord, completing = false) {
  const now = new Date().toISOString();
  return {
    id: rec.id, name: rec.name, vin: rec.vin, fname: rec.fname, lname: rec.lname, phone: rec.phone, email: rec.email, vehicle: rec.vehicle,
    checklist: JSON.stringify(rec.checklist), overall_notes: rec.overallNotes,
    status: completing ? 'COMPLETE' : rec.status, updated_at: now,
    ...(completing ? { completed_at: now } : {}),
  };
}

export function PPIEditor({ initial, onClose }: { initial: PPIRecord; onClose?: () => void }) {
  const viewer = useDocViewer();
  const [record, setRecord] = useState<PPIRecord>(initial);
  const [dirty, setDirty] = useState(false);
  const [save, setSave] = useState<'saved' | 'saving' | 'error'>('saved');
  const [uploading, setUploading] = useState<Record<string, number>>({});
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sendTo, setSendTo] = useState(initial.email || '');
  const [sending, setSending] = useState(false);
  const [sentOk, setSentOk] = useState(false);
  const created = useRef(!!initial.createdAt);
  const latest = useRef(record); latest.current = record;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const photoInput = useRef<HTMLInputElement>(null);
  const photoItem = useRef<string | null>(null);

  const edit = (fn: (r: PPIRecord) => PPIRecord) => { setRecord(fn); setDirty(true); };
  // Saves run one at a time; the first one creates the row.
  const persist = (completing = false) => {
    const run = queue.current.then(async () => {
      const row = ppiRow(latest.current, completing);
      setSave('saving');
      if (created.current) await patchPPI(row.id, row);
      else { await insertPPI(row); created.current = true; }
      setSave('saved');
    });
    queue.current = run.catch(() => { setSave('error'); });
    return run;
  };
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => { setDirty(false); void persist().catch(() => {}); }, 1500);
    return () => clearTimeout(t);
  }, [record, dirty]);
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const uploadingCount = useRef(0); uploadingCount.current = Object.values(uploading).reduce((a, b) => a + b, 0);
  // Leaving with a change not yet saved: save it now, and warn on tab close.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirtyRef.current || uploadingCount.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); if (dirtyRef.current) void persist().catch(() => {}); };
  }, []);

  function setField(k: keyof PPIRecord, v: string) {
    const next = k === 'vin' ? cleanVin(v) : v;
    edit(r => ({ ...r, [k]: next }));
    setFieldErr(p => ({ ...p, [k]: '' }));
    if (k === 'vin' && next.length === 17 && vinCheckDigitOk(next)) {
      decodeVin(next)
        .then(d => edit(prev => (prev.vin === next ? { ...prev, vehicle: d.short } : prev)))
        .catch(() => setFieldErr(p => ({ ...p, vin: 'Could not decode this VIN. Check for a typo.' })));
    }
  }
  const setItem = (id: string, patch: Partial<PPIChecklistItem>) => edit(r => ({ ...r, checklist: r.checklist.map(it => (it.id === id ? { ...it, ...patch } : it)) }));
  function setStatus(it: PPIChecklistItem, s: PPIItemStatus) {
    const next = it.status === s ? '' : s;
    setItem(it.id, { status: next as PPIItemStatus });
    if (next === 'fail') setTimeout(() => document.getElementById(`ppi-note-${it.id}`)?.focus(), 50);
  }
  const allPass = (items: PPIChecklistItem[]) => edit(r => ({ ...r, checklist: r.checklist.map(it => (items.some(x => x.id === it.id) && !it.status ? { ...it, status: 'pass' as PPIItemStatus } : it)) }));

  function pickPhotos(itemId: string) { photoItem.current = itemId; photoInput.current?.click(); }
  async function onPhotos(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    const itemId = photoItem.current;
    e.target.value = '';
    if (!files.length || !itemId) return;
    setErr(null);
    setUploading(u => ({ ...u, [itemId]: (u[itemId] || 0) + files.length }));
    let failed = 0;
    // Three at a time: fast on good signal, doesn't choke a weak one.
    const todo = [...files];
    await Promise.all([0, 1, 2].map(async () => {
      for (let f = todo.shift(); f; f = todo.shift()) {
        try {
          const photo = await uploadPPIPhoto(latest.current.id, f);
          edit(r => ({ ...r, checklist: r.checklist.map(it => (it.id === itemId ? { ...it, photos: [...it.photos, photo] } : it)) }));
        } catch { failed++; }
        setUploading(u => ({ ...u, [itemId]: Math.max(0, (u[itemId] || 1) - 1) }));
      }
    }));
    if (failed) setErr(`${failed} photo${failed === 1 ? '' : 's'} didn't upload. Try ${failed === 1 ? 'it' : 'them'} again.`);
  }
  const removePhoto = (itemId: string, key: string) => edit(r => ({ ...r, checklist: r.checklist.map(it => (it.id === itemId ? { ...it, photos: it.photos.filter(p => p.key !== key) } : it)) }));

  async function complete() {
    const errs: Record<string, string> = {};
    if (!record.vin) errs.vin = 'Required';
    if (!record.fname) errs.fname = 'Required';
    if (!record.phone) errs.phone = 'Required';
    setFieldErr(errs);
    if (Object.keys(errs).length) { setErr('Fill in the boxes marked in red first.'); window.scrollTo?.({ top: 0, behavior: 'smooth' }); return; }
    if (uploadingCount.current) { setErr('Wait for the photos to finish uploading.'); return; }
    setCompleting(true); setErr(null); setDirty(false);
    try {
      await persist(true);
      setRecord(r => ({ ...r, status: 'COMPLETE', completedAt: new Date().toISOString() }));
    } catch (e: any) { setErr(e.message ?? 'Could not complete. Try again.'); }
    finally { setCompleting(false); }
  }
  const docUrl = `https://gidgarage.com/ppi?id=${record.id}`;
  function copyLink() {
    navigator.clipboard.writeText(docUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })
      .catch(() => alert(`Couldn't copy automatically. Here's the link:\n\n${docUrl}`));
  }
  async function sendEmail() {
    if (!sendTo) return;
    setSending(true); setErr(null);
    try { await sendPPIEmail(record, sendTo); setSentOk(true); }
    catch (e: any) { setErr(e.message ?? 'Send failed. Try again.'); }
    finally { setSending(false); }
  }

  const inp = (k: 'name' | 'vin' | 'fname' | 'lname' | 'phone' | 'email' | 'vehicle', label: string, opts: { placeholder?: string; uppercase?: boolean; type?: string } = {}) => (
    <div>
      <label className={`block text-xs font-bold uppercase tracking-wider mb-1 ${fieldErr[k] ? 'text-red-500' : 'text-gray-500'}`}>{label}</label>
      <input type={opts.type || 'text'} placeholder={opts.placeholder} value={record[k]} onChange={e => setField(k, e.target.value)}
        className={`w-full bg-white/5 text-white text-base px-3 py-3 outline-none border transition-colors ${opts.uppercase ? 'uppercase tracking-wider font-mono' : ''} ${fieldErr[k] ? 'border-red-500' : 'border-white/10 focus:border-red-600'}`} />
      {fieldErr[k] && <div className="text-red-500 text-xs mt-0.5">{fieldErr[k]}</div>}
    </div>
  );
  const grouped = Object.entries(record.checklist.reduce<Record<string, PPIChecklistItem[]>>((acc, it) => { (acc[it.category] ||= []).push(it); return acc; }, {}));
  const done = record.checklist.filter(it => it.status).length;
  const fails = record.checklist.filter(it => it.status === 'fail').length;
  const busy = uploadingCount.current > 0;
  const saveLabel = busy ? 'Uploading photos…' : save === 'error' ? 'Not saved. Check signal' : save === 'saving' || dirty ? 'Saving…' : created.current ? '✓ Saved' : 'Not started';

  return (
    <div>
      <input ref={photoInput} type="file" accept="image/*" multiple className="hidden" onChange={onPhotos} />

      {/* Sticky progress + save state, so it's always clear nothing is lost. */}
      <div className="sticky top-0 z-10 bg-[#0f0f0f]/95 backdrop-blur border-b border-white/10 -mx-1 px-1 py-2.5 mb-5 flex items-center gap-3">
        <div className="flex-1">
          <div className="flex justify-between text-xs font-bold uppercase tracking-wider mb-1">
            <span className="text-gray-400">{done} / {record.checklist.length} checked{fails ? <span className="text-red-400"> · {fails} failed</span> : null}</span>
            <span className={save === 'error' ? 'text-red-400' : busy || save === 'saving' || dirty ? 'text-yellow-400' : 'text-emerald-400'}>{saveLabel}</span>
          </div>
          <div className="h-1.5 bg-white/10"><div className="h-full bg-red-600 transition-all" style={{ width: `${(done / Math.max(1, record.checklist.length)) * 100}%` }} /></div>
        </div>
        {save === 'error' && <button onClick={() => void persist().catch(() => {})} className="text-xs font-bold uppercase tracking-wider border border-red-700 text-red-300 px-3 py-2">Retry</button>}
      </div>

      <div className="mb-3">{inp('name', 'Name This Inspection', { placeholder: 'e.g. "2019 F-150 for Smith"' })}</div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        {inp('vin', 'VIN', { placeholder: '1FTFW1E5...', uppercase: true })}
        {inp('vehicle', 'Vehicle (Year/Make/Model)', { placeholder: '2019 Ford F-150' })}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        {inp('fname', 'Customer First Name')}
        {inp('lname', 'Customer Last Name')}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-8">
        {inp('phone', 'Phone', { type: 'tel', placeholder: '(555) 555-5555' })}
        {inp('email', 'Email', { type: 'email', placeholder: 'customer@email.com' })}
      </div>

      <div className="space-y-8 mb-8">
        {grouped.map(([category, items]) => {
          const left = items.filter(it => !it.status).length;
          return (
            <div key={category}>
              <div className="flex items-center justify-between gap-3 border-b border-white/20 pb-2 mb-3">
                <div className="text-white text-base font-black uppercase tracking-widest">{category} <span className="text-gray-500 text-xs font-bold">{items.length - left}/{items.length}</span></div>
                {left > 0 && <button type="button" onClick={() => allPass(items)} className="text-xs font-bold uppercase tracking-wider border border-emerald-800 text-emerald-400 hover:bg-emerald-900/30 px-3 py-1.5">Rest pass ✓</button>}
              </div>
              <div className="space-y-2">
                {items.map(it => (
                  <div key={it.id} className={`bg-white/5 border px-3 py-3 ${it.status === 'fail' ? 'border-red-800' : 'border-white/10'}`}>
                    <div className="flex items-center justify-between gap-3 mb-2.5">
                      <div className="text-gray-100 text-base flex-1">{it.label}</div>
                      <div className="flex gap-1.5 flex-shrink-0">
                        {(['pass', 'fail', 'na'] as PPIItemStatus[]).map(s => (
                          <button key={s} type="button" onClick={() => setStatus(it, s)}
                            className={`min-w-[52px] py-2 text-xs font-bold uppercase tracking-wider border transition-colors ${
                              it.status === s
                                ? s === 'pass' ? 'bg-emerald-600 border-emerald-600 text-white' : s === 'fail' ? 'bg-red-600 border-red-600 text-white' : 'bg-gray-600 border-gray-600 text-white'
                                : 'border-white/15 text-gray-500 hover:text-white hover:border-gray-400'}`}>
                            {s === 'na' ? 'N/A' : s === 'pass' ? 'Pass' : 'Fail'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input id={`ppi-note-${it.id}`} type="text" value={it.note} onChange={e => setItem(it.id, { note: e.target.value })}
                      placeholder={it.status === 'fail' ? 'What did you find?' : 'Note (optional)…'}
                      className={`w-full bg-black/40 border text-white text-sm px-3 py-2.5 outline-none mb-2.5 ${it.status === 'fail' ? 'border-red-900 focus:border-red-600' : 'border-white/10 focus:border-red-600'}`} />
                    <div className="flex items-center gap-2 flex-wrap">
                      {it.photos.map(p => (
                        <div key={p.key} className="relative flex-shrink-0">
                          <button type="button" onClick={() => viewer.open({ url: p.url, name: p.name })}>
                            <img src={p.url} alt={p.name} loading="lazy" className="w-16 h-16 object-cover border border-white/15" />
                          </button>
                          <button type="button" onClick={() => removePhoto(it.id, p.key)} aria-label="Remove photo"
                            className="absolute -top-2 -right-2 w-6 h-6 bg-red-600 hover:bg-red-500 text-white text-xs flex items-center justify-center leading-none">✕</button>
                        </div>
                      ))}
                      {Array.from({ length: uploading[it.id] || 0 }).map((_, i) => (
                        <div key={`up-${i}`} className="w-16 h-16 flex-shrink-0 border border-white/15 bg-white/5 flex items-center justify-center text-gray-500 text-xs animate-pulse">Uploading</div>
                      ))}
                      <button type="button" onClick={() => pickPhotos(it.id)}
                        className="h-16 px-3 flex-shrink-0 border border-dashed border-white/20 text-gray-400 hover:border-red-600 hover:text-white text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-colors">
                        📷 {it.photos.length ? 'More' : 'Photos'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <label className="block text-xs font-bold uppercase tracking-wider mb-1 text-gray-500">Overall Notes</label>
      <textarea value={record.overallNotes} onChange={e => setField('overallNotes', e.target.value)} rows={4}
        placeholder="Summary, recommendations, anything worth flagging up front…"
        className="w-full bg-white/5 border border-white/10 text-white text-base px-3 py-3 outline-none focus:border-red-600 mb-5" />

      {err && <div className="text-red-400 text-sm mb-3">{err}</div>}

      {record.status !== 'COMPLETE' ? (
        <div className="flex gap-2">
          {onClose && <button onClick={onClose} className="flex-1 border border-white/20 hover:border-white text-white text-sm font-bold uppercase tracking-widest py-3.5">Close</button>}
          <button onClick={complete} disabled={completing} className="flex-[2] bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-sm font-bold uppercase tracking-widest py-3.5">
            {completing ? 'Completing…' : 'Complete & Share'}
          </button>
        </div>
      ) : (
        <div className="bg-white/5 border border-white/10 p-4 space-y-3">
          <div className="text-emerald-400 text-sm font-bold uppercase tracking-widest">✓ Complete · changes still save and show on the customer's report</div>
          <div className="flex gap-2">
            <input readOnly value={docUrl} onClick={e => (e.target as HTMLInputElement).select()} className="flex-1 min-w-0 bg-black/40 border border-white/10 text-gray-300 text-xs px-3 py-2.5 outline-none font-mono" />
            <button onClick={copyLink} className={`px-4 py-2.5 text-xs font-bold uppercase tracking-widest flex-shrink-0 ${copied ? 'bg-emerald-600 text-white' : 'bg-white/10 text-white hover:bg-white/20'}`}>{copied ? '✓ Copied' : 'Copy'}</button>
          </div>
          <a href={docUrl} target="_blank" rel="noopener noreferrer" className="block text-center border border-white/20 hover:border-white text-white text-xs font-bold uppercase tracking-widest py-2.5">Open what the customer sees</a>
          <div className="flex gap-2">
            <input type="email" value={sendTo} onChange={e => { setSendTo(e.target.value); setSentOk(false); }} placeholder="customer@email.com"
              className="flex-1 min-w-0 bg-black/40 border border-white/10 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600" />
            <button aria-busy={!!sending} onClick={sendEmail} disabled={sending || !sendTo} className={`px-4 py-2.5 text-xs font-bold uppercase tracking-widest flex-shrink-0 disabled:opacity-50 ${sentOk ? 'bg-emerald-600 text-white' : 'bg-red-600 hover:bg-red-500 text-white'}`}>
              {sending ? 'Sending…' : sentOk ? '✓ Sent' : 'Email it'}
            </button>
          </div>
          {onClose && <button onClick={onClose} className="w-full border border-white/20 hover:border-white text-white text-sm font-bold uppercase tracking-widest py-3">Done</button>}
        </div>
      )}
      <DocViewerModal doc={viewer.doc} onClose={viewer.close} />
    </div>
  );
}

// The job's PPI tab: opens PPI-<job id>, or starts one filled in from the job.
function JobPPITab({ job }: { job: Job }) {
  const [rec, setRec] = useState<PPIRecord | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setRec(null); setFailed(false);
    adminPost('get-ppi', { id: `PPI-${job.id}` }).then((row: any) => {
      if (!live) return;
      setRec(row ? mapPPI(row) : {
        id: `PPI-${job.id}`, name: '', vin: job.vin || '', fname: job.fname || '', lname: job.lname || '', phone: job.phone || '', email: job.email || '', vehicle: job.vehicle || '',
        checklist: defaultPPIChecklist(), overallNotes: '', status: 'DRAFT', createdAt: '', updatedAt: '', completedAt: null,
      });
    }, () => live && setFailed(true));
    return () => { live = false; };
  }, [job.id]);
  if (failed) return <div className="text-red-400 text-sm">Couldn't load the inspection. Check signal and reopen the tab.</div>;
  if (!rec) return <div className="text-gray-500 text-xs font-bold uppercase tracking-widest py-8 text-center">Loading inspection…</div>;
  return <PPIEditor key={rec.id} initial={rec} />;
}

function PrePIModal({ onClose, onNewEstimate }: { onClose: () => void; onNewEstimate: () => void }) {
  const [mode, setMode] = useState<'loading' | 'picker' | 'form'>('loading');
  const [allPPIs, setAllPPIs] = useState<PPIRecord[]>([]);
  const [search, setSearch] = useState('');
  const [record, setRecord] = useState<PPIRecord | null>(null);
  const backdropDown = useRef(false);

  useEffect(() => {
    listAllPPIs()
      .then(list => { setAllPPIs(list); setMode('picker'); })
      .catch(() => { setAllPPIs([]); setMode('picker'); });
  }, []);

  function startNew() {
    setRecord({
      id: `PPI-${Date.now()}`,
      name: '', vin: '', fname: '', lname: '', phone: '', email: '', vehicle: '',
      checklist: defaultPPIChecklist(),
      overallNotes: '',
      status: 'DRAFT',
      createdAt: '', updatedAt: '', completedAt: null,
    });
    setMode('form');
  }
  function openRecord(d: PPIRecord) {
    setRecord(d);
    setMode('form');
  }

  const filteredList = allPPIs.filter(p => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      p.vin.toLowerCase().includes(q) ||
      `${p.fname} ${p.lname}`.toLowerCase().includes(q) ||
      p.phone.toLowerCase().includes(q) ||
      p.email.toLowerCase().includes(q)
    );
  });

  return (
    <div
      className="fixed inset-0 z-[9999] bg-black/80 flex items-center justify-center p-0 sm:p-4"
      onMouseDown={e => { backdropDown.current = e.target === e.currentTarget; }}
      onClick={e => { if (e.target === e.currentTarget && backdropDown.current && mode !== 'form') onClose(); backdropDown.current = false; }}
    >
      <div className="bg-[#0f0f0f] border border-gray-800 w-full max-w-2xl p-5 sm:p-7 relative overflow-y-auto h-full sm:h-auto sm:max-h-[92vh]">
        <button onClick={onClose} className="absolute top-4 right-4 z-20 w-9 h-9 border border-gray-700 text-gray-400 hover:border-red-600 hover:text-white flex items-center justify-center transition-colors">✕</button>
        <div className="w-8 h-1 bg-red-600 mb-4" />

        {mode === 'loading' && (
          <div className="text-gray-600 text-xs font-bold uppercase tracking-widest py-8 text-center">Loading…</div>
        )}

        {mode === 'picker' && (
          <>
            <h2 className="text-xl font-black text-white mb-1">Pre-Purchase Inspection</h2>
            <div className="text-gray-500 text-xs mb-5">Standard PPI checklist for any vehicle — VIN, customer info, and a full pass/fail walkthrough with notes and photos per item.</div>

            <button
              onClick={onNewEstimate}
              className="w-full bg-red-600 hover:bg-red-500 text-white text-sm font-bold uppercase tracking-widest py-3.5 transition-colors mb-2 flex items-center justify-center gap-2"
            >
              <span className="text-base leading-none">+</span> New Inspection Estimate
            </button>
            <button onClick={startNew} className="w-full text-gray-500 hover:text-white text-xs font-bold uppercase tracking-widest py-2 transition-colors mb-4">
              Blank Checklist (no estimate)
            </button>

            {allPPIs.length > 0 && (
              <>
                <input
                  type="text"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="Search by name, VIN, customer, phone, or email…"
                  className="w-full bg-gray-900 border border-gray-700 text-white px-3 py-2 text-sm focus:border-red-600 outline-none mb-3"
                />
                <div className="space-y-1.5 max-h-[40vh] overflow-y-auto">
                  {filteredList.length === 0 && (
                    <div className="text-gray-700 text-xs italic text-center py-6">No matching inspections.</div>
                  )}
                  {filteredList.map(d => (
                    <button
                      key={d.id}
                      onClick={() => openRecord(d)}
                      className="w-full text-left bg-gray-900 border border-gray-800 hover:border-red-700 px-4 py-3 transition-colors flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-white text-sm font-bold truncate">
                          {d.name || `${d.fname} ${d.lname}`.trim() || 'Untitled Inspection'}
                          {d.vin && <span className="text-gray-500 font-mono text-xs ml-2">{d.vin}</span>}
                        </div>
                        <div className="text-gray-500 text-xs truncate">{d.vehicle || 'No vehicle info yet'} {(d.fname || d.lname) && d.name && `· ${d.fname} ${d.lname}`}</div>
                      </div>
                      <span className={`text-xs font-bold uppercase tracking-wider flex-shrink-0 px-2 py-1 ${d.status === 'COMPLETE' ? 'bg-emerald-900/30 text-emerald-400' : 'bg-gray-800 text-gray-500'}`}>
                        {d.status === 'COMPLETE' ? 'Complete' : 'Draft'}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {mode === 'form' && record && (
          <>
            <h2 className="text-xl font-black text-white mb-1 pr-12">Pre-Purchase Inspection</h2>
            <div className="text-gray-500 text-xs mb-3">Everything saves by itself as you go.</div>
            <PPIEditor key={record.id} initial={record} onClose={onClose} />
          </>
        )}
      </div>
    </div>
  );
}

// ── DUPLICATE CUSTOMERS ──────────────────────────────────────────────────────
// Same matching rule find-or-create-customer already uses when deciding
// whether a new booking belongs to an existing customer (phone digits, or
// name+email when there's no phone) — this just runs it across every
// customer already on file instead of one at a time, so drift that slipped
// through before this existed (or from any manual DB edits) surfaces here.
interface CustomerRow {
  id: string;
  fname: string;
  lname: string;
  phone: string | null;
  email: string | null;
  vin?: string | null;
  vehicle?: string | null;
  mileage?: string | null;
  service_address?: string | null;
  created_at?: string;
}

function normStr(s: string | null | undefined): string {
  return (s || '').trim().toLowerCase();
}

interface DupeGroup {
  key: string;
  matchType: 'phone' | 'name+email';
  customers: CustomerRow[];
}

function findDuplicateGroups(customers: CustomerRow[]): DupeGroup[] {
  const phoneMap = new Map<string, CustomerRow[]>();
  const nameEmailMap = new Map<string, CustomerRow[]>();

  for (const c of customers) {
    const digits = (c.phone || '').replace(/\D/g, '');
    if (digits.length >= 7) {
      if (!phoneMap.has(digits)) phoneMap.set(digits, []);
      phoneMap.get(digits)!.push(c);
    } else if (c.email && c.fname) {
      const key = `${normStr(c.fname)}|${normStr(c.lname)}|${normStr(c.email)}`;
      if (!nameEmailMap.has(key)) nameEmailMap.set(key, []);
      nameEmailMap.get(key)!.push(c);
    }
  }

  const groups: DupeGroup[] = [];
  for (const [key, list] of phoneMap) {
    if (list.length > 1) groups.push({ key, matchType: 'phone', customers: list });
  }
  for (const [key, list] of nameEmailMap) {
    if (list.length > 1) groups.push({ key, matchType: 'name+email', customers: list });
  }
  return groups;
}

// Pure preview of what mergeGroup() would actually do — computed from data
// already on screen, no server calls, nothing written. Mirrors the backend's
// merge-customers logic exactly (see functions/admin-api-data.js): fields
// only fill in when the keeper's own field is blank, and losers are applied
// in order so a later loser can still fill a gap an earlier one didn't have.
const MERGE_FIELDS = ['fname', 'lname', 'phone', 'email', 'vin', 'vehicle', 'mileage', 'service_address'] as const;
function previewMerge(keep: CustomerRow, others: CustomerRow[], jobs: Job[]) {
  const filled: { field: string; from: string; value: string }[] = [];
  const working: Record<string, any> = { ...keep };
  for (const loser of others) {
    for (const k of MERGE_FIELDS) {
      if (!working[k] && (loser as any)[k]) {
        working[k] = (loser as any)[k];
        filled.push({ field: k, from: `${loser.fname} ${loser.lname}`.trim(), value: (loser as any)[k] });
      }
    }
  }
  const loserIds = new Set(others.map(c => c.id));
  const movedJobs = jobs.filter(j => j.customerId && loserIds.has(j.customerId))
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  return { filled, movedJobs };
}

const MERGE_FIELD_LABELS: Record<string, string> = {
  fname: 'First name', lname: 'Last name', phone: 'Phone', email: 'Email',
  vin: 'VIN', vehicle: 'Vehicle', mileage: 'Mileage', service_address: 'Service address',
};

function DuplicateCustomersModal({ onClose, jobs, onMerged }: {
  onClose: () => void;
  jobs: Job[];
  onMerged: (keepId: string, mergeId: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [groups, setGroups] = useState<DupeGroup[]>([]);
  // Per-group state: which customer id is selected as the keeper, whether
  // the confirm step is showing, and merge-in-progress/error tracking —
  // keyed by group.key so groups don't interfere with each other.
  const [keepChoice, setKeepChoice] = useState<Record<string, string>>({});
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [mergingKey, setMergingKey] = useState<string | null>(null);
  const [mergeErr, setMergeErr] = useState<Record<string, string>>({});
  // Merges done in this session, each undoable via its snapshot until you
  // close this modal or click Undo. Not persisted — after you leave, undo
  // the old way (restore from Hub -> Recovery) if you ever need to go back
  // further than this. Newest first.
  const [recentMerges, setRecentMerges] = useState<{ snapshotKey: string; keptName: string; mergedName: string; jobCount: number; mergedAt: number }[]>([]);
  const [undoingKey, setUndoingKey] = useState<string | null>(null);
  const [undoErr, setUndoErr] = useState<Record<string, string>>({});
  const [undoneKeys, setUndoneKeys] = useState<Set<string>>(new Set());

  function jobStatsFor(customerId: string) {
    const cJobs = jobs.filter(j => j.customerId === customerId);
    const lastDate = cJobs.reduce((max, j) => (j.date > max ? j.date : max), '');
    return { count: cJobs.length, lastDate };
  }

  function defaultKeeper(group: DupeGroup): string {
    // Prefer whoever has the most job history; tie-break on the older
    // record (earlier created_at) since that's more likely the original file.
    let best = group.customers[0];
    let bestCount = jobStatsFor(best.id).count;
    for (const c of group.customers.slice(1)) {
      const count = jobStatsFor(c.id).count;
      const better =
        count > bestCount ||
        (count === bestCount && (c.created_at || '') < (best.created_at || ''));
      if (better) { best = c; bestCount = count; }
    }
    return best.id;
  }

  async function loadCustomers() {
    setLoading(true);
    setLoadErr('');
    try {
      const rows = await adminPost('list-customers');
      const list: CustomerRow[] = Array.isArray(rows) ? rows : [];
      const found = findDuplicateGroups(list);
      setCustomers(list);
      setGroups(found);
      const defaults: Record<string, string> = {};
      for (const g of found) defaults[g.key] = defaultKeeper(g);
      setKeepChoice(defaults);
    } catch (e: any) {
      setLoadErr(e?.message ?? 'Failed to load customers.');
    } finally {
      setLoading(false);
    }
    // Best-effort, separate from the main load — a failure here shouldn't
    // block reviewing duplicates, it only means the undo list is empty.
    try {
      const snaps = await adminPost('list-merge-snapshots');
      if (Array.isArray(snaps)) {
        setRecentMerges(snaps.map((s: any) => ({
          snapshotKey: s.snapshotKey, keptName: s.keptName, mergedName: s.mergedName,
          jobCount: s.jobCount, mergedAt: s.mergedAt ? new Date(s.mergedAt).getTime() : Date.now(),
        })));
      }
    } catch { /* undo list is a convenience, not required */ }
  }

  useEffect(() => { loadCustomers(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function mergeGroup(group: DupeGroup) {
    const keepId = keepChoice[group.key];
    const others = group.customers.filter(c => c.id !== keepId);
    if (!keepId || others.length === 0) return;
    setMergingKey(group.key);
    setMergeErr(prev => ({ ...prev, [group.key]: '' }));
    const keeper = group.customers.find(c => c.id === keepId);
    try {
      // One at a time, not in parallel — this is a destructive operation
      // (deletes a customer row after reassigning its bookings) and running
      // them concurrently risks two merges racing on the same keeper record.
      // merge-customers-safe snapshots everything about to change before it
      // writes anything, and returns the key that undoes it.
      for (const loser of others) {
        const result = await adminPost('merge-customers-safe', { keepId, mergeId: loser.id });
        onMerged(keepId, loser.id);
        if (result?.snapshotKey) {
          setRecentMerges(prev => [{
            snapshotKey: result.snapshotKey,
            keptName: `${keeper?.fname ?? ''} ${keeper?.lname ?? ''}`.trim() || keepId,
            mergedName: `${loser.fname} ${loser.lname}`.trim() || loser.id,
            jobCount: result.movedJobs ?? 0,
            mergedAt: Date.now(),
          }, ...prev]);
        }
      }
      // Success — drop this group from the list rather than a full reload,
      // so the rest of the review session isn't interrupted.
      setGroups(prev => prev.filter(g => g.key !== group.key));
      setConfirmingKey(null);
      // Refresh the persistent undo list from the server so it has the
      // real snapshotKey/order even if this browser is closed right after.
      try {
        const snaps = await adminPost('list-merge-snapshots');
        if (Array.isArray(snaps)) {
          setRecentMerges(snaps.map((s: any) => ({
            snapshotKey: s.snapshotKey, keptName: s.keptName, mergedName: s.mergedName,
            jobCount: s.jobCount, mergedAt: s.mergedAt ? new Date(s.mergedAt).getTime() : Date.now(),
          })));
        }
      } catch { /* the optimistic local entry added above still shows */ }
    } catch (e: any) {
      const raw = e?.message ?? '';
      const looksLikeHtmlDump = /^\s*<(!DOCTYPE|html)/i.test(raw);
      setMergeErr(prev => ({
        ...prev,
        [group.key]: looksLikeHtmlDump
          ? `Merge failed — server didn't respond (${e?.status || '502'}). Nothing was changed for this group that isn't already reflected below; check the customer list and try again.`
          : (raw || 'Merge failed. Try again.'),
      }));
    } finally {
      setMergingKey(null);
    }
  }

  async function undoMerge(snapshotKey: string) {
    setUndoingKey(snapshotKey);
    setUndoErr(prev => ({ ...prev, [snapshotKey]: '' }));
    try {
      await adminPost('undo-merge', { snapshotKey });
      setUndoneKeys(prev => new Set(prev).add(snapshotKey));
      // The merged customer file is back and its jobs are back on it —
      // refresh so the rest of this screen (and the job list) reflects
      // that rather than showing stale merged-away state.
      await loadCustomers();
    } catch (e: any) {
      setUndoErr(prev => ({ ...prev, [snapshotKey]: e?.message ?? 'Undo failed. Try again, or restore from Hub -> Recovery.' }));
    } finally {
      setUndoingKey(null);
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/70 p-4 overflow-y-auto" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-gray-950 border border-gray-800 w-full max-w-2xl my-8">
        <div className="sticky top-0 bg-gray-950 border-b border-gray-800 px-6 py-4 flex items-start justify-between z-10">
          <div>
            <div className="text-red-500 text-xs font-bold uppercase tracking-widest mb-0.5">Duplicate Customers</div>
            <h2 className="text-white font-black text-lg">Review & Merge</h2>
            <div className="text-gray-500 text-xs mt-0.5">Matched by shared phone number, or name + email when there's no phone.</div>
          </div>
          <button onClick={onClose} className="flex-shrink-0 text-gray-400 hover:text-white text-xs font-bold uppercase tracking-widest border border-gray-700 hover:border-red-600 px-3 py-2 mt-0.5 transition-colors">Close</button>
        </div>

        <div className="p-6">
          {loading && (
            <div className="text-gray-500 text-sm text-center py-8">Scanning customer records…</div>
          )}

          {!loading && loadErr && (
            <div className="text-center py-8">
              <div className="text-red-400 text-sm mb-3">{loadErr}</div>
              <button onClick={loadCustomers} className="text-xs font-bold uppercase tracking-widest border border-gray-700 hover:border-red-600 px-3 py-2 transition-colors">Retry</button>
            </div>
          )}

          {!loading && !loadErr && groups.length === 0 && (
            <div className="text-gray-500 text-sm text-center py-8">No likely duplicates found — customer list looks clean.</div>
          )}

          {recentMerges.length > 0 && (
            <div className="mb-4 border border-gray-800 bg-gray-900/40">
              <div className="px-4 py-2.5 border-b border-gray-800">
                <span className="text-gray-400 text-xs font-bold uppercase tracking-wider">Recent merges — undo available for 30 days</span>
              </div>
              <div className="divide-y divide-gray-800">
                {recentMerges.map(m => {
                  const done = undoneKeys.has(m.snapshotKey);
                  const busy = undoingKey === m.snapshotKey;
                  const err = undoErr[m.snapshotKey];
                  return (
                    <div key={m.snapshotKey} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-gray-300 text-xs">
                          <span className="text-white font-bold">{m.mergedName}</span> merged into <span className="text-white font-bold">{m.keptName}</span> · {m.jobCount} job{m.jobCount === 1 ? '' : 's'} moved
                        </div>
                        {err && <div className="text-red-400 text-xs mt-0.5">{err}</div>}
                        {done && <div className="text-emerald-400 text-xs mt-0.5">✓ Undone — {m.mergedName}'s file is restored.</div>}
                      </div>
                      {!done && (
                        <button
                          onClick={() => undoMerge(m.snapshotKey)}
                          disabled={busy}
                          className="flex-shrink-0 text-xs font-bold uppercase tracking-widest border border-gray-700 hover:border-yellow-600 text-gray-300 hover:text-yellow-500 px-3 py-1.5 transition-colors disabled:opacity-40"
                        >
                          {busy ? 'Undoing…' : 'Undo'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {!loading && !loadErr && groups.length > 0 && (
            <div className="space-y-4">
              {groups.map(group => {
                const keepId = keepChoice[group.key] ?? group.customers[0].id;
                const isConfirming = confirmingKey === group.key;
                const isMerging = mergingKey === group.key;
                const err = mergeErr[group.key];
                const others = group.customers.filter(c => c.id !== keepId);

                return (
                  <div key={group.key} className="border border-gray-800 bg-gray-900/40">
                    <div className="px-4 py-2.5 border-b border-gray-800 flex items-center justify-between">
                      <span className="text-gray-400 text-xs font-bold uppercase tracking-wider">
                        {group.matchType === 'phone' ? 'Matched by phone number' : 'Matched by name + email'}
                      </span>
                      <span className="text-gray-600 text-xs font-bold uppercase tracking-wider">{group.customers.length} records</span>
                    </div>

                    <div className="divide-y divide-gray-800">
                      {group.customers.map(c => {
                        const stats = jobStatsFor(c.id);
                        const selected = c.id === keepId;
                        return (
                          <label key={c.id} className={`flex items-start gap-3 px-4 py-3 cursor-pointer transition-colors ${selected ? 'bg-emerald-900/10' : 'hover:bg-gray-900/60'}`}>
                            <input
                              type="radio"
                              name={`keep-${group.key}`}
                              checked={selected}
                              onChange={() => { setKeepChoice(prev => ({ ...prev, [group.key]: c.id })); setConfirmingKey(null); }}
                              className="mt-1 accent-emerald-600"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-white text-sm font-bold">{c.fname} {c.lname}</span>
                                {selected && <span className="text-emerald-400 text-xs font-bold uppercase tracking-wider border border-emerald-800 px-1.5 py-0.5">Keep</span>}
                              </div>
                              <div className="text-gray-500 text-xs mt-0.5">
                                {c.phone || 'no phone'} · {c.email || 'no email'}
                              </div>
                              <div className="text-gray-600 text-xs mt-0.5">
                                {stats.count} job{stats.count === 1 ? '' : 's'}{stats.lastDate ? ` · last ${stats.lastDate}` : ''}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>

                    <div className="px-4 py-3 bg-gray-950/60">
                      {err && <div className="text-red-400 text-xs mb-2">{err}</div>}
                      {!isConfirming ? (
                        <button
                          onClick={() => setConfirmingKey(group.key)}
                          disabled={others.length === 0}
                          className="text-xs font-bold uppercase tracking-widest border border-gray-700 hover:border-red-600 text-white px-3 py-2 transition-colors disabled:opacity-40"
                        >
                          Merge Into Selected
                        </button>
                      ) : (
                        (() => {
                          const keeperRow = customers.find(c => c.id === keepId);
                          if (!keeperRow) return null;
                          const preview = previewMerge(keeperRow, others, jobs);
                          return (
                            <div className="space-y-3">
                              <div className="text-yellow-500 text-xs font-bold uppercase tracking-widest">Nothing is saved yet — review below, then choose Cancel or Confirm</div>

                              {/* Big, plain KEEP / DELETE statement — this is the one thing that
                                  has to be unmissable before anyone clicks Confirm. */}
                              <div className="border-2 border-gray-700 p-3 space-y-2">
                                <div className="flex items-center gap-2">
                                  <span className="text-emerald-400 text-sm font-black uppercase tracking-wide flex-shrink-0">KEEPS</span>
                                  <span className="text-white text-base font-bold truncate">{keeperRow.fname} {keeperRow.lname}</span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="text-red-400 text-sm font-black uppercase tracking-wide flex-shrink-0">DELETES</span>
                                  <span className="text-white text-base font-bold truncate">{others.map(c => `${c.fname} ${c.lname}`.trim()).join(', ')}</span>
                                </div>
                              </div>

                              <div className="border border-gray-800 bg-gray-950/60 p-3">
                                <div className="text-gray-300 text-sm font-bold mb-1.5">
                                  {preview.movedJobs.length} job{preview.movedJobs.length === 1 ? '' : 's'} will move onto {keeperRow.fname} {keeperRow.lname}'s file
                                </div>
                                <div className="text-gray-500 text-xs mb-2">The jobs themselves (photos, notes, pricing) don't change — only which customer file they're filed under.</div>
                                {preview.movedJobs.length > 0 && (
                                  <div className="space-y-1 max-h-40 overflow-y-auto">
                                    {preview.movedJobs.map(j => (
                                      <div key={j.id} className="flex items-center justify-between gap-2 text-xs">
                                        <span className="text-gray-300 truncate">{j.date} · {resolveServiceName(j.service, j.notes)}</span>
                                        <StatusBadge status={j.jobStatus} />
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>

                              <div className="border border-gray-800 bg-gray-950/60 p-3">
                                <div className="text-gray-300 text-sm font-bold mb-1.5">
                                  {preview.filled.length > 0
                                    ? `${preview.filled.length} field${preview.filled.length === 1 ? '' : 's'} will fill in on ${keeperRow.fname} ${keeperRow.lname}'s file`
                                    : `Nothing else changes on ${keeperRow.fname} ${keeperRow.lname}'s file`}
                                </div>
                                {preview.filled.length > 0 ? (
                                  <>
                                    <div className="text-gray-500 text-xs mb-2">These are currently blank on the kept file — nothing that already has a value gets overwritten.</div>
                                    <div className="space-y-1">
                                      {preview.filled.map((f, i) => (
                                        <div key={i} className="text-xs text-gray-300">
                                          <span className="text-gray-500">{MERGE_FIELD_LABELS[f.field] || f.field}:</span> {f.value} <span className="text-gray-600">(from {f.from})</span>
                                        </div>
                                      ))}
                                    </div>
                                  </>
                                ) : (
                                  <div className="text-gray-500 text-xs">Name, phone, email, VIN, vehicle, mileage and address on the kept file are already filled in, so none of them change.</div>
                                )}
                              </div>

                              <div className="flex items-center gap-2 flex-wrap">
                                <div className="flex items-center gap-2 flex-shrink-0 ml-auto">
                                  <button
                                    onClick={() => setConfirmingKey(null)}
                                    disabled={isMerging}
                                    className="text-xs font-bold uppercase tracking-widest text-gray-400 hover:text-white px-3 py-2 transition-colors disabled:opacity-40"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    onClick={() => mergeGroup(group)}
                                    disabled={isMerging}
                                    className="bg-red-600 hover:bg-red-500 text-white text-xs font-bold uppercase tracking-widest px-3 py-2 transition-colors disabled:opacity-50"
                                  >
                                    {/* Names the actual keeper on the button itself — self-verifying
                                        even if something upstream ever disagreed with the radio state. */}
                                    {isMerging ? 'Merging…' : `Confirm: Keep ${keeperRow.fname} ${keeperRow.lname}`.trim()}
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })()
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── TBD JOBS (date not yet set) ──────────────────────────────────────────────
// External leads created with "Don't know yet" checked. Kept out of the main
// ALL view (same treatment as CANCELLED) so they don't clutter today's real
// schedule with a placeholder date — this is the dedicated place to find and
// resolve them once a date is actually agreed on.
function TbdJobsModal({ onClose, jobs, onSelectJob }: {
  onClose: () => void;
  jobs: Job[];
  onSelectJob: (j: Job) => void;
}) {
  const tbdJobs = jobs
    .filter(j => j.dateTbd)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/70 p-4 overflow-y-auto" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-gray-950 border border-gray-800 w-full max-w-lg my-8">
        <div className="sticky top-0 bg-gray-950 border-b border-gray-800 px-6 py-4 flex items-start justify-between z-10">
          <div>
            <div className="text-red-500 text-xs font-bold uppercase tracking-widest mb-0.5">Date TBD</div>
            <h2 className="text-white font-black text-lg">Awaiting a Service Date</h2>
            <div className="text-gray-500 text-xs mt-0.5">Estimates already sent — just need a real date once it's agreed on.</div>
          </div>
          <button onClick={onClose} className="flex-shrink-0 text-gray-400 hover:text-white text-xs font-bold uppercase tracking-widest border border-gray-700 hover:border-red-600 px-3 py-2 mt-0.5 transition-colors">Close</button>
        </div>

        <div className="p-4">
          {tbdJobs.length === 0 ? (
            <div className="text-gray-500 text-sm text-center py-8">Nothing waiting on a date right now.</div>
          ) : (
            <div className="space-y-1.5">
              {tbdJobs.map(j => {
                const createdStr = j.createdAt ? new Date(j.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' }) : '';
                return (
                  <button
                    key={j.id}
                    onClick={() => onSelectJob(j)}
                    className="w-full text-left flex items-center justify-between gap-3 px-4 py-3 bg-gray-900/50 hover:bg-gray-900 border border-gray-800 hover:border-indigo-700 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-white text-sm font-bold truncate">{j.fname} {j.lname}</div>
                      <div className="text-gray-500 text-xs truncate">{j.vehicle} · {resolveServiceName(j.service, j.notes)}</div>
                      {createdStr && <div className="text-gray-600 text-xs mt-0.5">Lead created {createdStr}</div>}
                    </div>
                    <div className="flex-shrink-0 text-right">
                      {quotedTotals(j) && (
                        <div className="text-gray-400 text-sm font-bold">${quotedTotals(j)!.total.toFixed(2)}</div>
                      )}
                      <span className="text-indigo-400 text-xs font-bold uppercase tracking-wider">Set Date →</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const JOBS_CACHE_KEY = 'gid_jobs_cache_v1';

export function JobsTab() {
  useGlobalErrorReporting({ page: 'admin-jobs' });
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Job | null>(null);
  // The 30s list refresh is slim (no signature, photos, inspection data…), so
  // the open job keeps those from its last full load. When anything in the open
  // job's list row changes (signed, paid, edited on the phone…), reload it in full,
  // otherwise e.g. a job signed while open showed SIGNED with a blank signature.
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selected?.id ?? null;
  const lastRow = useRef<{ id: string; row: string } | null>(null);
  const localAt = useRef(0); // a refresh that started before a local edit is stale
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState<JobStatus | 'ALL'>('ALL');
  const [showPrePI, setShowPrePI] = useState(false);
  const [showExternalLead, setShowExternalLead] = useState(false);
  const [showPPIEstimate, setShowPPIEstimate] = useState(false);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [showTbd, setShowTbd] = useState(false);
  const [revenueView, setRevenueView] = useState<'month' | 'year'>('month');
  const [netProfitView, setNetProfitView] = useState<'month' | 'year'>('month');
  const helperPayouts = useHelperPayouts();
  const [showBreakdown, setShowBreakdown] = useState(false);
  // Card payments taken in Bluevine (Stripe), recorded on their job automatically
  // (shared/stripe-sync.js): on open, then every 2 minutes.
  type CardSync = { recorded: { jobId: string; who: string; amount: number }[]; unmatched: { stripeId: string; amount: number; at: string; reason: string }[] };
  const [cardSync, setCardSync] = useState<CardSync>({ recorded: [], unmatched: [] });
  // Finished days' job routes logged to Mileage automatically (shared/mileage.js).
  const [autoMiles, setAutoMiles] = useState<{ date: string; jobs: number; miles: number }[]>([]);
  const [milesSkipped, setMilesSkipped] = useState<string[]>([]);
  useEffect(() => {
    let stop = false;
    const run = async () => {
      try {
        const r = await adminPost('auto-mileage') as { ok: boolean; logged: { date: string; jobs: number; miles: number }[]; skipped?: string[] };
        if (!stop && r?.ok) setMilesSkipped(r.skipped || []);
        if (!stop && r?.ok && r.logged.length) { setAutoMiles(prev => [...prev, ...r.logged]); loadMileageJobIds(); }
      } catch { /* non-critical: miles can still be logged by hand */ }
    };
    run();
    const t = setInterval(run, 600000);
    return () => { stop = true; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    let stop = false;
    const run = async () => {
      try {
        const r = await adminPost('stripe-sync') as CardSync & { ok: boolean };
        if (stop || !r?.ok) return;
        setCardSync(prev => ({ recorded: [...prev.recorded, ...r.recorded], unmatched: r.unmatched }));
        if (r.recorded.length) setJobs(await getAllJobs());
      } catch { /* non-critical: payments can still be recorded by hand */ }
    };
    run();
    const t = setInterval(run, 120000);
    return () => { stop = true; clearInterval(t); };
  }, []);
  const [mileageJobIds, setMileageJobIds] = useState<Set<string>>(new Set());

  function loadMileageJobIds() {
    adminPost('list-mileage-job-ids')
      .then((ids: string[]) => setMileageJobIds(new Set(ids || [])))
      .catch(() => {});
  }
  useEffect(() => { loadMileageJobIds(); }, []);

  const seenEventIds = useRef<Set<string>>(
    new Set(JSON.parse(localStorage.getItem('seenPaymentEventIds') ?? '[]'))
  );

  // Load the saved AZ TPT rate once per admin session — falls back to the
  // built-in default if the settings row doesn't exist yet or the fetch fails.
  useEffect(() => {
    adminPost('get-tax-rate')
      .then((data: any) => { if (data?.taxRate) setTaxRate(Number(data.taxRate)); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    // Paint instantly from whatever was loaded last time — Supabase's free
    // tier can take several seconds to wake from idle, and that wait was
    // happening on every single admin open. Showing cached data immediately
    // (then quietly refreshing) means that cold-start tax only ever shows up
    // as a brief "Updating…" tag instead of a blank loading screen.
    let hadCache = false;
    try {
      const cached = localStorage.getItem(JOBS_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as Job[];
        if (Array.isArray(parsed) && parsed.length) {
          setJobs(parsed);
          setLoading(false);
          hadCache = true;
        }
      }
    } catch { /* corrupt cache — ignore and fall through to a normal load */ }

    if (hadCache) setRefreshing(true);
    getAllJobs()
      .then(data => {
        setJobs(data);
        setLoadError(null);
        setLoading(false);
        setRefreshing(false);
        try { localStorage.setItem(JOBS_CACHE_KEY, JSON.stringify(data)); } catch { /* storage full/unavailable — non-critical */ }
      })
      .catch(err => {
        console.error('Failed to load jobs:', err);
        setRefreshing(false);
        if (!hadCache) {
          setLoadError('Could not load jobs. The admin data service (/admin-api) may be unreachable — check Cloudflare Access covers /admin-api and SUPABASE_SERVICE_KEY is set.');
          setLoading(false);
        }
        // If we had cache, just keep showing it silently rather than erroring out a working screen.
      });

    // Poll jobs every 30s — was 10s but the extra worker hop made it noticeably heavy
    const jobsInterval = setInterval(async () => {
      let fresh: Job[];
      try {
        fresh = await getAllJobs();
        setLoadError(null);
        try { localStorage.setItem(JOBS_CACHE_KEY, JSON.stringify(fresh)); } catch { /* non-critical */ }
      } catch (err) {
        console.error('Job refresh failed:', err);
        return;
      }
      setJobs(fresh);
      // The open job is reloaded in full every poll: photos, videos, inspection and
      // next-visit answers aren't in the list row, so a row comparison misses them.
      // Applied only when the full record actually changed.
      const openId = selectedIdRef.current;
      if (openId && fresh.some(j => j.id === openId)) {
        const started = Date.now();
        getJobById(openId).then(full => {
          if (!full || started < localAt.current) return;
          const row = JSON.stringify(full), last = lastRow.current;
          lastRow.current = { id: openId, row };
          if (last?.id === openId && last.row !== row) setSelected(p => (p?.id === full.id ? full : p));
        }).catch(() => {});
      }
      setSelected(prev => {
        if (!prev) return null;
        const slimMatch = fresh.find(j => j.id === prev.id);
        if (!slimMatch) return prev; // e.g. filtered out by status change elsewhere — keep showing what we have
        // list-bookings returns most columns, including payments, line items and
        // scope notes (those come fresh). Only fields it leaves out are carried
        // forward from the last full load; a changed row reloads it (above).
        return {
          ...slimMatch,
          jobPhotos: prev.jobPhotos,
          jobVideos: prev.jobVideos,
          adminPhotos: prev.adminPhotos,
          inspectionData: prev.inspectionData,
          preExistingDamage: prev.preExistingDamage,
          customerSignature: prev.customerSignature,
          adjustmentReason: prev.adjustmentReason,
          preScan: prev.preScan,
          postScan: prev.postScan,
          paymentLink: prev.paymentLink,
        };
      });
    }, 30000);

    // Payment event notifications on a separate 60s interval — decoupled from job refresh
    const eventsInterval = setInterval(async () => {
      if (Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
      try {
        const events = await adminPost('list-payment-events', { limit: 20 });
        if (!events?.length) return;
        const reg = await navigator.serviceWorker.ready;
        const currentJobs = await getAllJobs().catch(() => [] as Job[]);
        for (const ev of events) {
          if (seenEventIds.current.has(ev.id)) continue;
          seenEventIds.current.add(ev.id);
          localStorage.setItem('seenPaymentEventIds', JSON.stringify([...seenEventIds.current].slice(-100)));
          const job = currentJobs.find((j: Job) => j.id === ev.booking_id);
          const name = job ? `${job.fname} ${job.lname}` : 'Unknown customer';
          if (ev.event_type === 'paid') {
            reg.showNotification(`💳 Payment received — ${name}`, {
              body: `$${Number(ev.amount).toFixed(2)} collected · ${job?.vehicle ?? ''}`.trim().replace(/· $/, ''),
              icon: '/favicon-192.png',
              tag: `paid-${ev.id}`,
              data: { url: '/bookings' },
            });
          } else if (ev.event_type === 'declined') {
            reg.showNotification(`⚠️ Payment declined — ${name}`, {
              body: ev.error_message ?? `$${Number(ev.amount).toFixed(2)} failed`,
              icon: '/favicon-192.png',
              tag: `declined-${ev.id}`,
              data: { url: '/bookings' },
            });
          } else if (ev.event_type === 'signed') {
            reg.showNotification(`✅ Estimate signed — ${name}`, {
              body: `$${Number(ev.amount).toFixed(2)} · ${job?.vehicle ?? ''}`.trim().replace(/· $/, ''),
              icon: '/favicon-192.png',
              tag: `signed-${ev.id}`,
              data: { url: '/bookings' },
            });
          }
        }
      } catch { /* non-critical */ }
    }, 60000);

    return () => { clearInterval(jobsInterval); clearInterval(eventsInterval); };
  }, []);

  function handleJobUpdate(updated: Job) {
    if ((updated as any).status === 'deleted') {
      setJobs(prev => prev.filter(j => j.id !== updated.id));
      setSelected(null);
      return;
    }
    setJobs(prev => prev.map(j => j.id === updated.id ? updated : j));
    localAt.current = Date.now();
    setSelected(prev => (prev && prev.id === updated.id ? updated : prev)); // a late autosave never reopens a closed job
  }

  // list-bookings now returns only list-view columns (for load-time speed),
  // so opening a job needs its full row — photos, line items, payments,
  // inspection data, etc. Open instantly with what we already have, then
  // fill in the rest as soon as it loads.
  async function openJob(job: Job) {
    setSelected(job);
    try {
      const full = await getJobById(job.id);
      if (full) setSelected(prev => prev?.id === job.id ? full : prev);
    } catch { /* keep showing the slim version if this fails */ }
  }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' });

  // Stats
  // Same "awaiting payment" rule Jarvis and the proactive alerts use.
  const unpaid = jobs.filter(isAwaitingPayment).length;
  const awaitingSign = jobs.filter(j => j.jobStatus === 'ESTIMATE_SENT').length;
  const now = new Date();
  // Arizona calendar month/year, not the browser's timezone. Revenue and net
  // profit come from shared/business-metrics.js, the same code Jarvis uses —
  // see that file for the payment-log / invoice-fallback rules.
  const isThisMonth = resolvePeriodWindow('this_month', now).inWindow;
  const isThisYear = resolvePeriodWindow('this_year', now).inWindow;
  const paidThisMonth = jobs.filter(j => j.jobStatus === 'PAID' && j.paidAt && isThisMonth(j.paidAt));
  const monthRevenue = collectedRevenue(jobs, isThisMonth).total;
  const yearRevenue = collectedRevenue(jobs, isThisYear).total;
  const monthNetProfit = netProfit(jobs, isThisMonth, helperPayouts);
  const yearNetProfit = netProfit(jobs, isThisYear, helperPayouts);

  // Breakdown uses the exact same payment ledger as revenue/net profit. If a
  // job is paid across multiple months, billed lines, tax and parts cost are
  // allocated proportionally to the money actually collected in each period.
  const breakdownFor = (inWindow: (iso: string | null | undefined) => boolean) => jobs.reduce((acc, j) => {
    const c = jobContribution(j, inWindow);
    if (Math.abs(c.collected) < 0.000001 && Math.abs(c.netProfit) < 0.000001) return acc;
    const share = c.allocationShare || 0;
    for (const li of j.lineItems || []) {
      const amount = (Number(li.amount) || 0) * share;
      if (li.type === 'labor') acc.laborBilled += amount;
      else if (li.type === 'parts') acc.partsBilled += amount;
      else if (li.type === 'mobile') acc.mobileBilled += amount;
      else acc.otherBilled += amount; // fixed / discount / other
    }
    acc.partsCost += c.partsCost;
    acc.taxCollected += c.taxAmount;
    if (c.collected > 0) acc.jobCount += 1;
    return acc;
  }, { laborBilled: 0, partsBilled: 0, mobileBilled: 0, otherBilled: 0, partsCost: 0, taxCollected: 0, jobCount: 0 });
  const monthBreakdown = breakdownFor(isThisMonth);
  const yearBreakdown = breakdownFor(isThisYear);
  const activeBreakdown = netProfitView === 'month' ? monthBreakdown : yearBreakdown;
  const activeBreakdownLabel = netProfitView === 'month' ? 'This Month' : `${phoenixDateParts(now).year}`;
  const activeHelperPay = laborPaid(helperPayouts, netProfitView === 'month' ? isThisMonth : isThisYear);

  // Estimate Sent first (what to follow up on), then every other job under a
  // date heading, newest date first, each day in appointment-time order.
  // Date TBD jobs last.
  const jobGroup = (j: Job) => j.jobStatus === 'ESTIMATE_SENT' ? 'estimate' : j.dateTbd ? 'tbd' : j.date;
  const groupRank = (j: Job) => j.jobStatus === 'ESTIMATE_SENT' ? 0 : j.dateTbd ? 2 : 1;
  const filtered = jobs
    .filter(j => {
      // "ALL" hides Cancelled by default to keep the list decluttered —
      // select the Cancelled filter explicitly to see them. Nothing is
      // deleted, just tucked out of the default view.
      const matchStatus = filterStatus === 'ALL' ? (j.jobStatus !== 'CANCELLED' && !j.dateTbd) : j.jobStatus === filterStatus;
      const matchSearch = !search || `${j.fname} ${j.lname} ${j.vehicle} ${j.phone} ${j.stripeTransactionId || ''} ${j.fleetNumber ? `fleet #${j.fleetNumber}` : ''} ${j.fleetUnit ? `#${j.fleetUnit} unit ${j.fleetUnit}` : ''}`.toLowerCase().includes(search.toLowerCase());
      return matchStatus && matchSearch;
    })
    .sort((a, b) => groupRank(a) - groupRank(b) || b.date.localeCompare(a.date)
      || (groupRank(a) === 1 ? slotMinutes(a.time) - slotMinutes(b.time) : slotMinutes(b.time) - slotMinutes(a.time)));
  const groupLabel = (j: Job) => j.jobStatus === 'ESTIMATE_SENT' ? 'Estimate Sent · follow up'
    : j.dateTbd ? 'Date TBD'
    : new Date(`${j.date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'America/Phoenix', weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });

  return (
    <div>
      {/* Everything below is hidden from print while a job panel is open — see
          the no-print class — so printing prints only the open JobDetailPanel,
          not this list bleeding through behind it. */}
      <div className={selected ? 'no-print' : undefined}>
      {(cardSync.recorded.length > 0 || cardSync.unmatched.length > 0 || autoMiles.length > 0 || milesSkipped.length > 0) && (
        <div className="mb-6 space-y-2">
          {milesSkipped.map(d => (
            <div key={d} className="border border-yellow-800 bg-yellow-950/30 text-yellow-300 text-sm px-4 py-3">
              🚗 Miles for {new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'America/Phoenix', month: 'short', day: 'numeric' })} weren't logged: Google couldn't map one of that day's addresses correctly. Log that day's miles on one of its jobs (Trip Miles) and this stops.
            </div>
          ))}
          {autoMiles.map(m => (
            <div key={m.date} className="border border-sky-800 bg-sky-950/30 text-sky-300 text-sm px-4 py-3">
              🚗 Logged {m.miles} business miles for {new Date(`${m.date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'America/Phoenix', month: 'short', day: 'numeric' })} ({m.jobs} job{m.jobs === 1 ? '' : 's'}, home → jobs → home).
            </div>
          ))}
          {cardSync.recorded.map(r => (
            <div key={r.jobId + r.amount} className="border border-emerald-800 bg-emerald-950/40 text-emerald-300 text-sm px-4 py-3">
              ✓ Card payment of ${r.amount.toFixed(2)} recorded on {r.who}'s job automatically.
            </div>
          ))}
          {cardSync.unmatched.map(u => (
            <div key={u.stripeId} className="border border-yellow-800 bg-yellow-950/30 text-yellow-300 text-sm px-4 py-3">
              Card payment of ${u.amount.toFixed(2)} on {new Date(u.at).toLocaleString('en-US', { timeZone: 'America/Phoenix', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} wasn't recorded: {u.reason === 'several_jobs' ? 'several open jobs have that balance' : u.reason === 'no_job' ? "no open job's balance matches it" : u.reason}. Record it by hand with Stripe id <span className="font-mono">{u.stripeId}</span>.
            </div>
          ))}
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-8">
        {[
          ['Unpaid / Due', unpaid, 'text-yellow-400'],
          ['Awaiting Signature', awaitingSign, 'text-purple-400'],
          ['Jobs This Month', paidThisMonth.length, 'text-green-400'],
        ].map(([label, val, cls]) => (
          <div key={label as string} className="bg-gray-900 border border-gray-800 p-5">
            <div className={`text-2xl font-black ${cls} mb-1`}>{val}</div>
            <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">{label}</div>
          </div>
        ))}
        <button
          type="button"
          onClick={() => setRevenueView(v => v === 'month' ? 'year' : 'month')}
          className="bg-gray-900 border border-gray-800 p-5 text-left hover:border-emerald-800 active:bg-gray-800 transition-colors"
          title="Tap to toggle Month / Year"
        >
          <div className="text-2xl font-black text-emerald-400 mb-1">
            ${(revenueView === 'month' ? monthRevenue : yearRevenue).toFixed(2)}
          </div>
          <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">
            {revenueView === 'month' ? 'Revenue This Month' : `${now.getFullYear()} Revenue`}
          </div>
        </button>
        <button
          type="button"
          onClick={() => setNetProfitView(v => v === 'month' ? 'year' : 'month')}
          className="bg-gray-900 border border-gray-800 p-5 text-left hover:border-cyan-800 active:bg-gray-800 transition-colors"
          title="Tap to toggle Month / Year — revenue minus sales tax collected minus parts cost minus helper pay"
        >
          <div className={`text-2xl font-black mb-1 ${(netProfitView === 'month' ? monthNetProfit : yearNetProfit) >= 0 ? 'text-cyan-400' : 'text-red-500'}`}>
            ${(netProfitView === 'month' ? monthNetProfit : yearNetProfit).toFixed(2)}
          </div>
          <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">
            {netProfitView === 'month' ? 'Net Profit This Month' : `${now.getFullYear()} Net Profit`}
          </div>
        </button>
      </div>

      {/* Net profit breakdown — labor/parts/mobile billed vs. actual parts
          cost, for whichever window (month/year) the net profit card is
          currently showing. */}
      <div className="mb-8 -mt-4">
        <button
          type="button"
          onClick={() => setShowBreakdown(v => !v)}
          className="text-cyan-600 hover:text-cyan-400 text-xs font-bold uppercase tracking-wider transition-colors"
        >
          {showBreakdown ? '▾' : '▸'} Net Profit Breakdown — {activeBreakdownLabel}
        </button>
        {showBreakdown && (
          <div className="mt-2 bg-gray-900 border border-gray-800 p-4 grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-3">
            <div>
              <div className="text-white font-mono font-bold">${activeBreakdown.laborBilled.toFixed(2)}</div>
              <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">Labor Billed</div>
            </div>
            <div>
              <div className="text-white font-mono font-bold">${activeBreakdown.partsBilled.toFixed(2)}</div>
              <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">Parts Billed</div>
            </div>
            <div>
              <div className="text-red-400 font-mono font-bold">-${activeBreakdown.partsCost.toFixed(2)}</div>
              <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">Parts Cost (Actual)</div>
            </div>
            <div>
              <div className="text-white font-mono font-bold">${activeBreakdown.mobileBilled.toFixed(2)}</div>
              <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">Mobile Fees Billed</div>
            </div>
            {activeBreakdown.otherBilled !== 0 && (
              <div>
                <div className="text-white font-mono font-bold">${activeBreakdown.otherBilled.toFixed(2)}</div>
                <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">Other / Fixed / Discounts</div>
              </div>
            )}
            <div>
              <div className="text-gray-400 font-mono font-bold">-${activeBreakdown.taxCollected.toFixed(2)}</div>
              <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">Sales Tax (Not Income)</div>
            </div>
            {activeHelperPay > 0 && (
              <div>
                <div className="text-red-400 font-mono font-bold">-${activeHelperPay.toFixed(2)}</div>
                <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">Helper Pay</div>
              </div>
            )}
            <div>
              <div className="text-gray-400 font-mono font-bold">{activeBreakdown.jobCount}</div>
              <div className="text-gray-600 text-xs font-bold uppercase tracking-wider">Paid Jobs</div>
            </div>
          </div>
        )}
      </div>

      {/* Filters + Add Job */}
      <div className="flex flex-wrap gap-3 mb-6 items-center">
        <ClearableSearch
          value={search}
          onChange={setSearch}
          placeholder="Search customer, vehicle, phone…"
          wrapClassName="flex-1 min-w-48"
          className="bg-gray-900 border border-gray-700 text-white px-3 py-2 text-sm focus:border-red-600 outline-none"
        />
        {refreshing && (
          <span className="text-gray-600 text-xs font-bold uppercase tracking-widest flex items-center gap-1.5 flex-shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-yellow-600 animate-pulse" /> Updating…
          </span>
        )}
        <button
          onClick={() => setShowPrePI(true)}
          className="bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold uppercase tracking-widest px-4 py-2 transition-colors flex items-center gap-1.5 flex-shrink-0"
        >
          <span className="text-base leading-none">🔍</span> PrePI
        </button>
        <button
          onClick={() => setShowExternalLead(true)}
          className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold uppercase tracking-widest px-4 py-2 transition-colors flex items-center gap-1.5 flex-shrink-0"
        >
          <span className="text-base leading-none">🔗</span> External Lead
        </button>
        <button
          onClick={() => setShowDuplicates(true)}
          className="bg-gray-800 hover:bg-gray-700 border border-gray-700 hover:border-gray-600 text-white text-xs font-bold uppercase tracking-widest px-4 py-2 transition-colors flex items-center gap-1.5 flex-shrink-0"
        >
          <span className="text-base leading-none">🧬</span> Duplicates
        </button>
        <button
          onClick={() => setShowTbd(true)}
          className="bg-gray-800 hover:bg-gray-700 border border-gray-700 hover:border-gray-600 text-white text-xs font-bold uppercase tracking-widest px-4 py-2 transition-colors flex items-center gap-1.5 flex-shrink-0"
        >
          <span className="text-base leading-none">🗓️</span> TBD{jobs.some(j => j.dateTbd) ? ` (${jobs.filter(j => j.dateTbd).length})` : ''}
        </button>
        <div className="flex flex-wrap gap-1.5">
          {(['ALL', ...JOB_PIPELINE] as const).map(s => (
            <button key={s} onClick={() => setFilterStatus(s)}
              className={`text-xs font-bold uppercase tracking-wider px-3 py-1.5 border transition-colors ${
                filterStatus === s ? 'bg-red-600 border-red-600 text-white' : 'border-gray-700 text-gray-500 hover:border-red-600 hover:text-white'
              }`}>
              {s === 'ALL' ? 'All' : STATUS_CONFIG[s].label}
            </button>
          ))}
          <button onClick={() => setFilterStatus('CANCELLED')}
            className={`text-xs font-bold uppercase tracking-wider px-3 py-1.5 border transition-colors ${
              filterStatus === 'CANCELLED' ? 'bg-gray-600 border-gray-600 text-white' : 'border-gray-800 text-gray-600 hover:border-gray-500 hover:text-gray-300'
            }`}>
            Cancelled
          </button>
        </div>
      </div>

      {loading && <div className="text-center py-16 text-gray-600 font-bold uppercase tracking-wider text-sm">Loading jobs…</div>}

      {!loading && loadError && (
        <div className="text-center py-16 px-6 text-red-400 text-sm">{loadError}</div>
      )}

      {!loading && !loadError && filtered.length === 0 && (
        <div className="text-center py-16 text-gray-700 font-bold uppercase tracking-wider text-sm">No jobs found</div>
      )}

      {/* Job list */}
      <div className="space-y-2">
        {filtered.map((job, i) => {
          const header = i === 0 || jobGroup(filtered[i - 1]) !== jobGroup(job);
          const dateStr = new Date(job.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
          const isOverdue = !job.dateTbd && job.date < today && job.jobStatus !== 'PAID' && job.jobStatus !== 'CANCELLED';
          return (
            <Fragment key={job.id}>
            {header && (
              <div className={`${i ? 'pt-4' : ''} text-xs font-bold uppercase tracking-wider ${job.jobStatus === 'ESTIMATE_SENT' ? 'text-yellow-400' : job.date === today ? 'text-red-400' : 'text-gray-400'}`}>
                {groupLabel(job)}{!job.dateTbd && job.jobStatus !== 'ESTIMATE_SENT' && job.date === today ? ' · Today' : ''}
              </div>
            )}
            <button
              onClick={() => openJob(job)}
              className={`w-full text-left bg-gray-900 border p-4 flex items-center justify-between gap-4 hover:border-red-600/50 transition-all ${
                isOverdue ? 'border-yellow-900/50' : 'border-gray-800'
              }`}
            >
              <div className="flex items-center gap-4 flex-1 min-w-0">
                <div className="min-w-0 max-w-[16rem]">
                  <div className="text-white font-bold text-sm truncate">{job.fname} {job.lname}</div>
                  <div className="text-gray-500 text-xs truncate">{job.vehicle}</div>
                  {job.fleetId && <div className="mt-1 inline-block text-xs font-bold uppercase tracking-wider px-1.5 py-0.5 border border-sky-700 text-sky-300">{job.fleetNumber ? `Fleet #${job.fleetNumber}` : 'Fleet'}{job.fleetUnit ? ` · #${job.fleetUnit}` : ''}</div>}
                </div>
                <div className="hidden sm:block text-gray-600 text-xs">
                  <div>{resolveServiceName(job.service, job.notes)}</div>
                  <div>{job.dateTbd ? 'Date TBD' : `${dateStr} · ${job.time}`}</div>
                </div>
                {job.estimateAmount && (
                  <div className="hidden md:block text-gray-500 text-sm font-mono">
                    ${(job.estimateAmount + (job.taxAmount ?? (job.lineItems?.length ? taxFromItems(job.lineItems) : calcTax(job.estimateAmount)))).toFixed(2)}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {job.dateTbd && <span className="text-indigo-400 text-xs font-bold uppercase bg-indigo-900/20 px-2 py-0.5">TBD</span>}
                {job.service === 'other' && <span className="text-purple-400 text-xs font-bold uppercase bg-purple-900/30 px-2 py-0.5">Inquiry</span>}
                {job.service === 'quote' && <span className="text-blue-400 text-xs font-bold uppercase bg-blue-900/30 px-2 py-0.5">Quick Quote</span>}
                {job.status === 'pending' && <span className="text-amber-400 text-xs font-bold uppercase bg-amber-900/30 px-2 py-0.5">No Card</span>}
                {isOverdue && <span className="text-yellow-600 text-xs font-bold uppercase">Overdue</span>}
                {mileageJobIds.has(job.id) && <span className="text-emerald-500 text-xs font-bold uppercase bg-emerald-900/20 px-2 py-0.5" title="Trip mileage logged">🚗 Mi</span>}
                <StatusBadge status={job.jobStatus} />
              </div>
            </button>
            </Fragment>
          );
        })}
      </div>

      </div>

      {selected && (
        <JobDetailPanel
          job={selected}
          onClose={() => { setSelected(null); loadMileageJobIds(); }}
          onJobUpdate={handleJobUpdate}
          allJobs={jobs}
          onSelectJob={setSelected}
        />
      )}

      {showPrePI && (
        <PrePIModal onClose={() => setShowPrePI(false)} onNewEstimate={() => { setShowPrePI(false); setShowPPIEstimate(true); }} />
      )}
      {showPPIEstimate && (
        <ExternalLeadModal
          inspection
          onClose={() => setShowPPIEstimate(false)}
          onAdded={job => { setJobs(prev => [job, ...prev]); }}
          jobs={jobs}
        />
      )}
      {showExternalLead && (
        <ExternalLeadModal
          onClose={() => setShowExternalLead(false)}
          onAdded={job => { setJobs(prev => [job, ...prev]); }}
          jobs={jobs}
        />
      )}
      {showDuplicates && (
        <DuplicateCustomersModal
          onClose={() => setShowDuplicates(false)}
          jobs={jobs}
          onMerged={(keepId, mergeId) => {
            // Bookings that belonged to the merged-away customer now belong
            // to the keeper — reflect that locally so the Customer File and
            // job history stay correct without waiting on a full refetch.
            setJobs(prev => prev.map(j => j.customerId === mergeId ? { ...j, customerId: keepId } : j));
          }}
        />
      )}
      {showTbd && (
        <TbdJobsModal
          onClose={() => setShowTbd(false)}
          jobs={jobs}
          onSelectJob={j => { setShowTbd(false); setSelected(j); }}
        />
      )}
    </div>
  );
}

// ── INVOICE / RECEIPT PAGE (customer-facing) ──────────────────────────────────

// ── SELF-SERVE PAYMENT FORM (invoice page, post-decline) ─────────────────────

function SelfPayForm({ job, onPaid }: { job: Job; onPaid: (updated: Job) => void }) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [stripe, setStripe] = useState<any>(null);
  const [card, setCard] = useState<any>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardComplete, setCardComplete] = useState(false);
  const [paying, setPaying] = useState(false);
  const [done, setDone] = useState(false);
  const amount = job.invoiceAmount ?? job.estimateAmount ?? 0;
  const amountPaidSoFar = job.amountPaid || 0;
  // Must match what InvoicePage shows as "Total Due" exactly — that figure
  // uses job.taxAmount (tax on taxable line items only, e.g. excluding the
  // Mobile Service Fee), NOT a flat rate on the whole subtotal. calcTax/
  // calcTotal apply the rate to everything, which overcharges whenever any
  // line item is tax-exempt — that mismatch is exactly what showed up as
  // "Total Due $303.91" vs. "Pay $306.26" on the same invoice.
  const actualTax = job.taxAmount ?? (job.lineItems?.length ? taxFromItems(job.lineItems) : calcTax(amount));
  const totalDue = Math.round((amount + actualTax) * 100) / 100;
  const balanceDue = Math.max(0, Math.round((totalDue - amountPaidSoFar) * 100) / 100);

  useEffect(() => {
    if (!STRIPE_PK) return;
    loadStripe(STRIPE_PK).then(setStripe);
  }, []);

  useEffect(() => {
    if (!stripe || !mountRef.current) return;
    const elements = stripe.elements({
      appearance: {
        theme: 'night',
        variables: {
          colorPrimary: '#dc2626',
          colorBackground: '#111827',
          colorText: '#ffffff',
          colorDanger: '#ef4444',
          borderRadius: '0px',
        },
      },
    });
    const cardEl = elements.create('card', {
      style: {
        base: { fontSize: '14px', color: '#fff', '::placeholder': { color: '#6b7280' } },
        invalid: { color: '#ef4444' },
      },
    });
    cardEl.mount(mountRef.current);
    cardEl.on('change', (e: any) => {
      setCardError(e.error?.message ?? null);
      setCardComplete(e.complete);
    });
    setCard(cardEl);
    return () => cardEl.destroy();
  }, [stripe]);

  async function handlePay() {
    if (!stripe || !card || !cardComplete) return;
    setPaying(true);
    setCardError(null);
    try {
      // Tokenize new card
      const { token, error } = await stripe.createToken(card, { name: `${job.fname} ${job.lname}` });
      if (error) { setCardError(error.message); setPaying(false); return; }

      // Save new card → creates/updates Stripe customer
      const saveRes = await fetch('/save-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token.id, bookingId: job.id, name: `${job.fname} ${job.lname}`, email: job.email }),
      });
      const saveData = await saveRes.json() as any;
      if (saveData.error) throw new Error(saveData.error);

      // Charge the new card — only the remaining balance, in case a partial
      // payment (e.g. cash from a family friend) was already recorded against
      // this invoice. Uses the public /customer-charge endpoint (not
      // /admin-charge) since this runs in the customer's own browser, which
      // has no Cloudflare Access session — that endpoint would 401 otherwise.
      const chargeRes = await fetch('/customer-charge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: saveData.customerId,
          amountCents: Math.round(balanceDue * 100),
          subtotal: amount,
          taxAmount: actualTax,
          description: `GID Garage — ${job.service} — ${job.vehicle}`,
          bookingId: job.id,
        }),
      });
      const chargeData = await chargeRes.json() as any;
      if (!chargeRes.ok && chargeData.error !== 'already_paid') throw new Error(chargeData.error ?? `HTTP ${chargeRes.status}`);

      // customer-charge.js already wrote the DB update, payment event, and
      // receipt email server-side — no further Access-gated calls needed here.
      const updated: Job = {
        ...job,
        invoiceAmount: amount,
        taxAmount: actualTax,
        stripeTransactionId: chargeData.chargeId,
        paidAt: new Date().toISOString(),
        jobStatus: 'PAID' as JobStatus,
        status: 'completed',
        amountPaid: chargeData.amountPaid ?? totalDue,
        payments: chargeData.payments ?? job.payments,
      };
      setDone(true);
      onPaid(updated);
    } catch (e: any) {
      await reportError(e, { source: 'SelfPayForm.handlePay', jobId: job.id, amount: balanceDue });
      // Card messages ("Your card was declined.") pass through; technical text
      // (HTTP 502, JSON, "charged but booking update failed") gets a plain one.
      // The raw error is still reported above.
      const raw = String(e?.message ?? '');
      const readable = raw && raw.length < 160 && !/HTTP \d|[{}<]|fetch|supabase|booking update|network/i.test(raw);
      setCardError(readable ? raw : "Something went wrong processing your payment. Please call or text (480)-757-0476 before trying again so you aren't charged twice.");
    }
    setPaying(false);
  }

  if (done) return (
    <div className="mt-6 bg-emerald-900/20 border border-emerald-800 p-6 text-center">
      <div className="text-3xl mb-2">✓</div>
      <div className="text-emerald-400 font-bold text-sm uppercase tracking-widest mb-1">Payment Successful</div>
      <div className="text-gray-400 text-sm">A receipt has been sent to {job.email}.</div>
    </div>
  );

  return (
    <div className="mt-6 bg-white/5 border border-white/10 p-6">
      <div className="text-white text-sm font-bold uppercase tracking-widest mb-1">Pay with a New Card</div>
      <div className="text-gray-500 text-xs mb-4">
        {amountPaidSoFar > 0
          ? `Enter your card details to pay the remaining balance of $${balanceDue.toFixed(2)} ($${amountPaidSoFar.toFixed(2)} already received).`
          : 'Enter your card details below to complete payment securely.'}
      </div>
      <div ref={mountRef} className="bg-gray-900 border border-gray-700 px-3 py-3 mb-3" />
      {cardError && <div className="text-red-400 text-xs mb-3">{cardError}</div>}
      <button
        onClick={handlePay}
        disabled={!cardComplete || paying}
        className="w-full bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white text-sm font-bold uppercase tracking-widest py-3 transition-colors"
      >
        {paying ? 'Processing…' : `Pay $${balanceDue.toFixed(2)}`}
      </button>
      <div className="text-gray-700 text-xs text-center mt-2">🔒 Secured by Stripe</div>
    </div>
  );
}

export function InvoicePage() {
  useGlobalErrorReporting({ page: 'public-invoice' });
  const params = new URLSearchParams(window.location.search);
  const jobId = params.get('id');
  const showPayForm = params.get('action') === 'pay';
  const [job, setJob] = useState<Job | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const viewer = useDocViewer({ history: false });

  useEffect(() => {
    if (!jobId) { setNotFound(true); setLoading(false); return; }
    getJobByIdPublic(jobId).then(j => {
      if (!j) setNotFound(true);
      else setJob(j);
      setLoading(false);
    });
  }, [jobId]);

  function handlePaid(updated: Job) { setJob(updated); }

  if (loading) return (
    <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center">
      <div className="text-gray-600 text-sm font-bold uppercase tracking-widest">Loading…</div>
    </div>
  );

  if (notFound || !job) return (
    <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center px-4">
      <div className="text-center">
        <div className="text-4xl mb-4">⚠️</div>
        <h1 className="text-white text-2xl font-black mb-3">Invoice Not Found</h1>
        <div className="text-gray-500 text-sm mb-6">This link may be invalid. Please call us.</div>
        <a href="tel:4807570476" className="inline-block bg-red-600 text-white text-xs font-bold uppercase tracking-widest px-8 py-4">Call 480-757-0476</a>
      </div>
    </div>
  );

  if (isCancelled(job) && job.jobStatus !== 'PAID') return (
    <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center px-4">
      <CancelledJobNotice what="Invoice" />
    </div>
  );

  const isPaid = job.jobStatus === 'PAID';
  const amount = job.invoiceAmount ?? job.estimateAmount;
  const totalDue = (amount || 0) + (job.taxAmount || 0);
  const isPartiallyPaid = !isPaid && (job.amountPaid || 0) > 0;
  const balanceDue = Math.max(0, Math.round((totalDue - (job.amountPaid || 0)) * 100) / 100);
  const serviceDateStr = new Date(job.date + 'T12:00:00').toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  });
  const paidDateStr = job.paidAt
    ? new Date(job.paidAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' })
    : null;
  const invoiceNumber = job.id.startsWith('GID-') ? job.id : `GID-${job.id.slice(0, 8).toUpperCase()}`;

  return (
    <div className="min-h-screen bg-[#0f0f0f] py-12 px-4 print:py-0 print:px-0 print:min-h-0">
      <style>{`@media print { ${PRINT_DOC_STYLES} }`}</style>
      <div className="max-w-lg mx-auto print-full print-doc">

        {/* Banner — screen only; print gets the clean letterhead below instead */}
        <div className="mb-6 no-print">
          <a href="/">
            <img src={img('banner.PNG')} alt="GID Garage" className="w-full h-auto block" />
          </a>
          <div className="flex justify-end mt-3">
            {isPaid
              ? <span className="inline-block bg-emerald-900/40 border border-emerald-700 text-emerald-400 text-xs font-bold uppercase tracking-widest px-3 py-1.5">✓ Paid</span>
              : isPartiallyPaid
              ? <span className="inline-block bg-yellow-900/40 border border-yellow-700 text-yellow-400 text-xs font-bold uppercase tracking-widest px-3 py-1.5">Partial Payment Received</span>
              : <span className="inline-block bg-yellow-900/40 border border-yellow-700 text-yellow-400 text-xs font-bold uppercase tracking-widest px-3 py-1.5">Amount Due</span>
            }
          </div>
        </div>

        {/* ── Clean print letterhead — this is the ONLY thing that shows when
            printed/saved as PDF; the dark on-screen card below is hidden in
            print via no-print. Styled after a plain professional invoice
            layout: logo + company block, bill-to/invoice meta, itemized
            table, totals, terms. */}
        <div className="hidden print:block text-sm leading-snug">
          <div className="flex items-start justify-between mb-3">
            <div>
              <img src={`${img('download.png')}?v=2`} alt="GID Garage" style={{ width: 190, height: 'auto', objectFit: 'contain' }} className="mb-2" />
              <div className="whitespace-nowrap">
                <div className="flex gap-3"><span className="font-bold">Invoice:</span><span>{invoiceNumber}</span></div>
                <div className="flex gap-3"><span className="font-bold">Invoice Date:</span><span>{serviceDateStr}</span></div>
                {isPaid && paidDateStr && (
                  <div className="flex gap-3"><span className="font-bold">Date Paid:</span><span>{paidDateStr}</span></div>
                )}
                <div className="flex gap-3">
                  <span className="font-bold">Status:</span>
                  <span>{isPaid ? 'Paid' : isPartiallyPaid ? 'Partially Paid' : 'Due'}</span>
                </div>
              </div>
            </div>
            <div className="text-right text-xs leading-snug pt-1">
              <div className="font-bold text-sm">GID Garage</div>
              <div>Flagstaff, AZ</div>
              <div>Phone: 480-757-0476</div>
              <div>Website: gidgarage.com</div>
            </div>
          </div>
          <div className="border-t border-gray-300" />

          <div className="flex items-start justify-between mt-3 mb-3">
            <div>
              <div className="font-bold text-sm uppercase tracking-wide mb-1">Bill To:</div>
              <div className="text-sm">{job.fname} {job.lname}</div>
              {job.phone && <div className="text-sm">{fmtPhone(job.phone)}</div>}
              {job.serviceAddress && <div className="text-sm">{job.serviceAddress}</div>}
            </div>
            <div className="text-right text-sm max-w-[55%] break-words">
              <div className="font-bold text-sm uppercase tracking-wide mb-1">Vehicle Details</div>
              <div>{job.vehicle}</div>
              {job.vin && <div className="text-sm">VIN: {job.vin}</div>}
              {job.mileage && <div className="text-sm">{fmtMileage(job.mileage)} mi</div>}
            </div>
          </div>

          {/* Line items table */}
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-t border-b border-gray-300">
                <th className="text-left font-bold uppercase text-xs tracking-wide py-1.5">Description</th>
                <th className="text-center font-bold uppercase text-xs tracking-wide py-1.5 px-2">Qty</th>
                <th className="text-right font-bold uppercase text-xs tracking-wide py-1.5">Amount</th>
              </tr>
            </thead>
            <tbody>
              {job.lineItems?.map(item => (
                <tr key={item.id} className="border-b border-gray-200">
                  <td className="py-1.5 pr-3 align-top">{lineText(item)}</td>
                  <td className="py-1.5 px-2 text-center align-top">{item.type === 'labor' ? 1 : lineQty(item)}</td>
                  <td className="py-1.5 text-right align-top whitespace-nowrap">
                    {item.amount === 0 ? 'FREE' : (item.amount < 0 ? `-$${Math.abs(item.amount).toFixed(2)}` : `$${item.amount.toFixed(2)}`)}
                  </td>
                </tr>
              ))}
              {isPaid && job.adjustmentAmount != null && Math.abs(job.adjustmentAmount) > 0.01 && (
                <tr className="border-b border-gray-200">
                  <td className="py-1.5 pr-3 italic">Price Adjustment{job.adjustmentReason ? ` — ${job.adjustmentReason}` : ''}</td>
                  <td className="py-1.5 text-right whitespace-nowrap">
                    {job.adjustmentAmount < 0 ? '-' : '+'}${Math.abs(job.adjustmentAmount).toFixed(2)}
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          {job.estimateNotes && (
            <div className="text-sm text-gray-700 mt-2"><div className="font-bold">Scope of Work:</div><div className="whitespace-pre-wrap">{job.estimateNotes}</div></div>
          )}

          {/* Totals */}
          <div className="flex justify-end mt-3">
            <div className="w-64 text-sm">
              <div className="flex justify-between py-1"><span>Subtotal</span><span>${amount?.toFixed(2)}</span></div>
              <div className="flex justify-between py-1 border-b border-gray-300"><span>AZ TPT ({taxRatePercentLabel(job.taxRateSnapshot ?? TAX_RATE)}%)</span><span>${(job.taxAmount || 0).toFixed(2)}</span></div>
              {isPartiallyPaid && (
                <div className="flex justify-between py-1"><span>Amount Paid</span><span>-${(job.amountPaid || 0).toFixed(2)}</span></div>
              )}
              <div className="flex justify-between py-1.5 font-bold text-base">
                <span>{isPaid ? 'Total Paid' : isPartiallyPaid ? 'Balance Due' : 'Total Due'}</span>
                <span>${isPaid ? ((job.invoiceAmount || 0) + (job.taxAmount || 0)).toFixed(2) : isPartiallyPaid ? balanceDue.toFixed(2) : (amount ? ((amount) + (job.taxAmount || 0)).toFixed(2) : '0.00')}</span>
              </div>
            </div>
          </div>

          {job.payments?.length > 0 && (
            <div className="mt-3 border-t border-gray-300 pt-2">
              <div className="font-bold text-xs uppercase tracking-wide mb-1">Payments Received</div>
              {job.payments.map(p => (
                <div key={p.id} className="flex justify-between text-sm py-0.5">
                  <span>{p.method}{p.note ? ` — ${p.note}` : ''} · {new Date(p.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' })}</span>
                  <span>${p.amount.toFixed(2)}</span>
                </div>
              ))}
            </div>
          )}

          {/* Signed-off + technician notes */}
          {(job.customerAgreed || job.garageNotes) && (
            <div className="mt-4 border-t border-gray-300 pt-3">
              {job.customerAgreed && (
                <div className="text-sm flex items-baseline gap-2 flex-wrap">
                  <span>Estimate approved by</span>
                  <span className="text-xl leading-none" style={{ fontFamily: "'Dancing Script', cursive" }}>{job.customerSignature}</span>
                  <span>
                    {job.signedAt ? `on ${new Date(job.signedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' })}` : ''}.
                  </span>
                </div>
              )}
              {job.garageNotes && (
                <div className="text-sm mt-1"><div className="font-bold">Technician Notes:</div><div className="whitespace-pre-wrap">{job.garageNotes}</div></div>
              )}
            </div>
          )}
        </div>


        {/* Invoice card — screen only; print uses the letterhead above */}
        <div className="bg-white/5 border border-white/10 no-print">

          {/* Title row */}
          <div className="px-6 py-5 border-b border-white/10 flex items-center justify-between">
            <div>
              <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-0.5">{isPaid ? 'Receipt' : 'Invoice'}</div>
              <div className="text-white font-mono text-sm">{invoiceNumber}</div>
            </div>
            <div className="text-right">
              <div className={`text-3xl font-black ${isPaid ? 'text-emerald-400' : isPartiallyPaid ? 'text-yellow-400' : 'text-red-400'}`}>
                ${isPartiallyPaid ? balanceDue.toFixed(2) : ((amount || 0) + (job.taxAmount || 0)).toFixed(2)}
              </div>
              {isPartiallyPaid && (
                <div className="text-gray-600 text-xs mt-0.5">of ${totalDue.toFixed(2)} total</div>
              )}
            </div>
          </div>

          {/* Job details */}
          <div className="divide-y divide-white/10">
            {[
              ['Customer', `${job.fname} ${job.lname}`],
              ['Vehicle', job.vehicle],
              ...(job.vin ? [['VIN', job.vin]] : []),
              ...(job.mileage ? [['Mileage', `${fmtMileage(job.mileage)} mi`]] : []),
              ['Service Date', serviceDateStr],
              ...(isPaid && paidDateStr ? [['Date Paid', paidDateStr]] : []),
              ...(isPaid && job.stripeTransactionId ? [['Transaction ID', job.stripeTransactionId]] : []),
            ].map(([label, val]) => (
              <div key={label} className="flex justify-between px-6 py-3 gap-4">
                <span className="text-gray-500 text-xs font-bold uppercase tracking-wider flex-shrink-0">{label}</span>
                <span className={`text-sm text-right ${label === 'Transaction ID' || label === 'VIN' ? 'text-gray-400 font-mono text-xs break-all' : 'text-white'}`}>{val}</span>
              </div>
            ))}
          </div>

          {/* Line items */}
          {job.lineItems?.length > 0 && (
            <div className="border-t border-white/10">
              <div className="text-gray-600 text-xs font-bold uppercase tracking-widest px-6 py-2">Services</div>
              <div className="divide-y divide-white/5">
                <LineHead pad="px-6" />{job.lineItems.map(item => <LineRow key={item.id} item={item} pad="px-6 py-2.5" />)}
                {/* Price adjustment line — only shown on paid receipts when present */}
                {isPaid && job.adjustmentAmount != null && Math.abs(job.adjustmentAmount) > 0.01 && (
                  <div className="flex justify-between gap-3 px-6 py-2.5 bg-indigo-900/20">
                    <span className="text-indigo-300 text-sm italic flex-1 min-w-0 break-words">
                      Price Adjustment{job.adjustmentReason ? ` — ${job.adjustmentReason}` : ''}
                    </span>
                    <span className="text-indigo-300 text-sm font-mono font-bold flex-shrink-0 whitespace-nowrap">
                      {job.adjustmentAmount < 0 ? '-' : '+'}${Math.abs(job.adjustmentAmount).toFixed(2)}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Scope notes if present */}
          {job.estimateNotes && (
            <div className="px-6 py-4 border-t border-white/10">
              <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1.5">Scope of Work</div>
              <div className="text-gray-300 text-sm leading-relaxed whitespace-pre-wrap">{job.estimateNotes}</div>
            </div>
          )}

          {/* Amount row */}
          <div className="border-t border-white/10 page-break-avoid">
            <div className="flex justify-between px-6 py-3">
              <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">Subtotal</span>
              <span className="text-white text-sm font-mono">${amount?.toFixed(2)}</span>
            </div>
            <div className="flex justify-between px-6 py-3 border-t border-white/5">
              <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">AZ TPT ({taxRatePercentLabel(job.taxRateSnapshot ?? TAX_RATE)}%)</span>
              <span className="text-white text-sm font-mono">${(job.taxAmount || 0).toFixed(2)}</span>
            </div>
            {isPartiallyPaid && (
              <div className="flex justify-between px-6 py-3 border-t border-white/5">
                <span className="text-emerald-400 text-xs font-bold uppercase tracking-wider">Amount Paid</span>
                <span className="text-emerald-400 text-sm font-mono">-${(job.amountPaid || 0).toFixed(2)}</span>
              </div>
            )}
            <div className={`px-6 py-6 border-t border-white/10 flex items-center justify-between page-break-avoid ${isPaid ? 'bg-emerald-900/10' : isPartiallyPaid ? 'bg-yellow-900/10' : 'bg-red-900/10'}`}>
              <span className="text-white font-bold uppercase tracking-wider text-sm">{isPaid ? 'Total Paid' : isPartiallyPaid ? 'Balance Due' : 'Total Due'}</span>
              <span className={`text-3xl font-black ${isPaid ? 'text-emerald-400' : isPartiallyPaid ? 'text-yellow-400' : 'text-red-400'}`}>
                ${isPaid ? ((job.invoiceAmount || 0) + (job.taxAmount || 0)).toFixed(2) : isPartiallyPaid ? balanceDue.toFixed(2) : (amount ? ((amount) + (job.taxAmount || 0)).toFixed(2) : '0.00')}
              </span>
            </div>
          </div>

          {/* Payments received — shown whenever any payment (full or partial) has been recorded */}
          {job.payments?.length > 0 && (
            <div className="border-t border-white/10 px-6 py-4">
              <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-2">Payments Received</div>
              <div className="space-y-1.5">
                {job.payments.map(p => (
                  <div key={p.id} className="flex justify-between text-sm gap-3">
                    <span className="text-gray-400">
                      {p.method}{p.note ? ` — ${p.note}` : ''}
                      <span className="text-gray-600"> · {new Date(p.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' })}</span>
                      {p.stripeId && <span className="block text-gray-600 font-mono text-xs break-all">{p.stripeId}</span>}
                    </span>
                    <span className="text-emerald-400 font-mono flex-shrink-0">${p.amount.toFixed(2)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Signed disclaimer — screen only; folded into the print letterhead's Vehicle Details */}
        {job.customerAgreed && (
          <div className="mt-4 px-4 py-3 border border-white/10 bg-white/5 no-print">
            <div className="text-gray-600 text-xs flex items-baseline gap-2 flex-wrap">
              <span>Estimate approved by</span>
              <span className="text-lg leading-none text-gray-300" style={{ fontFamily: "'Dancing Script', cursive" }}>{job.customerSignature}</span>
              <span>
                {job.signedAt ? `on ${new Date(job.signedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' })}` : ''}.
              </span>
            </div>
          </div>
        )}

        {/* Garage notes if present — screen only; folded into the print letterhead's Vehicle Details */}
        {job.garageNotes && (
          <div className="mt-4 border border-white/10 bg-white/5 px-6 py-4 no-print">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1.5">Technician Notes</div>
            <div className="text-gray-300 text-sm leading-relaxed whitespace-pre-wrap">{job.garageNotes}</div>
          </div>
        )}

        {/* Job photos if present — printed too, since they're part of the
            documentation the customer is getting */}
        {job.jobPhotos?.length > 0 && (
          <div className="mt-4 border border-white/10 bg-white/5 px-6 py-4 page-break-avoid print:border-0 print:bg-transparent print:px-0">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Job Photos</div>
            <div className="space-y-3">
              {job.jobPhotos.map(photo => (
                <div key={photo.id} className="page-break-avoid">
                  <button onClick={() => viewer.open({ url: photo.url || photo.dataUrl || '', name: photo.note || 'Job photo' })}
                    className="block w-full no-print">
                    <img src={photo.url || photo.dataUrl} alt="Job photo" className="w-full max-h-64 object-cover cursor-pointer" />
                  </button>
                  <img src={photo.url || photo.dataUrl} alt="Job photo" className="hidden print:block w-full max-h-64 object-cover" />
                  {photo.note && <div className="text-gray-400 text-xs mt-1">{photo.note}</div>}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Job videos if present — can't render on paper, hidden when printing */}
        {job.jobVideos?.some(v => !isJobLink(v)) && (
          <div className="mt-4 border border-white/10 bg-white/5 px-6 py-4 no-print">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Job Videos</div>
            <div className="space-y-3">
              {job.jobVideos.filter(v => !isJobLink(v)).map(video => (
                <div key={video.id}>
                  <video src={video.url} controls className="w-full max-h-64 bg-black" />
                  {video.note && <div className="text-gray-400 text-xs mt-1">{video.note}</div>}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Links the owner added under Videos, after the videos */}
        {job.jobVideos?.some(isJobLink) && (
          <div className="mt-4 border border-white/10 bg-white/5 px-6 py-4 no-print">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Links</div>
            <div className="space-y-2">
              {job.jobVideos.filter(isJobLink).map(link => (
                <a key={link.id} href={link.url} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-2 border border-white/10 hover:border-indigo-500 px-4 py-3 transition-colors">
                  <span className="text-lg">🔗</span>
                  <span className="min-w-0">
                    <span className="block text-white text-sm font-bold break-words">{link.note}</span>
                    <span className="block text-indigo-400 text-xs underline truncate">{link.url}</span>
                  </span>
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Health scan reports — optional pre/post service scan documents */}
        {(job.preScan || job.postScan) && (
          <div className="mt-4 border border-white/10 bg-white/5 px-6 py-4 no-print">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Vehicle Health Scan Reports</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {job.preScan && (
                <a href={job.preScan.url} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-2 border border-white/10 hover:border-indigo-500 px-4 py-3 transition-colors">
                  <span className="text-lg">🔍</span>
                  <span>
                    <span className="block text-gray-400 text-xs font-bold uppercase tracking-wider">Pre-Service Scan</span>
                    <span className="block text-indigo-400 text-sm underline truncate max-w-[180px]">{job.preScan.name}</span>
                  </span>
                </a>
              )}
              {job.postScan && (
                <a href={job.postScan.url} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-2 border border-white/10 hover:border-indigo-500 px-4 py-3 transition-colors">
                  <span className="text-lg">✅</span>
                  <span>
                    <span className="block text-gray-400 text-xs font-bold uppercase tracking-wider">Post-Service Scan</span>
                    <span className="block text-indigo-400 text-sm underline truncate max-w-[180px]">{job.postScan.name}</span>
                  </span>
                </a>
              )}
            </div>
          </div>
        )}

        {/* External payment link (e.g. pay.bluevine.com) — admin-provided alternative to card-on-file */}
        {job.paymentLink && !isPaid && (
          <div className="mt-4 no-print">
            <a
              href={job.paymentLink}
              target="_blank"
              rel="noopener noreferrer"
              className="block text-center bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold uppercase tracking-widest px-6 py-4 transition-colors"
            >
              💳 Pay {isPartiallyPaid ? 'Balance' : 'Now'} — ${isPartiallyPaid ? balanceDue.toFixed(2) : totalDue.toFixed(2)}
            </a>
          </div>
        )}

        {/* Self-serve payment — only shown when customer arrives from decline email */}
        {showPayForm && job.jobStatus !== 'PAID' && (
          <SelfPayForm job={job} onPaid={handlePaid} />
        )}

        {/* Download / Save button */}
        <div className="mt-6 flex justify-center no-print">
          <button
            onClick={() => window.print()}
            className="border border-white/20 text-gray-400 hover:border-white hover:text-white text-xs font-bold uppercase tracking-widest px-8 py-3 transition-colors"
          >
            🖨 Save / Print Receipt
          </button>
        </div>

        <div className="mt-6 text-gray-500 text-xs leading-relaxed">{WARRANTY_SHORT}</div>

        {/* Review CTA — paid and unpaid invoices */}
        {job.id !== 'GID-1781742991286' && (
          <div className="mt-8 border border-white/10 bg-white/5 px-6 py-5 text-center no-print">
            <div className="text-gray-400 text-sm font-bold mb-1">How'd we do?</div>
            <div className="text-gray-600 text-xs mb-4">Your review helps other Flagstaff drivers find a shop they can trust.</div>
            <a
              href="https://g.page/r/CdERSypGqVdlEAI/review"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block border border-white/20 text-gray-300 hover:border-white hover:text-white text-xs font-bold uppercase tracking-widest px-6 py-3 transition-colors"
            >
              ⭐ Leave a Google Review
            </a>
          </div>
        )}

        <RecallCheck jobId={job.id} vin={job.vin} />

        {/* Next-visit recommendations — approve/decline + book (screen); clean list in print */}
        <NextVisitInvoice jobId={job.id} nextVisit={job.inspectionData?.nextVisit} />

        {/* Inspection Report — tire pressure, tread, DTC codes */}
        {job.inspectionData && (() => {
          const { tirePressure: tp = EMPTY_TIRES, tireTread: tt = EMPTY_TIRES, dtcCodes = [] } = job.inspectionData!;
          const hasPressure = Object.values(tp).some(v => v);
          const hasTread = Object.values(tt).some(v => v);
          const hasCodes = dtcCodes.length > 0;
          if (!hasPressure && !hasTread && !hasCodes) return null;

          const TireDisplay = ({ label, values, unit }: { label: string; values: TireReading; unit: string }) => (
            <div>
              <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">{label}</div>
              {/* Car outline graphic */}
              <div className="relative mx-auto mb-3" style={{ width: 200, height: 110 }}>
                <svg viewBox="0 0 200 110" width="200" height="110">
                  {/* Car body */}
                  <rect x="30" y="40" width="140" height="40" rx="6" fill="#1f2937" stroke="#374151" strokeWidth="1.5"/>
                  <rect x="55" y="20" width="90" height="25" rx="5" fill="#1f2937" stroke="#374151" strokeWidth="1.5"/>
                  {/* Wheels */}
                  <circle cx="58" cy="82" r="14" fill="#111" stroke="#4b5563" strokeWidth="2"/>
                  <circle cx="58" cy="82" r="7" fill="#1f2937"/>
                  <circle cx="142" cy="82" r="14" fill="#111" stroke="#4b5563" strokeWidth="2"/>
                  <circle cx="142" cy="82" r="7" fill="#1f2937"/>
                  {/* Windshield tint */}
                  <rect x="60" y="23" width="80" height="19" rx="3" fill="#1e3a5f" opacity="0.6"/>
                  {/* Arrow: Front label */}
                  <text x="100" y="13" textAnchor="middle" fill="#6b7280" fontSize="8" fontWeight="bold">FRONT</text>
                </svg>
                {/* FL */}
                <div className="absolute text-center" style={{ top: 48, left: 2 }}>
                  <div className="text-xs text-gray-600 font-bold">FL</div>
                  <div className="text-xs font-mono font-bold text-white">{values.fl || '—'}</div>
                </div>
                {/* FR */}
                <div className="absolute text-center" style={{ top: 48, right: 2 }}>
                  <div className="text-xs text-gray-600 font-bold">FR</div>
                  <div className="text-xs font-mono font-bold text-white">{values.fr || '—'}</div>
                </div>
                {/* RL */}
                <div className="absolute text-center" style={{ bottom: 0, left: 2 }}>
                  <div className="text-xs text-gray-600 font-bold">RL</div>
                  <div className="text-xs font-mono font-bold text-white">{values.rl || '—'}</div>
                </div>
                {/* RR */}
                <div className="absolute text-center" style={{ bottom: 0, right: 2 }}>
                  <div className="text-xs text-gray-600 font-bold">RR</div>
                  <div className="text-xs font-mono font-bold text-white">{values.rr || '—'}</div>
                </div>
              </div>
              <div className="text-gray-700 text-xs text-center">{unit}</div>
            </div>
          );

          return (
            <div className="mt-6 border border-white/10 bg-white/5">
              <div className="px-6 py-4 border-b border-white/10">
                <div className="text-gray-400 text-xs font-bold uppercase tracking-widest">🔍 Vehicle Inspection Report</div>
              </div>
              <div className="px-6 py-5 space-y-8">
                {hasPressure && <TireDisplay label="Tire Pressure" values={tp} unit="PSI" />}
                {hasTread && <TireDisplay label="Tire Tread Depth" values={tt} unit={'32nds of an inch · 2/32" = replace, 4/32" = caution'} />}
                {hasCodes && (
                  <div>
                    <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Diagnostic Codes (DTC)</div>
                    <div className="space-y-4">
                      {dtcCodes.map(c => (
                        <div key={c.id} className="border border-white/10 bg-white/5 p-4">
                          <div className="text-red-400 text-sm font-mono font-bold mb-1">{c.code}</div>
                          {c.plan && <div className="text-gray-300 text-sm leading-relaxed">{c.plan}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        <div className="text-gray-700 text-xs text-center mt-8">GID Garage · Flagstaff, AZ · 480-757-0476 · gidgarage.com</div>
      </div>
      <DocViewerModal doc={viewer.doc} onClose={viewer.close} />
    </div>
  );
}


// /inspection?id= — the inspection only (linked from the invoice and from the
// next-visit job). Same look and print rules as the invoice.
export function InspectionPage() {
  const params = new URLSearchParams(window.location.search);
  const jobId = params.get('id');
  const [job, setJob] = useState<Job | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'missing'>('loading');
  useEffect(() => {
    if (!jobId) { setState('missing'); return; }
    getJobByIdPublic(jobId).then(j => { setJob(j); setState(j ? 'ok' : 'missing'); }, () => setState('missing'));
  }, [jobId]);
  if (state === 'loading') return <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center text-gray-500 text-sm">Loading inspection…</div>;
  if (state === 'missing' || !job) return <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center text-gray-400 text-sm px-6 text-center">This inspection link isn't valid. Call or text 480-757-0476.</div>;
  const nv = job.inspectionData?.nextVisit;
  const checkedOn = nv?.updatedAt ? new Date(nv.updatedAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' }) : new Date(job.date + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  return (
    <div className="min-h-screen bg-[#0f0f0f] text-white py-8 px-4">
      <style>{`@media print { ${PRINT_DOC_STYLES} }`}</style>
      <div className="max-w-lg mx-auto print-full print-doc">
        <div className="mb-5">
          <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em]">GID Garage · Mobile Mechanic</div>
          <h1 className="text-2xl font-black tracking-tight mt-1">Vehicle Inspection</h1>
          <div className="text-gray-400 text-sm mt-1">{[job.fname, job.lname].filter(Boolean).join(' ')} · {job.vehicle}</div>
          {job.vin && <div className="text-gray-400 text-sm font-mono">VIN {job.vin}</div>}
          <div className="text-gray-500 text-xs mt-0.5">Checked {checkedOn}{job.mileage ? ` · ${fmtMileage(job.mileage)} mi` : ''}</div>
        </div>
        <div className="border border-white/10 bg-white/5 print:border-0 print:bg-transparent">
          <NextVisitReport nextVisit={nv} />
        </div>
        <div className="mt-6 flex justify-center gap-3 no-print">
          <button type="button" onClick={() => window.print()} className="border border-gray-700 text-gray-300 hover:text-white text-xs font-bold uppercase tracking-widest px-4 py-2">Print / Save PDF</button>
          <a href={`/invoice?id=${encodeURIComponent(job.id)}`} className="border border-gray-700 text-gray-300 hover:text-white text-xs font-bold uppercase tracking-widest px-4 py-2">Back to invoice</a>
        </div>
        <div className="text-gray-700 text-xs text-center mt-8">GID Garage · Flagstaff, AZ · 480-757-0476 · gidgarage.com</div>
      </div>
    </div>
  );
}

// Public estimate/invoice link for a job the owner cancelled: no signing, no paying.
function CancelledJobNotice({ what }: { what: string }) {
  return (
    <div className="text-center">
      <div className="text-4xl mb-4">🚫</div>
      <h1 className="text-white text-2xl font-black mb-3">This {what} Is No Longer Active</h1>
      <div className="text-gray-500 text-sm mb-6">This job was cancelled, so there's nothing to sign or pay here. If that's a mistake or you'd like to rebook, please call or text us.</div>
      <a href="tel:4807570476" className="inline-block bg-red-600 text-white text-xs font-bold uppercase tracking-widest px-8 py-4">Call 480-757-0476</a>
    </div>
  );
}

export function EstimatePage() {
  const params = new URLSearchParams(window.location.search);
  const jobId = params.get('id');
  // ?print=1 — used by the admin "Print / Save as PDF" button (Job Detail →
  // Open Doc) to land directly on the clean, print-ready signed summary and
  // fire the print dialog automatically, instead of trying to print the
  // nested admin modal in place (two nested position:fixed layers print
  // unreliably — browsers often drop the inner one). This page is a normal
  // top-level route, so its print styles apply cleanly every time.
  const autoPrint = params.get('print') === '1';

  const [job, setJob] = useState<Job | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [damage, setDamage] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [signature, setSignature] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [alreadySigned, setAlreadySigned] = useState(false);
  const [viewOnly, setViewOnly] = useState(false);
  const [cancelled, setCancelled] = useState(false);

  useEffect(() => {
    if (!jobId) { setNotFound(true); setLoading(false); return; }
    getJobByIdPublic(jobId).then(j => {
      if (!j) { setNotFound(true); }
      // The owner's own print button (?print=1) still prints a cancelled job's paperwork.
      else if (isCancelled(j) && !autoPrint) { setCancelled(true); }
      else if (j.customerAgreed) {
        setAlreadySigned(true);
        setJob(j);
        if (autoPrint) setViewOnly(true);
      }
      else { setJob(j); }
      setLoading(false);
    });
  }, [jobId]);

  // Fire the print dialog once the signed summary has actually rendered.
  useEffect(() => {
    if (!autoPrint || !alreadySigned || !viewOnly || !job) return;
    const t = setTimeout(() => window.print(), 300);
    return () => clearTimeout(t);
  }, [autoPrint, alreadySigned, viewOnly, job]);

  async function handleSign() {
    if (!job || !agreed || !signature.trim()) return;
    setSubmitting(true);
    // Capture IP for electronic signature record
    let signerIp = '';
    // Capped at 3s: on a weak signal this lookup used to hang the Sign button.
    const ipAbort = new AbortController();
    const ipTimer = setTimeout(() => ipAbort.abort(), 3000);
    try {
      const res = await fetch('https://api.ipify.org?format=json', { signal: ipAbort.signal });
      const data = await res.json();
      signerIp = data.ip || '';
    } catch { /* non-critical */ }
    finally { clearTimeout(ipTimer); }
    try {
      await apiPost('sign', { id: job.id, signature: signature.trim(), damage, signerIp });
      setDone(true);
    } catch (err) {
      // Cancelled while the page was open: the server refuses the signature.
      if (String((err as Error)?.message).includes('cancelled')) { setJob(null); setCancelled(true); return; }
      console.error('Sign failed', err);
      alert('Something went wrong submitting. Please try again or call us at 480-757-0476.');
    } finally {
      setSubmitting(false);
    }
  }

  const dateStr = job ? new Date(job.date + 'T12:00:00').toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  }) : '';

  // Shared read-only estimate summary (job details, line items, scope notes,
  // terms) — used both while a customer is signing and in the view-only
  // mode reachable from the "Already Signed" screen. Keeping one copy avoids
  // the two views drifting apart.
  function EstimateSummary({ job }: { job: Job }) {
    return (
      <>
        {job.service === 'ppi' && (
          <div className="bg-white/5 border border-white/10 p-4">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1">What We Check</div>
            <div className="text-gray-400 text-sm mb-3">This pre-purchase inspection covers the following, as conditions and access allow:</div>
            <div className="space-y-2.5">
              {PPI_CHECKLIST_GROUPS.map(([category, items]) => (
                <div key={category}>
                  <div className="text-white text-sm font-bold">{category}</div>
                  <div className="text-gray-400 text-xs leading-relaxed">{items.join(' · ')}</div>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="bg-white/5 border border-white/10 divide-y divide-white/10">
          {[
            ['Name', `${job.fname} ${job.lname}`],
            ['Vehicle', job.vehicle],
            ...(job.vin ? [['VIN', job.vin]] : []),
            ...(job.mileage ? [['Mileage', `${fmtMileage(job.mileage)} mi`]] : []),
            ['Appointment', job.dateTbd ? "TBD — we'll confirm with you" : `${dateStr}${apptTimeLabel(job.time)}`],
          ].map(([label, val]) => (
            <div key={label} className="flex justify-between px-4 py-3">
              <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">{label}</span>
              <span className={`text-sm ${label === 'VIN' ? 'text-gray-300 font-mono text-xs break-all' : 'text-white'}`}>{val}</span>
            </div>
          ))}
          {/* Line items */}
          {job.lineItems?.length > 0 ? (
            <>
              <LineHead pad="px-4" />{job.lineItems.map(item => <LineRow key={item.id} item={item} pad="px-4 py-3" />)}
            </>
          ) : (
            <div className="flex justify-between px-4 py-3">
              <span className="text-gray-300 text-sm">{resolveServiceName(job.service, job.notes)}</span>
              <span className="text-white text-sm font-mono">${job.estimateAmount?.toFixed(2)}</span>
            </div>
          )}
          <div className="flex justify-between px-4 py-3 border-t border-white/10">
            <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">Subtotal</span>
            <span className="text-white text-sm font-mono">${job.estimateAmount?.toFixed(2)}</span>
          </div>
          <div className="flex justify-between px-4 py-3 border-t border-white/5">
            <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">AZ TPT ({taxRatePercentLabel(job.taxRateSnapshot ?? TAX_RATE)}%)</span>
            <span className="text-white text-sm font-mono">${taxFromItems(job.lineItems).toFixed(2)}</span>
          </div>
          <div className="flex justify-between px-4 py-4 border-t border-white/10">
            <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">Total</span>
            <span className="text-red-400 text-2xl font-black">${totalFromItems(job.estimateAmount || 0, job.lineItems).toFixed(2)}</span>
          </div>
        </div>

        <RecallCheck jobId={job.id} vin={job.vin} />

        {/* Scope notes */}
        {job.estimateNotes && (
          <div className="bg-white/5 border-l-4 border-l-red-600 px-4 py-3">
            <div className="text-gray-400 text-sm leading-relaxed whitespace-pre-wrap">{job.estimateNotes}</div>
          </div>
        )}

        {/* Terms */}
        <div className="bg-white/5 border border-white/10 p-4">
          <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Terms of Service</div>
          {/* Core terms — always visible */}
          <ul className="space-y-2 mb-3">
            {estimateTermsFor(job).core.map((t, i) => (
              <li key={i} className="text-gray-300 text-sm flex gap-2.5">
                <span className="text-red-600 font-bold flex-shrink-0 mt-0.5">✓</span> {t}
              </li>
            ))}
          </ul>
          {/* Extended terms — collapsible scrollable box */}
          <details className="group">
            <summary className="text-red-500 text-xs font-bold uppercase tracking-widest cursor-pointer select-none hover:text-red-400 transition-colors list-none flex items-center gap-1.5">
              <span className="group-open:hidden">▶ View all terms ({estimateTermsFor(job).extended.length} additional)</span>
              <span className="hidden group-open:inline">▼ Hide additional terms</span>
            </summary>
            <div
              className="mt-3 max-h-48 overflow-y-auto pr-1 space-y-2 scrollbar-thin"
              style={{ WebkitOverflowScrolling: 'touch', touchAction: 'pan-y' }}
            >
              {estimateTermsFor(job).extended.map((t, i) => (
                <div key={i} className="text-gray-400 text-xs flex gap-2 border-b border-white/5 pb-2 last:border-0">
                  <span className="text-gray-600 font-bold flex-shrink-0">{i + 1}.</span> {t}
                </div>
              ))}
              <div className="text-gray-600 text-xs text-center pt-1 pb-0.5">— End of terms —</div>
            </div>
          </details>
        </div>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-[#0f0f0f] flex items-start justify-center px-4 py-12 print:py-0" style={{ WebkitOverflowScrolling: 'touch' }}>
      <style>{`@media print { ${PRINT_DOC_STYLES} }`}</style>
      <div className="w-full max-w-lg print-full print-doc">
        <div className="mb-8 no-print">
          <a href="/">
            <img src={img('banner.PNG')} alt="GID Garage" className="w-full h-auto block" />
          </a>
        </div>
        <img src={img('banner.PNG')} alt="GID Garage" className="hidden print:block h-auto block mb-6 print-banner" />

        {loading && (
          <div className="text-center text-gray-600 text-sm font-bold uppercase tracking-widest">Loading estimate…</div>
        )}

        {notFound && (
          <div className="text-center">
            <div className="text-4xl mb-4">⚠️</div>
            <h1 className="text-white text-2xl font-black mb-3">Estimate Not Found</h1>
            <div className="text-gray-500 text-sm mb-6">This link may be expired or invalid. Please call us.</div>
            <a href="tel:4807570476" className="inline-block bg-red-600 text-white text-xs font-bold uppercase tracking-widest px-8 py-4">Call 480-757-0476</a>
          </div>
        )}

        {cancelled && <CancelledJobNotice what="Estimate" />}

        {alreadySigned && job && !done && !viewOnly && (
          <div className="text-center">
            <div className="text-4xl mb-4">✓</div>
            <h1 className="text-white text-2xl font-black mb-3">Already Signed</h1>
            <div className="text-gray-500 text-sm mb-6">{job.dateTbd ? "You've already approved this estimate. We'll be in touch to schedule a date." : `You've already approved this estimate. We'll see you on ${dateStr}${apptTimeLabel(job.time)}.`}</div>
            <button
              onClick={() => setViewOnly(true)}
              className="w-full bg-red-600 hover:bg-red-500 text-white font-black text-sm uppercase tracking-widest py-4 transition-colors"
            >
              View Estimate
            </button>
          </div>
        )}

        {/* Read-only view of a signed estimate — same details, but no way to
            edit line items, add pre-existing damage, or touch the signature. */}
        {alreadySigned && job && !done && viewOnly && (
          <div className="space-y-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-1">Signed Estimate</div>
                <h1 className="text-white text-3xl font-black tracking-tight">View Only</h1>
              </div>
              <button
                onClick={() => setViewOnly(false)}
                className="no-print flex-shrink-0 text-gray-500 hover:text-white text-xs font-bold uppercase tracking-wider border border-gray-700 hover:border-gray-500 px-3 py-2 transition-colors"
              >
                ← Back
              </button>
            </div>
            <EstimateSummary job={job} />

            {/* Signature block — mirrors the admin panel's "Estimate Signed" display */}
            <div className="bg-white/5 border border-white/10 p-4">
              <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-2">Signed By</div>
              <div className="text-white text-3xl leading-none" style={{ fontFamily: "'Dancing Script', cursive" }}>{job.customerSignature}</div>
              {job.signedAt && (
                <div className="text-gray-600 text-xs mt-1">
                  {new Date(job.signedAt).toLocaleString('en-US', { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Phoenix' })}
                </div>
              )}
            </div>

            <div className="text-gray-500 text-sm text-center">{job.dateTbd ? "Approved — we'll be in touch to schedule a date." : `Approved — we'll see you on ${dateStr}${apptTimeLabel(job.time)}.`}</div>
            <div className="text-gray-700 text-xs text-center">Questions? Call or text us at <strong className="text-gray-600">480-757-0476</strong></div>

            <button
              onClick={() => window.print()}
              className="no-print w-full border border-white/20 text-gray-400 hover:border-white hover:text-white text-xs font-bold uppercase tracking-widest py-3 mt-4 transition-colors"
            >
              🖨 Save / Print Estimate
            </button>
          </div>
        )}

        {done && (
          <div className="text-center">
            <div className="text-5xl mb-4">✅</div>
            <h1 className="text-white text-2xl font-black mb-3">You're All Set!</h1>
            <div className="text-gray-400 text-sm mb-2">Your estimate is approved and your appointment is confirmed.</div>
            <div className="text-gray-600 text-sm">{dateStr}{apptTimeLabel(job?.time ?? '')}</div>
            <div className="text-gray-700 text-xs mt-6">Questions? Call or text <strong className="text-gray-500">480-757-0476</strong></div>
          </div>
        )}

        {job && !alreadySigned && !done && !loading && !notFound && (
          <div className="space-y-6">
            <div>
              <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-1">Your Estimate</div>
              <h1 className="text-white text-3xl font-black tracking-tight">Review &amp; Approve</h1>
            </div>

            <EstimateSummary job={job} />

            {/* Pre-existing damage + signature — always available; approving only
                requires checking the box and typing a full name below. */}
            <div className="space-y-4">
              <div>
                <label className="text-gray-400 text-xs font-bold uppercase tracking-widest block mb-2">
                  Note any pre-existing damage <span className="text-gray-700 normal-case font-normal">(optional)</span>
                </label>
                <textarea
                  value={damage}
                  onChange={e => setDamage(e.target.value)}
                  rows={2}
                  placeholder="e.g. small dent on passenger door, cracked bumper…"
                  className="bg-white/5 border border-white/10 text-white px-3 py-2 text-sm w-full focus:border-red-600 outline-none resize-none placeholder-gray-700"
                />
              </div>

              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={e => setAgreed(e.target.checked)}
                  className="mt-1 accent-red-600 w-4 h-4 flex-shrink-0"
                />
                <span className="text-gray-300 text-sm">I have read and agree to the above terms, including the 30-day limited workmanship warranty terms and the photo, video, and audio consent, and authorize GID Garage to perform the described service at the quoted price. If a card on file was provided at booking, I authorize GID Garage to charge it upon job completion for the final agreed amount.</span>
              </label>

              <div>
                <label className="text-gray-400 text-xs font-bold uppercase tracking-widest block mb-2">Electronic Signature — Type Your Full Legal Name</label>
                <input
                  id="sig-input"
                  type="text"
                  value={signature}
                  onChange={e => setSignature(e.target.value)}
                  placeholder="Full legal name"
                  className="bg-white/10 border border-white/10 text-white px-3 py-3 text-sm w-full focus:border-red-600 outline-none placeholder-gray-700"
                />
                {/* Live cursive preview — shows the typed name rendered as a signature
                    so the customer sees what they're "signing" before submitting. */}
                <div className="border-b border-white/20 px-3 py-4 mt-3 min-h-[64px] flex items-end">
                  {signature.trim()
                    ? <div className="text-white text-3xl leading-none" style={{ fontFamily: "'Dancing Script', cursive" }}>{signature}</div>
                    : <div className="text-gray-700 text-xs">Your signature preview will appear here as you type</div>
                  }
                </div>
                <div className="text-gray-500 text-xs mt-1.5">By checking the box above and typing your name, you are providing an electronic signature legally binding under the Uniform Electronic Transactions Act (UETA).</div>
              </div>

              <button
                onClick={handleSign}
                disabled={!agreed || !signature.trim() || submitting}
                className="w-full bg-red-600 hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-black text-sm uppercase tracking-widest py-4 transition-colors"
              >
                {submitting ? 'Submitting…' : 'Approve Estimate'}
              </button>
            </div>

            <div className="text-gray-700 text-xs text-center">Questions before signing? Call or text us at <strong className="text-gray-600">480-757-0476</strong></div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── MILEAGE TRACKER ──────────────────────────────────────────────────────────
// Business drive-time log for the IRS mileage deduction. Own table
// (mileage_logs), independent of bookings — covers parts runs, bank trips,
// etc. too, not just job visits. Each entry locks in the rate that applied
// on its date, so past totals don't shift when the rate changes mid-year.

interface MileageEntry {
  id: string;
  date: string;
  miles: number;
  purpose: string;
  notes: string;
  rate_cents_per_mile: number;
}

// IRS mileage rates: shared/mileage.js (ratesForDate), also used by auto-mileage.
function todayStr() { return phoenixYmd(new Date()); }

const MILEAGE_PURPOSES = ['Job site visit', 'Parts run', 'Bank / supply run', 'Other'];

export function MileageTab() {
  const [entries, setEntries] = useState<MileageEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [year, setYear] = useState<number>(phoenixDateParts(new Date()).year);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<MileageEntry | null>(null);
  const [fDate, setFDate] = useState(todayStr());
  const [fMiles, setFMiles] = useState('');
  const [fPurpose, setFPurpose] = useState(MILEAGE_PURPOSES[0]);
  const [fDest, setFDest] = useState('');
  const [fNotes, setFNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [homeAddress, setHomeAddress] = useState('');
  const [homeInput, setHomeInput] = useState('');
  const [homeSaving, setHomeSaving] = useState(false);
  const [editingHome, setEditingHome] = useState(false);

  useEffect(() => {
    adminPost('get-home-address')
      .then((d: any) => { setHomeAddress(d?.homeAddress || ''); setHomeInput(d?.homeAddress || ''); })
      .catch(() => {});
  }, []);

  async function saveHome() {
    setHomeSaving(true);
    try {
      await adminPost('set-home-address', { homeAddress: homeInput.trim() });
      setHomeAddress(homeInput.trim());
      setEditingHome(false);
    } catch { toast('Home address not saved. Check signal and tap Save again.', 'error'); }
    setHomeSaving(false);
  }

  function load(y: number) {
    setLoading(true);
    adminPost('list-mileage', { year: y })
      .then((data: MileageEntry[]) => setEntries(data || []))
      .catch(() => setEntries([]))
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(year); }, [year]);

  function resetForm() {
    setEditing(null);
    setFDate(todayStr());
    setFMiles('');
    setFPurpose(MILEAGE_PURPOSES[0]);
    setFDest('');
    setFNotes('');
  }

  function openEdit(e: MileageEntry) {
    setEditing(e);
    setFDate(e.date);
    setFMiles(String(e.miles));
    const [p, ...rest] = (e.purpose || '').split(' — ');
    setFPurpose(MILEAGE_PURPOSES.includes(p) ? p : 'Other');
    setFDest(rest.join(' — '));
    setFNotes(e.notes || '');
    setShowForm(true);
  }

  async function save() {
    const miles = Number(fMiles);
    if (!fDate || !miles || miles <= 0) return;
    setSaving(true);
    const purpose = fDest.trim() ? `${fPurpose} — ${fDest.trim()}` : fPurpose;
    try {
      if (editing) {
        await adminPost('patch-mileage', { id: editing.id, fields: { date: fDate, miles, purpose, notes: fNotes } });
      } else {
        await adminPost('add-mileage', { row: { date: fDate, miles, purpose, notes: fNotes, rate_cents_per_mile: ratesForDate(fDate) } });
      }
      setShowForm(false);
      resetForm();
      load(year);
    } catch { toast('Trip not saved. Check signal and tap Save again.', 'error'); }
    setSaving(false);
  }

  async function remove(id: string, from: EventTarget) {
    if (!confirm('Delete this mileage entry?')) return;
    try { await adminPost('delete-mileage', { id }); collapseThen(from, () => load(year)); toast('Trip deleted'); } catch { toast('Trip not deleted. Check signal and try again.', 'error'); }
  }

  const totalMiles = entries.reduce((s, e) => s + Number(e.miles || 0), 0);
  const totalDeduction = entries.reduce((s, e) => s + Number(e.miles || 0) * (Number(e.rate_cents_per_mile || 0) / 100), 0);
  const nowPhx = phoenixDateParts(new Date());
  const thisMonth = nowPhx.month;
  const isCurrentYear = year === nowPhx.year;
  const mtdEntries = isCurrentYear ? entries.filter(e => Number(e.date.slice(5, 7)) === thisMonth) : [];
  const mtdMiles = mtdEntries.reduce((s, e) => s + Number(e.miles || 0), 0);
  const currentRate = ratesForDate(todayStr());

  const years = Array.from(new Set([nowPhx.year, nowPhx.year - 1, ...entries.map(e => Number(e.date.slice(0, 4)))])).sort((a, b) => b - a);

  return (
    <div>
      {/* Home base address — used to auto-calc round trip miles on each job */}
      <div className="border border-gray-800 bg-gray-900/30 px-3 py-2.5 mb-4 flex items-center gap-2">
        <span className="text-gray-500 text-xs font-bold uppercase tracking-wider flex-shrink-0">🏠 Home Base</span>
        {editingHome ? (
          <>
            <input type="text" value={homeInput} onChange={e => setHomeInput(e.target.value)} placeholder="Your home address, Flagstaff, AZ"
              className="flex-1 bg-black border border-gray-800 text-white text-xs px-2 py-1.5 outline-none focus:border-yellow-700" />
            <button aria-busy={!!homeSaving} onClick={saveHome} disabled={homeSaving || !homeInput.trim()}
              className="text-xs font-bold uppercase tracking-wider text-yellow-500 hover:text-yellow-400 disabled:opacity-40 flex-shrink-0">
              {homeSaving ? 'Saving…' : 'Save'}
            </button>
            <button onClick={() => { setEditingHome(false); setHomeInput(homeAddress); }}
              className="text-xs font-bold uppercase tracking-wider text-gray-500 hover:text-gray-300 flex-shrink-0">Cancel</button>
          </>
        ) : (
          <>
            <span className="flex-1 text-gray-300 text-xs truncate">{homeAddress || 'Not set'}</span>
            <button onClick={() => setEditingHome(true)}
              className="text-xs font-bold uppercase tracking-wider text-gray-500 hover:text-white flex-shrink-0">Edit</button>
          </>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-4 mb-6">
        {[
          ['YTD Miles', totalMiles.toLocaleString(), 'text-white'],
          ['YTD Deduction', `$${totalDeduction.toFixed(2)}`, 'text-emerald-400'],
          ['This Month', `${mtdMiles.toLocaleString()} mi`, 'text-blue-400'],
        ].map(([label, val, cls]) => (
          <div key={label as string} className="border border-gray-800 bg-gray-900/30 px-3 py-3 text-center">
            <div className={`text-xl font-black ${cls}`}>{val}</div>
            <div className="text-xs text-gray-500 uppercase tracking-wider mt-0.5">{label}</div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between mb-4">
        <select value={year} onChange={e => setYear(Number(e.target.value))}
          className="bg-black border border-gray-800 text-gray-300 text-xs font-bold uppercase tracking-wider px-3 py-2">
          {years.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
        <div className="flex items-center gap-3">
          <span className="text-xs text-gray-500 uppercase tracking-wider">Current IRS rate: {currentRate}¢/mi</span>
          <button onClick={() => { resetForm(); setShowForm(true); }}
            className="bg-red-600 hover:bg-red-500 text-white text-xs font-bold uppercase tracking-wider px-4 py-2 transition-colors">
            + Log Trip
          </button>
        </div>
      </div>

      {showForm && (
        <div className="border border-gray-800 bg-gray-900/40 p-4 mb-6 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Date</label>
              <input type="date" value={fDate} onChange={e => setFDate(e.target.value)}
                className="w-full bg-black border border-gray-800 text-white text-sm px-3 py-2" />
            </div>
            <div>
              <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Miles</label>
              <input type="text" inputMode="decimal" value={fMiles} onChange={e => setFMiles(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="24"
                className="w-full bg-black border border-gray-800 text-white text-sm px-3 py-2" />
            </div>
          </div>
          <div>
            <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Purpose</label>
            <select value={fPurpose} onChange={e => setFPurpose(e.target.value)}
              className="w-full bg-black border border-gray-800 text-white text-sm px-3 py-2">
              {MILEAGE_PURPOSES.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Destination / Job</label>
            <input type="text" value={fDest} onChange={e => setFDest(e.target.value)} placeholder="123 Main St, Flagstaff, AZ (or customer name)"
              className="w-full bg-black border border-gray-800 text-white text-sm px-3 py-2" />
          </div>
          <div>
            <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Notes (optional)</label>
            <input type="text" value={fNotes} onChange={e => setFNotes(e.target.value)}
              className="w-full bg-black border border-gray-800 text-white text-sm px-3 py-2" />
          </div>
          <div className="flex gap-2 pt-1">
            <button aria-busy={!!saving} onClick={save} disabled={saving}
              className="bg-red-600 hover:bg-red-500 text-white text-xs font-bold uppercase tracking-wider px-4 py-2 transition-colors disabled:opacity-40">
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Save Trip'}
            </button>
            <button onClick={() => { setShowForm(false); resetForm(); }}
              className="border border-gray-700 text-gray-400 hover:text-white text-xs font-bold uppercase tracking-wider px-4 py-2 transition-colors">
              Cancel
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="text-gray-500 text-sm text-center py-8">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="text-gray-500 text-sm text-center py-8">No trips logged for {year} yet.</div>
      ) : (
        <div className="divide-y divide-gray-800 border border-gray-800">
          {entries.map(e => (
            <div key={e.id} data-row className="flex items-center justify-between px-4 py-3 hover:bg-gray-900/30">
              <div className="min-w-0">
                <div className="text-white text-sm font-bold">{e.date} · {Number(e.miles).toLocaleString()} mi</div>
                <div className="text-gray-500 text-xs truncate">{e.purpose}{e.notes ? ` — ${e.notes}` : ''}</div>
              </div>
              <div className="flex items-center gap-3 flex-shrink-0">
                <span className="text-emerald-400 text-xs font-bold">${(Number(e.miles) * (Number(e.rate_cents_per_mile) / 100)).toFixed(2)}</span>
                <button onClick={() => openEdit(e)} className="text-gray-500 hover:text-white text-xs font-bold uppercase tracking-wider">Edit</button>
                <button onClick={ev => remove(e.id, ev.currentTarget)} className="text-gray-500 hover:text-red-500 text-xs font-bold uppercase tracking-wider">Del</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── BUSINESS HUB ─────────────────────────────────────────────────────────────

interface HubNote {
  id: string;
  content: string;
  createdAt: string;
}

interface HubCategory {
  id: string;
  icon: string;
  label: string;
  color: string; // tailwind text color
  border: string;
  bg: string;
}

const HUB_CATEGORIES: HubCategory[] = [
  { id: 'revenue',  icon: '📈', label: 'Revenue',             color: 'text-emerald-400', border: 'border-emerald-800', bg: 'bg-emerald-900/10' },
  { id: 'recovery', icon: '🛟', label: 'Recovery',            color: 'text-red-400',     border: 'border-red-800',    bg: 'bg-red-900/10'    },
  { id: 'taxes',    icon: '🧾', label: 'Taxes & TPT',        color: 'text-yellow-400',  border: 'border-yellow-800', bg: 'bg-yellow-900/10' },
  { id: 'ops',      icon: '⚙️', label: 'Operations',         color: 'text-blue-400',    border: 'border-blue-800',   bg: 'bg-blue-900/10'   },
  { id: 'legal',    icon: '⚖️', label: 'Legal & Licensing',  color: 'text-purple-400',  border: 'border-purple-800', bg: 'bg-purple-900/10' },
  { id: 'nextvisit', icon: '✅', label: 'Next-Visit Checklist', color: 'text-emerald-400', border: 'border-emerald-800', bg: 'bg-emerald-900/10' },
  { id: 'vocabulary', icon: '🧠', label: 'Jarvis Vocabulary', color: 'text-cyan-400', border: 'border-cyan-800', bg: 'bg-cyan-900/10' },
  { id: 'pricing',  icon: '💲', label: 'Pricing & Labor',    color: 'text-green-400',   border: 'border-green-800',  bg: 'bg-green-900/10'  },
  { id: 'vendors',  icon: '🔩', label: 'Vendors & Parts',    color: 'text-orange-400',  border: 'border-orange-800', bg: 'bg-orange-900/10' },
  { id: 'banking',  icon: '🏦', label: 'Banking & Credit',   color: 'text-cyan-400',    border: 'border-cyan-800',   bg: 'bg-cyan-900/10'   },
  { id: 'misc',     icon: '📌', label: 'Misc Notes',         color: 'text-gray-400',    border: 'border-gray-700',   bg: 'bg-gray-900/20'   },
];

const SEED_NOTES: Record<string, string[]> = {
  taxes: [
    'AZ TPT License #21663074 (Standard) — ACTIVE. File & pay at AZTaxes.gov by the 20th of the following month.',
    'Flagstaff combined TPT rate: 9.386% (State 5.6% + City 2.281% + County 1.125% + other 0.176%). Applied to ALL auto repair — labor AND parts.',
    'Every paid invoice has tax_amount stored in Supabase. Use the Tax Summary below to pull monthly totals for your TPT filing.',
    'Zoho Books: log all business expenses there (tools, PPE, parts, fuel, insurance). These reduce your taxable NET income for federal/state income tax — not TPT.',
    'Keep receipts for every expense ≥ $75. AutoZone Pro purchases pull statements monthly — save them.',
    'Federal income tax: you\'re a single-member LLC taxed as sole proprietor. Pay quarterly estimated taxes (Form 1040-ES) by: Apr 15, Jun 15, Sep 15, Jan 15.',
    'AZ state income tax: file AZ Form 140 annually. Also consider AZ estimated tax payments if you expect to owe > $1,000.',
  ],
  ops: [
    'Service area: Flagstaff, AZ (relocating to Gilbert in ~1yr — update TPT location registration when you move).',
    'Hours: Mon–Fri 1:30PM–8PM, Sat–Sun 5AM–8PM.',
    'Mobile service fee included in all pricing. Customer must provide flat, stable surface with sufficient clearance.',
    'Parts markup: 25% over AutoZone Pro cost. Labor: $135/hr.',
    'Oil change: $79.99 full synthetic only. Diagnostics $99.99. Brakes, suspension and audio: free estimate (no public price).',
    'Cancellations: require 24hr notice. Late cancellation fee up to 50% of quoted cost.',
  ],
  legal: [
    'Entity: Echiverri Holdings LLC — EIN obtained, DBA "GID Garage" filed through AZ SOS.',
    'AZ TPT License: #21663074 — ACTIVE.',
    'AZ ROC License: in progress.',
    'Insurance & bonding: in progress.',
    'All estimates require customer e-signature (UETA-compliant). Signed docs stored in Supabase with IP and timestamp.',
    'Coconino County jurisdiction for any disputes.',
  ],
  pricing: [
    'Labor rate: $135/hr.',
    'Parts markup: 25% over AutoZone Pro invoice cost.',
    'Oil Change: $79.99 (full synthetic, 5qt). Extra quarts: $10.99/qt.',
    'Diagnostics: $99.99 (OBD2 scan + recommendation).',
    'Brakes from $149.99/axle (pads only). Pads + rotors from $549.99. Full service from $649.99.',
    'Front struts from $399.99 labor. Audio from $174.99 labor.',
    'Flagstaff combined sales tax 9.386% added to all invoices.',
    'Shop comparison baseline: use for estimate emails to show customer savings vs. local shops.',
  ],
  vendors: [
    'AutoZone Pro commercial account under Echiverri Holdings — monthly statement pay (builds Paydex).',
    'Quill net-30 account — paid off.',
    'Harbor Freight: startup tools & PPE — log all receipts in Zoho Books as Equipment/Supplies expense.',
    'Parts sourcing flow: quote customer → order from AutoZone Pro → apply 25% markup on invoice.',
  ],
  banking: [
    'Primary operating account: Bluevine (Stripe integrated for deposits).',
    'Mercury: retained for lender credibility / secondary account.',
    'Stripe: tap-to-pay + saved cards. Integrated with charge-card.js Cloudflare Worker.',
    'Business credit: DUNS obtained. D&B SER moved from "no data" to "moderate to high".',
    'Amex Blue Business Cash: denied (too many inquiries + thin Bluevine history). Re-apply in ~6 months.',
    'AutoZone Pro monthly statement pay reports to D&B — keep account current to build Paydex score.',
  ],
  misc: [],
};

// ── PRE-PURCHASE INSPECTION PAGE (customer/public-facing) ────────────────────
// Read-only view of a completed (or in-progress) PPI. Same print pattern as
// InvoicePage/EstimatePage — window.print() -> Save as PDF is the export.
// Inspection photos for the customer: a public route that only serves photos listed on
// this report (functions/ppi-photo.js), the small copy unless full is asked for.
// The viewer opens this same URL, so a tapped photo shows instantly from cache.
const ppiPhotoUrl = (ppiId: string, key: string) => `/ppi-photo?id=${encodeURIComponent(ppiId)}&key=${encodeURIComponent(key)}`;

export function PPIPage() {
  const viewer = useDocViewer({ history: false });
  useGlobalErrorReporting({ page: 'public-ppi' });
  const params = new URLSearchParams(window.location.search);
  const ppiId = params.get('id');
  const [record, setRecord] = useState<PPIRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Bad signal: try three times (2s, 5s apart) before showing a Try Again button.
  useEffect(() => {
    if (!ppiId) { setNotFound(true); setLoading(false); return; }
    let live = true;
    setLoading(true); setFailed(false);
    (async () => {
      for (let i = 0; i < 3; i++) {
        try {
          const r = await Promise.race([getPPIPublic(ppiId), new Promise<never>((_, bad) => setTimeout(() => bad(new Error('timeout')), 20000))]);
          if (!live) return;
          if (!r) setNotFound(true); else setRecord(r);
          setLoading(false);
          return;
        } catch {
          if (i < 2) await new Promise(ok => setTimeout(ok, i === 0 ? 2000 : 5000));
        }
      }
      if (live) { setFailed(true); setLoading(false); }
    })();
    return () => { live = false; };
  }, [ppiId, attempt]);

  if (loading) return (
    <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center">
      <div className="text-gray-500 text-base font-bold uppercase tracking-widest">Loading inspection…</div>
    </div>
  );

  if (failed) return (
    <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center px-4">
      <div className="text-center max-w-sm">
        <h1 className="text-white text-2xl font-black mb-3">Weak connection</h1>
        <div className="text-gray-400 text-base mb-6">The report couldn't load. Move to a better signal or Wi-Fi and try again.</div>
        <button onClick={() => setAttempt(a => a + 1)} className="w-full bg-red-600 hover:bg-red-500 text-white text-sm font-bold uppercase tracking-widest px-8 py-4">Try Again</button>
        <a href="tel:4807570476" className="block text-gray-500 text-sm mt-4">Or call 480-757-0476</a>
      </div>
    </div>
  );

  if (notFound || !record) return (
    <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center px-4">
      <div className="text-center">
        <div className="text-4xl mb-4">⚠️</div>
        <h1 className="text-white text-2xl font-black mb-3">Inspection Not Found</h1>
        <div className="text-gray-500 text-base mb-6">This link may be invalid. Please call us.</div>
        <a href="tel:4807570476" className="inline-block bg-red-600 text-white text-sm font-bold uppercase tracking-widest px-8 py-4">Call 480-757-0476</a>
      </div>
    </div>
  );

  const grouped = Object.entries(
    record.checklist.reduce<Record<string, PPIChecklistItem[]>>((acc, it) => {
      (acc[it.category] ||= []).push(it);
      return acc;
    }, {})
  );
  const failCount = record.checklist.filter(it => it.status === 'fail').length;
  const completedDateStr = record.completedAt
    ? new Date(record.completedAt).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' })
    : null;

  const statusPill = (s: PPIItemStatus) => {
    const pill = 'shrink-0 text-sm sm:text-base font-bold uppercase tracking-wider px-3 py-1';
    if (s === 'pass') return <span className={`${pill} text-emerald-400 bg-emerald-900/30`}>Pass</span>;
    if (s === 'fail') return <span className={`${pill} text-red-400 bg-red-900/40`}>Fail</span>;
    if (s === 'na') return <span className={`${pill} text-gray-400 bg-white/5`}>N/A</span>;
    return <span className={`${pill} text-gray-500 bg-white/5`}>Not Checked</span>;
  };
  const info: [string, string][] = [
    ['Vehicle', record.vehicle],
    ['VIN', record.vin],
    ['Customer', `${record.fname} ${record.lname}`.trim()],
    ['Phone', record.phone],
  ].filter((r): r is [string, string] => !!r[1]);

  return (
    <div className="min-h-screen bg-[#0f0f0f] py-0 sm:py-12 px-0 sm:px-4 print:py-0 print:px-0 print:min-h-0">
      <style>{`@media print { ${PRINT_DOC_STYLES} }`}</style>
      <div className="max-w-3xl mx-auto print-full print-doc">
        <div className="sm:bg-white/5 sm:border border-white/10">
          <div className="px-5 sm:px-8 pt-8 pb-6 border-b border-white/10">
            <a href="/" className="text-red-500 text-lg sm:text-xl font-black uppercase tracking-[0.2em]">GID Garage · Flagstaff, AZ</a>
            <h1 className="text-white text-4xl sm:text-5xl font-black tracking-tight leading-[1.05] mt-2">Pre-Purchase Inspection</h1>
            {record.name && <div className="text-gray-300 text-xl sm:text-2xl font-bold mt-2">{record.name}</div>}
            <div className="flex items-center gap-3 flex-wrap mt-3">
              <div className="text-gray-400 text-base">{record.status === 'COMPLETE' ? `Completed ${completedDateStr}` : 'In progress, not yet finalized'}</div>
              {record.status === 'COMPLETE' && (
                <span className={`text-sm sm:text-base font-bold uppercase tracking-widest px-3 py-1.5 ${failCount === 0 ? 'bg-emerald-900/30 text-emerald-400' : 'bg-yellow-900/30 text-yellow-400'}`}>
                  {failCount === 0 ? 'No Issues Found' : `${failCount} Item${failCount === 1 ? '' : 's'} Flagged`}
                </span>
              )}
            </div>
          </div>

          <div className="divide-y divide-white/10 border-b border-white/10">
            {info.map(([label, val]) => (
              <div key={label} className="flex justify-between items-baseline gap-4 px-5 sm:px-8 py-3.5">
                <span className="text-gray-500 text-sm font-bold uppercase tracking-wider shrink-0">{label}</span>
                <span className={`text-right text-lg sm:text-xl ${label === 'VIN' ? 'text-gray-300 font-mono text-base sm:text-lg break-all' : 'text-white font-semibold'}`}>{val}</span>
              </div>
            ))}
          </div>

          <div className="px-5 sm:px-8 py-8">
            {record.status === 'COMPLETE' && failCount > 0 && (
              <div className="bg-red-950/30 border border-red-900 border-l-4 border-l-red-600 px-5 py-4 mb-10 page-break-avoid">
                <div className="text-red-400 text-base font-bold uppercase tracking-widest mb-3">What we flagged</div>
                <ul className="space-y-2.5">
                  {record.checklist.filter(it => it.status === 'fail').map(it => (
                    <li key={it.id} className="text-white text-lg leading-snug"><span className="font-bold">{it.label}</span>{it.note ? <span className="text-gray-300">: {it.note}</span> : null}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-10 mb-10">
              {grouped.map(([category, items]) => (
                <div key={category} className="page-break-avoid">
                  <div className="text-white text-lg sm:text-xl font-black uppercase tracking-widest mb-1 border-b border-white/20 pb-2">{category}</div>
                  <div className="divide-y divide-white/10">
                    {items.map(it => (
                      <div key={it.id} className={`page-break-avoid py-3.5 ${it.status === 'fail' ? 'bg-red-950/20 border-l-2 border-l-red-600 pl-3' : ''}`}>
                        <div className="flex items-center justify-between gap-3">
                          <div className="text-gray-100 text-lg flex-1">{it.label}</div>
                          {statusPill(it.status)}
                        </div>
                        {it.note && (
                          <div className={`text-base mt-1.5 leading-relaxed ${it.status === 'fail' ? 'text-red-300' : 'text-gray-400'}`}>{it.note}</div>
                        )}
                        {it.photos && it.photos.length > 0 && (
                          <div className="grid grid-cols-2 sm:grid-cols-3 print:grid-cols-4 gap-2 mt-3">
                            {it.photos.map(p => (
                              <button type="button" key={p.key} onClick={() => viewer.open({ url: ppiPhotoUrl(record.id, p.key), name: p.name })} className="block bg-white/5">
                                <img src={ppiPhotoUrl(record.id, p.key)} alt={p.name} loading="lazy" decoding="async" className="w-full aspect-[4/3] object-cover border border-white/10" />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {record.overallNotes && (
              <div className="bg-white/5 border border-white/10 px-5 py-5 mb-8">
                <div className="text-gray-500 text-sm font-bold uppercase tracking-widest mb-2">Overall Notes</div>
                <div className="text-white text-lg leading-relaxed whitespace-pre-wrap">{record.overallNotes}</div>
              </div>
            )}

            <button onClick={() => window.print()} className="no-print w-full border border-white/20 text-gray-300 hover:border-white hover:text-white text-sm font-bold uppercase tracking-widest py-4 transition-colors">
              Export / Print This Inspection
            </button>
            <div className="text-gray-500 text-base leading-relaxed mt-5">{DIAGNOSTIC_SHORT}</div>
            <div className="text-gray-500 text-base text-center mt-5">Questions? Call or text <span className="text-gray-300">480-757-0476</span> · GID Garage · Flagstaff, AZ</div>
          </div>
        </div>
      </div>
      <DocViewerModal doc={viewer.doc} onClose={viewer.close} />
    </div>
  );
}


function usePersistentNotes(categoryId: string) {
  const [notes, setNotes] = useState<HubNote[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const data = await adminPost('list-notes', { categoryId });
        if (cancelled) return;
        if (data && data.length > 0) {
          setNotes(data.map((r: any) => ({ id: r.id, content: r.content, createdAt: r.created_at })));
        } else {
          // Seed this category — insert one at a time with staggered timestamps to avoid ID collision
          const seeds = SEED_NOTES[categoryId] ?? [];
          for (let i = 0; i < seeds.length; i++) {
            const uid = `${categoryId}-s${i}-${Math.random().toString(36).slice(2,9)}`;
            try {
              await adminPost('add-note', { id: uid, categoryId, content: seeds[i] });
            } catch { /* skip duplicate */ }
          }
          if (seeds.length > 0) {
            const fresh = await adminPost('list-notes', { categoryId });
            if (!cancelled) setNotes((fresh || []).map((r: any) => ({ id: r.id, content: r.content, createdAt: r.created_at })));
          }
        }
      } catch { /* ignore */ }
      if (!cancelled) setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [categoryId]);

  async function addNote(content: string) {
    const noteId = `${categoryId}-${Date.now()}`;
    const created = await adminPost('add-note', { id: noteId, categoryId, content });
    if (created) setNotes(prev => [...prev, { id: created.id, content: created.content, createdAt: created.created_at }]);
  }

  async function deleteNote(id: string) {
    setNotes(prev => prev.filter(n => n.id !== id));
    await adminPost('delete-note', { id });
  }

  async function editNote(id: string, content: string) {
    setNotes(prev => prev.map(n => n.id === id ? { ...n, content } : n));
    await adminPost('update-note', { id, content });
  }

  return { notes, loading, addNote, deleteNote, editNote };
}

// ── INVOICE EXPORT ────────────────────────────────────────────────────────────
// iOS apps added to the home screen (standalone/PWA mode — what this admin
// panel runs as) execute in a stripped-down WebKit container that silently
// no-ops on window.print(), window.open(), and the <a download> attribute on
// blob URLs — none of those work there, which is why earlier attempts at
// Print Invoices appeared to do nothing. The Web Share API is the one
// mechanism Apple does support in that mode: it opens the native share sheet
// (Save to Files, Print, AirDrop, Mail, etc.). Falls back to a normal
// download for desktop browsers / anywhere Web Share isn't available.
async function shareOrDownloadFile(filename: string, mimeType: string, content: string | Blob) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const file = new File([blob], filename, { type: mimeType });

  if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return;
    } catch (e: any) {
      if (e?.name === 'AbortError') return; // user cancelled the share sheet — not an error
      // fall through to the download fallback below
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// Loads the jsPDF library from a CDN at runtime instead of an npm package —
// keeps this a single drop-in file with no package.json/dependency changes
// required to deploy it. Cached on window after the first load.
let jsPdfLoadPromise: Promise<any> | null = null;
function loadJsPDF(): Promise<any> {
  const w = window as any;
  if (w.jspdf?.jsPDF) return Promise.resolve(w.jspdf.jsPDF);
  if (jsPdfLoadPromise) return jsPdfLoadPromise;
  jsPdfLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
    script.onload = () => {
      if (w.jspdf?.jsPDF) resolve(w.jspdf.jsPDF);
      else reject(new Error('PDF library loaded but jsPDF was not found.'));
    };
    script.onerror = () => reject(new Error('Could not load the PDF library — check your connection and try again.'));
    document.head.appendChild(script);
  });
  return jsPdfLoadPromise;
}

// Builds an actual PDF (not an HTML printout) for a set of paid invoices —
// one page per job, plus a closing tax-summary page. Clean black-on-white
// layout since this is meant to be printed/filed, not viewed on a dark UI.
function buildInvoicesPdf(JsPDF: any, jobs: Job[], periodLabel: string): any {
  const doc = new JsPDF({ unit: 'pt', format: 'letter' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 48;
  const rightX = pageWidth - marginX;

  function money(n: number) {
    return `$${n.toFixed(2)}`;
  }

  function labelValueRow(y: number, label: string, value: string) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(label.toUpperCase(), marginX, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.setTextColor(20);
    doc.text(value || '—', rightX, y, { align: 'right' });
    doc.setDrawColor(225);
    doc.line(marginX, y + 7, rightX, y + 7);
    return y + 24;
  }

  jobs.forEach((job, i) => {
    if (i > 0) doc.addPage();
    let y = 56;

    // Header
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(140);
    doc.text('RECEIPT', marginX, y);
    doc.setTextColor(22, 163, 74);
    doc.text('PAID', rightX, y, { align: 'right' });
    y += 16;
    const invoiceNum = job.id?.startsWith('GID-') ? job.id : `GID-${(job.id || '').slice(0, 8).toUpperCase()}`;
    doc.setFont('courier', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(20);
    doc.text(invoiceNum, marginX, y);
    y += 28;

    // GID Garage / total
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(20);
    doc.text('GID Garage', marginX, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(120);
    doc.text('EIN: 42-2687870  ·  TPT: 21663074', marginX, y + 13);
    const total = (job.invoiceAmount || 0) + (job.taxAmount || 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(22);
    doc.setTextColor(22, 163, 74);
    doc.text(money(total), rightX, y + 4, { align: 'right' });
    y += 34;
    doc.setDrawColor(20);
    doc.setLineWidth(1);
    doc.line(marginX, y, rightX, y);
    y += 22;

    // Details
    const svcDate = job.date ? new Date(job.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : '';
    const paidDate = job.paidAt ? new Date(job.paidAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' }) : '';
    y = labelValueRow(y, 'Customer', `${job.fname || ''} ${job.lname || ''}`.trim());
    y = labelValueRow(y, 'Vehicle', job.vehicle || '');
    y = labelValueRow(y, 'Service Date', svcDate);
    y = labelValueRow(y, 'Date Paid', paidDate);
    if (job.stripeTransactionId) y = labelValueRow(y, 'Transaction ID', job.stripeTransactionId);
    y += 12;

    // Line items
    if (job.lineItems?.length) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(150);
      doc.text('SERVICES', marginX, y);
      y += 16;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      job.lineItems.forEach(li => {
        if (y > pageHeight - 140) { doc.addPage(); y = 56; }
        doc.setTextColor(40);
        const label = doc.splitTextToSize(li.label, 320);
        doc.text(label, marginX, y);
        doc.setTextColor(20);
        const amtStr = li.amount === 0 ? 'FREE' : (li.amount < 0 ? `-${money(Math.abs(li.amount))}` : money(li.amount));
        doc.text(amtStr, rightX, y, { align: 'right' });
        y += 14 * label.length + 4;
      });
      y += 8;
    }

    // Totals
    if (y > pageHeight - 110) { doc.addPage(); y = 56; }
    doc.setDrawColor(20);
    doc.line(marginX, y, rightX, y);
    y += 18;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(110);
    doc.text('Subtotal', marginX, y);
    doc.setTextColor(20);
    doc.text(money(job.invoiceAmount || 0), rightX, y, { align: 'right' });
    y += 16;
    doc.setTextColor(180, 83, 9);
    doc.text(`AZ TPT (${taxRatePercentLabel(job.taxRateSnapshot ?? TAX_RATE)}%)`, marginX, y);
    doc.text(money(job.taxAmount || 0), rightX, y, { align: 'right' });
    y += 14;
    doc.setDrawColor(20);
    doc.line(marginX, y, rightX, y);
    y += 22;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(20);
    doc.text('Total', marginX, y);
    doc.setTextColor(22, 163, 74);
    doc.text(money(total), rightX, y, { align: 'right' });
  });

  // Closing tax-summary page
  doc.addPage();
  let sy = 64;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(20);
  doc.text(`${periodLabel} — Tax Summary`, marginX, sy);
  sy += 30;

  const totals = jobs.reduce((acc, j) => ({
    subtotal: acc.subtotal + (j.invoiceAmount || 0),
    tax: acc.tax + (j.taxAmount || 0),
  }), { subtotal: 0, tax: 0 });

  const summaryRows: [string, string][] = [
    ['Invoices', String(jobs.length)],
    ['Subtotal', money(totals.subtotal)],
    ['AZ TPT Collected', money(totals.tax)],
    ['Total Revenue', money(totals.subtotal + totals.tax)],
  ];
  summaryRows.forEach(([label, value], i) => {
    doc.setFillColor(i === summaryRows.length - 1 ? 240 : 248, i === summaryRows.length - 1 ? 253 : 248, i === summaryRows.length - 1 ? 244 : 248);
    doc.rect(marginX, sy - 14, rightX - marginX, 26, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(90);
    doc.text(label.toUpperCase(), marginX + 10, sy + 3);
    doc.setFont('helvetica', i === summaryRows.length - 1 ? 'bold' : 'normal');
    doc.setTextColor(i === summaryRows.length - 1 ? 22 : 20, i === summaryRows.length - 1 ? 163 : 20, i === summaryRows.length - 1 ? 74 : 20);
    doc.setFontSize(11);
    doc.text(value, rightX - 10, sy + 3, { align: 'right' });
    sy += 30;
  });

  sy += 10;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(140);
  doc.text('Remit TPT at AZTaxes.gov by the 20th of the following month.', marginX, sy);
  doc.text('EIN: 42-2687870  ·  TPT License: 21663074', marginX, sy + 12);

  return doc;
}

function InvoiceExport() {
  const [allJobs, setAllJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'year' | 'month'>('year');
  const [selectedYear, setSelectedYear] = useState<string>('');
  const [selectedMonth, setSelectedMonth] = useState<string>('');
  // In-app preview is the guaranteed fallback — window.print(), window.open(),
  // <a download>, and even the Web Share API can all silently no-op depending
  // on the device/browser (especially iOS standalone/home-screen mode), so
  // rendering the report directly in the page is the one thing that always
  // shows something. Share/Save is offered as a bonus action from there.
  const [showPreview, setShowPreview] = useState(false);
  const [previewHtml, setPreviewHtml] = useState('');
  const [previewFilename, setPreviewFilename] = useState('');
  const [previewJobs, setPreviewJobs] = useState<Job[]>([]);
  const [previewPeriodLabel, setPreviewPeriodLabel] = useState('');
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    adminPost('paid-bookings')
      .then((data: any[]) => {
        if (!data?.length) { setLoading(false); return; }
        const jobs = data.filter(b => b.paid_at).map(mapJob);
        jobs.sort((a, b) => new Date(a.paidAt!).getTime() - new Date(b.paidAt!).getTime());
        setAllJobs(jobs);
        setLoading(false);
      })
      .catch((e: any) => { setLoadError(e?.message ?? 'Failed to load paid jobs'); setLoading(false); });
  }, []);

  const years = [...new Set(allJobs.map(j => String(phoenixDateParts(new Date(j.paidAt!)).year)))].sort();
  const months = selectedYear
    ? [...new Set(allJobs
        .filter(j => String(phoenixDateParts(new Date(j.paidAt!)).year) === selectedYear)
        .map(j => phoenixYmd(new Date(j.paidAt!)).slice(0, 7)))]
        .sort()
    : [];

  const filteredJobs = allJobs.filter(j => {
    const paidYmd = phoenixYmd(new Date(j.paidAt!));
    if (mode === 'year') return selectedYear && paidYmd.slice(0, 4) === selectedYear;
    if (mode === 'month') return selectedMonth && paidYmd.slice(0, 7) === selectedMonth;
    return false;
  });

  async function printInvoices() {
    if (!filteredJobs.length) return;
    const periodLabel = mode === 'year'
      ? `Year ${selectedYear}`
      : (() => {
          const [yr, mo] = selectedMonth.split('-');
          return new Date(Date.UTC(Number(yr), Number(mo) - 1, 1, 12)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        })();

    const invoiceHtml = filteredJobs.map(job => {
      const invoiceNum = job.id.startsWith('GID-') ? job.id : `GID-${job.id.slice(0, 8).toUpperCase()}`;
      const total = ((job.invoiceAmount || 0) + (job.taxAmount || 0)).toFixed(2);
      const svcDate = new Date(job.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
      const paidDate = job.paidAt ? new Date(job.paidAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Phoenix' }) : '';
      const lineItemsHtml = job.lineItems?.length
        ? job.lineItems.map(li => `<tr><td style="padding:6px 0;color:#ccc;font-size:13px;">${li.label}</td><td style="padding:6px 0;text-align:right;font-family:monospace;font-size:13px;color:#fff;white-space:nowrap;">${li.amount === 0 ? 'FREE' : (li.amount < 0 ? '-$' + Math.abs(li.amount).toFixed(2) : '$' + li.amount.toFixed(2))}</td></tr>`).join('')
        : '';
      return `
        <div style="background:#0f0f0f;color:#fff;padding:32px;margin-bottom:0;page-break-after:always;font-family:sans-serif;max-width:600px;margin-left:auto;margin-right:auto;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:24px;">
            <div>
              <div style="font-size:10px;color:#666;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:2px;">Receipt</div>
              <div style="font-family:monospace;font-size:13px;color:#fff;">${invoiceNum}</div>
            </div>
            <div style="font-size:10px;color:#4ade80;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;">✓ Paid</div>
          </div>
          <div style="border:1px solid #222;padding:0;">
            <div style="padding:16px 20px;border-bottom:1px solid #222;display:flex;justify-content:space-between;align-items:center;">
              <div>
                <div style="font-size:10px;color:#666;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;">GID Garage</div>
                <div style="font-size:11px;color:#999;margin-top:2px;">EIN: 42-2687870 · TPT: 21663074</div>
              </div>
              <div style="font-size:26px;font-weight:900;color:#4ade80;">$${total}</div>
            </div>
            <table style="width:100%;border-collapse:collapse;">
              ${[
                ['Customer', `${job.fname} ${job.lname}`],
                ['Vehicle', job.vehicle],
                ['Service Date', svcDate],
                ['Date Paid', paidDate],
                ...(job.stripeTransactionId ? [['Transaction ID', job.stripeTransactionId]] : []),
              ].map(([lbl, val]) => `<tr style="border-bottom:1px solid #1a1a1a;"><td style="padding:10px 20px;font-size:10px;color:#666;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;white-space:nowrap;">${lbl}</td><td style="padding:10px 20px;font-size:13px;color:#fff;text-align:right;">${val}</td></tr>`).join('')}
            </table>
            ${lineItemsHtml ? `
            <div style="border-top:1px solid #222;padding:12px 20px;">
              <div style="font-size:10px;color:#444;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;margin-bottom:8px;">Services</div>
              <table style="width:100%;">${lineItemsHtml}</table>
            </div>` : ''}
            <div style="border-top:1px solid #333;padding:12px 20px;">
              <table style="width:100%;">
                <tr><td style="padding:4px 0;font-size:11px;color:#666;">Subtotal</td><td style="text-align:right;font-family:monospace;font-size:12px;color:#fff;">$${(job.invoiceAmount||0).toFixed(2)}</td></tr>
                <tr><td style="padding:4px 0;font-size:11px;color:#b45309;">AZ TPT (${taxRatePercentLabel(job.taxRateSnapshot ?? TAX_RATE)}%)</td><td style="text-align:right;font-family:monospace;font-size:12px;color:#fbbf24;">$${(job.taxAmount||0).toFixed(2)}</td></tr>
                <tr style="border-top:1px solid #333;"><td style="padding:8px 0 4px;font-size:12px;color:#fff;font-weight:700;">Total</td><td style="text-align:right;font-family:monospace;font-size:14px;color:#4ade80;font-weight:900;">$${total}</td></tr>
              </table>
            </div>
          </div>
        </div>`;
    }).join('');

    const totals = filteredJobs.reduce((acc, j) => ({
      subtotal: acc.subtotal + (j.invoiceAmount || 0),
      tax: acc.tax + (j.taxAmount || 0),
    }), { subtotal: 0, tax: 0 });

    const summaryHtml = `
      <div style="background:#0f0f0f;color:#fff;padding:32px;font-family:sans-serif;max-width:600px;margin:0 auto;page-break-before:always;">
        <div style="font-size:14px;font-weight:900;color:#fff;margin-bottom:16px;text-transform:uppercase;letter-spacing:0.1em;">📊 ${periodLabel} — Tax Summary</div>
        <table style="width:100%;border:1px solid #333;">
          <tr style="background:#1a1a1a;"><td style="padding:10px 16px;font-size:11px;color:#999;text-transform:uppercase;">Invoices</td><td style="padding:10px 16px;text-align:right;font-size:13px;color:#fff;font-weight:700;">${filteredJobs.length}</td></tr>
          <tr><td style="padding:10px 16px;font-size:11px;color:#999;text-transform:uppercase;">Subtotal</td><td style="padding:10px 16px;text-align:right;font-family:monospace;font-size:13px;color:#fff;">$${totals.subtotal.toFixed(2)}</td></tr>
          <tr style="background:#1a0a00;"><td style="padding:10px 16px;font-size:11px;color:#b45309;text-transform:uppercase;">AZ TPT Collected</td><td style="padding:10px 16px;text-align:right;font-family:monospace;font-size:13px;color:#fbbf24;font-weight:700;">$${totals.tax.toFixed(2)}</td></tr>
          <tr style="background:#0a1a0a;"><td style="padding:10px 16px;font-size:11px;color:#4ade80;text-transform:uppercase;font-weight:700;">Total Revenue</td><td style="padding:10px 16px;text-align:right;font-family:monospace;font-size:14px;color:#4ade80;font-weight:900;">$${(totals.subtotal + totals.tax).toFixed(2)}</td></tr>
        </table>
        <div style="font-size:10px;color:#444;margin-top:12px;">Remit TPT at AZTaxes.gov by the 20th of the following month. EIN: 42-2687870 · TPT License: 21663074</div>
      </div>`;

    const fullHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>GID Garage Invoices — ${periodLabel}</title><style>*{box-sizing:border-box;}body{margin:0;background:#0f0f0f;}@media print{@page{margin:0;size:letter;}body{-webkit-print-color-adjust:exact;print-color-adjust:exact;}}</style></head><body>${invoiceHtml}${summaryHtml}</body></html>`;

    // Show it in-page first — this always works, regardless of what the
    // device/browser does or doesn't support for printing/downloading/sharing.
    setPreviewHtml(fullHtml);
    setPreviewJobs(filteredJobs);
    setPreviewPeriodLabel(periodLabel);
    setPreviewFilename(`gid-garage-invoices-${periodLabel.replace(/\s+/g, '-').toLowerCase()}.pdf`);
    setShareError(null);
    setShowPreview(true);
  }

  async function shareInvoicePreview() {
    setSharing(true);
    setShareError(null);
    try {
      const JsPDF = await loadJsPDF();
      const pdf = buildInvoicesPdf(JsPDF, previewJobs, previewPeriodLabel);
      const pdfBlob = pdf.output('blob');
      await shareOrDownloadFile(previewFilename, 'application/pdf', pdfBlob);
    } catch (e: any) {
      setShareError(e?.message ?? 'Share failed — you can still scroll and screenshot the preview below.');
    }
    setSharing(false);
  }

  if (loading) return <div className="text-gray-600 text-xs py-4">Loading invoice data…</div>;
  if (loadError) return (
    <div className="bg-red-900/10 border border-red-800 px-4 py-3 mt-4">
      <div className="text-red-400 text-xs font-bold mb-1">Couldn't load paid jobs</div>
      <div className="text-gray-500 text-xs">{loadError}</div>
    </div>
  );
  if (!allJobs.length) return null;

  return (
    <div className="mt-6 border border-gray-800 bg-gray-900/30 p-4">
      <div className="text-gray-400 text-xs font-bold uppercase tracking-widest mb-1">🖨 Print Invoices</div>
      <div className="text-gray-600 text-xs mb-3">Preview on screen, then Share/Save as a real PDF file (Print, AirDrop, etc. from there).</div>
      <div className="flex gap-2 mb-4">
        <button onClick={() => setMode('year')} className={`flex-1 text-xs font-bold uppercase tracking-wider py-2.5 border transition-colors ${mode === 'year' ? 'border-red-600 text-white bg-red-900/20' : 'border-gray-700 text-gray-500 hover:text-gray-300'}`}>By Year</button>
        <button onClick={() => setMode('month')} className={`flex-1 text-xs font-bold uppercase tracking-wider py-2.5 border transition-colors ${mode === 'month' ? 'border-red-600 text-white bg-red-900/20' : 'border-gray-700 text-gray-500 hover:text-gray-300'}`}>By Month</button>
      </div>
      {mode === 'year' && (
        <div className="space-y-2 mb-4">
          {years.map(y => (
            <button key={y} onClick={() => setSelectedYear(y)} className={`w-full text-left px-4 py-3 border text-sm font-bold transition-colors ${selectedYear === y ? 'border-red-600 text-white bg-red-900/20' : 'border-gray-800 text-gray-400 hover:border-gray-600 hover:text-white'}`}>
              {y} — {allJobs.filter(j => String(phoenixDateParts(new Date(j.paidAt!)).year) === y).length} invoices
            </button>
          ))}
        </div>
      )}
      {mode === 'month' && (
        <div className="space-y-1 mb-4">
          <select
            value={selectedYear}
            onChange={e => { setSelectedYear(e.target.value); setSelectedMonth(''); }}
            className="w-full bg-gray-900 border border-gray-700 text-white text-xs px-3 py-2.5 mb-2 outline-none focus:border-red-600"
          >
            <option value="">Select year…</option>
            {years.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
          {selectedYear && months.map(m => {
            const [yr, mo] = m.split('-');
            const label = new Date(Number(yr), Number(mo) - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
            const count = allJobs.filter(j => phoenixYmd(new Date(j.paidAt!)).slice(0, 7) === m).length;
            return (
              <button key={m} onClick={() => setSelectedMonth(m)} className={`w-full text-left px-4 py-3 border text-sm font-bold transition-colors ${selectedMonth === m ? 'border-red-600 text-white bg-red-900/20' : 'border-gray-800 text-gray-400 hover:border-gray-600 hover:text-white'}`}>
                {label} — {count} invoices
              </button>
            );
          })}
        </div>
      )}
      {filteredJobs.length > 0 && (
        <button onClick={printInvoices} className="w-full py-3 bg-red-600 hover:bg-red-500 active:bg-red-700 text-white text-xs font-bold uppercase tracking-widest transition-colors">
          👁 Preview {filteredJobs.length} Invoice{filteredJobs.length !== 1 ? 's' : ''}
        </button>
      )}
      {filteredJobs.length === 0 && (mode === 'year' ? selectedYear : selectedMonth) && (
        <div className="text-gray-600 text-xs text-center py-2">No paid invoices for this period.</div>
      )}

      {showPreview && (
        <div className="fixed inset-0 z-50 bg-black/90 flex flex-col p-3">
          <div className="flex items-center justify-between gap-2 mb-2 flex-shrink-0">
            <div className="text-white text-xs font-bold uppercase tracking-wider truncate">Invoice Preview</div>
            <div className="flex gap-2 flex-shrink-0">
              <button onClick={shareInvoicePreview} disabled={sharing}
                className="text-xs font-bold uppercase tracking-wider px-3 py-2 border border-emerald-700 text-emerald-400 hover:bg-emerald-900/30 transition-colors disabled:opacity-40">
                {sharing ? 'Generating PDF…' : '📤 Share / Save PDF'}
              </button>
              <button onClick={() => setShowPreview(false)}
                className="text-xs font-bold uppercase tracking-wider px-3 py-2 border border-gray-700 text-gray-400 hover:border-white hover:text-white transition-colors">
                ✕ Close
              </button>
            </div>
          </div>
          {shareError && (
            <div className="text-red-400 text-xs mb-2 flex-shrink-0">{shareError}</div>
          )}
          <iframe title="Invoice preview" srcDoc={previewHtml} className="flex-1 w-full bg-[#0f0f0f] border border-gray-800" />
        </div>
      )}
    </div>
  );
}

// ── CSV EXPORT (all jobs — for taxes / bookkeeping) ────────────────────────────
function csvCell(val: any): string {
  let s = val === null || val === undefined ? '' : String(val);
  // Prevent spreadsheet formula injection when customer-entered text is opened
  // in Excel/Sheets. The leading apostrophe is displayed as text by spreadsheets.
  if (/^[\t\r ]*[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function JobsCSVExport() {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [csvContent, setCsvContent] = useState('');
  const [csvFilename, setCsvFilename] = useState('');
  const [previewHeaders, setPreviewHeaders] = useState<string[]>([]);
  const [previewRows, setPreviewRows] = useState<string[][]>([]);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  async function shareCsv() {
    setSharing(true);
    setShareError(null);
    try {
      await shareOrDownloadFile(csvFilename, 'text/csv;charset=utf-8', csvContent);
    } catch (e: any) {
      setShareError(e?.message ?? 'Share failed — tap into the text below, Select All, and copy instead.');
    }
    setSharing(false);
  }

  async function exportCsv() {
    setExporting(true);
    setError(null);
    try {
      const data = await adminPost('list-bookings', { limit: 5000 });
      const jobs: Job[] = (data || []).map(mapJob).filter((j: Job) => j.jobStatus === 'PAID');
      // Oldest first reads naturally in a spreadsheet / for a bookkeeper.
      // Sort by paid date — taxes care about when income was received, not booked.
      jobs.sort((a, b) => new Date(a.paidAt || a.date || a.createdAt).getTime() - new Date(b.paidAt || b.date || b.createdAt).getTime());

      if (!jobs.length) {
        setError('No paid jobs to export yet.');
        setExporting(false);
        return;
      }

      const headers = [
        'Date', 'Customer', 'Vehicle', 'Service', 'Status',
        'Subtotal', 'Tax Collected', 'Total Charged', 'Amount Paid',
        'Parts Cost', 'Net Profit', 'Date Paid', 'Transaction ID',
      ];

      const rows = jobs.map(j => {
        const subtotal = j.invoiceAmount ?? j.estimateAmount ?? 0;
        const tax = j.taxAmount ?? 0;
        const totalCharged = subtotal + tax;
        const amountPaid = j.amountPaid ?? (j.jobStatus === 'PAID' ? totalCharged : 0);
        const partsCost = j.partsCost ?? 0;
        // Net Profit = what you actually keep: amount paid minus the sales
        // tax collected (owed to AZ, not income) minus parts cost.
        const netProfit = Math.round((amountPaid - tax - partsCost) * 100) / 100;
        return [
          j.date || '',
          `${j.fname || ''} ${j.lname || ''}`.trim(),
          j.vehicle || '',
          j.service || '',
          j.jobStatus,
          subtotal.toFixed(2),
          tax.toFixed(2),
          totalCharged.toFixed(2),
          amountPaid.toFixed(2),
          partsCost.toFixed(2),
          netProfit.toFixed(2),
          j.paidAt ? new Date(j.paidAt).toLocaleDateString('en-US', { timeZone: 'America/Phoenix' }) : '',
          j.stripeTransactionId || '',
        ];
      });

      const totals = jobs.reduce((acc, j) => {
        const subtotal = j.invoiceAmount ?? j.estimateAmount ?? 0;
        const tax = j.taxAmount ?? 0;
        const amountPaid = j.amountPaid ?? (j.jobStatus === 'PAID' ? subtotal + tax : 0);
        const partsCost = j.partsCost ?? 0;
        return {
          subtotal: acc.subtotal + subtotal,
          tax: acc.tax + tax,
          amountPaid: acc.amountPaid + amountPaid,
          partsCost: acc.partsCost + partsCost,
        };
      }, { subtotal: 0, tax: 0, amountPaid: 0, partsCost: 0 });
      const totalsRow = [
        'TOTALS', '', '', '', '',
        totals.subtotal.toFixed(2),
        totals.tax.toFixed(2),
        (totals.subtotal + totals.tax).toFixed(2),
        totals.amountPaid.toFixed(2),
        totals.partsCost.toFixed(2),
        (totals.amountPaid - totals.tax - totals.partsCost).toFixed(2),
        '', '',
      ];

      const csv = '\uFEFF' + [headers, ...rows, totalsRow]
        .map(r => r.map(csvCell).join(','))
        .join('\r\n');

      const today = phoenixYmd(new Date());
      setPreviewHeaders(headers);
      setPreviewRows([...rows, totalsRow]);
      setCsvContent(csv);
      setCsvFilename(`gid-garage-jobs-export-${today}.csv`);
      setShareError(null);
      setShowPreview(true);
    } catch (e: any) {
      setError(e.message ?? 'Export failed');
    }
    setExporting(false);
  }

  return (
    <div className="mt-6 border border-gray-800 bg-gray-900/30 p-4">
      <div className="text-gray-400 text-xs font-bold uppercase tracking-widest mb-1">📑 Export Paid Jobs (CSV)</div>
      <div className="text-gray-600 text-xs mb-3">Paid jobs only — revenue, tax, parts cost, and net profit. Preview on screen, then Share/Save or copy the text.</div>
      <button onClick={exportCsv} disabled={exporting}
        className="w-full py-3 border border-gray-700 hover:border-yellow-700 hover:text-yellow-500 text-gray-300 text-xs font-bold uppercase tracking-widest transition-colors disabled:opacity-40">
        {exporting ? 'Exporting…' : '👁 Preview CSV'}
      </button>
      {error && <div className="text-red-400 text-xs mt-2">{error}</div>}

      {showPreview && (
        <div className="fixed inset-0 z-50 bg-black/90 flex flex-col p-3">
          <div className="flex items-center justify-between gap-2 mb-2 flex-shrink-0">
            <div className="text-white text-xs font-bold uppercase tracking-wider truncate">Paid Jobs — {previewRows.length - 1} job{previewRows.length - 1 !== 1 ? 's' : ''}</div>
            <div className="flex gap-2 flex-shrink-0">
              <button onClick={shareCsv} disabled={sharing}
                className="text-xs font-bold uppercase tracking-wider px-3 py-2 border border-emerald-700 text-emerald-400 hover:bg-emerald-900/30 transition-colors disabled:opacity-40">
                {sharing ? 'Sharing…' : '📤 Share / Save'}
              </button>
              <button onClick={() => setShowPreview(false)}
                className="text-xs font-bold uppercase tracking-wider px-3 py-2 border border-gray-700 text-gray-400 hover:border-white hover:text-white transition-colors">
                ✕ Close
              </button>
            </div>
          </div>
          {shareError && <div className="text-red-400 text-xs mb-2 flex-shrink-0">{shareError}</div>}
          <div className="text-gray-600 text-xs mb-2 flex-shrink-0">Swipe sideways to see all columns. Share/Save exports the full file (CSV).</div>
          <div className="flex-1 overflow-auto border border-gray-800">
            <table className="min-w-full text-xs border-collapse">
              <thead className="sticky top-0 bg-gray-900">
                <tr>
                  {previewHeaders.map(h => (
                    <th key={h} className="text-left text-gray-400 font-bold uppercase tracking-wider px-3 py-2 border-b border-gray-700 whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {previewRows.map((row, i) => {
                  const isTotals = row[0] === 'TOTALS';
                  return (
                    <tr key={i} className={isTotals ? 'bg-gray-900 font-bold' : i % 2 === 0 ? 'bg-black/20' : ''}>
                      {row.map((cell, j) => (
                        <td key={j} className={`px-3 py-2 whitespace-nowrap border-b border-gray-900 ${isTotals ? 'text-white' : 'text-gray-300'} ${j >= 5 ? 'font-mono text-right' : ''}`}>
                          {cell || '—'}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── TAX RATE SETTINGS (editable, saved to Supabase, applies going forward) ─────
function TaxRateSettings() {
  const [savedRate, setSavedRate] = useState<number | null>(null);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    adminPost('get-tax-rate')
      .then((data: any) => {
        const rate = Number(data?.taxRate) || 0.09386;
        setSavedRate(rate);
        setInput((rate * 100).toFixed(3));
        setTaxRate(rate); // keep the in-memory rate in sync too
        setLoading(false);
      })
      .catch(() => { setError('Failed to load current rate'); setLoading(false); });
  }, []);

  async function save() {
    const pct = parseFloat(input);
    if (!pct || pct <= 0 || pct >= 100) { setError('Enter a valid percentage, e.g. 9.386'); return; }
    const rate = Math.round((pct / 100) * 1e6) / 1e6; // keep enough precision for e.g. 9.386%
    setSaving(true);
    setError(null);
    try {
      await adminPost('set-tax-rate', { taxRate: rate });
      setTaxRate(rate); // applies immediately, site-wide, for the rest of this session
      setSavedRate(rate);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setError(e.message ?? 'Failed to save');
    }
    setSaving(false);
  }

  if (loading) return <div className="text-gray-600 text-xs py-4">Loading tax rate…</div>;

  return (
    <div className="border border-gray-800 bg-gray-900/30 p-4">
      <div className="text-gray-400 text-xs font-bold uppercase tracking-widest mb-1">⚙️ AZ TPT Rate</div>
      <div className="text-gray-600 text-xs mb-3">
        Flagstaff's published combined rate (state 5.6% + Coconino County 1.3% + city 2.486%) is currently <strong className="text-gray-400">9.386%</strong>, per the AZ Dept. of Revenue rate tables — confirmed January 2026. This app can't auto-detect future changes, so update it here if AZ ever changes it. Saving applies to every <em>new</em> estimate/invoice from then on — past paid jobs keep whatever rate was actually charged.
      </div>
      <div className="flex gap-2 mb-1">
        <div className="flex items-center gap-1 bg-gray-900 border border-gray-700 px-2.5 flex-1">
          <input
            type="number"
            step="0.001"
            value={input}
            onChange={e => { setInput(e.target.value); setSaved(false); }}
            className="bg-transparent text-white py-2 text-sm font-mono w-full outline-none"
          />
          <span className="text-gray-500 text-xs font-bold">%</span>
        </div>
        <button aria-busy={!!saving}
          onClick={save}
          disabled={saving}
          className={`px-4 text-xs font-bold uppercase tracking-wider border transition-colors ${
            saved ? 'border-emerald-800 text-emerald-600' : 'border-yellow-700 text-yellow-600 hover:bg-yellow-900/20'
          }`}
        >
          {saving ? 'Saving…' : saved ? '✓ Saved' : 'Save'}
        </button>
      </div>
      {savedRate != null && (
        <div className="text-gray-700 text-xs">Currently saved: {(savedRate * 100).toFixed(3)}%</div>
      )}
      {error && <div className="text-red-400 text-xs mt-2">{error}</div>}
    </div>
  );
}

// ── TAX SUMMARY (live from Supabase) ──────────────────────────────────────────
function TaxSummary() {
  const [rows, setRows] = useState<{ month: string; subtotal: number; taxableGross: number; tax: number; total: number }[]>([]);
  const [loading, setLoading] = useState(true);

  // Best-effort taxable gross for one paid booking — the figure that actually
  // goes in AZTaxes.gov's "Gross" field per line item (parts/taxable amount
  // only, never labor or the mobile fee). Prefers the real line items so
  // discounts etc. are reflected correctly; falls back to back-computing
  // from the stored tax_amount (tax / rate) for older rows that predate
  // per-item tracking, using whatever the site's tax rate is right now as
  // a best-effort approximation for those.
  function taxableGrossFor(b: any): number {
    const items = b.line_items
      ? (typeof b.line_items === 'string' ? JSON.parse(b.line_items) : b.line_items)
      : null;
    if (items && items.length) return taxableAmount(items);
    const tax = Number(b.tax_amount) || 0;
    const historicalRate = Number(b.tax_rate_snapshot) || TAX_RATE;
    return tax > 0 ? tax / historicalRate : 0;
  }

  useEffect(() => {
    adminPost('list-bookings')
      .then((data: any[]) => {
        if (!data?.length) { setRows([]); setLoading(false); return; }
        const byMonth: Record<string, { subtotal: number; taxableGross: number; tax: number }> = {};
        for (const b of data) {
          const metricJob = jobFromRow(b);
          const subtotal = Number(b.invoice_amount) || 0;
          const taxableGross = taxableGrossFor(b);
          for (const entry of moneyEntriesForJob(metricJob)) {
            const month = phoenixYmd(new Date(entry.date)).slice(0, 7);
            if (!byMonth[month]) byMonth[month] = { subtotal: 0, taxableGross: 0, tax: 0 };
            // Same proportional allocation used by the revenue/net-profit ledger.
            // This keeps TPT month buckets tied to when customer money was
            // actually received, including partial payments across months.
            byMonth[month].subtotal += subtotal * entry.share;
            byMonth[month].taxableGross += taxableGross * entry.share;
            byMonth[month].tax += entry.taxAmount;
          }
        }
        const sorted = Object.entries(byMonth)
          .sort(([a], [b]) => b.localeCompare(a))
          .map(([month, { subtotal, taxableGross, tax }]) => ({
            month,
            subtotal: Math.round(subtotal * 100) / 100,
            taxableGross: Math.round(taxableGross * 100) / 100,
            tax: Math.round(tax * 100) / 100,
            total: Math.round((subtotal + tax) * 100) / 100,
          }));
        setRows(sorted);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-gray-600 text-xs py-4">Loading tax data…</div>;
  if (!rows.length) return (
    <div className="bg-yellow-900/10 border border-yellow-800 px-4 py-3 mt-4">
      <div className="text-yellow-400 text-xs font-bold mb-1">No paid invoices yet</div>
      <div className="text-gray-500 text-xs">Once you mark jobs as PAID, your monthly tax summary will appear here automatically.</div>
    </div>
  );

  return (
    <div className="mt-4">
      <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">📊 Monthly TPT Summary</div>
      <div className="space-y-2">
        {rows.map(r => {
          const [yr, mo] = r.month.split('-');
          const label = new Date(Date.UTC(Number(yr), Number(mo) - 1, 1, 12)).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
          return (
            <div key={r.month} className="border border-gray-800 bg-gray-900/40 px-4 py-3 space-y-1.5">
              <div className="text-white text-sm font-black">{label}</div>
              <div className="grid grid-cols-4 gap-2 text-center">
                <div className="bg-gray-900 border border-gray-800 px-2 py-2">
                  <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mb-0.5">Subtotal</div>
                  <div className="text-white text-sm font-mono font-bold">${r.subtotal.toFixed(2)}</div>
                </div>
                <div className="bg-blue-900/20 border border-blue-800 px-2 py-2">
                  <div className="text-blue-500 text-xs font-bold uppercase tracking-wider mb-0.5">Taxable Gross</div>
                  <div className="text-blue-300 text-sm font-mono font-bold">${r.taxableGross.toFixed(2)}</div>
                </div>
                <div className="bg-yellow-900/20 border border-yellow-800 px-2 py-2">
                  <div className="text-yellow-600 text-xs font-bold uppercase tracking-wider mb-0.5">Tax</div>
                  <div className="text-yellow-400 text-sm font-mono font-bold">${r.tax.toFixed(2)}</div>
                </div>
                <div className="bg-gray-900 border border-gray-700 px-2 py-2">
                  <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mb-0.5">Total</div>
                  <div className="text-white text-sm font-mono font-bold">${r.total.toFixed(2)}</div>
                </div>
              </div>
              <div className="text-gray-700 text-xs pt-0.5">Enter <strong className="text-blue-400">${r.taxableGross.toFixed(2)}</strong> as Gross on each AZTaxes.gov RETAIL-017 line item for this period.</div>
            </div>
          );
        })}
        <div className="border border-gray-700 bg-gray-900/60 px-4 py-3 grid grid-cols-4 gap-2 text-center">
          <div><div className="text-gray-600 text-xs uppercase tracking-wider">All Time</div><div className="text-gray-300 text-sm font-mono font-bold">${rows.reduce((s, r) => s + r.subtotal, 0).toFixed(2)}</div></div>
          <div><div className="text-blue-700 text-xs uppercase tracking-wider">Taxable Gross</div><div className="text-blue-300 text-sm font-mono font-bold">${rows.reduce((s, r) => s + r.taxableGross, 0).toFixed(2)}</div></div>
          <div><div className="text-yellow-700 text-xs uppercase tracking-wider">Tax</div><div className="text-yellow-400 text-sm font-mono font-bold">${rows.reduce((s, r) => s + r.tax, 0).toFixed(2)}</div></div>
          <div><div className="text-gray-600 text-xs uppercase tracking-wider">Total</div><div className="text-white text-sm font-mono font-bold">${rows.reduce((s, r) => s + r.total, 0).toFixed(2)}</div></div>
        </div>
      </div>
      <div className="text-gray-700 text-xs mt-2">File & remit at AZTaxes.gov by the 20th of the following month. "Taxable Gross" is what goes in AZTaxes.gov's Gross field on each RETAIL-017 line — it excludes labor and the mobile fee.</div>
    </div>
  );
}

// ── OWNER PAY CALCULATOR (Hub → Banking & Credit) ─────────────────────────────
// Suggests a safe biweekly draw off *real, live* job data instead of a gut
// number. Job margin (revenue − sales tax − parts cost) uses the exact same
// PAID/paidAt-gated methodology as JobsTab's monthNetProfit, just over a
// rolling 30-day window instead of calendar month — steadier while volume
// is still ramping up post-W2. The math lives in shared/business-metrics.js
// (ownerTakeHome) so Jarvis's take-home answer matches this panel.

// Next occurrence of a biweekly (every-14-days) cadence on/after `today`,
// anchored to any date on the cycle — past or future, doesn't matter.
function nextBiweeklyDate(anchorDate: string, today: string): string {
  const MS_DAY = 86400000;
  const anchor = new Date(anchorDate + 'T12:00:00');
  const now = new Date(today + 'T12:00:00');
  const diffDays = Math.round((now.getTime() - anchor.getTime()) / MS_DAY);
  const periods = Math.ceil(diffDays / 14);
  const next = new Date(anchor);
  next.setDate(anchor.getDate() + periods * 14);
  if (next.getTime() < now.getTime()) next.setDate(next.getDate() + 14);
  return next.toLocaleDateString('en-CA'); // YYYY-MM-DD, local
}

interface OverheadItem { id: string; name: string; amount: number }

export function OwnerPayPanel() {
  const helperPayouts = useHelperPayouts();
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [jobsError, setJobsError] = useState<string | null>(null);

  const [overheadItems, setOverheadItems] = useState<OverheadItem[]>([]);
  const [newItemName, setNewItemName] = useState('');
  const [newItemAmount, setNewItemAmount] = useState('');
  const [taxReservePct, setTaxReservePct] = useState('30');
  const [stripeFeePct, setStripeFeePct] = useState('2.928');
  const [payAnchorDate, setPayAnchorDate] = useState('');
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const [drawAmount, setDrawAmount] = useState('');
  const [drawDate, setDrawDate] = useState('');
  const [loggingDraw, setLoggingDraw] = useState(false);
  const [drawLogged, setDrawLogged] = useState(false);
  const [drawError, setDrawError] = useState<string | null>(null);
  const [drawTouched, setDrawTouched] = useState(false);

  useEffect(() => {
    getAllJobs().then(setJobs).catch(e => setJobsError(e.message ?? 'Failed to load jobs'));
  }, []);

  useEffect(() => {
    adminPost('get-owner-pay-settings')
      .then((data: any) => {
        setOverheadItems(Array.isArray(data?.overheadItems) ? data.overheadItems : []);
        setTaxReservePct(data?.taxReservePct != null ? String(Math.round(data.taxReservePct * 100)) : '30');
        setStripeFeePct(data?.stripeFeePct != null ? String(Math.round(data.stripeFeePct * 10000) / 100) : '2.928');
        setPayAnchorDate(data?.payAnchorDate || '');
        setSettingsLoading(false);
      })
      .catch(() => setSettingsLoading(false));
  }, []);

  async function persistSettings(items: OverheadItem[]) {
    setSavingSettings(true);
    setSettingsError(null);
    setSettingsSaved(false);
    try {
      await adminPost('set-owner-pay-settings', {
        taxReservePct: (parseFloat(taxReservePct) || 0) / 100,
        payAnchorDate: payAnchorDate || null,
        overheadItems: items,
        stripeFeePct: (parseFloat(stripeFeePct) || 0) / 100,
      });
      setSettingsSaved(true);
    } catch (e: any) {
      setSettingsError(e.message ?? 'Failed to save');
    }
    setSavingSettings(false);
  }

  function addOverheadItem() {
    const name = newItemName.trim();
    const amount = parseFloat(newItemAmount);
    if (!name || !(amount >= 0)) return;
    const updated = [...overheadItems, { id: crypto.randomUUID(), name, amount }];
    setOverheadItems(updated);
    setNewItemName('');
    setNewItemAmount('');
    persistSettings(updated);
  }

  function updateOverheadItem(id: string, field: 'name' | 'amount', value: string) {
    const updated = overheadItems.map(i => i.id === id
      ? { ...i, [field]: field === 'amount' ? (parseFloat(value) || 0) : value }
      : i);
    setOverheadItems(updated);
  }

  function removeOverheadItem(id: string) {
    const updated = overheadItems.filter(i => i.id !== id);
    setOverheadItems(updated);
    persistSettings(updated);
  }

  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' });
  const overheadTotal = overheadItems.reduce((s, i) => s + (i.amount || 0), 0);
  const taxPctNum = (parseFloat(taxReservePct) || 0) / 100;
  const stripePctNum = (parseFloat(stripeFeePct) || 0) / 100;

  // Same shared formula Jarvis uses for take-home (shared/business-metrics.js).
  const window30 = resolvePeriodWindow('last_30_days');
  const cardRevenue30 = jobs ? cardRevenue(jobs, window30.inWindow) : null;
  const pay = jobs ? ownerTakeHome(jobs, window30, {
    taxReservePct: taxPctNum, stripeFeePct: stripePctNum, monthlyOverhead: overheadTotal,
  }, helperPayouts) : null;
  const jobMargin30 = pay ? pay.jobMargin : null;
  const estStripeFees30 = pay ? pay.stripeFees : 0;
  const businessNetProfit30 = pay ? pay.businessNet : null;
  const inDeficit = pay ? pay.inDeficit : false;
  const taxReserveAmt = pay ? pay.taxReserve : 0;
  const spendable30 = pay ? pay.takeHome : 0;

  const suggestedPerPayday = spendable30 > 0 ? Math.max(0, Math.round((spendable30 / 30) * 14 * 100) / 100) : 0;

  const nextPayday = payAnchorDate ? nextBiweeklyDate(payAnchorDate, todayStr) : null;

  const effectiveDrawAmount = drawTouched ? drawAmount : String(suggestedPerPayday || '');
  const effectiveDrawDate = drawDate || nextPayday || todayStr;

  async function logDraw() {
    const amt = parseFloat(effectiveDrawAmount);
    if (!(amt > 0)) { setDrawError('Enter an amount greater than 0'); return; }
    setLoggingDraw(true);
    setDrawError(null);
    setDrawLogged(false);
    try {
      await adminPost('add-equity-entry', {
        entryType: 'draw',
        amount: amt,
        note: 'Biweekly owner pay',
        entryDate: effectiveDrawDate,
      });
      setDrawLogged(true);
      setDrawTouched(false);
      setDrawAmount('');
      setDrawDate('');
    } catch (e: any) {
      setDrawError(e.message ?? 'Failed to log draw');
    }
    setLoggingDraw(false);
  }

  const row = (label: string, val: string, cls = 'text-gray-300') => (
    <div className="flex justify-between text-xs py-1">
      <span className="text-gray-500">{label}</span>
      <span className={`font-mono font-bold ${cls}`}>{val}</span>
    </div>
  );

  return (
    <div>
      <div className="text-gray-600 text-xs mb-4">
        Sized off your actual last 30 days of paid jobs, not a guess. Line up your real monthly overhead below and it's treated as a real cost — same for the Stripe fee estimate, which only covers card payments logged since payment tracking started (older jobs without a full log aren't included).
      </div>

      {/* Overhead line items */}
      <div className="border border-gray-800 p-3 mb-4">
        <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mb-2">Monthly Overhead</div>
        {overheadItems.length === 0 && (
          <div className="text-gray-700 text-xs italic py-2">No line items yet — add insurance, subscriptions, licensing, etc. below.</div>
        )}
        <div className="space-y-1.5 mb-2">
          {overheadItems.map(item => (
            <div key={item.id} className="flex items-center gap-2">
              <input type="text" value={item.name}
                onChange={e => updateOverheadItem(item.id, 'name', e.target.value)}
                onBlur={() => persistSettings(overheadItems)}
                placeholder="e.g. Progressive Insurance"
                className="flex-1 bg-gray-900 border border-gray-700 text-white text-xs px-2.5 py-2 outline-none focus:border-cyan-700" />
              <div className="flex items-center gap-1 bg-gray-900 border border-gray-700 px-2 w-28 flex-shrink-0">
                <span className="text-gray-500 text-xs font-bold">$</span>
                <input type="number" min="0" step="1" value={item.amount || ''}
                  onChange={e => updateOverheadItem(item.id, 'amount', e.target.value)}
                  onBlur={() => persistSettings(overheadItems)}
                  className="bg-transparent text-white py-2 text-xs font-mono w-full outline-none" />
              </div>
              <button onClick={() => removeOverheadItem(item.id)} className="text-gray-600 hover:text-red-500 text-lg leading-none flex-shrink-0 px-1">×</button>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2 pt-2 border-t border-gray-800">
          <input type="text" value={newItemName} onChange={e => setNewItemName(e.target.value)}
            placeholder="+ Add line item (name)"
            className="flex-1 bg-gray-900 border border-gray-700 text-white text-xs px-2.5 py-2 outline-none focus:border-cyan-700 placeholder-gray-700" />
          <div className="flex items-center gap-1 bg-gray-900 border border-gray-700 px-2 w-28 flex-shrink-0">
            <span className="text-gray-500 text-xs font-bold">$</span>
            <input type="number" min="0" step="1" value={newItemAmount} onChange={e => setNewItemAmount(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') addOverheadItem(); }}
              placeholder="0" className="bg-transparent text-white py-2 text-xs font-mono w-full outline-none placeholder-gray-700" />
          </div>
          <button onClick={addOverheadItem} disabled={!newItemName.trim() || !newItemAmount}
            className="text-xs font-bold uppercase tracking-wider px-3 py-2 border border-cyan-700 text-cyan-500 hover:bg-cyan-900/20 transition-colors disabled:opacity-30 flex-shrink-0">Add</button>
        </div>
        <div className="flex justify-between text-xs pt-2 mt-2 border-t border-gray-800">
          <span className="text-gray-500 font-bold uppercase tracking-wider">Total</span>
          <span className="text-white font-mono font-bold">${overheadTotal.toFixed(2)}/mo</span>
        </div>
      </div>

      {/* Other settings */}
      <div className="border border-gray-800 p-3 mb-4 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-gray-600 text-xs font-bold uppercase tracking-wider mb-1">Card Processing Fee % (Bluevine)</label>
            <div className="flex items-center gap-1 bg-gray-900 border border-gray-700 px-2.5">
              <input type="number" min="0" max="100" step="0.01" value={stripeFeePct} onChange={e => setStripeFeePct(e.target.value)}
                className="bg-transparent text-white py-2 text-sm font-mono w-full outline-none" />
              <span className="text-gray-500 text-xs font-bold">%</span>
            </div>
          </div>
          <div>
            <label className="block text-gray-600 text-xs font-bold uppercase tracking-wider mb-1">Tax Reserve %</label>
            <div className="flex items-center gap-1 bg-gray-900 border border-gray-700 px-2.5">
              <input type="number" min="0" max="100" step="1" value={taxReservePct} onChange={e => setTaxReservePct(e.target.value)}
                className="bg-transparent text-white py-2 text-sm font-mono w-full outline-none" />
              <span className="text-gray-500 text-xs font-bold">%</span>
            </div>
          </div>
        </div>
        <div className="text-gray-700 text-xs">2.928% is your real July 2026 blended rate — $76.71 application fee (Bluevine's markup on Stripe) on $2,620.16 gross card sales, per your Stripe dashboard. Update this whenever you check a fresh month.</div>
        <div>
          <label className="block text-gray-600 text-xs font-bold uppercase tracking-wider mb-1">Any Payday Tuesday (sets the cadence)</label>
          <input type="date" value={payAnchorDate} onChange={e => setPayAnchorDate(e.target.value)}
            className="w-full bg-gray-900 border border-gray-700 text-white px-2.5 py-2 text-sm outline-none" />
        </div>
        <button aria-busy={!!savingSettings} onClick={() => persistSettings(overheadItems)} disabled={savingSettings || settingsLoading}
          className="w-full py-2 text-xs font-bold uppercase tracking-wider border border-cyan-700 text-cyan-500 hover:bg-cyan-900/20 transition-colors disabled:opacity-50">
          {savingSettings ? 'Saving…' : settingsSaved ? '✓ Saved' : 'Save Settings'}
        </button>
        {settingsError && <div className="text-red-400 text-xs">{settingsError}</div>}
      </div>

      {jobsError && <div className="text-red-400 text-xs mb-3">{jobsError}</div>}

      {jobs && (
        <>
          {/* Breakdown */}
          <div className="border border-gray-800 p-3 mb-4">
            {row('Job Margin (last 30 days)', `$${(jobMargin30 ?? 0).toFixed(2)}`)}
            {row('− Monthly Overhead', `-$${overheadTotal.toFixed(2)}`, 'text-red-400')}
            {row(`− Est. Card Processing Fees (${stripeFeePct || 0}% of $${(cardRevenue30 ?? 0).toFixed(2)} card revenue)`, `-$${estStripeFees30.toFixed(2)}`, 'text-red-400')}
            <div className="border-t border-gray-800 my-1" />
            {row('= Business Net Profit (30d)', `$${(businessNetProfit30 ?? 0).toFixed(2)}`, (businessNetProfit30 ?? 0) >= 0 ? 'text-white' : 'text-red-500')}
            {row(`− Tax Reserve (${taxReservePct || 0}%)`, `-$${taxReserveAmt.toFixed(2)}`, 'text-yellow-500')}
            <div className="border-t border-gray-800 my-1" />
            {row('= Spendable (30d)', `$${spendable30.toFixed(2)}`, spendable30 >= 0 ? 'text-emerald-400' : 'text-red-500')}
          </div>

          {inDeficit && (
            <div className="border border-red-900 bg-red-900/10 px-3 py-2.5 mb-4">
              <div className="text-red-400 text-xs font-bold uppercase tracking-wider mb-1">⚠ Job margin doesn't cover overhead + fees</div>
              <div className="text-red-300/80 text-xs">Last 30 days of paid jobs didn't clear your overhead and estimated Stripe fees — this window supports a $0 draw. Wait for the next payday to reassess rather than drawing from savings.</div>
            </div>
          )}

          {/* Suggested draw */}
          <div className="bg-gray-950 border border-emerald-900/50 p-4 text-center mb-4">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1">Suggested Per Payday</div>
            <div className={`text-3xl font-black font-mono ${suggestedPerPayday > 0 ? 'text-emerald-400' : 'text-gray-600'}`}>
              ${suggestedPerPayday.toFixed(2)}
            </div>
            {nextPayday && (
              <div className="text-gray-600 text-xs mt-1">Next payday: {new Date(nextPayday + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</div>
            )}
            {!payAnchorDate && <div className="text-gray-700 text-xs mt-1">Set a payday Tuesday above to see the next date.</div>}
          </div>

          {/* Log the draw */}
          <div className="border border-gray-800 p-3 space-y-2">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-wider">Log This Draw to the Equity Ledger</div>
            <div className="flex gap-2">
              <div className="flex items-center gap-1 bg-gray-900 border border-gray-700 px-2.5 flex-1">
                <span className="text-gray-500 text-xs font-bold">$</span>
                <input type="number" min="0" step="0.01"
                  value={effectiveDrawAmount}
                  onChange={e => { setDrawAmount(e.target.value); setDrawTouched(true); }}
                  className="bg-transparent text-white py-2 text-sm font-mono w-full outline-none" />
              </div>
              <input type="date" value={effectiveDrawDate} onChange={e => setDrawDate(e.target.value)}
                className="bg-gray-900 border border-gray-700 text-white px-2.5 py-2 text-sm outline-none" />
            </div>
            <button onClick={logDraw} disabled={loggingDraw}
              className="w-full py-2.5 text-xs font-bold uppercase tracking-wider border border-emerald-700 text-emerald-500 hover:bg-emerald-900/20 transition-colors disabled:opacity-50">
              {loggingDraw ? 'Logging…' : drawLogged ? '✓ Logged — see Equity Ledger in Hub → Banking' : '+ Log This Draw'}
            </button>
            {drawError && <div className="text-red-400 text-xs">{drawError}</div>}
          </div>
        </>
      )}

      {!jobs && !jobsError && <div className="text-gray-600 text-xs py-4 text-center">Loading job data…</div>}
    </div>
  );
}

// ── OWNER'S EQUITY LEDGER (Hub → Banking & Credit) ────────────────────────────
// Tracks the two sides Michael needs: Contributions (personal money put into
// the business — parts fronted on a personal card, seed cash, etc.) and Draws
// (money paid back out to him, including reimbursements). Running balance =
// total contributions − total draws. This is bookkeeping context only — it's
// not a loan and doesn't affect taxable income either way for an LLC.
interface EquityEntry {
  id: string;
  entry_type: 'contribution' | 'draw';
  amount: number;
  note: string;
  entry_date: string;
  created_at: string;
}

function EquityTracker() {
  const [entries, setEntries] = useState<EquityEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [entryType, setEntryType] = useState<'contribution' | 'draw'>('draw');
  const [amountInput, setAmountInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [dateInput, setDateInput] = useState(() => phoenixYmd(new Date()));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editType, setEditType] = useState<'contribution' | 'draw'>('draw');
  const [editAmount, setEditAmount] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);


  function load() {
    setLoading(true);
    adminPost('list-equity-entries')
      .then((data: EquityEntry[]) => { setEntries(data || []); setLoading(false); })
      .catch(() => setLoading(false));
  }

  useEffect(load, []);

  async function addEntry() {
    const amount = parseFloat(amountInput);
    if (!(amount > 0)) { setError('Enter an amount greater than 0'); return; }
    setSaving(true);
    setError(null);
    try {
      await adminPost('add-equity-entry', { entryType, amount, note: noteInput, entryDate: dateInput });
      setAmountInput('');
      setNoteInput('');
      load();
    } catch (e: any) {
      setError(e.message ?? 'Failed to save');
    }
    setSaving(false);
  }

  async function removeEntry(id: string, from: EventTarget) {
    if (!confirm('Delete this entry?')) return;
    try {
      await adminPost('delete-equity-entry', { id });
      collapseThen(from, () => setEntries(prev => prev.filter(e => e.id !== id)));
      toast('Entry deleted');
    } catch (e: any) {
      setError(e.message ?? 'Failed to delete');
    }
  }

  function startEdit(entry: EquityEntry) {
    setEditingId(entry.id);
    setEditType(entry.entry_type);
    setEditAmount(String(entry.amount));
    setEditNote(entry.note || '');
    setEditDate(entry.entry_date);
    setEditError(null);
  }

  async function saveEdit(id: string) {
    const amount = parseFloat(editAmount);
    if (!(amount > 0)) { setEditError('Enter an amount greater than 0'); return; }
    if (!editDate) { setEditError('Pick a date'); return; }
    setEditSaving(true);
    setEditError(null);
    try {
      const updated = await adminPost('patch-equity-entry', {
        id, entryType: editType, amount, note: editNote, entryDate: editDate,
      });
      setEntries(prev => prev.map(e => e.id === id ? (updated || { ...e, entry_type: editType, amount, note: editNote, entry_date: editDate }) : e));
      setEditingId(null);
    } catch (e: any) {
      setEditError(e.message ?? 'Failed to save');
    }
    setEditSaving(false);
  }

  const totalContributions = entries.filter(e => e.entry_type === 'contribution').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const totalDraws = entries.filter(e => e.entry_type === 'draw').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const balance = Math.round((totalContributions - totalDraws) * 100) / 100;

  return (
    <div className="mt-4 border border-gray-800 bg-gray-900/30 p-4">
      <div className="text-gray-400 text-xs font-bold uppercase tracking-widest mb-1">🏦 Owner's Equity Ledger</div>
      <div className="text-gray-600 text-xs mb-3">
        Contributions = personal money you've put into the business (parts fronted, seed cash, expenses paid personally — you're already tracking these in Zoho). Draws = money the business has paid back to you. Balance below is what the business still owes you, or how far ahead it's paid you back.
      </div>

      <div className="grid grid-cols-3 gap-2 mb-4 text-center">
        <div className="bg-gray-900 border border-emerald-900 px-2 py-2">
          <div className="text-emerald-600 text-xs font-bold uppercase tracking-wider mb-0.5">Contributions</div>
          <div className="text-emerald-400 text-sm font-mono font-bold">${totalContributions.toFixed(2)}</div>
        </div>
        <div className="bg-gray-900 border border-orange-900 px-2 py-2">
          <div className="text-orange-600 text-xs font-bold uppercase tracking-wider mb-0.5">Draws</div>
          <div className="text-orange-400 text-sm font-mono font-bold">${totalDraws.toFixed(2)}</div>
        </div>
        <div className="bg-gray-900 border border-cyan-900 px-2 py-2">
          <div className="text-cyan-600 text-xs font-bold uppercase tracking-wider mb-0.5">Balance</div>
          <div className={`text-sm font-mono font-bold ${balance >= 0 ? 'text-cyan-400' : 'text-red-400'}`}>${balance.toFixed(2)}</div>
        </div>
      </div>

      {/* Add entry */}
      <div className="border border-gray-800 p-3 mb-4 space-y-2">
        <div className="flex gap-2">
          <button
            onClick={() => setEntryType('contribution')}
            className={`flex-1 py-2 text-xs font-bold uppercase tracking-wider border transition-colors ${entryType === 'contribution' ? 'bg-emerald-900/20 border-emerald-800 text-emerald-400' : 'border-gray-800 text-gray-500 hover:text-gray-300'}`}
          >Contribution (in)</button>
          <button
            onClick={() => setEntryType('draw')}
            className={`flex-1 py-2 text-xs font-bold uppercase tracking-wider border transition-colors ${entryType === 'draw' ? 'bg-orange-900/20 border-orange-800 text-orange-400' : 'border-gray-800 text-gray-500 hover:text-gray-300'}`}
          >Draw / Payback (out)</button>
        </div>
        <div className="flex gap-2">
          <div className="flex items-center gap-1 bg-gray-900 border border-gray-700 px-2.5 flex-1">
            <span className="text-gray-500 text-xs font-bold">$</span>
            <input
              type="number" min="0" step="0.01" placeholder="0.00"
              value={amountInput}
              onChange={e => setAmountInput(e.target.value)}
              className="bg-transparent text-white py-2 text-sm font-mono w-full outline-none placeholder-gray-700"
            />
          </div>
          <input
            type="date"
            value={dateInput}
            onChange={e => setDateInput(e.target.value)}
            className="bg-gray-900 border border-gray-700 text-white px-2.5 py-2 text-sm outline-none"
          />
        </div>
        <input
          type="text" placeholder="Note (e.g. O'Reilly parts run, personal card)"
          value={noteInput}
          onChange={e => setNoteInput(e.target.value)}
          className="w-full bg-gray-900 border border-gray-700 text-white px-2.5 py-2 text-sm outline-none placeholder-gray-700"
        />
        <button aria-busy={!!saving}
          onClick={addEntry}
          disabled={saving}
          className="w-full py-2.5 text-xs font-bold uppercase tracking-wider border border-cyan-700 text-cyan-500 hover:bg-cyan-900/20 transition-colors disabled:opacity-50"
        >{saving ? 'Saving…' : '+ Add Entry'}</button>
        {error && <div className="text-red-400 text-xs">{error}</div>}
      </div>

      {/* History — chronological, oldest first */}
      {loading ? (
        <div className="text-gray-600 text-xs py-4">Loading ledger…</div>
      ) : !entries.length ? (
        <div className="text-gray-700 text-xs italic py-2">No entries yet — log your first contribution or draw above.</div>
      ) : (
        <div className="space-y-1.5">
          {entries.map(e => (
            <div key={e.id} data-row className="bg-gray-900/40 border border-gray-800 px-3 py-2">
              {editingId === e.id ? (
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <button
                      onClick={() => setEditType('contribution')}
                      className={`flex-1 py-1.5 text-xs font-bold uppercase tracking-wider border transition-colors ${editType === 'contribution' ? 'bg-emerald-900/20 border-emerald-800 text-emerald-400' : 'border-gray-800 text-gray-500 hover:text-gray-300'}`}
                    >Contribution</button>
                    <button
                      onClick={() => setEditType('draw')}
                      className={`flex-1 py-1.5 text-xs font-bold uppercase tracking-wider border transition-colors ${editType === 'draw' ? 'bg-orange-900/20 border-orange-800 text-orange-400' : 'border-gray-800 text-gray-500 hover:text-gray-300'}`}
                    >Draw</button>
                  </div>
                  <div className="flex gap-2">
                    <div className="flex items-center gap-1 bg-gray-950 border border-gray-700 px-2.5 flex-1">
                      <span className="text-gray-500 text-xs font-bold">$</span>
                      <input
                        type="number" min="0" step="0.01"
                        value={editAmount}
                        onChange={ev => setEditAmount(ev.target.value)}
                        className="bg-transparent text-white py-1.5 text-sm font-mono w-full outline-none"
                      />
                    </div>
                    <input
                      type="date"
                      value={editDate}
                      onChange={ev => setEditDate(ev.target.value)}
                      className="bg-gray-950 border border-gray-700 text-white px-2.5 py-1.5 text-sm outline-none"
                    />
                  </div>
                  <input
                    type="text" placeholder="Note"
                    value={editNote}
                    onChange={ev => setEditNote(ev.target.value)}
                    className="w-full bg-gray-950 border border-gray-700 text-white px-2.5 py-1.5 text-sm outline-none placeholder-gray-700"
                  />
                  {editError && <div className="text-red-400 text-xs">{editError}</div>}
                  <div className="flex gap-2">
                    <button aria-busy={!!editSaving}
                      onClick={() => saveEdit(e.id)}
                      disabled={editSaving}
                      className="flex-1 text-xs font-bold uppercase tracking-wider px-3 py-2 bg-cyan-700 hover:bg-cyan-600 text-white transition-colors disabled:opacity-50"
                    >{editSaving ? 'Saving…' : 'Save'}</button>
                    <button
                      onClick={() => setEditingId(null)}
                      disabled={editSaving}
                      className="flex-1 text-xs font-bold uppercase tracking-wider px-3 py-2 border border-gray-700 text-gray-400 hover:text-white transition-colors"
                    >Cancel</button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className={`text-xs font-bold uppercase tracking-wider ${e.entry_type === 'contribution' ? 'text-emerald-500' : 'text-orange-500'}`}>
                      {e.entry_type === 'contribution' ? 'Contribution' : 'Draw'}
                    </div>
                    <div className="text-gray-500 text-xs truncate">{e.note || '—'} · {new Date(e.entry_date + 'T00:00:00').toLocaleDateString('en-US')}</div>
                  </div>
                  <div className="flex items-center gap-3 flex-shrink-0">
                    <span className={`font-mono text-sm font-bold ${e.entry_type === 'contribution' ? 'text-emerald-400' : 'text-orange-400'}`}>
                      {e.entry_type === 'contribution' ? '+' : '-'}${Number(e.amount).toFixed(2)}
                    </span>
                    <button onClick={() => startEdit(e)} className="text-xs font-bold uppercase tracking-wider px-2 py-1 border border-gray-700 text-gray-500 hover:text-white hover:border-gray-500 transition-colors">Edit</button>
                    <button onClick={ev => removeEntry(e.id, ev.currentTarget)} className="text-gray-600 hover:text-red-500 transition-colors" title="Delete">×</button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── REVENUE PANEL (Hub) ──────────────────────────────────────────────────────
// Same payments-aware, fallback-to-paidAt accounting as JobsTab's monthRevenue,
// generalized to per-entry {date, amount} so it can be bucketed by day or month.
function revenueEntriesFor(b: any): { date: string; amount: number }[] {
  return moneyEntriesForJob(jobFromRow(b)).map(e => ({ date: e.date, amount: e.amount }));
}

function netProfitEntriesFor(b: any): { date: string; amount: number }[] {
  return moneyEntriesForJob(jobFromRow(b)).map(e => ({ date: e.date, amount: e.netProfit }));
}

function LineGraph({ points, points2, series2Label, series2Color, valueFmt }: {
  points: { label: string; value: number }[];
  points2?: { label: string; value: number }[];
  series2Label?: string;
  series2Color?: string;
  valueFmt: (n: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 600, H = 220, PAD_L = 8, PAD_R = 8, PAD_T = 16, PAD_B = 28;
  const innerW = W - PAD_L - PAD_R, innerH = H - PAD_T - PAD_B;
  const s2Color = series2Color || '#3b82f6';
  const allValues = points.map(p => p.value).concat((points2 || []).map(p => p.value));
  // Net profit can dip negative in a given period, so scale on a real
  // min/max domain instead of assuming a zero floor like the old
  // revenue-only version did.
  const max = Math.max(1, ...allValues);
  const min = Math.min(0, ...allValues);
  const range = max - min || 1;
  const n = points.length;
  const x = (i: number) => PAD_L + (n <= 1 ? innerW / 2 : (innerW * i) / (n - 1));
  const y = (v: number) => PAD_T + innerH - (innerH * (v - min)) / range;
  const zeroY = y(0);
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${x(n - 1).toFixed(1)} ${zeroY.toFixed(1)} L ${x(0).toFixed(1)} ${zeroY.toFixed(1)} Z`;
  const line2Path = points2 && points2.length
    ? points2.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ')
    : '';
  // Show every label if there are few points (months), thin them out for days
  const labelStep = n <= 12 ? 1 : Math.ceil(n / 8);

  return (
    <div className="relative">
      {points2 && points2.length > 0 && (
        <div className="flex items-center gap-4 mb-2 text-xs font-bold uppercase tracking-wider">
          <span className="flex items-center gap-1.5 text-emerald-400"><span className="w-2.5 h-2.5 rounded-full bg-emerald-400 inline-block" /> Revenue</span>
          <span className="flex items-center gap-1.5" style={{ color: s2Color }}><span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: s2Color }} /> {series2Label || 'Net Profit'}</span>
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto touch-none" preserveAspectRatio="none">
        {/* horizontal gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map(f => (
          <line key={f} x1={PAD_L} x2={W - PAD_R} y1={PAD_T + innerH * (1 - f)} y2={PAD_T + innerH * (1 - f)} stroke="#1f2937" strokeWidth="1" />
        ))}
        {/* zero baseline, only meaningful/visible when a series actually dips negative */}
        {min < 0 && <line x1={PAD_L} x2={W - PAD_R} y1={zeroY} y2={zeroY} stroke="#374151" strokeWidth="1" strokeDasharray="3,3" />}
        <path d={areaPath} fill="url(#revGrad)" opacity="0.25" />
        <path d={linePath} fill="none" stroke="#34d399" strokeWidth="2.5" />
        {line2Path && <path d={line2Path} fill="none" stroke={s2Color} strokeWidth="2.5" />}
        <defs>
          <linearGradient id="revGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#34d399" stopOpacity="0.8" />
            <stop offset="100%" stopColor="#34d399" stopOpacity="0" />
          </linearGradient>
        </defs>
        {points.map((p, i) => (
          <g key={i}>
            <circle cx={x(i)} cy={y(p.value)} r={hover === i ? 5 : 3} fill="#34d399" stroke="#052e21" strokeWidth="1.5" />
            {points2 && points2[i] && (
              <circle cx={x(i)} cy={y(points2[i].value)} r={hover === i ? 5 : 3} fill={s2Color} stroke="#0f172a" strokeWidth="1.5" />
            )}
            {/* invisible wide hit area for touch/hover */}
            <rect
              x={x(i) - (innerW / n) / 2} y={PAD_T} width={innerW / n || innerW} height={innerH}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onTouchStart={() => setHover(i)}
            />
          </g>
        ))}
        {points.map((p, i) => (
          i % labelStep === 0 || i === n - 1 ? (
            <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="#4b5563">{p.label}</text>
          ) : null
        ))}
      </svg>
      {hover !== null && points[hover] && (
        <div className="absolute top-1 right-1 bg-gray-950 border border-emerald-800 px-2.5 py-1.5 text-right pointer-events-none space-y-0.5">
          <div className="text-gray-500 text-xs font-bold uppercase tracking-wider">{points[hover].label}</div>
          <div className="text-emerald-400 text-sm font-mono font-bold">{valueFmt(points[hover].value)}</div>
          {points2 && points2[hover] && (
            <div className="text-sm font-mono font-bold" style={{ color: s2Color }}>{valueFmt(points2[hover].value)}</div>
          )}
        </div>
      )}
    </div>
  );
}

// Local YYYY-MM-DD for a Date, and an inclusive [start, end] day-string check —
// avoids UTC/timezone drift when comparing to <input type="date"> values.
function toDateInputStr(d: Date): string {
  return phoenixYmd(d);
}
function inDateRange(iso: string, start: string, end: string): boolean {
  if (!start || !end) return false;
  const day = phoenixYmd(new Date(iso));
  return day >= start && day <= end;
}

function RevenuePanel() {
  const [rows, setRows] = useState<any[]>([]);
  const helperPayouts = useHelperPayouts();
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'month' | 'year' | 'range'>('month');
  const [monthOffset, setMonthOffset] = useState(0); // 0 = current month
  const [yearOffset, setYearOffset] = useState(0);    // 0 = current year
  const today = toDateInputStr(new Date());
  const [rangeStart, setRangeStart] = useState(today);
  const [rangeEnd, setRangeEnd] = useState(today);

  useEffect(() => {
    adminPost('list-bookings')
      .then((data: any[]) => { setRows(data || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-gray-600 text-xs py-8 text-center animate-pulse">Loading revenue…</div>;

  const allEntries = rows.flatMap(revenueEntriesFor).filter(e => e.date);
  // Helper pay comes off net profit on the day it was paid (noon UTC = same Arizona day).
  // The owner's own pay never does (laborPaid in shared/business-metrics.js skips owner_draw;
  // this chart counted it and showed November $250 under the dashboard).
  const allNetProfitEntries = [...rows.flatMap(netProfitEntriesFor), ...helperPayouts.filter(p => p.owner_draw !== true).map(p => ({ date: `${p.paid_on}T12:00:00Z`, amount: -Number(p.amount || 0) }))].filter(e => e.date);

  const now = new Date();
  const nowPhx = phoenixDateParts(now);
  const targetMonthDate = new Date(Date.UTC(nowPhx.year, nowPhx.month - 1 + monthOffset, 1, 12));
  const targetYear = nowPhx.year + yearOffset;

  let points: { label: string; value: number }[] = [];
  let netProfitPoints: { label: string; value: number }[] = [];
  let periodLabel = '';
  let periodTotal = 0;
  let periodNetProfitTotal = 0;

  if (mode === 'month') {
    const y = targetMonthDate.getUTCFullYear(), m = targetMonthDate.getUTCMonth();
    const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const dailyTotals = new Array(daysInMonth).fill(0);
    const dailyNetProfitTotals = new Array(daysInMonth).fill(0);
    for (const e of allEntries) {
      const d = phoenixDateParts(new Date(e.date));
      if (d.year === y && d.month === m + 1) dailyTotals[d.day - 1] += e.amount;
    }
    for (const e of allNetProfitEntries) {
      const d = phoenixDateParts(new Date(e.date));
      if (d.year === y && d.month === m + 1) dailyNetProfitTotals[d.day - 1] += e.amount;
    }
    let running = 0;
    points = dailyTotals.map((amt, i) => { running += amt; return { label: String(i + 1), value: Math.round(running * 100) / 100 }; });
    let runningNP = 0;
    netProfitPoints = dailyNetProfitTotals.map((amt, i) => { runningNP += amt; return { label: String(i + 1), value: Math.round(runningNP * 100) / 100 }; });
    periodLabel = targetMonthDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    periodTotal = running;
    periodNetProfitTotal = runningNP;
  } else {
    const monthTotals = new Array(12).fill(0);
    const monthNetProfitTotals = new Array(12).fill(0);
    for (const e of allEntries) {
      const d = phoenixDateParts(new Date(e.date));
      if (d.year === targetYear) monthTotals[d.month - 1] += e.amount;
    }
    for (const e of allNetProfitEntries) {
      const d = phoenixDateParts(new Date(e.date));
      if (d.year === targetYear) monthNetProfitTotals[d.month - 1] += e.amount;
    }
    let running = 0;
    const MONTH_ABBR = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    points = monthTotals.map((amt, i) => { running += amt; return { label: MONTH_ABBR[i], value: Math.round(running * 100) / 100 }; });
    let runningNP = 0;
    netProfitPoints = monthNetProfitTotals.map((amt, i) => { runningNP += amt; return { label: MONTH_ABBR[i], value: Math.round(runningNP * 100) / 100 }; });
    periodLabel = String(targetYear);
    periodTotal = running;
    periodNetProfitTotal = runningNP;
  }

  const hasAnyData = points.some(p => p.value > 0) || netProfitPoints.some(p => p.value !== 0);

  // Custom date-range totals — straight sums (not cumulative), gross
  // revenue vs net profit, over an inclusive start/end day range.
  const rangeGross = allEntries
    .filter(e => inDateRange(e.date, rangeStart, rangeEnd))
    .reduce((s, e) => s + e.amount, 0);
  const rangeNet = allNetProfitEntries
    .filter(e => inDateRange(e.date, rangeStart, rangeEnd))
    .reduce((s, e) => s + e.amount, 0);
  const rangeValid = !!rangeStart && !!rangeEnd && rangeStart <= rangeEnd;

  return (
    <div>
      {/* Month / Year / Custom Range toggle */}
      <div className="flex gap-2 mb-4">
        <button
          onClick={() => setMode('month')}
          className={`flex-1 py-2.5 text-xs font-bold uppercase tracking-wider border transition-colors ${mode === 'month' ? 'bg-emerald-900/20 border-emerald-800 text-emerald-400' : 'border-gray-800 text-gray-500 hover:text-gray-300'}`}
        >By Month</button>
        <button
          onClick={() => setMode('year')}
          className={`flex-1 py-2.5 text-xs font-bold uppercase tracking-wider border transition-colors ${mode === 'year' ? 'bg-emerald-900/20 border-emerald-800 text-emerald-400' : 'border-gray-800 text-gray-500 hover:text-gray-300'}`}
        >By Year</button>
        <button
          onClick={() => setMode('range')}
          className={`flex-1 py-2.5 text-xs font-bold uppercase tracking-wider border transition-colors ${mode === 'range' ? 'bg-emerald-900/20 border-emerald-800 text-emerald-400' : 'border-gray-800 text-gray-500 hover:text-gray-300'}`}
        >Custom Range</button>
      </div>

      {mode === 'range' ? (
        <div>
          {/* Date range pickers */}
          <div className="flex items-center gap-2 mb-4">
            <div className="flex-1">
              <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">Start</label>
              <input type="date" value={rangeStart} max={rangeEnd || undefined} onChange={e => setRangeStart(e.target.value)}
                className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-emerald-600 transition-colors" />
            </div>
            <span className="text-gray-600 text-xs pt-5">to</span>
            <div className="flex-1">
              <label className="block text-gray-500 text-xs font-bold uppercase tracking-wider mb-1">End</label>
              <input type="date" value={rangeEnd} min={rangeStart || undefined} onChange={e => setRangeEnd(e.target.value)}
                className="w-full bg-gray-900 text-white text-sm px-3 py-2 outline-none border border-gray-700 focus:border-emerald-600 transition-colors" />
            </div>
          </div>

          {/* Quick presets */}
          <div className="flex gap-2 mb-4">
            {[
              { label: '7D', days: 7 },
              { label: '30D', days: 30 },
              { label: '90D', days: 90 },
              { label: 'YTD', days: null },
            ].map(p => (
              <button key={p.label}
                onClick={() => {
                  const end = new Date();
                  // YTD starts on Jan 1 of the Arizona year (not the device's local Jan 1).
                  setRangeStart(p.days === null ? `${toDateInputStr(end).slice(0, 4)}-01-01` : toDateInputStr(new Date(end.getTime() - (p.days - 1) * 86400000)));
                  setRangeEnd(toDateInputStr(end));
                }}
                className="flex-1 py-1.5 text-xs font-bold uppercase tracking-wider border border-gray-800 text-gray-500 hover:text-white hover:border-gray-600 transition-colors"
              >{p.label}</button>
            ))}
          </div>

          {!rangeValid ? (
            <div className="text-gray-700 text-xs italic py-16 text-center border border-gray-800 bg-gray-900/40">Pick a start and end date.</div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div className="border border-emerald-800 bg-emerald-900/10 p-4 text-center">
                <div className="text-emerald-400 text-2xl font-mono font-black">${rangeGross.toFixed(2)}</div>
                <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mt-1">Gross Revenue</div>
              </div>
              <div className="border border-blue-800 bg-blue-900/10 p-4 text-center">
                <div className="text-blue-400 text-2xl font-mono font-black">${rangeNet.toFixed(2)}</div>
                <div className="text-gray-500 text-xs font-bold uppercase tracking-wider mt-1">Net Profit</div>
              </div>
            </div>
          )}
          <div className="text-gray-700 text-xs mt-2">
            Gross = payments collected in range. Net = gross minus sales tax collected minus parts cost, attributed to each job's paid date.
          </div>
        </div>
      ) : (
        <>
      {/* Period nav */}
      <div className="flex items-center justify-between mb-3">
        <button
          onClick={() => mode === 'month' ? setMonthOffset(o => o - 1) : setYearOffset(o => o - 1)}
          className="w-8 h-8 flex items-center justify-center border border-gray-800 text-gray-500 hover:text-white hover:border-gray-600 transition-colors"
        >‹</button>
        <div className="text-center">
          <div className="text-white text-sm font-black">{periodLabel}</div>
          <div className="text-emerald-400 text-lg font-mono font-black">${periodTotal.toFixed(2)}</div>
          <div className="text-blue-400 text-xs font-mono font-bold">${periodNetProfitTotal.toFixed(2)} net</div>
        </div>
        <button
          onClick={() => mode === 'month' ? setMonthOffset(o => Math.min(0, o + 1)) : setYearOffset(o => Math.min(0, o + 1))}
          disabled={mode === 'month' ? monthOffset === 0 : yearOffset === 0}
          className="w-8 h-8 flex items-center justify-center border border-gray-800 text-gray-500 hover:text-white hover:border-gray-600 transition-colors disabled:opacity-30 disabled:hover:text-gray-500 disabled:hover:border-gray-800"
        >›</button>
      </div>

      {/* Graph */}
      <div className="border border-gray-800 bg-gray-900/40 p-3">
        {hasAnyData ? (
          <LineGraph points={points} points2={netProfitPoints} series2Label="Net Profit" series2Color="#3b82f6" valueFmt={n => `$${n.toFixed(2)}`} />
        ) : (
          <div className="text-gray-700 text-xs italic py-16 text-center">No paid revenue in this period.</div>
        )}
      </div>
      <div className="text-gray-700 text-xs mt-2">
        {mode === 'month' ? 'Cumulative revenue and net profit by day of month.' : 'Cumulative revenue and net profit by month of year.'} Tap/hover a point for that day/month's running totals.
      </div>
        </>
      )}
    </div>
  );
}

// ── RECOVERY PANEL (Hub) ─────────────────────────────────────────────────────
// Read-only lookup into whichever backup is selected above — pulls just the
// booking IDs you paste in, straight out of that snapshot, without touching
// the live database. For checking what a job looked like before a bad edit
// overwrote it (e.g. a customer-merge cascade), before deciding how to fix
// the live row by hand.
function BackupBookingInspector({ backupKey }: { backupKey: string }) {
  const [open, setOpen] = useState(false);
  const [idsText, setIdsText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<any[] | null>(null);

  async function run() {
    const bookingIds = idsText.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
    if (!backupKey || bookingIds.length === 0) return;
    setLoading(true);
    setError(null);
    setRows(null);
    try {
      const result = await adminPost('inspect-backup-bookings', { key: backupKey, bookingIds });
      setRows(result || []);
    } catch (e: any) {
      setError(e.message ?? 'Lookup failed');
    }
    setLoading(false);
  }

  return (
    <div className="mt-4 border-t border-gray-800 pt-4">
      <button type="button" onClick={() => setOpen(v => !v)}
        className="text-cyan-600 hover:text-cyan-400 text-xs font-bold uppercase tracking-wider transition-colors">
        {open ? '▾' : '▸'} Inspect Bookings in Selected Backup (read-only)
      </button>
      {open && (
        <div className="mt-3 space-y-2">
          <div className="text-gray-500 text-xs">
            Looks up specific job IDs inside the backup selected above, without changing anything live. Paste GID-… ids, one per line or comma-separated.
          </div>
          <textarea value={idsText} onChange={e => setIdsText(e.target.value)} rows={3}
            placeholder="GID-1785180935122, GID-1785272578055, ..."
            className="w-full bg-gray-900 text-white text-xs font-mono px-3 py-2 outline-none border border-gray-700 focus:border-cyan-600 transition-colors" />
          <button type="button" onClick={run} disabled={loading || !backupKey || !idsText.trim()}
            className="border border-cyan-700 text-cyan-400 hover:bg-cyan-900/20 disabled:opacity-50 text-xs font-bold uppercase tracking-wider px-4 py-2 transition-colors">
            {loading ? 'Looking up…' : 'Look Up in This Backup'}
          </button>
          {error && <div className="text-red-400 text-xs">{error}</div>}
          {rows && rows.length === 0 && <div className="text-gray-600 text-xs italic">No matching booking IDs found in this backup.</div>}
          {rows && rows.length > 0 && (
            <div className="overflow-x-auto border border-gray-800">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-gray-900 text-gray-500 uppercase tracking-wider">
                    {['id','fname','lname','phone','email','vin','vehicle','service_address','notes'].map(h => (
                      <th key={h} className="text-left px-2 py-1.5 font-bold whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.id ?? i} className="border-t border-gray-800 text-gray-300">
                      {['id','fname','lname','phone','email','vin','vehicle','service_address','notes'].map(h => (
                        <td key={h} className="px-2 py-1.5 whitespace-pre-wrap max-w-[220px] align-top">{String(r[h] ?? '')}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RecoveryPanel() {
  const [status, setStatus] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const [backups, setBackups] = useState<{ key: string; uploaded: string; sizeBytes: number }[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [confirmText, setConfirmText] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreResult, setRestoreResult] = useState<any>(null);

  function load() {
    setLoading(true);
    adminPost('backup-status')
      .then(s => { setStatus(s); setLoading(false); })
      .catch(() => setLoading(false));
  }
  function loadBackups() {
    setBackupsLoading(true);
    adminPost('list-backups')
      .then(list => { setBackups(list || []); setBackupsLoading(false); if (list?.length) setSelectedKey(list[0].key); })
      .catch(() => setBackupsLoading(false));
  }
  useEffect(load, []);
  useEffect(loadBackups, []);

  async function runNow() {
    setRunning(true);
    setRunError(null);
    try {
      const s = await adminPost('run-backup');
      setStatus(s);
      loadBackups();
    } catch (e: any) {
      setRunError(e.message ?? 'Backup failed');
    }
    setRunning(false);
  }

  async function runRestore() {
    if (!selectedKey) return;
    if (restoreMode === 'replace' && confirmText.trim().toUpperCase() !== 'REPLACE') return;
    if (!confirm(
      restoreMode === 'replace'
        ? `This will DELETE everything currently in the database and replace it with the ${new Date(backups.find(b => b.key === selectedKey)?.uploaded ?? '').toLocaleString('en-US', { timeZone: 'America/Phoenix' })} backup. This cannot be undone. Continue?`
        : `This will restore jobs/notes/settings from the ${new Date(backups.find(b => b.key === selectedKey)?.uploaded ?? '').toLocaleString('en-US', { timeZone: 'America/Phoenix' })} backup, without deleting anything created since. Continue?`
    )) return;
    setRestoring(true);
    setRestoreError(null);
    setRestoreResult(null);
    try {
      const result = await adminPost('restore-backup', { key: selectedKey, mode: restoreMode, confirm: true });
      setRestoreResult(result);
      setConfirmText('');
    } catch (e: any) {
      await reportError(e, { source: 'RecoveryPanel.runRestore', key: selectedKey, mode: restoreMode });
      setRestoreError(e.message ?? 'Restore failed');
    }
    setRestoring(false);
  }

  const hoursAgo = status?.lastBackupAt ? (Date.now() - new Date(status.lastBackupAt).getTime()) / 3600000 : null;
  // Clear-as-day status: green if backed up in the last day, yellow within 2
  // days (probably just hasn't run yet today), red/never otherwise.
  const state: 'ok' | 'warn' | 'bad' = hoursAgo == null ? 'bad' : hoursAgo <= 26 ? 'ok' : hoursAgo <= 50 ? 'warn' : 'bad';
  const STATE_STYLE = {
    ok:   { bg: 'bg-emerald-900/20', border: 'border-emerald-700', text: 'text-emerald-400', label: '✅ Backed Up' },
    warn: { bg: 'bg-yellow-900/20',  border: 'border-yellow-700',  text: 'text-yellow-400',  label: '⚠️ Overdue' },
    bad:  { bg: 'bg-red-900/20',     border: 'border-red-700',     text: 'text-red-400',     label: hoursAgo == null ? '🚨 Never Backed Up' : '🚨 Backup Failing' },
  }[state];

  return (
    <div>
      {/* Big, unmissable status card */}
      <div className={`border-2 ${STATE_STYLE.border} ${STATE_STYLE.bg} p-5 mb-4`}>
        {loading ? (
          <div className="text-gray-500 text-sm animate-pulse">Checking backup status…</div>
        ) : (
          <>
            <div className={`text-lg font-black ${STATE_STYLE.text} mb-1`}>{STATE_STYLE.label}</div>
            {status?.lastBackupAt ? (
              <>
                <div className="text-gray-300 text-sm mb-0.5">
                  Last backup: <span className="font-mono">{new Date(status.lastBackupAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Phoenix' })}</span>
                  {' '}({hoursAgo! < 1 ? '<1 hr' : `${Math.round(hoursAgo!)} hr${Math.round(hoursAgo!) === 1 ? '' : 's'}`} ago)
                </div>
                <div className="text-gray-500 text-xs">
                  {status.totalRows} rows saved ({Object.entries(status.rowCounts || {}).map(([t, n]) => `${t}: ${n}`).join(', ')}) — {(status.sizeBytes / 1024).toFixed(0)} KB
                </div>
              </>
            ) : (
              <div className="text-gray-400 text-sm">No backup has ever run. Set up the scheduled job below, or run one now.</div>
            )}
          </>
        )}
      </div>

      <button
        onClick={runNow}
        disabled={running}
        className="w-full py-3 mb-2 bg-red-600 hover:bg-red-500 active:bg-red-700 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest transition-colors"
      >
        {running ? 'Running Backup…' : '🛟 Run Backup Now'}
      </button>
      {runError && <div className="text-red-400 text-xs mb-2">{runError}</div>}
      <button onClick={load} className="w-full py-2 text-xs font-bold uppercase tracking-wider text-gray-600 hover:text-gray-300 transition-colors">↺ Refresh Status</button>

      {/* Restore from a backup */}
      <div className="mt-6 border-t border-gray-800 pt-4">
        <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-3">Restore From Backup</div>

        {backupsLoading ? (
          <div className="text-gray-600 text-xs animate-pulse">Loading backups…</div>
        ) : backups.length === 0 ? (
          <div className="text-gray-700 text-xs italic">No backups available yet.</div>
        ) : (
          <>
            <select
              value={selectedKey}
              onChange={e => { setSelectedKey(e.target.value); setRestoreResult(null); setRestoreError(null); setConfirmText(''); }}
              className="w-full bg-gray-950 border border-gray-700 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600 mb-3"
            >
              {backups.map(b => (
                <option key={b.key} value={b.key}>
                  {new Date(b.uploaded).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Phoenix' })} — {(b.sizeBytes / 1024).toFixed(0)} KB
                </option>
              ))}
            </select>

            <div className="flex gap-2 mb-3">
              <button
                onClick={() => { setRestoreMode('merge'); setConfirmText(''); }}
                className={`flex-1 py-2 text-xs font-bold uppercase tracking-wider border transition-colors ${restoreMode === 'merge' ? 'bg-emerald-900/20 border-emerald-700 text-emerald-400' : 'border-gray-800 text-gray-500 hover:text-gray-300'}`}
              >Merge (safe)</button>
              <button
                onClick={() => { setRestoreMode('replace'); setConfirmText(''); }}
                className={`flex-1 py-2 text-xs font-bold uppercase tracking-wider border transition-colors ${restoreMode === 'replace' ? 'bg-red-900/20 border-red-700 text-red-400' : 'border-gray-800 text-gray-500 hover:text-gray-300'}`}
              >Full Replace (danger)</button>
            </div>

            <div className="text-gray-600 text-xs mb-3 leading-relaxed">
              {restoreMode === 'merge'
                ? 'Restores every row from this backup, filling in anything missing or reverting anything changed — but never deletes jobs created after this backup ran.'
                : 'DELETES everything currently in the database, then loads exactly what was in this backup. Anything created after this backup was taken — new bookings, payments, notes — is gone permanently.'}
            </div>

            {restoreMode === 'replace' && (
              <input
                type="text"
                value={confirmText}
                onChange={e => setConfirmText(e.target.value)}
                placeholder='Type REPLACE to enable this button'
                className="w-full bg-gray-950 border border-red-800 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600 mb-3 placeholder-gray-700"
              />
            )}

            <button
              onClick={runRestore}
              disabled={restoring || !selectedKey || (restoreMode === 'replace' && confirmText.trim().toUpperCase() !== 'REPLACE')}
              className={`w-full py-3 text-xs font-bold uppercase tracking-widest transition-colors disabled:opacity-30 ${restoreMode === 'replace' ? 'bg-red-700 hover:bg-red-600 text-white' : 'bg-emerald-700 hover:bg-emerald-600 text-white'}`}
            >
              {restoring ? 'Restoring…' : restoreMode === 'replace' ? '⚠️ Wipe & Restore' : '↩ Restore (Merge)'}
            </button>
            {restoreError && <div className="text-red-400 text-xs mt-2">{restoreError}</div>}
            {restoreResult && (
              <div className="mt-2 border border-emerald-800 bg-emerald-900/10 px-3 py-2">
                <div className="text-emerald-400 text-xs font-bold">✅ Restore complete ({restoreResult.mode})</div>
                <div className="text-gray-500 text-xs mt-0.5">
                  {Object.entries(restoreResult.rowCounts || {}).map(([t, n]) => `${t}: ${n}`).join(', ')}
                </div>
              </div>
            )}

            <BackupBookingInspector backupKey={selectedKey} />
          </>
        )}
      </div>

      <div className="mt-6 border-t border-gray-800 pt-4 space-y-2">
        <div className="text-gray-500 text-xs font-bold uppercase tracking-widest mb-1">One-time setup for daily auto-backups</div>
        <div className="text-gray-500 text-xs leading-relaxed">
          Cloudflare Pages Functions can't run on their own schedule, so a free external
          scheduler has to trigger it — this only needs to be set up once:
        </div>
        <ol className="text-gray-500 text-xs leading-relaxed list-decimal list-inside space-y-1">
          <li>Cloudflare Pages → Settings → Environment variables → add <span className="text-gray-300 font-mono">CRON_SECRET</span> (any long random string).</li>
          <li>At a free service like cron-job.org, create a daily job hitting:<br/>
            <span className="text-gray-300 font-mono break-all">https://gidgarage.com/cron-backup-database?key=YOUR_SECRET</span>
          </li>
          <li>Come back here after a day to confirm it went green.</li>
        </ol>
        <div className="text-gray-600 text-xs mt-2">
          Backups are stored as JSON in the same R2 bucket your job photos live in, under a <span className="font-mono">backups/</span> prefix, and kept for 30 days.
        </div>
        <div className="text-gray-600 text-xs mt-2">
          <strong className="text-gray-500">If the site itself is down/broken</strong> and you can't reach this panel: log into
          Cloudflare dashboard → R2 → your photos bucket → <span className="font-mono">backups/</span> folder, download the JSON
          file for the date you want, and hand it to me (or paste its contents) — I can restore it directly via Supabase's SQL
          editor as a last resort.
        </div>
      </div>
    </div>
  );
}

// ── CATEGORY PANEL ────────────────────────────────────────────────────────────
function HubCategoryPanel({ cat }: { cat: HubCategory }) {
  const { notes, loading, addNote, deleteNote, editNote } = usePersistentNotes(cat.id);
  const [newText, setNewText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  function handleAdd() {
    const trimmed = newText.trim();
    if (!trimmed) return;
    addNote(trimmed);
    setNewText('');
  }

  function startEdit(note: HubNote) {
    setEditingId(note.id);
    setEditText(note.content);
  }

  function saveEdit() {
    if (!editingId) return;
    editNote(editingId, editText.trim());
    setEditingId(null);
  }

  if (loading) return <div className="text-gray-600 text-xs py-8 text-center animate-pulse">Loading…</div>;

  if (cat.id === 'revenue') return <RevenuePanel />;
  if (cat.id === 'recovery') return <RecoveryPanel />;
  if (cat.id === 'nextvisit') return <ChecklistSettings />;
  if (cat.id === 'vocabulary') return <VocabularySettings />;

  return (
    <div>
      {/* Owner's Equity ledger — force-shown at the top of Banking & Credit,
          above the notes list, since this is the thing Michael actually
          needs to see first when he opens this tab. */}
      {cat.id === 'banking' && <EquityTracker />}

      <div className="space-y-2 mb-4">
        {notes.length === 0 && (
          <div className="text-gray-700 text-xs italic py-6 text-center">No notes yet. Add one below.</div>
        )}
        {notes.map(note => (
          <div key={note.id} data-row className={`border ${cat.border} ${cat.bg} px-4 py-3`}>
            {editingId === note.id ? (
              <div className="space-y-2">
                <textarea
                  value={editText}
                  onChange={e => setEditText(e.target.value)}
                  rows={4}
                  className="w-full bg-gray-950 border border-gray-700 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600 resize-y"
                  autoFocus
                />
                <div className="flex gap-2">
                  <button onClick={saveEdit} className="flex-1 text-xs font-bold uppercase tracking-wider px-3 py-2.5 bg-red-600 hover:bg-red-500 text-white transition-colors">Save</button>
                  <button onClick={() => setEditingId(null)} className="flex-1 text-xs font-bold uppercase tracking-wider px-3 py-2.5 border border-gray-700 text-gray-400 hover:text-white transition-colors">Cancel</button>
                </div>
              </div>
            ) : (
              <div>
                <div className="text-gray-200 text-sm leading-relaxed mb-3">{note.content}</div>
                <div className="flex gap-2">
                  <button onClick={() => startEdit(note)} className="text-xs font-bold uppercase tracking-wider px-3 py-1.5 border border-gray-700 text-gray-500 hover:text-white hover:border-gray-500 transition-colors active:bg-gray-800">Edit</button>
                  <button onClick={ev => { const from = ev.currentTarget; if (confirm('Delete this note?')) collapseThen(from, () => { deleteNote(note.id).catch(() => toast('Note not deleted. Check signal and try again.', 'error')); }); }} className="text-xs font-bold uppercase tracking-wider px-3 py-1.5 border border-gray-800 text-gray-600 hover:text-red-400 hover:border-red-800 transition-colors active:bg-red-950">Delete</button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Tax summary auto-embedded in taxes tab */}
      {cat.id === 'taxes' && <TaxRateSettings />}
      {cat.id === 'taxes' && <TaxSummary />}
      {cat.id === 'taxes' && <JobsCSVExport />}
      {cat.id === 'taxes' && <InvoiceExport />}

      {/* Add note */}
      <div className="mt-5 space-y-2">
        <textarea
          value={newText}
          onChange={e => setNewText(e.target.value)}
          placeholder="Add a note…"
          rows={3}
          className="w-full bg-gray-900 border border-gray-700 text-white text-sm px-3 py-3 outline-none focus:border-red-600 resize-none placeholder-gray-700 transition-colors"
        />
        <button
          onClick={handleAdd}
          disabled={!newText.trim()}
          className="w-full py-3 bg-red-600 hover:bg-red-500 active:bg-red-700 disabled:opacity-30 text-white text-xs font-bold uppercase tracking-widest transition-colors"
        >
          + Add Note
        </button>
      </div>
    </div>
  );
}

// ── BUSINESS HUB MAIN ─────────────────────────────────────────────────────────
export function BusinessHub() {
  const [activeId, setActiveId] = useState<string>('taxes');
  const [resetting, setResetting] = useState(false);
  const activeCat = HUB_CATEGORIES.find(c => c.id === activeId)!;

  function selectCat(id: string) {
    setActiveId(id);
  }

  async function resetAllNotes() {
    if (!confirm('Delete ALL hub notes and re-seed defaults? This cannot be undone.')) return;
    setResetting(true);
    try {
      // Delete all hub notes
      await adminPost('clear-notes');
      // Re-seed every category sequentially
      for (const cat of HUB_CATEGORIES) {
        const seeds = SEED_NOTES[cat.id] ?? [];
        for (let i = 0; i < seeds.length; i++) {
          const uid = `${cat.id}-s${i}-${Math.random().toString(36).slice(2, 9)}`;
          try { await adminPost('add-note', { id: uid, categoryId: cat.id, content: seeds[i] }); } catch { /* skip */ }
        }
      }
    } catch { /* ignore */ }
    setResetting(false);
    window.location.reload();
  }

  return (
    <div className="max-w-2xl mx-auto py-4 px-3 sm:px-6">
      {/* Header */}
      <div className="flex items-start justify-between mb-5">
        <div>
          <div className="text-red-600 text-xs font-bold uppercase tracking-[0.25em] mb-1">Admin · GID Garage</div>
          <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight">Business Hub</h2>
        </div>
        <button
          onClick={resetAllNotes}
          disabled={resetting}
          className="text-xs font-bold uppercase tracking-wider px-2.5 py-1.5 border border-gray-800 text-gray-700 hover:border-red-800 hover:text-red-600 transition-colors disabled:opacity-40 flex-shrink-0 mt-1"
          title="Reset all notes to defaults"
        >
          {resetting ? 'Resetting…' : '↺ Reset'}
        </button>
      </div>

      {/* Mobile category picker — horizontal scroll chips */}
      <div className="flex gap-2 overflow-x-auto pb-2 mb-4 scrollbar-none -mx-3 px-3 sm:mx-0 sm:px-0 sm:flex-wrap">
        {HUB_CATEGORIES.map(cat => (
          <button
            key={cat.id}
            onClick={() => selectCat(cat.id)}
            className={`flex-shrink-0 flex items-center gap-1.5 px-3 py-2 text-xs font-bold uppercase tracking-wider border transition-colors whitespace-nowrap ${
              activeId === cat.id
                ? `${cat.bg} ${cat.border} ${cat.color}`
                : 'border-gray-800 text-gray-500 hover:text-gray-300 hover:border-gray-600'
            }`}
          >
            <span>{cat.icon}</span>
            <span>{cat.label}</span>
          </button>
        ))}
      </div>

      {/* Active category header */}
      <div className={`border ${activeCat.border} ${activeCat.bg} px-4 py-3 mb-4 flex items-center gap-3`}>
        <span className="text-xl">{activeCat.icon}</span>
        <h3 className={`text-base font-black ${activeCat.color}`}>{activeCat.label}</h3>
      </div>

      {/* Content */}
      <HubCategoryPanel cat={activeCat} />
    </div>
  );
}
