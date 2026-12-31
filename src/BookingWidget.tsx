import { useState, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import { WEEKDAY_SLOTS, WEEKEND_SLOTS, slotsForDate } from '../shared/booking-slots.js';
import { SentCheck } from './motion';
import { useGlide } from './glide';
import { trackLead, CONVERSION } from './tracking';

const PHONE = '480-757-0476';

// ── CONFIG ─────────────────────────────────────────────────────────────────
// Emails sent server-side via workers — BREVO_API_KEY removed from client bundle
// ───────────────────────────────────────────────────────────────────────────

// ── SECURE WORKER HELPERS ────────────────────────────────────────────────────
// Admin reads/writes go through /admin-api/data (service key, behind Cloudflare
// Access). Customer reads go through /api/customer (service key, self-validating).
// The public anon key can no longer read the bookings table at all.
async function adminPost(action: string, args: Record<string, any> = {}) {
  const res = await fetch('/admin-api-data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...args }),
  });
  if (!res.ok) { const e = await res.text(); throw new Error(e); }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function apiPost(action: string, args: Record<string, any> = {}) {
  const res = await fetch('/api-customer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...args }),
  });
  if (!res.ok) { const e = await res.text(); throw new Error(e); }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function getSupabaseBookings(): Promise<Booking[]> {
  try {
    const data = (await adminPost('list-bookings') || []);
    // Fleet jobs show here too (owner decision 2026-11-15). Counts only; no money is computed from this list.
    return (data || []).map((b: any) => ({
      id: b.id,
      service: b.service,
      serviceIcon: b.service_icon,
      date: b.date,
      time: b.time,
      fname: b.fname,
      lname: b.lname,
      phone: b.phone,
      email: b.email,
      vehicle: b.vehicle,
      notes: b.notes || '',
      garageNotes: b.garage_notes || '',
      status: b.status,
      createdAt: b.created_at,
      stripeCustomerId: b.stripe_customer_id || undefined,
      adminPhotos: b.admin_photos ? (typeof b.admin_photos === 'string' ? JSON.parse(b.admin_photos) : b.admin_photos) : [],
    }));
  } catch (e) {
    console.warn('Supabase fetch failed, falling back to localStorage', e);
    return getLocalBookings();
  }
}

async function insertSupabaseBooking(b: Booking): Promise<void> {
  await apiPost('insert-booking', {
    row: {
      id: b.id,
      service: b.service,
      service_icon: b.serviceIcon,
      date: b.date,
      time: b.time,
      fname: b.fname,
      lname: b.lname,
      phone: b.phone,
      email: b.email,
      vehicle: b.vehicle,
      notes: b.notes,
      garage_notes: b.garageNotes || '',
      status: b.status,
      created_at: b.createdAt,
    },
  });
}

async function updateSupabaseBooking(id: string, status: Booking['status']): Promise<void> {
  const extra = status === 'cancelled' ? { job_status: 'CANCELLED' } : {};
  await adminPost('patch-booking', { id, fields: { status, ...extra } });
}

async function updateSupabaseGarageNotes(id: string, garageNotes: string): Promise<void> {
  await adminPost('patch-booking', { id, fields: { garage_notes: garageNotes } });
}

async function deleteSupabaseBooking(id: string): Promise<void> {
  // Goes through the server-side /delete-booking Worker (uses the Supabase service key).
  // This keeps the admin delete button working after the public DELETE policy is removed.
  const res = await fetch('/admin-delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as any).error ?? `Delete failed (${res.status})`);
  }
}

function deleteLocalBooking(id: string) {
  const all = getLocalBookings().filter(b => b.id !== id);
  localStorage.setItem('gg_bookings', JSON.stringify(all));
}

async function getBookedTimesForDate(date: string): Promise<string[]> {
  try {
    const data = await apiPost('booked-slots', { date });
    return (data || []) as string[];
  } catch {
    return getLocalBookings().filter(b => b.date === date && b.status !== 'cancelled' && b.status !== 'pending').map(b => b.time);
  }
}

// Admin-set days the shop is fully closed (later W2 shifts, vacation, etc.) —
// fetched once per widget session since the list is small and rarely changes.
async function getBlackoutDates(): Promise<Set<string>> {
  try {
    const data = await apiPost('blackout-dates', {});
    return new Set((data || []) as string[]);
  } catch {
    return new Set(); // fail open — never block booking entirely over this
  }
}

// ── LOCAL STORAGE FALLBACK ──────────────────────────────────────────────────
// Services that ask follow-up questions before the calendar (each on its own screen).
const DETAIL_SERVICES = new Set(['brakes', 'suspension', 'audio', 'other']);

const SERVICES = [
  { id: 'oil',        icon: '🛢️', name: 'Oil Change',   desc: 'Full synthetic only — your engine deserves it',            duration: '30 min',   startingAt: '$79.99*' },
  { id: 'brakes',     icon: '🔧', name: 'Brakes',        desc: 'Pads, rotors, full brake service',                         duration: '2 hrs',    startingAt: null },
  { id: 'diag',       icon: '💻', name: 'Diagnostics',   desc: 'Check engine & system scan',                               duration: '1 hr',     startingAt: null },
  { id: 'battery',    icon: '🔋', name: 'Battery / No-Start', desc: "Battery test & replacement, car won't start",          duration: '1 hr',     startingAt: null },
  { id: 'suspension', icon: '🚗', name: 'Suspension',    desc: 'Shocks, struts, control arms & more',                      duration: '2–3 hrs',  startingAt: null },
  { id: 'audio',      icon: '🔊', name: 'Car Audio',     desc: 'Head units, speakers, amps & full system installs',        duration: 'Varies',   startingAt: null, depositNote: true },
  { id: 'ppi',        icon: '🔍', name: 'Pre-Purchase Inspection', desc: 'Used car checked before you buy, with a written report', duration: '1.5 hrs', startingAt: null, price: '$175.00 flat' },
  { id: 'full',       icon: '✅', name: 'Full Vehicle Inspection', desc: 'Find problems before parts fail',                 duration: '1.5 hrs',  startingAt: null },
  { id: 'other',      icon: '💬', name: 'Something Else', desc: "Don't see your problem listed? Tell us what's going on.", duration: '',         startingAt: null, isOther: true },
];

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAY_LABELS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

// Appointment hours live in shared/booking-slots.js (also used by the next-visit
// approval page and the server checks).
const getSlotsForDate = (dateStr: string): string[] => slotsForDate(dateStr);

function pad(n: number) { return String(n).padStart(2, '0'); }

// Phoenix is UTC-7 year-round (no DST). The booking calendar's "is this slot
// still bookable today" logic needs to be anchored to Phoenix time, not the
// visitor's own device timezone — otherwise a customer browsing from a
// different timezone near midnight could see today's slots as bookable (or
// not) out of step with what's actually still open in Flagstaff.
function getPhoenixNow(): Date {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Phoenix' }));
}
function dateKey(y: number, m: number, d: number) { return `${y}-${pad(m+1)}-${pad(d)}`; }

interface Booking {
  id: string;
  service: string;
  serviceIcon: string;
  date: string;
  time: string;
  fname: string;
  lname: string;
  phone: string;
  email: string;
  vehicle: string;
  notes: string;
  garageNotes: string;
  status: 'pending' | 'confirmed' | 'completed' | 'cancelled';
  stripeCustomerId?: string;
  createdAt: string;
  adminPhotos?: { key: string; url: string; name: string; note: string }[];
}

interface FormData {
  fname: string; lname: string; phone: string;
  email: string; vehicleYear: string; vehicleMake: string; vehicleModel: string; vehicleEngine: string; vehicleTrim: string; licensePlate: string; notes: string; serviceAddress: string;
}

function vehicleString(f: FormData): string {
  const parts = [f.vehicleYear, f.vehicleMake, f.vehicleModel, f.vehicleEngine, f.vehicleTrim].filter(Boolean);
  return parts.join(' ');
}

// ── VEHICLE API (NHTSA) ──────────────────────────────────────────────────────
// Uses the free NHTSA vPIC API — no key required, real data, updated regularly.
// Falls back to empty arrays on network failure so the form stays usable.

async function nhtsaGetMakes(): Promise<string[]> {
  const PRIORITY = [
    'Chevrolet', 'Ford', 'Toyota', 'Honda', 'Nissan', 'Jeep', 'Dodge', 'Ram',
    'GMC', 'Subaru', 'Hyundai', 'Kia', 'Mazda', 'Volkswagen', 'BMW', 'Mercedes-Benz',
    'Audi', 'Cadillac', 'Buick', 'Lincoln', 'Lexus', 'Acura', 'Infiniti',
    'Mitsubishi', 'Chrysler', 'Pontiac', 'Oldsmobile', 'Saturn', 'Mercury',
    'Scion', 'Isuzu', 'Suzuki', 'Hummer', 'Genesis', 'Volvo', 'Rivian', 'Tesla',
  ];
  try {
    const r = await fetch('https://vpic.nhtsa.dot.gov/api/vehicles/GetMakesForVehicleType/car?format=json');
    const d = await r.json();
    const makes: string[] = (d.Results || []).map((m: any) => m.MakeName as string);
    const r2 = await fetch('https://vpic.nhtsa.dot.gov/api/vehicles/GetMakesForVehicleType/truck?format=json');
    const d2 = await r2.json();
    const truckMakes: string[] = (d2.Results || []).map((m: any) => m.MakeName as string);
    const allSet = Array.from(new Set([...makes, ...truckMakes]));
    // Find actual NHTSA casing for priority makes (case-insensitive match)
    const priorityOrdered = PRIORITY
      .map(p => allSet.find(m => m.toLowerCase() === p.toLowerCase()) ?? p)
      .filter(p => allSet.some(m => m.toLowerCase() === p.toLowerCase()));
    const rest = allSet
      .filter(m => !PRIORITY.some(p => p.toLowerCase() === m.toLowerCase()))
      .sort();
    return [...priorityOrdered, ...rest];
  } catch { return PRIORITY; }
}

// Makes that sell both automotive AND motorcycle/ATV/UTV products.
// For these makes, NHTSA returns motorcycle/offroad models mixed with cars.
// Patterns are matched against model names to exclude non-automotive results.
const NON_AUTO_PATTERNS: Record<string, RegExp> = {
  'Honda': /^(CBR|CRF|CMX|CT|CL|CB[0-9]|CB[0-9][0-9]|CB[0-9][0-9][0-9]|CR[0-9]|XR[0-9]|XL[0-9]|GL[0-9]|NC[0-9]|NX[0-9]|VFR|VTR|VTX|CTX|PCX|ADV|SH[0-9]|NSS|NPS|FJS|FSC|Gold Wing|Ruckus|Grom|Monkey|Navi|Metropolitan|Activa|Dio|TRX|FourTrax|Rancher|Foreman|Rubicon|Rincon|Recon|Pioneer|Talon|Big Red|SXS|Ridgepro|ATV|UTV|Fourtrax|Transalp|Africa Twin|Shadow|Rebel|Magna|Sabre|Valkyrie|Fury|Stateline|Interstate|Phantom|Ace|Spirit)\b/i,
  'BMW': /^(R [0-9]|S [0-9][0-9][0-9][0-9]|F [0-9][0-9][0-9] |K [0-9][0-9][0-9][0-9]|G [0-9][0-9][0-9] |C [0-9][0-9][0-9]|HP2|HP4|R nine|Motorrad|GS [0-9]|Adventure [0-9])/i,
  'Suzuki': /^(GSX-R|GSX-S|SV[0-9]|V-Strom|Burgman|Boulevard|Intruder|Marauder|VS[0-9]|VX[0-9]|TU[0-9]|RF[0-9]|RG[0-9]|GN[0-9]|GS[0-9][0-9][0-9][A-Z]|DR[0-9]|DRZ|RM[0-9]|RMX|LT-|Bandit|Hayabusa|Katana|Savage|Gladius|Inazuma|Gixxer|Access)/i,
  'Kawasaki': /.*/, // Kawasaki's US cars were discontinued; all NHTSA entries are motorcycles
  'Polaris': /^(RZR|Ranger|Sportsman|General|Scrambler|Outlaw|Phoenix|Trail|Predator|Magnum|Hawkeye|Xpedition|Ace |Slingshot [^car])/i,
  'Can-Am': /^(Spyder|Ryker|Maverick|Defender|Outlander|Renegade|DS|Commander|Traxter)/i,
  'Arctic Cat': /.*/,  // No cars
  'Yamaha': /.*/,      // No cars sold in US
};

async function nhtsaGetModels(make: string, year: number): Promise<string[]> {
  try {
    const r = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/GetModelsForMakeYear/make/${encodeURIComponent(make)}/modelyear/${year}?format=json`);
    const d = await r.json();
    let models: string[] = (d.Results || []).map((m: any) => m.Model_Name as string);

    // Apply per-make blocklist for makes that also sell non-automotive vehicles.
    // Lookup is case-insensitive since NHTSA returns make names in varying cases.
    const makeNorm = make.toLowerCase();
    const blockEntry = Object.entries(NON_AUTO_PATTERNS).find(([k]) => k.toLowerCase() === makeNorm);
    if (blockEntry) {
      models = models.filter(name => !blockEntry[1].test(name));
    }

    // Normalize Ford Super Duty names: pre-1999 NHTSA returns "F-250"/"F-350" but
    // our static trim/engine data uses the canonical "F-250 Super Duty"/"F-350 Super Duty".
    if (makeNorm === 'ford') {
      models = models.map(name => {
        if (name === 'F-250') return 'F-250 Super Duty';
        if (name === 'F-350') return 'F-350 Super Duty';
        if (name === 'F-450') return 'F-450 Super Duty';
        return name;
      });
      // Deduplicate in case both old and new names appeared
      models = [...new Set(models)];
    }

    return models.sort();
  } catch { return []; }
}

// ── VEHICLE SELECTOR ─────────────────────────────────────────────────────────
function VehicleSelector({ form, setForm, errors, clearError }: {
  form: FormData;
  setForm: Dispatch<SetStateAction<FormData>>;
  errors: Record<string, string>;
  clearError: (key: string) => void;
}) {
  const currentYear = getPhoenixNow().getFullYear();
  const years = Array.from({ length: currentYear - 1980 + 1 }, (_, i) => currentYear - i);

  const [makes, setMakes] = useState<string[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [loadingMakes, setLoadingMakes] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [trimOther, setTrimOther] = useState(false);
  const [engineOther, setEngineOther] = useState(false);
  const [modelOther, setModelOther] = useState(false);

  // Trim + engine options come from two large static lists (~800 KB). They're
  // only needed once a model is picked, so they load then — not with the form.
  const [vehicleData, setVehicleData] = useState<{ getTrims: typeof import('./trimData').getTrims; getEngines: typeof import('./engineData').getEngines } | null>(null);
  useEffect(() => {
    if (vehicleData || !form.vehicleModel) return;
    let live = true;
    Promise.all([import('./trimData'), import('./engineData')])
      .then(([t, e]) => { if (live) setVehicleData({ getTrims: t.getTrims, getEngines: e.getEngines }); })
      .catch(() => {}); // the trim/engine pickers just stay hidden; the rest of the form works
    return () => { live = false; };
  }, [form.vehicleModel, vehicleData]);
  const trimOptions = (vehicleData && form.vehicleModel && form.vehicleYear)
    ? vehicleData.getTrims(form.vehicleMake, form.vehicleModel, parseInt(form.vehicleYear, 10))
    : [];
  const engineOptions = (vehicleData && form.vehicleModel && form.vehicleYear)
    ? vehicleData.getEngines(form.vehicleMake, form.vehicleModel, parseInt(form.vehicleYear, 10))
    : [];

  // Load makes on mount
  useEffect(() => {
    setLoadingMakes(true);
    nhtsaGetMakes().then(m => { setMakes(m); setLoadingMakes(false); });
  }, []);

  // Load models when make+year change
  useEffect(() => {
    if (!form.vehicleMake || !form.vehicleYear) { setModels([]); return; }
    const y = parseInt(form.vehicleYear, 10);
    setLoadingModels(true);
    nhtsaGetModels(form.vehicleMake, y).then(m => { setModels(m); setLoadingModels(false); });
  }, [form.vehicleMake, form.vehicleYear]);

  // Reset trim/engine other-mode when model changes
  useEffect(() => {
    setTrimOther(false);
    setEngineOther(false);
    setModelOther(false);
  }, [form.vehicleModel, form.vehicleYear, form.vehicleMake]);

  const baseSelect = 'w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none transition-colors disabled:text-gray-600 disabled:cursor-not-allowed appearance-none border';
  const sc = (field: string) => baseSelect + (errors[field] ? ' border-red-500 focus:border-red-400' : ' border-gray-800 focus:border-red-600');
  const baseInput = 'w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none transition-colors disabled:text-gray-600 disabled:cursor-not-allowed placeholder-gray-500 border';
  const ic = (field: string) => baseInput + (errors[field] ? ' border-red-500 focus:border-red-400' : ' border-gray-800 focus:border-red-600');

  return (
    <div className="col-span-2">
      <label className={`block text-xs font-bold uppercase tracking-wider mb-1.5 ${(errors.vehicleYear||errors.vehicleMake||errors.vehicleModel) ? 'text-red-500' : 'text-gray-400'}`}>Vehicle</label>
      {/* Year / Make / Model — from NHTSA API */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-2">
        <div>
          {errors.vehicleYear && <div className="field-err text-red-400 text-xs mb-1" role="alert">{errors.vehicleYear}</div>}
          <select className={sc('vehicleYear')} value={form.vehicleYear}
            onChange={e => { setForm(p => ({ ...p, vehicleYear: e.target.value, vehicleMake: '', vehicleModel: '', vehicleEngine: '', vehicleTrim: '' })); setModels([]); setTrimOther(false); setEngineOther(false); setModelOther(false); clearError('vehicleYear'); clearError('vehicleMake'); clearError('vehicleModel'); }}>
            <option value="">Year</option>
            {years.map(y => <option key={y} value={String(y)}>{y}</option>)}
          </select>
        </div>
        <div>
          {errors.vehicleMake && <div className="field-err text-red-400 text-xs mb-1" role="alert">{errors.vehicleMake}</div>}
          <select className={sc('vehicleMake')} value={form.vehicleMake} disabled={!form.vehicleYear || loadingMakes}
            onChange={e => { setForm(p => ({ ...p, vehicleMake: e.target.value, vehicleModel: '', vehicleEngine: '', vehicleTrim: '' })); setModels([]); setTrimOther(false); setEngineOther(false); setModelOther(false); clearError('vehicleMake'); clearError('vehicleModel'); }}>
            <option value="">{loadingMakes ? 'Loading…' : 'Make'}</option>
            {makes.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div className="col-span-2 sm:col-span-1">
          {errors.vehicleModel && <div className="field-err text-red-400 text-xs mb-1" role="alert">{errors.vehicleModel}</div>}
          {models.length > 0 && !modelOther ? (
            <select className={sc('vehicleModel')} value={form.vehicleModel} disabled={!form.vehicleMake || loadingModels}
              onChange={e => {
                if (e.target.value === '__other__') { setModelOther(true); setForm(p => ({ ...p, vehicleModel: '', vehicleEngine: '', vehicleTrim: '' })); }
                else { setForm(p => ({ ...p, vehicleModel: e.target.value, vehicleEngine: '', vehicleTrim: '' })); clearError('vehicleModel'); }
              }}>
              <option value="">{loadingModels ? 'Loading…' : 'Model'}</option>
              {models.map(m => <option key={m} value={m}>{m}</option>)}
              <option value="__other__">Other / not listed</option>
            </select>
          ) : (
            <div className="relative">
              <input
                type="text"
                placeholder={loadingModels ? 'Loading…' : 'Model (e.g. Outback)'}
                disabled={!form.vehicleMake || loadingModels}
                value={form.vehicleModel}
                onChange={e => { setForm(p => ({ ...p, vehicleModel: e.target.value })); clearError('vehicleModel'); }}
                className={ic('vehicleModel')}
              />
              {models.length > 0 && (
                <button type="button" onClick={() => { setModelOther(false); setForm(p => ({ ...p, vehicleModel: '', vehicleEngine: '', vehicleTrim: '' })); }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-red-400 text-xs font-bold uppercase tracking-wider">
                  ← list
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Trim + Engine — dropdown from static data, free-text fallback */}
      {form.vehicleModel && (
        <div className="grid grid-cols-2 gap-2">
          {/* Trim */}
          <div>
            {errors.vehicleTrim && <div className="field-err text-red-400 text-xs mb-1" role="alert">{errors.vehicleTrim}</div>}
            {trimOptions.length > 0 && !trimOther ? (
              <select
                className={sc('vehicleTrim')}
                value={form.vehicleTrim}
                onChange={e => {
                  if (e.target.value === '__other__') { setTrimOther(true); setForm(p => ({ ...p, vehicleTrim: '' })); }
                  else { setForm(p => ({ ...p, vehicleTrim: e.target.value })); clearError('vehicleTrim'); }
                }}>
                <option value="">Trim (optional)</option>
                {trimOptions.map(t => <option key={t} value={t}>{t}</option>)}
                <option value="__other__">Other / not listed</option>
              </select>
            ) : (
              <div className="relative">
                <input
                  type="text"
                  placeholder="Trim (optional)"
                  value={form.vehicleTrim}
                  onChange={e => { setForm(p => ({ ...p, vehicleTrim: e.target.value })); clearError('vehicleTrim'); }}
                  className={ic('vehicleTrim')}
                />
                {trimOptions.length > 0 && (
                  <button type="button" onClick={() => { setTrimOther(false); setForm(p => ({ ...p, vehicleTrim: '' })); }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-red-400 text-xs font-bold uppercase tracking-wider">
                    ← list
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Engine */}
          <div>
            {errors.vehicleEngine && <div className="field-err text-red-400 text-xs mb-1" role="alert">{errors.vehicleEngine}</div>}
            {engineOptions.length > 0 && !engineOther ? (
              <select
                className={sc('vehicleEngine')}
                value={form.vehicleEngine}
                onChange={e => {
                  if (e.target.value === '__other__') { setEngineOther(true); setForm(p => ({ ...p, vehicleEngine: '' })); }
                  else { setForm(p => ({ ...p, vehicleEngine: e.target.value })); clearError('vehicleEngine'); }
                }}>
                <option value="">Engine size (optional)</option>
                {engineOptions.map(e => <option key={e} value={e}>{e}</option>)}
                <option value="__other__">Other / not listed</option>
              </select>
            ) : (
              <div className="relative">
                <input
                  type="text"
                  placeholder="Engine (optional, e.g. 2.4L 4-cyl)"
                  value={form.vehicleEngine}
                  onChange={e => { setForm(p => ({ ...p, vehicleEngine: e.target.value })); clearError('vehicleEngine'); }}
                  className={ic('vehicleEngine')}
                />
                {engineOptions.length > 0 && (
                  <button type="button" onClick={() => { setEngineOther(false); setForm(p => ({ ...p, vehicleEngine: '' })); }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-red-400 text-xs font-bold uppercase tracking-wider">
                    ← list
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}



const AUDIO_LABELS: Record<string, string> = {
  head_unit_replacement: 'Head Unit Replacement',
  speaker_replacement: 'Speaker Replacement',
  head_unit_install: 'Head Unit Install (Customer-Supplied)',
  '4ch_amp_install': '4-Channel Amp Install',
  mono_amp_install: 'Monoblock + Subwoofer Install',
  full_system: 'Full Sound System',
};
const BRAKE_LABELS: Record<string, string> = {
  pads: 'Brake Pads Only',
  pads_rotors: 'Brake Pads + Rotors',
  full: 'Full Brake Service (Pads + Rotors + Fluid Flush)',
};
const SUSPENSION_LABELS: Record<string, string> = {
  shocks: 'Shocks',
  struts: 'Struts',
  control_arms: 'Control Arms',
  tie_rods: 'Tie Rods',
  cv_axles: 'CV Axles',
};

// ── CANCEL TOKEN ────────────────────────────────────────────────────────────
// Cancel-link tokens are now HMACs minted server-side (secret lives only in the
// worker env, never in this bundle). generateCancelToken asks the worker for one.
async function generateCancelToken(bookingId: string): Promise<string> {
  try {
    const data = await apiPost('cancel-token', { id: bookingId });
    return data?.token ?? '';
  } catch {
    // Never let a token failure block the confirmation email from sending.
    return '';
  }
}

// Verification also happens server-side. Returns the booking row when valid.
async function verifyCancelToken(bookingId: string, token: string): Promise<{ valid: boolean; booking?: any }> {
  return await apiPost('cancel-verify', { id: bookingId, token });
}

async function sendCancellationNotification(booking: Booking) {
  try { await apiPost('send-cancellation', { booking }); }
  catch (e) { console.error('Cancellation email failed:', e); }
}

async function sendEmail(booking: Booking) {
  const svc = SERVICES.find(s => s.id === booking.service);
  let serviceName = svc?.name ?? booking.service ?? 'Service';
  const notes = booking.notes || '';
  if (booking.service === 'audio') {
    const match = notes.match(/Audio package: ([^|]+)/);
    if (match) serviceName = `Car Audio — ${match[1].trim()}`;
  }
  const dateStr = booking.date
    ? new Date(booking.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
    : booking.date;
  let cancelUrl = '';
  try {
    const t = await generateCancelToken(booking.id);
    if (t) cancelUrl = `${window.location.origin}/?cancel=${booking.id}&token=${t}`;
  } catch { /* non-fatal — email still sends without cancel link */ }
  try { await apiPost('send-confirmation', { booking, cancelUrl, serviceName, dateStr }); }
  catch (e) { console.error('Confirmation email failed:', e); }
}

function getLocalBookings(): Booking[] {
  try { return JSON.parse(localStorage.getItem('gg_bookings') || '[]'); } catch { return []; }
}
function saveLocalBooking(b: Booking) {
  const all = getLocalBookings();
  localStorage.setItem('gg_bookings', JSON.stringify([...all, b]));
}
function updateLocalBooking(id: string, status: Booking['status']) {
  const all = getLocalBookings().map(b => b.id === id ? { ...b, status } : b);
  localStorage.setItem('gg_bookings', JSON.stringify(all));
}
function updateLocalGarageNotes(id: string, garageNotes: string) {
  const all = getLocalBookings().map(b => b.id === id ? { ...b, garageNotes } : b);
  localStorage.setItem('gg_bookings', JSON.stringify(all));
}

// ── BOOKING WIDGET ──────────────────────────────────────────────────────────

interface State {
  step: number; service: string | null; date: string | null;
  time: string | null; calYear: number; calMonth: number;
  suspensionPart: string | null; suspensionPosition: string | null;
  brakeService: string | null; brakePosition: string | null; brakePadType: string | null; audioPackage: string | null;
  cardToken: string | null; cardLast4: string | null; cardSkipped: boolean; bookingId: string | null;
}
// Bookings start tomorrow (next-day only), so the calendar opens on
// tomorrow's month: on the last day of a month that's next month, not a page
// of greyed-out days.
const FIRST_BOOKABLE = (() => { const d = getPhoenixNow(); d.setDate(d.getDate() + 1); return d; })();
const INIT_STATE: State = {
  step: 1, service: null, date: null, time: null,
  calYear: FIRST_BOOKABLE.getFullYear(), calMonth: FIRST_BOOKABLE.getMonth(),
  suspensionPart: null, suspensionPosition: null,
  brakeService: null, brakePosition: null, brakePadType: null, audioPackage: null,
  cardToken: null, cardLast4: null, cardSkipped: false, bookingId: null,
};
const INIT_FORM: FormData = { fname: '', lname: '', phone: '', email: '', vehicleYear: '', vehicleMake: '', vehicleModel: '', vehicleEngine: '', vehicleTrim: '', licensePlate: '', notes: '', serviceAddress: '' };

export { verifyCancelToken, updateSupabaseBooking, deleteLocalBooking, sendCancellationNotification, getSupabaseBookings };

// ── BRAKE PAD SELECTOR ──────────────────────────────────────────────────────
const PAD_OPTIONS = [
  {
    id: 'Economy (Semi-Metallic)',
    label: 'Economy',
    brand: 'Semi-Metallic',
    price: '$',
    color: 'border-gray-600',
    activeColor: 'border-gray-400 bg-gray-800/60',
    details: {
      material: 'Organic / semi-metallic blend',
      noise: 'Moderate',
      dust: 'Moderate',
      life: 'Good — everyday driving',
      best: 'Budget-conscious drivers, city/stop-and-go use',
      note: 'A solid everyday pad. Does the job well at a lower cost.',
    },
  },
  {
    id: 'Premium (Ceramic)',
    label: 'Premium',
    brand: 'Ceramic',
    price: '$$',
    color: 'border-yellow-700',
    activeColor: 'border-yellow-500 bg-yellow-900/20',
    details: {
      material: 'Ceramic compound',
      noise: 'Very low — quieter stop',
      dust: 'Low — cleaner wheels',
      life: 'Excellent — lasts longer',
      best: 'Daily drivers who want a cleaner, quieter ride',
      note: 'Our most popular choice. Better performance, less dust, longer life — worth the upgrade.',
    },
  },
];

function BrakePadSelector({ value, onChange }: { value: string | null; onChange: (v: string) => void }) {
  const [infoOpen, setInfoOpen] = useState<string | null>(null);

  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        <label className="block text-gray-400 text-xs font-bold uppercase tracking-wider">Pad Type</label>
        <span className="text-gray-400 text-xs">(optional)</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {PAD_OPTIONS.map(pad => (
          <div key={pad.id} className={`border-2 transition-all cursor-pointer ${value === pad.id ? pad.activeColor : pad.color + ' bg-gray-900/50'}`}>
            <button
              type="button"
              onClick={() => onChange(value === pad.id ? '' : pad.id)}
              className="w-full text-left p-3"
            >
              <div className="flex items-start justify-between gap-1">
                <div>
                  <div className="text-white text-sm font-bold">{pad.label}</div>
                  <div className="text-gray-400 text-xs">{pad.brand}</div>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <span className="text-gray-400 text-xs font-mono">{pad.price}</span>
                  <button
                    type="button"
                    onClick={e => { e.stopPropagation(); setInfoOpen(infoOpen === pad.id ? null : pad.id); }}
                    className="w-5 h-5 rounded-full border border-gray-600 text-gray-400 hover:border-red-500 hover:text-red-400 flex items-center justify-center text-xs font-bold transition-colors flex-shrink-0"
                    aria-label={`Info about ${pad.label}`}
                  >i</button>
                </div>
              </div>
            </button>
            {infoOpen === pad.id && (
              <div className="border-t border-gray-700 bg-gray-950 px-3 py-3 space-y-1.5">
                {[
                  ['Material', pad.details.material],
                  ['Noise', pad.details.noise],
                  ['Dust', pad.details.dust],
                  ['Lifespan', pad.details.life],
                  ['Best for', pad.details.best],
                ].map(([k, v]) => (
                  <div key={k} className="flex gap-2">
                    <span className="text-gray-400 text-xs font-bold uppercase tracking-wider w-14 flex-shrink-0 pt-px">{k}</span>
                    <span className="text-gray-300 text-xs leading-snug">{v}</span>
                  </div>
                ))}
                <div className="text-red-400/80 text-xs leading-snug mt-1 pt-1 border-t border-gray-800">{pad.details.note}</div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="text-gray-400 text-xs mt-1.5">Not sure? We'll recommend the right fit for your vehicle when we follow up.</div>
    </div>
  );
}


export default function BookingWidget({ autoOpen, preselectedService, onClose }: { autoOpen?: boolean; preselectedService?: string; onClose?: () => void } = {}) {
  const [open, setOpen] = useState(!!autoOpen);
  // A page can pass a service the widget doesn't list (Auto Repair passes 'repair');
  // starting on step 2 with it made submit return silently (no svc). Pick on step 1 instead.
  const known = SERVICES.some(x => x.id === preselectedService) ? preselectedService : undefined;
  const [s, setS] = useState<State>({
    ...INIT_STATE,
    service: known || INIT_STATE.service,
    step: known && !DETAIL_SERVICES.has(known) ? 2 : INIT_STATE.step,
  });
  // One step per screen (owner, 2026-12-18): a service with extra questions shows them on their own screen.
  const [svcDetail, setSvcDetail] = useState(!!known && DETAIL_SERVICES.has(known));
  const overlayRef = useRef<HTMLDivElement>(null);
  useEffect(() => { overlayRef.current?.scrollTo({ top: 0 }); }, [s.step, svcDetail]);
  const [form, setForm] = useState<FormData>(INIT_FORM);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Set synchronously: two fast clicks both see submitting=false before React
  // re-renders, which made two bookings (and two ad conversions).
  const submitLock = useRef(false);
  const autoMonths = useRef(3); // how many empty months the calendar may skip on its own
  const [bookedTimes, setBookedTimes] = useState<string[]>([]);
  const [unavailableDates, setUnavailableDates] = useState<Set<string>>(new Set());
  const [blackoutDates, setBlackoutDates] = useState<Set<string>>(new Set());
  const backdropDown = useRef(false);

  const svc = SERVICES.find(x => x.id === s.service);
  const timeSlots = getSlotsForDate(s.date ?? '');

  useEffect(() => {
    if (!s.date) return;
    getBookedTimesForDate(s.date).then(setBookedTimes);
  }, [s.date]);

  // Admin-set blackout dates — fetched once per widget open, small list.
  useEffect(() => {
    getBlackoutDates().then(setBlackoutDates);
  }, []);

  function parseSlotHour(t: string) {
    const [time, meridiem] = t.split(' ');
    const h = parseInt(time.split(':')[0]);
    if (meridiem === 'PM' && h !== 12) return h + 12;
    if (meridiem === 'AM' && h === 12) return 0;
    return h;
  }

  // Same rules as before, given that day's taken times.
  function isAvailableWith(y: number, m: number, d: number, takenTimes: string[]): boolean {
    const dow = new Date(y, m, d).getDay();
    const phxNow = getPhoenixNow();
    const today = new Date(phxNow); today.setHours(0, 0, 0, 0);
    // Next-day bookings only (owner decision 2026-11-24): today is closed too.
    if (new Date(y, m, d) <= today) return false;
    const k = dateKey(y, m, d);
    if (blackoutDates.has(k)) return false;
    const isToday = y === phxNow.getFullYear() && m === phxNow.getMonth() && d === phxNow.getDate();
    const slots = (dow === 0 || dow === 6) ? WEEKEND_SLOTS : WEEKDAY_SLOTS;
    const availableSlots = slots.filter(t => {
      if (takenTimes.includes(t)) return false;
      if (isToday && parseSlotHour(t) <= phxNow.getHours()) return false;
      return true;
    });
    return availableSlots.length > 0;
  }

  function isAvailableSync(y: number, m: number, d: number): boolean {
    const today = new Date(getPhoenixNow()); today.setHours(0, 0, 0, 0);
    if (new Date(y, m, d) <= today) return false; // next-day bookings only
    const k = dateKey(y, m, d);
    if (unavailableDates.has(k)) return false;
    if (blackoutDates.has(k)) return false;
    return true;
  }

  // One request for the whole month (was one per day). If it fails, fall back
  // to the old per-day lookups so availability never gets worse than before.
  useEffect(() => {
    const year = s.calYear;
    const month = s.calMonth;
    const dayNums = Array.from({ length: new Date(year, month + 1, 0).getDate() }, (_, i) => i + 1);
    let alive = true;
    apiPost('booked-slots-range', { from: dateKey(year, month, 1), to: dateKey(year, month, dayNums.length) })
      .then((byDate: Record<string, string[]> | null) => {
        if (!byDate || typeof byDate !== 'object') throw new Error('bad response');
        return dayNums.filter(d => !isAvailableWith(year, month, d, byDate[dateKey(year, month, d)] ?? []));
      })
      .catch(() => Promise.all(dayNums.map(async d =>
        isAvailableWith(year, month, d, await getBookedTimesForDate(dateKey(year, month, d))) ? null : d,
      )).then(r => r.filter((d): d is number => d !== null)))
      .then(full => {
        if (!alive) return;
        setUnavailableDates(new Set(full.map(d => dateKey(year, month, d))));
        // No opening at all this month (full, past or blacked out)? Until the
        // customer uses the arrows, move on to the first month that has one.
        if (full.length === dayNums.length && autoMonths.current > 0) { autoMonths.current--; stepMonth(1); }
        else autoMonths.current = 0;
      });
    return () => { alive = false; };
  }, [s.calYear, s.calMonth, blackoutDates]);

  // Steps slide forward/back and a tapped service card grows into its page
  // (same-document View Transitions; browsers without them just switch).
  const stepBox = useRef<HTMLDivElement>(null);
  function move(update: () => void, dir: 'fwd' | 'back', grow?: HTMLElement | null) {
    const d = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
    if (!d.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { update(); return; }
    document.documentElement.dataset.bwDir = grow ? 'grow' : dir;
    if (grow && stepBox.current) { stepBox.current.style.viewTransitionName = 'none'; grow.style.viewTransitionName = 'bw-step'; }
    d.startViewTransition(() => flushSync(() => {
      update();
      if (stepBox.current) stepBox.current.style.viewTransitionName = '';
    })).finished.finally(() => { delete document.documentElement.dataset.bwDir; });
  }
  function selectService(id: string, el?: HTMLElement | null) {
    const detail = DETAIL_SERVICES.has(id);
    move(() => { setSvcDetail(detail); setS(p => ({ ...p, service: id, step: detail ? 1 : 2 })); }, 'fwd', detail ? el : null);
  }
  const dayGlide = useGlide(s.date);
  const timeGlide = useGlide(s.time);
  function selectDate(k: string) { move(() => setS(p => ({ ...p, date: k, time: null, step: 3 })), 'fwd'); }
  function selectTime(t: string) { move(() => setS(p => ({ ...p, time: t, step: 4 })), 'fwd'); }
  function goStep(step: number) { move(() => setS(p => ({ ...p, step })), step < s.step ? 'back' : 'fwd'); }
  function stepMonth(by: 1 | -1) { setS(p => { const d = new Date(p.calYear, p.calMonth + by, 1); return { ...p, calYear: d.getFullYear(), calMonth: d.getMonth() }; }); }
  function prevMonth() { autoMonths.current = 0; stepMonth(-1); }
  function nextMonth() { autoMonths.current = 0; stepMonth(1); }

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [showCancelPolicy, setShowCancelPolicy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Validate step 4 and book
  async function handleAdvanceToCard() {
    if (submitting || submitLock.current) return; // prevent double-tap
    submitLock.current = true;
    const errors: Record<string, string> = {};
    if (!form.fname) errors.fname = 'Add your first name so we know who to ask for.';
    if (!form.phone) errors.phone = 'Add a phone number so we can confirm your visit.';
    if (!form.serviceAddress) errors.serviceAddress = 'Add the address where the vehicle will be, so we know where to come.';
    if (!form.vehicleYear) errors.vehicleYear = 'Pick the year so we bring the right parts.';
    if (!form.vehicleMake) errors.vehicleMake = 'Pick the make so we bring the right parts.';
    if (!form.vehicleModel) errors.vehicleModel = 'Pick the model so we bring the right parts.';
    // Engine size is optional (owner decision 2026-11-25): plenty of people don't know it.
    if (s.service === 'diag' && (!form.notes || form.notes.trim().length < 5)) errors.notes = 'Tell us what the car is doing, even a few words, so we know what to check.';
    if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) errors.email = 'That email looks incomplete. Check the @ and the part after it, or leave it blank.';
    if (Object.keys(errors).length > 0) { setFieldErrors(errors); submitLock.current = false; return; }
    setFieldErrors({});
    setSubmitError(null);
    if (!s.service || !s.date || !s.time || !svc) { submitLock.current = false; return; }

    // Generate ID and insert booking into Supabase NOW so the card worker can patch it
    const bookingId = s.bookingId ?? `GID-${Date.now()}`;
    const booking: Booking = {
      id: bookingId,
      service: s.service, serviceIcon: svc.icon,
      date: s.date, time: s.time,
      fname: form.fname, lname: form.lname, phone: form.phone, email: form.email,
      vehicle: vehicleString(form),
      notes: [
        `Address: ${form.serviceAddress}`,
        form.licensePlate ? `Plate/VIN: ${form.licensePlate}` : '',
        s.suspensionPart ? `Suspension: ${SUSPENSION_LABELS[s.suspensionPart] ?? s.suspensionPart.replace(/_/g, ' ')}${s.suspensionPosition ? ` (${s.suspensionPosition})` : ''}` : '',
        s.brakeService ? `Brake service: ${BRAKE_LABELS[s.brakeService] ?? s.brakeService.replace(/_/g, ' ')}${s.brakePosition ? ` (${s.brakePosition})` : ''}${s.brakePadType ? ` — ${s.brakePadType}` : ''}` : '',
        s.audioPackage ? `Audio package: ${AUDIO_LABELS[s.audioPackage] ?? s.audioPackage}` : '',
        form.notes,
      ].filter(Boolean).join(' | '),
      garageNotes: '',
      status: 'pending',
      createdAt: new Date().toISOString(),
    };

    saveLocalBooking(booking);
    setSubmitting(true);
    try {
      await insertSupabaseBooking(booking);
    } catch (e: any) {
      deleteLocalBooking(bookingId);
      setSubmitting(false);
      submitLock.current = false; // let them try again
      if (e?.message?.includes('unique') || e?.message?.includes('duplicate') || e?.message?.includes('23505')) {
        setSubmitError('Sorry, that time slot was just booked by someone else. Please go back and choose a different time.');
      } else if (e?.message?.includes('unavailable')) {
        setSubmitError('Sorry, that date just became unavailable. Please go back and choose a different date.');
      } else {
        setSubmitError('Something went wrong. Please try again or call us directly.');
      }
      return;
    }
    // Saved: count it as a Google Ads conversion (once per booking id).
    trackLead(CONVERSION.booking, bookingId);

    // No card on file needed (owner decision 2026-11-04; payment goes through
    // Bluevine). The booking is confirmed right away; confirm-booking sends the
    // owner email and the proactive worker the Telegram alert.
    setS(p => ({ ...p, bookingId }));
    await handleFinalSubmit(bookingId);
  }

  async function handleFinalSubmit(resolvedBookingId: string) {
    if (!s.service || !s.date || !s.time || !svc) return;
    setSubmitting(true);
    try {
      await apiPost('confirm-booking', { id: resolvedBookingId });
    } catch (e) { console.warn('Status confirm failed:', e); }
    const booking: Booking = {
      id: resolvedBookingId,
      service: s.service, serviceIcon: svc.icon,
      date: s.date, time: s.time,
      fname: form.fname, lname: form.lname, phone: form.phone, email: form.email,
      vehicle: vehicleString(form),
      notes: '',
      garageNotes: '',
      status: 'confirmed',
      createdAt: new Date().toISOString(),
    };
    try { await sendEmail(booking); } catch (e) { console.warn('Email send failed', e); }
    setSubmitting(false);
    setSubmitted(true);
  }

  async function handleOtherSubmit() {
    const errors: Record<string, string> = {};
    if (!form.fname)  errors.fname = 'Add your first name so we know who to ask for.';
    if (!form.phone)  errors.phone = 'Add a phone number so we can confirm your visit.';
    if (!form.notes || form.notes.trim().length < 10) errors.notes = 'Describe the problem in a few words so we can quote it.';
    if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) errors.email = 'That email looks incomplete. Check the @ and the part after it, or leave it blank.';
    if (Object.keys(errors).length > 0) { setFieldErrors(errors); return; }
    setFieldErrors({});
    setSubmitting(true);
    setSubmitError(null);
    const bookingId = `GID-${Date.now()}`;
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' });
    const nowTime = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Phoenix' });
    const inquiry = {
      id: bookingId,
      service: 'other',
      service_icon: '💬',
      date: today,
      time: nowTime,
      fname: form.fname,
      lname: form.lname,
      phone: form.phone,
      email: form.email || '',
      vehicle: vehicleString(form) || 'Not specified',
      notes: form.notes,
      garage_notes: '',
      status: 'confirmed',
      job_status: 'BOOKED',
      created_at: new Date().toISOString(),
    };
    try {
      // Single server-side call: inserts the booking row and sends the
      // owner alert together, so the alert can't be dropped if the
      // customer's connection drops right after the row is saved.
      await apiPost('send-inquiry', {
        row: inquiry,
        fname: form.fname, lname: form.lname, phone: form.phone,
        email: form.email || '', vehicle: vehicleString(form),
        notes: form.notes, bookingId,
      });
    } catch (e: any) {
      setSubmitError('Something went wrong. Please try again or call us directly.');
      setSubmitting(false);
      return;
    }
    setSubmitting(false);
    setSubmitted(true);
  }

  function reset() { setSvcDetail(false); setS(INIT_STATE); setForm(INIT_FORM); setSubmitted(false); setSubmitError(null); submitLock.current = false; autoMonths.current = 3; }
  function closeModal() { setOpen(false); onClose?.(); }

  const detail = svcDetail && DETAIL_SERVICES.has(s.service ?? '');
  const firstDay = new Date(s.calYear, s.calMonth, 1).getDay();
  const daysInMonth = new Date(s.calYear, s.calMonth + 1, 0).getDate();
  const dateStr = s.date ? new Date(s.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) : '';

  return (
    <>
      {!autoOpen && (
        <button onClick={() => setOpen(true)} className="btn-primary text-xs px-8 py-4">Book a Visit</button>
      )}

      {open && (
        <div ref={overlayRef} data-lenis-prevent className="fixed inset-0 z-[9999] bg-black/85 overflow-y-auto overscroll-contain flex items-start justify-center p-4 md:p-8"
          onMouseDown={(e) => { backdropDown.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (e.target === e.currentTarget && backdropDown.current) closeModal(); backdropDown.current = false; }}>
          <div className="bg-dark w-full max-w-2xl relative p-8 md:p-10 my-4" data-clarity-mask="true">
            <button onClick={closeModal} className="absolute top-4 right-4 w-8 h-8 border border-gray-700 text-gray-400 hover:border-red-600 hover:text-white flex items-center justify-center text-lg transition-colors" aria-label="Close">✕</button>

            {submitted ? (
              <div className="text-center py-10">
                <div className="mb-5"><SentCheck /></div>
                <h2 className="text-3xl font-black text-white mb-3">{s.service === 'other' ? 'Message Sent!' : 'Request Received!'}</h2>
                {s.service === 'other' ? (
                  <div className="text-gray-400 text-sm leading-relaxed max-w-sm mx-auto">
                    Got it, {form.fname}! We've received your message and will reach out shortly — usually same day — with a quote and next steps.<br /><br />
                    In the meantime, feel free to call or text us at <a href={`tel:${PHONE.replace(/-/g,'')}`} className="text-red-500 font-bold">{PHONE}</a>.
                  </div>
                ) : (
                  <div className="text-gray-400 text-sm leading-relaxed">
                    We've received your request for <span className="text-red-500 font-bold">{svc?.name}</span> on <span className="text-red-500 font-bold">{dateStr} at {s.time}</span>. We'll call you to confirm availability and finalize pricing.<br /><br />
                    A confirmation has been sent to {form.email || 'your email'}.<br />
                    <span className="text-gray-400 text-xs">If you don't see it, check your junk or spam folder.</span>
                    {/* What happens next — only what this page already promises. */}
                    <ol className="mt-6 grid grid-cols-3 gap-2 text-center max-w-sm mx-auto">
                      {['Request received', 'We call to confirm', 'We come to you'].map((t, i) => (
                        <li key={t} className="flex flex-col items-center gap-1.5">
                          <span className={`w-7 h-7 flex items-center justify-center text-xs font-black ${i === 0 ? 'bg-red-600 text-white' : 'border border-gray-700 text-gray-400'}`}>{i === 0 ? '✓' : i + 1}</span>
                          <span className={`text-[11px] leading-tight font-semibold ${i === 0 ? 'text-white' : 'text-gray-400'}`}>{t}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                {s.service === 'audio' && (
                  <div className="text-yellow-500/80 text-xs mt-4 max-w-xs mx-auto">Note: If parts need to be sourced, we'll reach out to confirm a deposit and lead time before your appointment.</div>
                )}
                <div className="text-gray-400 text-xs mt-4">Questions? Call <a href={`tel:${PHONE.replace(/-/g,'')}`} className="text-red-500 font-bold">{PHONE}</a></div>
                <button onClick={reset} className="mt-6 border border-red-600 text-red-500 hover:bg-red-600 hover:text-white text-xs font-bold uppercase tracking-widest px-5 py-2.5 transition-colors">New Request</button>
              </div>
            ) : (
              <>
                <div className="text-red-500 text-xs font-bold uppercase tracking-[0.25em] mb-1">Book a Visit</div>
                <h2 className="text-3xl font-black text-white tracking-tight mb-6">Book a Visit</h2>

                {s.service !== 'other' && (
                  <div className="mb-8">
                    <div className="flex gap-1">
                      {[1,2,3,4].map(n => <div key={n} className={`h-0.5 flex-1 transition-colors duration-300 ${n <= s.step ? 'bg-red-600' : 'bg-gray-800'}`} />)}
                    </div>
                    {/* Endowed progress (Nunes & Drèze 2006): show what's already done, so it reads as started, not new. */}
                    {s.step > 1 && (
                      <div className="mt-2 text-xs text-gray-400">
                        Step {s.step} of 4 · <span className="text-gray-300">{[svc?.name, s.step > 2 && dateStr, s.step > 3 && s.time].filter(Boolean).join(' · ')}</span> <span className="text-green-400">✓</span>
                      </div>
                    )}
                  </div>
                )}
                {s.service === 'other' && <div className="h-0.5 bg-red-600 mb-8" />}

                <div ref={stepBox} className="bw-step">
                {s.step === 1 && !detail && (<>
                <StepHeader n={1} current={s.step} label="Select a Service" />
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mb-2">
                  {SERVICES.filter(sv => !sv.isOther).map(sv => (
                    <button key={sv.id} onClick={e => selectService(sv.id, e.currentTarget)}
                      className={`text-left p-3.5 border transition-all ${s.service === sv.id ? 'border-l-4 border-red-600 bg-red-950/30' : 'border-gray-800 bg-gray-900 hover:border-red-600'}`}>
                      <div className="text-xl mb-2">{sv.icon}</div>
                      <div className="text-white text-sm font-bold mb-0.5">{sv.name}</div>
                      <div className="text-gray-400 text-xs leading-snug">{sv.desc}</div>
                      <div className="text-red-500 text-xs font-bold mt-1">{sv.price ?? (sv.startingAt ? `Starting at ${sv.startingAt}` : sv.duration)}</div>
                    </button>
                  ))}
                </div>

                {/* ── OTHER / Something Else card ── */}
                <button onClick={e => selectService('other', e.currentTarget)}
                  className={`w-full text-left border-2 transition-all mt-1 mb-2 ${s.service === 'other' ? 'border-red-600 bg-red-950/20' : 'border-dashed border-gray-700 bg-gray-900/50 hover:border-red-600'}`}>
                  <div className="flex items-start gap-4 p-4">
                    <div className="text-3xl flex-shrink-0 mt-0.5">💬</div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-white text-sm font-black tracking-tight">Don't See Your Problem Listed?</span>
                        {s.service === 'other' && <span className="text-xs font-bold uppercase tracking-widest text-red-500 bg-red-950/60 px-2 py-0.5">Selected</span>}
                      </div>
                      <div className="text-gray-400 text-xs leading-relaxed">No worries — we handle all kinds of jobs. Tell us what's going on and we'll point you in the right direction with a custom quote.</div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-2.5">
                        <a href={`tel:${PHONE.replace(/-/g,'')}`} onClick={e => e.stopPropagation()} className="flex items-center gap-1.5 min-h-6 py-1 text-red-500 hover:text-red-400 text-xs font-bold transition-colors whitespace-nowrap">
                          <span>📞</span> {PHONE}
                        </a>
                        <a href="mailto:info@gidgarage.com" onClick={e => e.stopPropagation()} className="flex items-center gap-1.5 text-gray-400 hover:text-gray-300 text-xs font-bold transition-colors whitespace-nowrap">
                          <span>✉️</span> info@gidgarage.com
                        </a>
                      </div>
                    </div>
                  </div>
                </button>

                </>)}

                {/* ── Page 1b: the chosen service's own questions ── */}
                {s.step === 1 && detail && (<>
                <BackRow onBack={() => move(() => setSvcDetail(false), 'back')} summary={`${svc?.icon ?? ''} ${svc?.name ?? ''}`} />
                <StepHeader n={1} current={s.step} label={s.service === 'other' ? 'Tell Us What’s Going On' : 'A Few Details'} />

                {/* ── Other: describe your problem ── */}
                {s.service === 'other' && (
                  <div className="mt-3 space-y-4">
                    <div className="bg-gray-900/80 border border-gray-800 border-l-4 border-l-red-600 px-4 py-3">
                      <div className="text-gray-300 text-xs leading-relaxed">We'll review your message and get back to you with a quote — usually same day. You can also call or text us directly at <a href={`tel:${PHONE.replace(/-/g,'')}`} className="text-red-500 font-bold">{PHONE}</a> or email <a href="mailto:info@gidgarage.com" className="text-red-500 font-bold">info@gidgarage.com</a>.</div>
                    </div>

                    {/* Contact fields */}
                    <div className="grid grid-cols-2 gap-3">
                      {[
                        { id: 'fname', label: 'First Name *', placeholder: 'John', type: 'text' },
                        { id: 'lname', label: 'Last Name', placeholder: 'Smith', type: 'text' },
                        { id: 'phone', label: 'Phone *', placeholder: '928-555-0100', type: 'tel' },
                        { id: 'email', label: 'Email', placeholder: 'you@email.com', type: 'email' },
                      ].map(f => (
                        <div key={f.id}>
                          <label className={`block text-xs font-bold uppercase tracking-wider mb-1.5 ${fieldErrors[f.id] ? 'text-red-500' : 'text-gray-400'}`}>{f.label}</label>
                          <input type={f.type} placeholder={f.placeholder}
                            value={form[f.id as keyof FormData] as string}
                            onChange={e => { setForm(p => ({ ...p, [f.id]: e.target.value })); setFieldErrors(p => ({ ...p, [f.id]: '' })); }}
                            className={`w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none transition-colors border ${fieldErrors[f.id] ? 'border-red-500 focus:border-red-400' : 'border-gray-800 focus:border-red-600'}`} />
                          {fieldErrors[f.id] && <div className="field-err text-red-400 text-xs mt-1" role="alert">{fieldErrors[f.id]}</div>}
                        </div>
                      ))}
                    </div>

                    {/* Vehicle (optional for inquiries) */}
                    <VehicleSelector form={form} setForm={setForm} errors={fieldErrors} clearError={k => setFieldErrors(p => ({ ...p, [k]: '' }))} />

                    {/* Problem description */}
                    <div>
                      <label className={`block text-xs font-bold uppercase tracking-wider mb-1.5 ${fieldErrors.notes ? 'text-red-500' : 'text-gray-400'}`}>
                        Describe Your Problem <span className="text-red-500">*</span>
                      </label>
                      <textarea
                        placeholder="Example: My car makes a grinding noise when I brake, mostly at highway speeds. Started about a week ago and seems to be getting worse..."
                        value={form.notes}
                        onChange={e => { setForm(p => ({ ...p, notes: e.target.value })); setFieldErrors(p => ({ ...p, notes: '' })); }}
                        rows={5}
                        className={`w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none transition-colors resize-y placeholder:text-gray-500 leading-relaxed border ${fieldErrors.notes ? 'border-red-500 focus:border-red-400' : 'border-gray-800 focus:border-red-600'}`}
                      />
                      {fieldErrors.notes && <div className="field-err text-red-400 text-xs mt-1" role="alert">{fieldErrors.notes}</div>}
                      <div className="text-gray-400 text-xs mt-1">Be as specific as you can — sounds, when it happens, how long it's been going on. The more detail, the faster we can help.</div>
                    </div>

                    {submitError && <div className="bg-red-950/50 border border-red-700 text-red-400 text-sm px-4 py-3">{submitError}</div>}

                    <button
                      onClick={handleOtherSubmit}
                      disabled={submitting} aria-busy={submitting}
                      className="btn-primary w-full py-4 text-sm"
                    >
                      {submitting ? 'Sending...' : 'Send Inquiry & Request a Quote →'}
                    </button>
                  </div>
                )}

                {s.service === 'suspension' && (
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="block text-gray-400 text-xs font-bold uppercase tracking-wider mb-1.5">What are you looking to replace?</label>
                      <select value={s.suspensionPart ?? ''} onChange={e => setS(p => ({ ...p, suspensionPart: e.target.value, suspensionPosition: null }))}
                        className="w-full bg-gray-900 border border-gray-800 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600 transition-colors">
                        <option value="">Select a part...</option>
                        <option value="shocks">Shocks</option>
                        <option value="struts">Struts</option>
                        <option value="control_arms">Control Arms</option>
                        <option value="tie_rods">Tie Rods</option>
                        <option value="cv_axles">CV Axles</option>
                      </select>
                    </div>
                    {s.suspensionPart && (
                      <div>
                        <label className="block text-gray-400 text-xs font-bold uppercase tracking-wider mb-1.5">Which ones?</label>
                        <select value={s.suspensionPosition ?? ''} onChange={e => setS(p => ({ ...p, suspensionPosition: e.target.value }))}
                          className="w-full bg-gray-900 border border-gray-800 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600 transition-colors">
                          <option value="">Select position...</option>
                          <option value="Both Fronts">Both Fronts</option>
                          <option value="Both Rears">Both Rears</option>
                          <option value="Front Left">Front Left</option>
                          <option value="Front Right">Front Right</option>
                          <option value="Rear Left">Rear Left</option>
                          <option value="Rear Right">Rear Right</option>
                        </select>
                        <div className="mt-2 bg-blue-950/40 border border-blue-800/40 px-3 py-2 text-blue-300/80 text-xs leading-relaxed">
                          💡 We recommend replacing in pairs (both fronts or both rears) for optimal performance and even wear.
                        </div>
                      </div>
                    )}
                    {/* Alignment disclaimer for parts that affect alignment */}
                    {s.suspensionPart && ['struts', 'control_arms', 'tie_rods'].includes(s.suspensionPart) && (
                      <div className="bg-yellow-950/40 border border-yellow-800/50 px-3 py-2.5 text-xs leading-relaxed space-y-1">
                        <div className="text-yellow-400 font-bold">⚠️ Alignment Recommended After This Service</div>
                        <div className="text-yellow-200/70">Replacing {s.suspensionPart === 'struts' ? 'struts' : s.suspensionPart === 'control_arms' ? 'control arms' : 'tie rods'} affects your vehicle's alignment. We do not perform alignments — you'll need to visit an alignment shop after this service to ensure proper tire wear and handling.</div>
                      </div>
                    )}
                    <div className="text-gray-400 text-xs">Pricing varies per vehicle — get a free estimate when you book!</div>
                  </div>
                )}

                {s.service === 'brakes' && (
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="block text-gray-400 text-xs font-bold uppercase tracking-wider mb-1.5">What brake service do you need?</label>
                      <select value={s.brakeService ?? ''} onChange={e => setS(p => ({ ...p, brakeService: e.target.value, brakePosition: null, brakePadType: null }))}
                        className="w-full bg-gray-900 border border-gray-800 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600 transition-colors">
                        <option value="">Select a service...</option>
                        <option value="pads">Brake Pads Only</option>
                        <option value="pads_rotors">Brake Pads + Rotors</option>
                        <option value="full">Full Service: Pads + Rotors + Fluid Flush &amp; Inspection</option>
                      </select>
                    </div>
                    {s.brakeService && (
                      <div>
                        <label className="block text-gray-400 text-xs font-bold uppercase tracking-wider mb-1.5">Which ones?</label>
                        <select value={s.brakePosition ?? ''} onChange={e => setS(p => ({ ...p, brakePosition: e.target.value }))}
                          className="w-full bg-gray-900 border border-gray-800 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600 transition-colors">
                          <option value="">Select position...</option>
                          <option value="Both Fronts">Both Fronts</option>
                          <option value="Both Rears">Both Rears</option>
                          <option value="Front Left">Front Left</option>
                          <option value="Front Right">Front Right</option>
                          <option value="Rear Left">Rear Left</option>
                          <option value="Rear Right">Rear Right</option>
                        </select>
                        <div className="mt-2 bg-blue-950/40 border border-blue-800/40 px-3 py-2 text-blue-300/80 text-xs leading-relaxed">
                          💡 We recommend replacing brakes in pairs (both fronts or both rears) for optimal performance and even wear.
                        </div>
                      </div>
                    )}
                    {s.brakePosition && (
                      <BrakePadSelector
                        value={s.brakePadType}
                        onChange={v => setS(p => ({ ...p, brakePadType: v }))}
                      />
                    )}
                    <div className="text-gray-400 text-xs">Pricing varies per vehicle — get a free estimate when you book!</div>
                  </div>
                )}

                {s.service === 'audio' && (
                  <div className="mt-3">
                    <label className="block text-gray-400 text-xs font-bold uppercase tracking-wider mb-1.5">What audio service do you need?</label>
                    <select value={s.audioPackage ?? ''} onChange={e => setS(p => ({ ...p, audioPackage: e.target.value }))}
                      className="w-full bg-gray-900 border border-gray-800 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600 transition-colors">
                      <option value="">Select a package...</option>
                      <option value="head_unit_replacement">Head Unit Replacement</option>
                      <option value="speaker_replacement">Speaker Replacement</option>
                      <option value="head_unit_install">Head Unit Install (Customer-Supplied)</option>
                      <option value="4ch_amp_install">4-Channel Amp Install</option>
                      <option value="mono_amp_install">Monoblock Amp Install</option>
                      <option value="full_system">Full Sound System (Head Unit + Speakers + 4ch Amp + Mono Amp + Sub)</option>
                    </select>
                    <div className="mt-2 bg-yellow-950/40 border border-yellow-800/40 px-3 py-2 text-yellow-400/80 text-xs leading-relaxed">
                      ⚠️ Parts may need to be sourced with lead times of several days. A deposit is required for full system builds or sourced equipment. You're also welcome to supply your own parts, but GID Garage doesn't warrant them.
                    </div>
                  </div>
                )}

                {s.service !== 'other' && <NextButton onClick={() => goStep(2)} />}
                </>)}

                {s.step === 2 && (<>
                  <BackRow onBack={() => goStep(1)} summary={`${svc?.icon ?? ''} ${svc?.name ?? ''}`} />
                  {s.service === 'oil' && (
                    <div className="text-gray-400 text-xs mb-4">*Mobile service fee included. Price may vary by vehicle. Full synthetic only.</div>
                  )}
                  <StepHeader n={2} current={s.step} label="Choose a Preferred Date" />
                  <div className="bg-gray-900/60 border border-gray-700 border-l-4 border-l-yellow-600 px-4 py-2.5 mb-4 flex items-center gap-2">
                    <span className="text-yellow-500 text-sm">📅</span>
                    <div className="text-yellow-400/90 text-xs font-semibold">Preferred date &amp; time — we'll confirm availability when we follow up.</div>
                  </div>
                  <div className="flex items-center justify-between mb-4">
                    <button onClick={prevMonth} className="w-7 h-7 border border-gray-700 text-gray-400 hover:border-red-600 hover:text-white flex items-center justify-center transition-colors">‹</button>
                    <span className="text-white text-sm font-black uppercase tracking-wider">{MONTHS[s.calMonth]} {s.calYear}</span>
                    <button onClick={nextMonth} className="w-7 h-7 border border-gray-700 text-gray-400 hover:border-red-600 hover:text-white flex items-center justify-center transition-colors">›</button>
                  </div>
                  <div ref={dayGlide.box} className="relative grid grid-cols-7 gap-1 mb-2">
                    {dayGlide.pill}
                    {DAY_LABELS.map(d => <div key={d} className="text-center text-gray-400 text-xs font-bold uppercase py-1">{d}</div>)}
                    {Array.from({ length: firstDay }).map((_, i) => <div key={`e${i}`} />)}
                    {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(d => {
                      const k = dateKey(s.calYear, s.calMonth, d);
                      const avail = isAvailableSync(s.calYear, s.calMonth, d);
                      const sel = s.date === k;
                      return (
                        <button key={d} disabled={!avail} onClick={() => selectDate(k)} data-glide={k}
                          className={`text-xs font-bold py-2 transition-colors ${sel ? 'text-white border border-red-600' : avail ? 'bg-gray-900 text-white border border-gray-800 hover:border-red-600' : 'text-gray-700 cursor-default'}`}>
                          {d}
                        </button>
                      );
                    })}
                  </div>
                  <div className="text-gray-400 text-xs mt-1">Mon–Fri: 1:30 PM–8 PM · Sat–Sun: 5 AM–8 PM</div>
                  {s.date && <NextButton onClick={() => goStep(3)} />}
                </>)}

                {s.step === 3 && s.date && (<>
                  <BackRow onBack={() => goStep(2)} summary={`${svc?.icon ?? ''} ${svc?.name ?? ''} · ${dateStr}`} />
                  <StepHeader n={3} current={s.step} label="Pick a Time" />
                  <div ref={timeGlide.box} className="relative grid grid-cols-3 sm:grid-cols-4 gap-2 mb-2">
                    {timeGlide.pill}
                    {timeSlots.filter(t => {
                      const now = getPhoenixNow();
                      const todayKey = dateKey(now.getFullYear(), now.getMonth(), now.getDate());
                      if (s.date !== todayKey) return true;
                      return parseSlotHour(t) > now.getHours();
                    }).map(t => {
                      const isTaken = bookedTimes.includes(t);
                      return (
                        <button key={t} disabled={isTaken} onClick={() => selectTime(t)} data-glide={t} aria-label={isTaken ? `${t}, already booked` : t}
                          className={`text-xs font-bold py-2.5 border transition-colors ${s.time === t ? 'border-red-600 text-white' : isTaken ? 'bg-gray-900 border-gray-800 text-gray-700 cursor-default' : 'bg-gray-900 border-gray-800 text-white hover:border-red-600'}`}>
                          {isTaken ? <span className="line-through decoration-gray-700">{t}</span> : t}
                        </button>
                      );
                    })}
                  </div>
                  {s.time && <NextButton onClick={() => goStep(4)} />}
                </>)}

                {s.step === 4 && s.time && (<>
                  <BackRow onBack={() => goStep(3)} summary="" />
                  <StepHeader n={4} current={s.step} label="Your Details" />
                  <div className="border-l-4 border-red-600 bg-gray-900 px-4 py-3 mb-5 grid grid-cols-2 gap-x-6 gap-y-1">
                    {[['Service', `${svc?.icon} ${svc?.name}`], ['Date', dateStr], ['Time', s.time], ['Est. Duration', svc?.duration ?? '']].map(([k, v]) => (
                      <div key={k} className="flex justify-between">
                        <span className="text-gray-400 text-xs font-bold uppercase tracking-wider">{k}</span>
                        <span className="text-white text-xs font-semibold">{v}</span>
                      </div>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      { id: 'fname', label: 'First Name *', placeholder: 'John', type: 'text' },
                      { id: 'lname', label: 'Last Name', placeholder: 'Smith', type: 'text' },
                      { id: 'phone', label: 'Phone *', placeholder: '928-555-0100', type: 'tel' },
                      { id: 'email', label: 'Email', placeholder: 'you@email.com', type: 'email' },
                    ].map(f => (
                      <div key={f.id}>
                        <label className={`block text-xs font-bold uppercase tracking-wider mb-1.5 ${fieldErrors[f.id] ? 'text-red-500' : 'text-gray-400'}`}>{f.label}</label>
                        <input type={f.type} placeholder={f.placeholder}
                          value={form[f.id as keyof FormData] as string}
                          onChange={e => { setForm(p => ({ ...p, [f.id]: e.target.value })); setFieldErrors(p => ({ ...p, [f.id]: '' })); }}
                          className={`w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none transition-colors border ${fieldErrors[f.id] ? 'border-red-500 focus:border-red-400' : 'border-gray-800 focus:border-red-600'}`} />
                        {fieldErrors[f.id] && <div className="field-err text-red-400 text-xs mt-1" role="alert">{fieldErrors[f.id]}</div>}
                      </div>
                    ))}
                    <VehicleSelector form={form} setForm={setForm} errors={fieldErrors} clearError={(k) => setFieldErrors(p => ({ ...p, [k]: '' }))} />
                    <div className="col-span-2">
                      <label className="block text-gray-400 text-xs font-bold uppercase tracking-wider mb-1.5">
                        License Plate or VIN <span className="normal-case font-normal text-gray-400">(optional — helps us get the exact fit for your vehicle)</span>
                      </label>
                      <input type="text" placeholder="e.g. AZ ABC1234 or 1HGCM82633A123456"
                        value={form.licensePlate}
                        onChange={e => setForm(p => ({ ...p, licensePlate: e.target.value }))}
                        className="w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none transition-colors border border-gray-800 focus:border-red-600" />
                    </div>
                    <div className="col-span-2">
                      <label className={`block text-xs font-bold uppercase tracking-wider mb-1.5 ${fieldErrors.serviceAddress ? 'text-red-500' : 'text-gray-400'}`}>Service Address <span className="text-red-500">*</span> <span className="normal-case font-normal text-gray-400">(where we service your vehicle)</span></label>
                      <input type="text" placeholder="123 Main St, Flagstaff, AZ 86001"
                        value={form.serviceAddress}
                        onChange={e => { setForm(p => ({ ...p, serviceAddress: e.target.value })); setFieldErrors(p => ({ ...p, serviceAddress: '' })); }}
                        className={`w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none transition-colors border ${fieldErrors.serviceAddress ? 'border-red-500 focus:border-red-400' : 'border-gray-800 focus:border-red-600'}`} />
                      {fieldErrors.serviceAddress && <div className="field-err text-red-400 text-xs mt-1" role="alert">{fieldErrors.serviceAddress}</div>}
                    </div>
                    <div className="col-span-2">
                      <label className={`block text-xs font-bold uppercase tracking-wider mb-1.5 ${fieldErrors.notes ? 'text-red-500' : 'text-gray-400'}`}>
                        {s.service === 'diag'
                          ? <>What Is the Vehicle Doing? <span className="text-red-500">*</span></>
                          : 'Notes (optional)'}
                      </label>
                      <textarea
                        placeholder={s.service === 'diag'
                          ? 'Please describe the symptom(s) you\u2019re experiencing \u2014 e.g. a warning light, unusual noise, stalling, rough idle, or reduced performance \u2014 and when it tends to occur.'
                          : 'Gate code, building/unit #, parking notes, preferred date/time, specific concern...'}
                        value={form.notes}
                        onChange={e => { setForm(p => ({ ...p, notes: e.target.value })); setFieldErrors(p => ({ ...p, notes: '' })); }}
                        rows={3}
                        className={`w-full bg-gray-900 text-white text-sm px-3 py-2.5 outline-none transition-colors resize-y border ${fieldErrors.notes ? 'border-red-500 focus:border-red-400' : 'border-gray-800 focus:border-red-600'}`} />
                      {fieldErrors.notes && <div className="field-err text-red-400 text-xs mt-1" role="alert">{fieldErrors.notes}</div>}
                      <div className="text-gray-400 text-xs mt-1">
                        {s.service === 'diag'
                          ? 'The more detail you can provide, the more accurately we can scope the diagnostic.'
                          : <>💡 Include a preferred date &amp; time — we'll confirm availability. Note: we may need to assess your vehicle first before finalizing the scope of work.</>}
                      </div>
                    </div>
                  </div>
                  <div className="text-gray-400 text-xs mt-3">By booking, you agree to our <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-red-500 hover:text-red-400 underline underline-offset-2 transition-colors">Terms of Service</a> (including consent to photos, video and audio), <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-red-500 hover:text-red-400 underline underline-offset-2 transition-colors">Privacy Policy</a> and <button type="button" onClick={() => setShowCancelPolicy(true)} className="text-red-500 hover:text-red-400 underline underline-offset-2 transition-colors">cancellation policy</button>. Please cancel at least 24 hours in advance to avoid a cancellation fee.</div>
                  {submitError && (
                    <div className="mt-4 bg-red-950/50 border border-red-700 text-red-400 text-sm px-4 py-3">
                      {submitError}
                    </div>
                  )}
                  <button onClick={handleAdvanceToCard}
                    disabled={submitting} aria-busy={submitting}
                    className="btn-primary w-full mt-4 py-4 text-sm">
                    {submitting ? 'Booking…' : 'Book Appointment'}
                  </button>
                </>)}
                </div>

              </>
            )}
          </div>
        </div>
      )}

      {showCancelPolicy && (
        <div data-lenis-prevent className="fixed inset-0 z-[10000] bg-black/80 flex items-center justify-center p-4" onClick={() => setShowCancelPolicy(false)}>
          <div className="bg-[#1a1a1a] border border-gray-700 w-full max-w-md p-8 relative" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setShowCancelPolicy(false)} className="absolute top-4 right-4 w-8 h-8 border border-gray-700 text-gray-400 hover:border-red-600 hover:text-white flex items-center justify-center text-lg transition-colors" aria-label="Close">✕</button>
            <div className="w-8 h-1 bg-red-600 mb-5" />
            <h3 className="text-white text-xl font-extrabold tracking-tight mb-4">Cancellation Policy</h3>
            <div className="space-y-3 text-gray-400 text-sm leading-relaxed">
              <div><span className="text-white font-semibold">24-Hour Notice Required.</span> To avoid a cancellation fee, please cancel or reschedule your appointment at least <span className="text-red-400 font-semibold">24 hours before</span> your scheduled time.</div>
              <div><span className="text-white font-semibold">Late Cancellations.</span> Cancellations made less than 24 hours in advance may be subject to a cancellation fee of up to 50% of the quoted service cost.</div>
              <div><span className="text-white font-semibold">No-Shows.</span> Failure to be present at the scheduled time and location without prior notice may result in a fee of up to 50% of the quoted service cost and may affect future booking eligibility.</div>
              <div><span className="text-white font-semibold">How to Cancel.</span> Cancel by calling or texting <a href="tel:4807570476" className="text-red-400 hover:text-red-300 transition-colors">480-757-0476</a> or by replying to your confirmation email. Cancellations are not considered confirmed until acknowledged by GID Garage.</div>
              <div><span className="text-white font-semibold">Emergency Exceptions.</span> We understand that emergencies happen. Contact us as soon as possible and we'll do our best to accommodate your situation.</div>
            </div>
            <button onClick={() => setShowCancelPolicy(false)} className="mt-6 w-full bg-red-600 hover:bg-red-500 text-white text-xs font-bold uppercase tracking-widest py-3 transition-colors">Got It</button>
          </div>
        </div>
      )}
    </>
  );
}

function BackRow({ onBack, summary }: { onBack: () => void; summary: string }) {
  return (
    <div className="flex items-center justify-between gap-3 mb-5">
      <button type="button" onClick={onBack} className="text-gray-400 hover:text-white text-xs font-bold uppercase tracking-widest py-2 transition-colors">← Back</button>
      {summary.trim() && <span className="text-gray-400 text-xs font-semibold truncate">{summary}</span>}
    </div>
  );
}

function NextButton({ onClick }: { onClick: () => void }) {
  return <button type="button" onClick={onClick} className="btn-primary w-full mt-6 py-4 text-sm">Continue →</button>;
}

function StepHeader({ n, current, label }: { n: number; current: number; label: string }) {
  const done = n < current;
  return (
    <div className="flex items-center gap-3 mb-4">
      <div className={`w-6 h-6 flex items-center justify-center text-xs font-black text-white flex-shrink-0 ${done ? 'bg-green-600' : n === current ? 'bg-red-600' : 'bg-gray-800'}`}>
        {done ? '✓' : n}
      </div>
      <span className={`text-xs font-bold uppercase tracking-widest ${done || n === current ? 'text-white' : 'text-gray-400'}`}>{label}</span>
    </div>
  );
}

// Shared with the admin screens in AdminSchedule.tsx (kept out of this file so
// customers opening the booking form never download admin code).
export { DAY_LABELS, MONTHS, SERVICES, adminPost, dateKey, deleteSupabaseBooking, getSlotsForDate, updateLocalBooking, updateLocalGarageNotes, updateSupabaseGarageNotes };
export type { Booking };
