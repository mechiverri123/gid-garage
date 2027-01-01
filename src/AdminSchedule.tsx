// Admin-only screens split out of BookingWidget.tsx so the public booking form
// (and the homepage) never download admin code: the PIN gate, garage notes,
// blackout dates and the Schedule dashboard.
import { useState, useEffect, useRef, Fragment } from 'react';
import { Briefcase, CalendarDays, Users, Truck, Car, Building2, Wallet, HardHat, Sparkles, Smartphone, Globe, Plus, RefreshCw, Bell, BellRing, Lock, ChevronLeft, ChevronRight, CheckCircle2, Layers, CalendarOff, Check, X, Trash2, Delete } from 'lucide-react';
import { AtShell, AtIcon, Avatar, useAtTheme, type NavItem, type PaletteItem } from './admin/AtShell';
import { JobsTab, BusinessHub, MileageTab, JobDetailPanel, getJobById, getAllJobs, OwnerPayPanel, CustomersTab, type Job } from './JobOps';
import { FleetAdminTab } from './fleet/FleetAdminTab';
import { jobTag } from './ScheduleDayPicker';
import { HelperPay } from './pay/HelperPay';
import { WEEKEND_SLOTS, slotMinutes } from '../shared/booking-slots.js';
import { useGlide } from './glide';
import { Count } from './fx';
import { DAY_LABELS, MONTHS, SERVICES, adminPost, updateSupabaseBooking, deleteLocalBooking, getSupabaseBookings, dateKey, deleteSupabaseBooking, getSlotsForDate, updateLocalBooking, updateLocalGarageNotes, updateSupabaseGarageNotes, type Booking } from './BookingWidget';

const ADMIN_PASSWORD = '0000';

// ── ADMIN PASSWORD GATE ─────────────────────────────────────────────────────
export function AdminPasswordGate({ onUnlock }: { onUnlock: () => void }) {
  const [input, setInput] = useState('');
  const [error, setError] = useState(false);

  function handleKey(digit: string) {
    if (input.length >= 4) return;
    const next = input + digit;
    setInput(next);
    setError(false);
    if (next.length === 4) {
      if (next === ADMIN_PASSWORD) {
        sessionStorage.setItem('gg_admin_auth', '1');
        onUnlock();
      } else {
        setTimeout(() => { setInput(''); setError(true); }, 300);
      }
    }
  }

  function handleBackspace() { setInput(p => p.slice(0, -1)); setError(false); }
  const digits = ['1','2','3','4','5','6','7','8','9','0'];

  useAtTheme();
  // Typing the PIN works too (desktop), same check as the keypad.
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (/^[0-9]$/.test(e.key)) handleKey(e.key); else if (e.key === 'Backspace') handleBackspace(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  const key = 'h-14 rounded-xl text-xl font-medium transition-colors';
  const keyStyle = { background: 'var(--at-surface)', border: '1px solid var(--at-border-strong)', boxShadow: 'var(--at-shadow-sm)', color: 'var(--at-text)' };
  return (
    <div className="at min-h-screen flex items-center justify-center px-4" style={{ background: 'var(--at-subtle)' }}>
      <div className="w-full max-w-[340px] at-card p-7 text-center" style={{ boxShadow: 'var(--at-shadow-lg)', borderRadius: 16 }}>
        <img src="/icons/admin-192.png" alt="" className="w-12 h-12 mx-auto mb-4" style={{ borderRadius: 12 }} />
        <h1 style={{ fontSize: 19, fontWeight: 650, letterSpacing: '-0.02em' }}>Sign in to GID Garage</h1>
        <p style={{ color: 'var(--at-text-sec)', fontSize: 13.5 }} className="mt-1 mb-6">Enter your 4-digit admin PIN</p>
        <div className="flex justify-center gap-3 mb-6">
          {[0,1,2,3].map(i => (
            <div key={i} className="w-3 h-3 rounded-full transition-all duration-150" style={{ background: i < input.length ? 'var(--at-primary)' : 'var(--at-hover-strong)', transform: i < input.length ? 'scale(1.15)' : undefined }} />
          ))}
        </div>
        {error && <div style={{ color: 'var(--red-fg)', fontSize: 13 }} className="mb-4">That PIN didn't match. Try again.</div>}
        <div className="grid grid-cols-3 gap-2.5">
          {digits.slice(0, 9).map(d => (
            <button key={d} onClick={() => handleKey(d)} className={key} style={keyStyle}>{d}</button>
          ))}
          <div />
          <button onClick={() => handleKey('0')} className={key} style={keyStyle}>0</button>
          <button onClick={handleBackspace} className={key} style={{ ...keyStyle, color: 'var(--at-text-sec)' }} aria-label="Delete"><Delete className="mx-auto" width={20} /></button>
        </div>
      </div>
    </div>
  );
}

// ── GARAGE NOTES FIELD ──────────────────────────────────────────────────────
function GarageNotesField({ booking, onSave }: { booking: Booking; onSave: (id: string, notes: string) => Promise<void> }) {
  const [text, setText] = useState(booking.garageNotes || '');
  const [saved, setSaved] = useState(true);
  const [saving, setSaving] = useState(false);
  const autoSaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sync if booking changes (e.g. refresh)
  useEffect(() => {
    setText(booking.garageNotes || '');
    setSaved(true);
  }, [booking.id]);

  function handleChange(val: string) {
    setText(val);
    setSaved(false);
    if (autoSaveRef.current) clearTimeout(autoSaveRef.current);
    autoSaveRef.current = setTimeout(async () => {
      setSaving(true);
      await onSave(booking.id, val);
      setSaving(false);
      setSaved(true);
    }, 1500);
  }

  async function handleManualSave() {
    if (autoSaveRef.current) clearTimeout(autoSaveRef.current);
    setSaving(true);
    await onSave(booking.id, text);
    setSaving(false);
    setSaved(true);
  }

  return (
    <div className="border-t border-gray-800 pt-3 mt-1">
      <div className="flex items-center justify-between mb-1.5">
        <label className="text-xs font-bold uppercase tracking-wider text-yellow-600">🔧 Garage Notes</label>
        <div className="flex items-center gap-2">
          {saving && <span className="text-gray-400 text-xs uppercase tracking-wider">Saving…</span>}
          {!saving && saved && text !== '' && <span className="text-gray-400 text-xs uppercase tracking-wider">✓ Saved</span>}
          {!saving && !saved && <span className="text-gray-400 text-xs uppercase tracking-wider">Unsaved</span>}
          <button onClick={handleManualSave} disabled={saving}
            className="text-xs font-bold uppercase tracking-wider px-2 py-1 border border-yellow-800/60 text-yellow-700 hover:border-yellow-600 hover:text-yellow-500 transition-colors disabled:opacity-50">
            Save
          </button>
        </div>
      </div>
      <textarea
        value={text}
        onChange={e => handleChange(e.target.value)}
        placeholder="Shown on the customer's invoice as Technician Notes…"
        rows={2}
        className="w-full bg-black/30 border border-gray-800 focus:border-yellow-700 text-white/80 text-sm px-3 py-2 outline-none resize-none placeholder-gray-700 transition-colors"
      />
    </div>
  );
}

// ── BLACKOUT DATES MODAL ────────────────────────────────────────────────────
// Days the shop is fully closed for booking — later W2 shifts, vacation, etc.
// Stored in a `blackout_dates` table (date text PK, reason text) via
// admin-api-data.js; the public booking widget reads this list read-only.
interface BlackoutDate { date: string; reason: string | null }

function BlackoutDatesModal({ onClose }: { onClose: () => void }) {
  const [dates, setDates] = useState<BlackoutDate[]>([]);
  const [loading, setLoading] = useState(true);
  const [newDate, setNewDate] = useState('');
  const [newReason, setNewReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    try {
      const rows = await adminPost('list-blackout-dates');
      setDates((rows || []) as BlackoutDate[]);
      setError(null);
    } catch (e: any) {
      setError(e.message ?? 'Failed to load blackout dates');
    }
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function addDate() {
    if (!newDate) return;
    setSaving(true);
    setError(null);
    try {
      await adminPost('add-blackout-date', { date: newDate, reason: newReason || null });
      setNewDate('');
      setNewReason('');
      await load();
    } catch (e: any) {
      setError(e.message ?? 'Failed to add date');
    }
    setSaving(false);
  }

  async function removeDate(date: string) {
    setSaving(true);
    try {
      await adminPost('remove-blackout-date', { date });
      setDates(prev => prev.filter(d => d.date !== date));
    } catch (e: any) {
      setError(e.message ?? 'Failed to remove date');
    }
    setSaving(false);
  }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' });
  const upcoming = dates.filter(d => d.date >= today);

  function fmt(dateStr: string) {
    return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }

  return (
    <div data-lenis-prevent className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-gray-900 border border-gray-700 max-w-md w-full max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-800">
          <h3 className="text-white text-sm font-bold uppercase tracking-widest">🚫 Blackout Dates</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-white text-xl leading-none">×</button>
        </div>

        <div className="p-5 space-y-4">
          <div className="text-gray-400 text-xs">Days you're unavailable — later W2 shifts, vacation, etc. These dates disappear entirely from the customer booking calendar.</div>

          {/* Add form */}
          <div className="bg-gray-800/50 border border-gray-700 p-3 space-y-2">
            <div className="flex gap-2">
              <input
                type="date"
                value={newDate}
                onChange={e => setNewDate(e.target.value)}
                min={today}
                className="flex-1 bg-gray-800 border border-gray-700 text-white px-2 py-2 text-sm outline-none focus:border-yellow-700"
              />
            </div>
            <input
              type="text"
              value={newReason}
              onChange={e => setNewReason(e.target.value)}
              placeholder="Reason (optional — e.g. Mygrant late shift, Vacation)"
              className="w-full bg-gray-800 border border-gray-700 text-white px-2 py-2 text-sm outline-none focus:border-yellow-700 placeholder-gray-500"
            />
            <button
              onClick={addDate}
              disabled={!newDate || saving}
              className="w-full bg-yellow-700 hover:bg-yellow-600 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest py-2 transition-colors"
            >
              {saving ? 'Saving…' : '+ Add Blackout Date'}
            </button>
          </div>

          {error && <div className="text-red-400 text-xs">{error}</div>}

          {/* List */}
          {loading ? (
            <div className="text-gray-400 text-xs text-center py-4">Loading…</div>
          ) : upcoming.length === 0 ? (
            <div className="text-gray-400 text-xs text-center py-4">No upcoming blackout dates</div>
          ) : (
            <div className="space-y-1.5">
              {upcoming.map(d => (
                <div key={d.date} className="flex items-center justify-between bg-gray-800/40 border border-gray-800 px-3 py-2">
                  <div>
                    <div className="text-white text-sm font-bold">{fmt(d.date)}</div>
                    {d.reason && <div className="text-gray-400 text-xs">{d.reason}</div>}
                  </div>
                  <button onClick={() => removeDate(d.date)} disabled={saving} className="text-gray-400 hover:text-red-500 text-lg leading-none transition-colors disabled:opacity-40">×</button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── ADMIN SCHEDULE VIEW ─────────────────────────────────────────────────────
export function AdminSchedule() {
  const [unlocked, setUnlocked] = useState(() => sessionStorage.getItem('gg_admin_auth') === '1');
  const [theme, setTheme] = useAtTheme();
  const [bookings, setBookings] = useState<Booking[]>([]);
  // ?tab= deep links from the Command Center sidebar (/admin?tab=customers …).
  const [adminTab, setAdminTab] = useState<'jobs' | 'schedule' | 'customers' | 'fleet' | 'mileage' | 'hub' | 'pay' | 'helpers'>(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    return t === 'schedule' || t === 'customers' || t === 'fleet' || t === 'mileage' || t === 'hub' || t === 'pay' || t === 'helpers' ? t : 'jobs';
  });
  const [filter, setFilter] = useState<'all' | 'confirmed' | 'completed' | 'cancelled'>('all');
  const [view, setView] = useState<'list' | 'month' | 'week' | 'day'>('month');
  const [calDate, setCalDate] = useState(new Date());
  // Slide direction (owner, 2026-12-31): the calendar slides in from the side you paged toward.
  const [slide, setSlide] = useState<'next' | 'prev' | null>(null);
  const viewGlide = useGlide(view, 'glide-seg');
  const [loading, setLoading] = useState(true);
  // Clicking a booking on the calendar opens the *full* job record (same
  // rich panel the Jobs tab uses — pipeline, estimate, payment, inspection),
  // not just a quick-glance summary. We only have the slim Booking in the
  // calendar's own state, so track the id and fetch the full Job separately.
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  // Separate from `bookings` (the calendar's own slim data model, no
  // customer_id). JobDetailPanel needs a real Job[] with customerId on each
  // one to look up "this customer's other jobs" — without it, clicking a
  // customer's name from a job opened off the calendar always said "No jobs
  // found on file for this customer", even though the file existed.
  const [fullJobs, setFullJobs] = useState<Job[]>([]);
  const [jobLoading, setJobLoading] = useState(false);
  const [showBlackoutManager, setShowBlackoutManager] = useState(false);
  // Drag-to-reschedule on the calendar
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | 'unsupported'>(() => {
    if (!('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });

  // Re-sync permission when user returns to the app (iOS doesn't push state updates)
  useEffect(() => {
    if (!('Notification' in window)) return;
    const sync = () => setNotifPerm(Notification.permission);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  async function requestNotifications() {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return;

    // Must wait for SW to be active before requesting on iOS
    const reg = await navigator.serviceWorker.ready;

    const perm = await Notification.requestPermission();
    setNotifPerm(perm);
    if (perm !== 'granted') return;

    // Subscribe to Web Push so notifications work when app is closed
    try {
      const vapidKey = import.meta.env.VITE_VAPID_PUBLIC_KEY as string;
      if (!vapidKey) { alert('Push setup error: VAPID key missing. Check .env file.'); return; }

      const existing = await reg.pushManager.getSubscription();
      const isNew = !existing;
      const subscription = existing ?? await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidKey,
      });

      if (!subscription) { alert('Push subscription failed — browser returned null.'); return; }

      // Save subscription endpoint to Supabase — goes through admin-api-data
      // (service key) since the anon key has no INSERT policy on this table.
      await fetch('/admin-api-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add-push-subscription',
          endpoint: subscription.endpoint,
          subscription: JSON.stringify(subscription),
        }),
      }).then(async r => {
        if (!r.ok) throw new Error(await r.text());
      });

      // Only show confirmation notification the first time (new subscription)
      if (isNew) {
        reg.showNotification('GID Garage Alerts On ✓', {
          body: "You'll get notified of new bookings even when the app is closed.",
          icon: '/favicon-192.png',
          tag: 'gid-notif-test',
        });
      }
    } catch (err: any) {
      alert('Push error: ' + (err?.message ?? String(err)));
    }
  }

  const seenBookingIds = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!unlocked) return;
    setLoading(true);

    // Seed seenBookingIds on initial load — existing bookings never trigger notifications
    getSupabaseBookings().then(data => {
      seenBookingIds.current = new Set(data.map(b => b.id));
      setBookings(data);
      setLoading(false);
    });
    getAllJobs().then(setFullJobs).catch(() => { /* customer-file lookup just won't have data this load */ });

    const dataInterval = setInterval(async () => {
      const fresh = await getSupabaseBookings();
      if (seenBookingIds.current) {
        const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
        // Was requiring stripeCustomerId here, which meant any confirmed
        // booking that didn't go through the card-on-file flow (e.g. a
        // returning-customer edge case, or any future no-card booking type)
        // silently never triggered a push alert. What actually matters is
        // whether the booking is confirmed, not which payment path it took.
        const newOnes = fresh.filter(
          b => !seenBookingIds.current!.has(b.id) &&
               b.status === 'confirmed' &&
               new Date(b.createdAt).getTime() > tenMinutesAgo
        );
        // Always add all fresh IDs to seen so we don't re-notify on next poll
        fresh.forEach(b => seenBookingIds.current!.add(b.id));
        if (newOnes.length > 0 && Notification.permission === 'granted' && 'serviceWorker' in navigator) {
          navigator.serviceWorker.ready.then(reg => {
            newOnes.forEach(b => {
              reg.showNotification(`New Booking — ${b.fname} ${b.lname}`, {
                body: `${b.vehicle} · ${b.service} · ${b.date} at ${b.time}`,
                icon: '/favicon-192.png',
                tag: b.id,
                data: { url: '/bookings' },
              });
            });
          });
        }
      }
      setBookings(fresh);
    }, 5 * 60 * 1000);

    return () => clearInterval(dataInterval);
  }, [unlocked]);

  // Fetch the full job record whenever a calendar entry is opened. Must run
  // unconditionally (before the `if (!unlocked) return` gate below) — a hook
  // placed after an early return executes on some renders but not others,
  // which is exactly the "Rendered more hooks than during the previous
  // render" crash.
  useEffect(() => {
    if (!selectedJobId) { setSelectedJob(null); return; }
    let cancelled = false;
    setJobLoading(true);
    getJobById(selectedJobId).then(j => {
      if (cancelled) return;
      setSelectedJob(j);
      setJobLoading(false);
    }).catch(() => { if (!cancelled) setJobLoading(false); });
    return () => { cancelled = true; };
  }, [selectedJobId]);

  if (!unlocked) return <AdminPasswordGate onUnlock={() => setUnlocked(true)} />;

  async function updateStatus(id: string, status: Booking['status']) {
    updateLocalBooking(id, status);
    try { await updateSupabaseBooking(id, status); } catch (e) { console.warn('Supabase update failed', e); }
    setBookings(prev => prev.map(b => b.id === id ? { ...b, status } : b));
  }

  async function saveGarageNotes(id: string, garageNotes: string) {
    updateLocalGarageNotes(id, garageNotes);
    try { await updateSupabaseGarageNotes(id, garageNotes); } catch (e) { console.warn('Supabase garage_notes update failed', e); }
    setBookings(prev => prev.map(b => b.id === id ? { ...b, garageNotes } : b));
  }

  async function deleteBooking(id: string) {
    deleteLocalBooking(id);
    try { await deleteSupabaseBooking(id); } catch (e) { console.warn('Supabase delete failed', e); }
    setBookings(prev => prev.filter(b => b.id !== id));
  }

  function handleJobUpdate(updated: Job) {
    setFullJobs(prev => prev.map(j => j.id === updated.id ? updated : j));
    setSelectedJob(updated);
    setBookings(prev => prev.map(b => b.id === updated.id ? {
      ...b,
      date: updated.date,
      time: updated.time,
      fname: updated.fname,
      lname: updated.lname,
      phone: updated.phone,
      email: updated.email,
      vehicle: updated.vehicle,
      notes: updated.notes,
      status: (updated.status as Booking['status']) ?? b.status,
    } : b));
  }

  // Formats a date/time for the reschedule confirm prompt, e.g.
  // "Tuesday, August 11th at 11:00 AM".
  function ordinal(n: number) {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }
  function fmtConfirmWhen(dateStr: string, time: string) {
    const d = new Date(dateStr + 'T12:00:00');
    const weekday = d.toLocaleDateString('en-US', { weekday: 'long' });
    const month = d.toLocaleDateString('en-US', { month: 'long' });
    return `${weekday}, ${month} ${ordinal(d.getDate())} at ${time}`;
  }

  // Drag-and-drop reschedule — used by the month/week/day calendar views.
  async function handleDropReschedule(bookingId: string, newDate: string, newTime: string) {
    setDropTargetKey(null);
    setDraggingId(null);
    const b = bookings.find(x => x.id === bookingId);
    if (!b) return;
    if (b.date === newDate && b.time === newTime) return;
    const vehiclePart = b.vehicle ? ` (${b.vehicle})` : '';
    const ok = confirm(`Reschedule ${b.fname} ${b.lname}${vehiclePart} for ${fmtConfirmWhen(newDate, newTime)}?`);
    if (!ok) return;
    const prevDate = b.date, prevTime = b.time;
    setBookings(prev => prev.map(x => x.id === bookingId ? { ...x, date: newDate, time: newTime } : x));
    try {
      await adminPost('patch-booking', { id: bookingId, fields: { date: newDate, time: newTime } });
    } catch (e: any) {
      // Roll back on failure
      setBookings(prev => prev.map(x => x.id === bookingId ? { ...x, date: prevDate, time: prevTime } : x));
      alert('Failed to reschedule: ' + (e?.message ?? String(e)));
    }
  }

  const STATUS_ORDER: Record<string, number> = { confirmed: 0, pending: 1, completed: 2, cancelled: 3 };
  const filtered = bookings.filter(b => filter === 'all' || b.status === filter)
    .sort((a, b) => {
      const statusDiff = (STATUS_ORDER[a.status] ?? 1) - (STATUS_ORDER[b.status] ?? 1);
      if (statusDiff !== 0) return statusDiff;
      return b.date.localeCompare(a.date) || slotMinutes(b.time) - slotMinutes(a.time);
    });

  // Phoenix is UTC-7 year-round (no DST) — using raw UTC here made "today"
  // flip over at 5pm Phoenix time instead of midnight, which is exactly the
  // "calendar shows tomorrow in the evening" bug.
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' });
  const upcoming = bookings.filter(b => b.date >= today && b.status === 'confirmed').length;
  const completed = bookings.filter(b => b.status === 'completed').length;
  const total = bookings.length;

  const calYear = calDate.getFullYear();
  const calMonth = calDate.getMonth();
  const firstDay = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();

  // Calendar chips are coloured by job status (owner, 2026-12-30): purple signed or
  // underway, yellow estimate sent, green paid; plain booked stays red; signed and
  // past its time (never started) is a deep, outlined red.
  function isPast(date: string, time: string) {
    if (date !== today) return date < today;
    const now = new Date(); const [h, m] = now.toLocaleTimeString('en-GB', { timeZone: 'America/Phoenix', hour: '2-digit', minute: '2-digit' }).split(':').map(Number);
    return slotMinutes(time) < 24 * 60 && slotMinutes(time) < h * 60 + m;
  }
  function chipCls(id: string) {
    const j = fullJobs.find(x => x.id === id);
    const t = j ? jobTag(j).text : 'Booked';
    if (t.startsWith('Paid')) return 'at-ev-paid';
    // Signed but its time has passed and work never started: deep red, never auto-cancelled (owner, 2026-12-30).
    if (t === 'Signed' && j && isPast(j.date, j.time)) return 'at-ev-late';
    if (t === 'Signed' || t === 'In progress' || t === 'Done') return 'at-ev-signed';
    if (t === 'Estimate sent') return 'at-ev-sent';
    return 'at-ev-booked';
  }

  function bookingsForDay(dateStr: string) {
    return bookings.filter(b => b.date === dateStr && b.status !== 'cancelled')
      .sort((a, b) => slotMinutes(a.time) - slotMinutes(b.time));
  }

  // ── WEEK VIEW helpers ──
  function getWeekDates(base: Date): Date[] {
    const dow = base.getDay();
    const start = new Date(base);
    start.setDate(base.getDate() - dow);
    return Array.from({ length: 7 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }

  const weekDates = getWeekDates(calDate);

  // All possible slots across both weekday/weekend schedules for reference
  const ALL_SLOTS = WEEKEND_SLOTS;

  function navCalendar(dir: number) {
    if (view === 'month') {
      setCalDate(new Date(calYear, calMonth + dir, 1));
    } else if (view === 'week') {
      const d = new Date(calDate);
      d.setDate(d.getDate() + dir * 7);
      setCalDate(d);
    } else if (view === 'day') {
      const d = new Date(calDate);
      d.setDate(d.getDate() + dir);
      setCalDate(d);
    }
  }

  function calTitle() {
    if (view === 'month') return `${MONTHS[calMonth]} ${calYear}`;
    if (view === 'week') {
      const first = weekDates[0];
      const last = weekDates[6];
      return `${MONTHS[first.getMonth()]} ${first.getDate()} – ${first.getMonth() !== last.getMonth() ? MONTHS[last.getMonth()] + ' ' : ''}${last.getDate()}, ${last.getFullYear()}`;
    }
    if (view === 'day') return calDate.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    return '';
  }

  const navJobsBadge = fullJobs.filter(j => j.jobStatus === 'ESTIMATE_SENT').length;
  const NAV: NavItem[] = [
    { id: 'jobs', label: 'Jobs', icon: <Briefcase />, badge: navJobsBadge || undefined },
    { id: 'schedule', label: 'Schedule', icon: <CalendarDays /> },
    { id: 'customers', label: 'Customers', icon: <Users />, color: '#266df0', section: 'Records' },
    { id: 'fleet', label: 'Fleet', icon: <Truck />, color: '#0891b2', section: 'Records' },
    { id: 'mileage', label: 'Mileage', icon: <Car />, color: '#ea580c', section: 'Records' },
    { id: 'hub', label: 'Business hub', icon: <Building2 />, color: '#7c3aed', section: 'Business' },
    { id: 'pay', label: 'Owner pay', icon: <Wallet />, color: '#059669', section: 'Business' },
    { id: 'helpers', label: 'Team & pay', icon: <HardHat />, color: '#d97706', section: 'Business' },
    { id: 'jarvis', label: 'Jarvis', icon: <Sparkles />, href: '/jarvis', section: 'Apps' },
    { id: 'tech', label: 'Tech app', icon: <Smartphone />, href: '/jarvis/tech', section: 'Apps' },
    { id: 'site', label: 'Website', icon: <Globe />, href: '/', section: 'Apps' },
  ];
  const navNow = NAV.find(n => n.id === adminTab)!;
  const palette: PaletteItem[] = [
    { id: 'act-new', label: 'New job', group: 'Actions', icon: <Plus width={16} />, run: () => { setAdminTab('jobs'); setTimeout(() => window.dispatchEvent(new Event('at:new-job')), 60); } },
    { id: 'act-refresh', label: 'Refresh schedule', group: 'Actions', icon: <RefreshCw width={16} />, run: () => { getSupabaseBookings().then(setBookings); } },
    ...[...fullJobs].sort((a, b) => b.date.localeCompare(a.date)).map(j => ({
      id: `job-${j.id}`, label: `${j.fname} ${j.lname}`.trim() || 'No name', group: 'Jobs',
      sub: [j.vehicle, j.dateTbd ? 'Date TBD' : j.date].filter(Boolean).join(' · '),
      icon: <Avatar name={`${j.fname} ${j.lname}`} />, run: () => setSelectedJobId(j.id),
    })),
  ];
  const evCls = (id: string) => `at-ev ${chipCls(id)} ${draggingId === id ? 'opacity-40' : ''}`;
  const calHead = (
    <div className="at-cal-h">
      <button onClick={() => { setSlide('prev'); navCalendar(-1); }} className="at-btn at-btn-icon at-btn-sm" aria-label="Previous"><ChevronLeft /></button>
      <button onClick={() => { setSlide('next'); navCalendar(1); }} className="at-btn at-btn-icon at-btn-sm" aria-label="Next"><ChevronRight /></button>
      <button onClick={() => { setSlide(calDate < new Date() ? 'next' : 'prev'); setCalDate(new Date()); }} className="at-btn at-btn-sm">Today</button>
      <span className="at-cal-t ml-1">{calTitle()}</span>
    </div>
  );

  return (
    <AtShell nav={NAV} active={adminTab} onNav={id => setAdminTab(id as typeof adminTab)} theme={theme} onTheme={setTheme} palette={palette}
      title={<>{navNow.color ? <AtIcon color={navNow.color}>{navNow.icon}</AtIcon> : <span className="at-crumb-plain">{navNow.icon}</span>}<span>{navNow.label}</span></>}
      actions={<button onClick={() => getSupabaseBookings().then(setBookings)} className="at-btn at-btn-sm" title="Reload the schedule"><RefreshCw /> <span className="at-only-wide">Refresh</span></button>}
      foot={<>
        {notifPerm !== 'unsupported' && notifPerm !== 'granted' && (
          <button onClick={requestNotifications} className="at-nav-i"><Bell /> <span>Turn on alerts</span></button>
        )}
        {notifPerm === 'granted' && <div className="at-nav-i" style={{ cursor: 'default' }}><BellRing /> <span>Alerts on</span></div>}
        <button onClick={() => { sessionStorage.removeItem('gg_admin_auth'); setUnlocked(false); }} className="at-nav-i"><Lock /> <span>Lock admin</span></button>
      </>}>

      {adminTab === 'schedule' && (
      <div className="at-body space-y-4">
        <div className="at-kpis">
          <div className="at-kpi"><div className="at-kpi-l"><CalendarDays /> Upcoming</div><div className="at-kpi-v"><Count value={upcoming} /></div></div>
          <div className="at-kpi"><div className="at-kpi-l"><CheckCircle2 /> Completed</div><div className="at-kpi-v"><Count value={completed} /></div></div>
          <div className="at-kpi"><div className="at-kpi-l"><Layers /> Total</div><div className="at-kpi-v"><Count value={total} /></div></div>
        </div>

        <div className="at-bar">
          <div ref={viewGlide.box} className="at-seg relative" role="group" aria-label="Calendar view">
            {viewGlide.pill}
            {(['month', 'week', 'day', 'list'] as const).map(v => (
              <button key={v} data-glide={v} onClick={() => setView(v)} aria-pressed={view === v}>{v[0].toUpperCase() + v.slice(1)}</button>
            ))}
          </div>
          <span className="at-sep" />
          {(['all', 'confirmed', 'completed', 'cancelled'] as const).map(f => (
            <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f} className="at-chip">{f[0].toUpperCase() + f.slice(1)}</button>
          ))}
          <button onClick={() => setShowBlackoutManager(true)} className="at-btn at-btn-sm ml-auto"><CalendarOff /> Blackout dates</button>
        </div>

        {showBlackoutManager && <BlackoutDatesModal onClose={() => setShowBlackoutManager(false)} />}

        {loading && <div className="at-cal"><div className="skel" style={{ height: 420 }} /></div>}

        {/* ── MONTH VIEW ── */}
        {!loading && view === 'month' && (
          <div className="at-cal">
            {calHead}
            <div className="at-month" key={calTitle()} data-slide={slide ?? undefined}>
              {DAY_LABELS.map(d => <div key={d} className="dow">{d}</div>)}
              {Array.from({ length: firstDay }).map((_, i) => <div key={`e${i}`} className="at-day out" />)}
              {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(d => {
                const k = dateKey(calYear, calMonth, d);
                const dayBookings = bookingsForDay(k);
                return (
                  <div key={d}
                    className={`at-day ${k === today ? 'today' : ''} ${dropTargetKey === k ? 'drop' : ''}`}
                    onDragOver={e => { if (draggingId) { e.preventDefault(); setDropTargetKey(k); } }}
                    onDragLeave={() => { if (dropTargetKey === k) setDropTargetKey(null); }}
                    onDrop={e => {
                      e.preventDefault();
                      const id = e.dataTransfer.getData('text/plain') || draggingId;
                      if (id) {
                        const dropped = bookings.find(x => x.id === id);
                        handleDropReschedule(id, k, dropped?.time ?? '');
                      }
                    }}
                  >
                    <div className="at-day-n">{d}</div>
                    {dayBookings.map(b => (
                      <button key={b.id} onClick={() => setSelectedJobId(b.id)}
                        draggable
                        onDragStart={e => { e.dataTransfer.setData('text/plain', b.id); setDraggingId(b.id); }}
                        onDragEnd={() => { setDraggingId(null); setDropTargetKey(null); }}
                        className={evCls(b.id)} title={`${b.time} ${b.fname} ${b.lname}`}>
                        <span className="t">{b.time.replace(':00', '').replace(' ', '').toLowerCase()}</span><span className="n">{b.fname}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
              {Array.from({ length: (7 - ((firstDay + daysInMonth) % 7)) % 7 }).map((_, i) => <div key={`t${i}`} className="at-day out" />)}
            </div>
          </div>
        )}

        {/* ── WEEK VIEW ── */}
        {!loading && view === 'week' && (
          <div className="at-cal">
            {calHead}
            <div className="overflow-x-auto">
              <div className="at-week" key={calTitle()} data-slide={slide ?? undefined}>
                <div className="hd" />
                {weekDates.map(d => {
                  const dKey = dateKey(d.getFullYear(), d.getMonth(), d.getDate());
                  return <div key={dKey} className={`hd ${dKey === today ? 'today' : ''}`}>{DAY_LABELS[d.getDay()]} {d.getDate()}</div>;
                })}
                {ALL_SLOTS.map(slot => (
                  <Fragment key={slot}>
                    <div className="slot">{slot}</div>
                    {weekDates.map(d => {
                      const dKey = dateKey(d.getFullYear(), d.getMonth(), d.getDate());
                      const slotBookings = bookings.filter(b => b.date === dKey && b.time === slot && b.status !== 'cancelled');
                      const cellKey = `${dKey}|${slot}`;
                      return (
                        <div key={dKey}
                          className={dropTargetKey === cellKey ? 'drop' : ''}
                          onDragOver={e => { if (draggingId) { e.preventDefault(); setDropTargetKey(cellKey); } }}
                          onDragLeave={() => { if (dropTargetKey === cellKey) setDropTargetKey(null); }}
                          onDrop={e => {
                            e.preventDefault();
                            const id = e.dataTransfer.getData('text/plain') || draggingId;
                            if (id) handleDropReschedule(id, dKey, slot);
                          }}
                        >
                          {slotBookings.map(b => (
                            <button key={b.id} onClick={() => setSelectedJobId(b.id)}
                              draggable
                              onDragStart={e => { e.dataTransfer.setData('text/plain', b.id); setDraggingId(b.id); }}
                              onDragEnd={() => { setDraggingId(null); setDropTargetKey(null); }}
                              className={evCls(b.id)}>
                              <span className="n">{b.fname} {b.lname[0]}.</span>
                            </button>
                          ))}
                        </div>
                      );
                    })}
                  </Fragment>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ── DAY VIEW ── */}
        {!loading && view === 'day' && (
          <div className="at-cal">
            {calHead}
            {(() => {
              const dKey = dateKey(calDate.getFullYear(), calDate.getMonth(), calDate.getDate());
              const dayBookings = bookingsForDay(dKey);
              const slots = getSlotsForDate(dKey);
              return (
                <div>
                  {dayBookings.length === 0 && <div className="at-empty"><b>No appointments this day</b>Drag a job here from the week view, or add one from Jobs.</div>}
                  {slots.map(slot => {
                    const slotBookings = dayBookings.filter(b => b.time === slot);
                    const isDropTarget = dropTargetKey === `${dKey}|${slot}`;
                    return (
                      <div key={slot}
                        className={`grid grid-cols-[84px_1fr] gap-3 px-3 py-1.5 transition-colors ${isDropTarget ? 'bg-blue-50' : ''}`}
                        style={{ borderTop: '1px solid var(--at-border)' }}
                        onDragOver={e => { if (draggingId) { e.preventDefault(); setDropTargetKey(`${dKey}|${slot}`); } }}
                        onDragLeave={() => { if (dropTargetKey === `${dKey}|${slot}`) setDropTargetKey(null); }}
                        onDrop={e => {
                          e.preventDefault();
                          const id = e.dataTransfer.getData('text/plain') || draggingId;
                          if (id) handleDropReschedule(id, dKey, slot);
                        }}
                      >
                        <div style={{ color: 'var(--at-text-ter)', fontSize: 12, paddingTop: 6, fontVariantNumeric: 'tabular-nums' }}>{slot}</div>
                        <div className="space-y-1">
                          {slotBookings.length === 0
                            ? <div className="h-7" />
                            : slotBookings.map(b => {
                                const si = SERVICES.find(s => s.id === b.service);
                                return (
                                  <button key={b.id} onClick={() => setSelectedJobId(b.id)}
                                    draggable
                                    onDragStart={e => { e.dataTransfer.setData('text/plain', b.id); setDraggingId(b.id); }}
                                    onDragEnd={() => { setDraggingId(null); setDropTargetKey(null); }}
                                    className={evCls(b.id)} style={{ padding: '8px 10px', display: 'block' }}>
                                    <span style={{ fontWeight: 600, fontSize: 13.5 }}>{b.fname} {b.lname}</span>
                                    <span style={{ opacity: .8, marginLeft: 8, fontSize: 12.5 }}>{si?.name}</span>
                                    <span style={{ opacity: .7, display: 'block', fontSize: 12.5, marginTop: 2 }}>{b.vehicle}</span>
                                  </button>
                                );
                              })
                          }
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        )}

        {/* ── LIST VIEW ── */}
        {!loading && view === 'list' && (
          <div className="space-y-2">
            {filtered.length === 0 && <div className="at-card at-empty"><b>No appointments found</b>Pick another filter above.</div>}
            {filtered.map(b => {
              const svcInfo = SERVICES.find(s => s.id === b.service);
              const dateStr = new Date(b.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
              const isPast = b.date < today;
              const tone = b.status === 'confirmed' ? 'red' : b.status === 'completed' ? 'emerald' : b.status === 'pending' ? 'amber' : 'gray';
              return (
                <div key={b.id} className={`at-card px-4 py-3 ${b.status === 'cancelled' ? 'opacity-60' : ''}`}>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <button className="flex items-center gap-3 text-left flex-1 min-w-0" onClick={() => setSelectedJobId(b.id)}>
                      <Avatar name={`${b.fname} ${b.lname}`} lg />
                      <div className="min-w-0">
                        <div style={{ fontWeight: 600, fontSize: 14.5 }}>{b.fname} {b.lname}</div>
                        <div style={{ color: 'var(--at-text-sec)', fontSize: 13 }}>{svcInfo?.name} · {dateStr} at {b.time}{isPast && b.status === 'confirmed' ? ' · past' : ''}</div>
                        <div style={{ color: 'var(--at-text-ter)', fontSize: 12.5 }}>{b.vehicle} · {b.phone}</div>
                        {b.notes && <div style={{ color: 'var(--at-text-sec)', fontSize: 12.5, marginTop: 2 }} className="italic">"{b.notes}"</div>}
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <span className="at-status mr-1"><span className="at-dot" style={{ background: `var(--${tone === 'gray' ? 'at-text-ter' : tone + '-solid'})` }} />{b.status[0].toUpperCase() + b.status.slice(1)}</span>
                      {b.status === 'confirmed' && (
                        <button onClick={() => updateStatus(b.id, 'completed')} className="at-btn at-btn-sm"><Check /> Done</button>
                      )}
                      {b.status !== 'cancelled' && (
                        <button onClick={() => { if (confirm('Cancel this appointment?')) updateStatus(b.id, 'cancelled'); }} className="at-btn at-btn-sm" title="Cancel appointment"><X /> Cancel</button>
                      )}
                      <button onClick={() => { if (confirm(`Permanently delete ${b.fname} ${b.lname}'s appointment? This cannot be undone.`)) deleteBooking(b.id); }}
                        title="Delete permanently" className="at-btn at-btn-sm at-btn-icon" style={{ color: 'var(--red-fg)' }}><Trash2 style={{ color: 'var(--red-fg)' }} /></button>
                    </div>
                  </div>
                  <GarageNotesField booking={b} onSave={saveGarageNotes} />
                </div>
              );
            })}
          </div>
        )}
      </div>
      )}

      {selectedJobId && jobLoading && !selectedJob && (
        <div data-lenis-prevent className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: 'var(--at-overlay)' }}>
          <div className="at-card px-5 py-3 flex items-center gap-2" style={{ fontSize: 13.5, color: 'var(--at-text-sec)' }}><RefreshCw className="animate-spin" width={15} /> Loading job…</div>
        </div>
      )}

      {selectedJobId && selectedJob && (
        <JobDetailPanel
          job={selectedJob}
          backLabel={adminTab === 'schedule' ? 'Back to Calendar' : 'Back'}
          onClose={() => setSelectedJobId(null)}
          onJobUpdate={handleJobUpdate}
          allJobs={fullJobs}
        />
      )}

      {adminTab === 'jobs' && <JobsTab />}
      {adminTab === 'customers' && <CustomersTab />}
      {adminTab === 'fleet' && <div className="at-body"><FleetAdminTab /></div>}
      {adminTab === 'mileage' && <div className="at-body at-body-narrow"><MileageTab /></div>}
      {adminTab === 'hub' && <div className="at-body"><BusinessHub /></div>}
      {adminTab === 'helpers' && (
        <div className="at-body at-body-narrow">
          <p style={{ color: 'var(--at-text-sec)', fontSize: 13.5 }} className="mb-4">Helpers' hours, pay owed and payouts. Also at <a href="/admin/pay" style={{ color: 'var(--at-primary-fg)' }}>/admin/pay</a>.</p>
          <HelperPay />
        </div>
      )}
      {adminTab === 'pay' && (
        <div className="at-body at-body-narrow">
          <OwnerPayPanel />
        </div>
      )}
    </AtShell>
  );
}
