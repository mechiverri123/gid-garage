// AI phone receptionist rules (phone-agent/ → /hooks/receptionist).
// Pure functions only: openings offered on a call, the held booking row, the
// owner's Telegram texts and the Confirm/Decline button data.
// Slots come from shared/booking-slots.js, the same rules as the website form.
// Tests: tests/phone-receptionist.test.js

import { addDays, isBookableSlot, slotHour, slotsForDate } from './booking-slots.js';

// Canonical bookings.service values (see the admin service picker).
export const PHONE_SERVICES = ['oil', 'brakes', 'diag', 'suspension', 'audio', 'full', 'other'];
export const SERVICE_ICON = { oil: '🛢️', brakes: '🛑', diag: '🔍', suspension: '🔧', audio: '🔊', full: '✅', other: '🔧' };

// A caller can hold at most this many slots a day, so a prank call can't fill the calendar.
export const MAX_HOLDS_PER_PHONE_PER_DAY = 2;

// Phone-only rules (owner, 2026-12-10); the website form keeps its own hours.
// It offered a 5 AM Saturday: calls only get slots from 9 AM on.
export const PHONE_EARLIEST_HOUR = 9;
export const isPhoneSlot = t => slotHour(t) >= PHONE_EARLIEST_HOUR;
// The owner's own service list (2026-12-10). Turned down on the call:
export const PHONE_NOT_OFFERED = [
  'Anything with engine timing: timing belts, timing chains, timing components',
  'Brake caliper replacement (most brake jobs only need pads and rotors, which we do, so still offer a visit for brake noise or worn brakes)',
  'Body work, dents, paint or collision repair',
  'Windshields and auto glass',
  'Engine replacement, engine swap, engine rebuild, head gaskets or any internal engine repair',
  'Transmission repair, swap or rebuild, and clutches (anything that opens the transmission)',
  'Air conditioning',
  'Wheel alignment',
  'Tire mounting and balancing',
  'Immobilizer, key and theft-lock programming',
  'Heavy-duty commercial trucks and RVs, for any service',
  'Pre-purchase inspections on exotic or classic cars, or on vehicles sold by a dealership',
  'Welding',
  'Towing (we have no tow truck and no shop to tow a vehicle to; we come to where it is parked, and a tow company is the right call if it has to be moved)',
  'Heavy, shop-bound jobs: anything needing a hydraulic lift, heavy shop machinery or sterile engine-building conditions',
];
// Depends on the vehicle: take details, the mechanic decides. Never a yes or a no.
export const PHONE_ASK_OWNER = [
  'Water pump (depends on the vehicle)',
  'Fuel pump or fuel tank removal (some fuel pumps can be reached from the top without dropping the tank)',
  'Transmission problems that may not need the transmission opened',
  'Other repairs not listed under services or not_offered',
];
// A plain yes, with the limits that go with it.
export const PHONE_ALSO_OFFERED = [
  'Brake pads and rotors',
  'Batteries and no-starts',
  'Stuck shifter',
  'Pre-purchase inspections on ordinary cars and light trucks bought from a private seller (Facebook Marketplace, OfferUp, Craigslist and the like), not a dealership',
];
// Said out loud, the business is "Get It Done Garage".
export const spokenName = s => String(s).replace(/\bGID\b( Garage)?/g, 'Get It Done Garage');

export const digits = s => String(s ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

// Up to `limit` open slots from `from` (default tomorrow) on, at most
// `perDay` per day so the caller hears a spread of days, not one afternoon.
export function phoneOpenings({ today, takenByDate = {}, blackout = [], from = null, days = 14, limit = 6, perDay = 2 }) {
  const out = [];
  const start = from && from > today ? from : addDays(today, 1);
  for (let i = 0; i < days && out.length < limit; i++) {
    const date = addDays(start, i);
    const taken = takenByDate[date] || [];
    const open = slotsForDate(date).filter(t => isPhoneSlot(t) && isBookableSlot(date, t, { today, taken, blackout }));
    // Spread: first opening of the day and one later in the day.
    const picks = open.length <= perDay ? open : [open[0], open[Math.floor(open.length / 2)]].slice(0, perDay);
    for (const time of picks) if (out.length < limit) out.push({ date, time, spoken: spokenSlot(date, time) });
  }
  return out;
}

const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function spokenSlot(ymd, time) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
  return `${DAY[dow]}, ${MONTH[m - 1]} ${d} at ${time}`;
}

const clean = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Checks a hold request from the agent. Returns { error } or { hold }.
export function validateHold(input, { today, taken = [], blackout = [] }) {
  const name = clean(input?.name, 80);
  const phone = digits(input?.phone);
  const date = clean(input?.date, 10);
  const time = clean(input?.time, 8);
  const service = PHONE_SERVICES.includes(input?.service) ? input.service : 'other';
  if (!name) return { error: 'Missing the caller name.' };
  if (phone.length !== 10) return { error: 'Need a 10-digit callback number.' };
  if (!clean(input?.address)) return { error: 'Missing the service address.' };
  if (!isPhoneSlot(time) || !isBookableSlot(date, time, { today, taken, blackout })) return { error: 'slot_unavailable' };
  const [fname, ...rest] = name.split(' ');
  return {
    hold: {
      fname, lname: rest.join(' '), phone, date, time, service,
      vehicle: clean(input?.vehicle, 120), address: clean(input?.address, 200), problem: clean(input?.problem, 600),
    },
  };
}

export const HOLD_NOTE = '📞 Booked by the AI phone line. Waiting for your OK, and the customer was told you will text to confirm.';

// The bookings row for a held slot. It's a real BOOKED job, so the slot is
// taken on the website at once; Decline cancels it like the admin button.
export function holdBookingRow(h, { id, now = new Date() }) {
  return {
    id,
    service: h.service, service_icon: SERVICE_ICON[h.service],
    date: h.date, time: h.time,
    fname: h.fname, lname: h.lname, phone: h.phone, email: '',
    vehicle: h.vehicle,
    service_address: h.address,
    notes: [`Address: ${h.address}`, h.problem].filter(Boolean).join(' | '),
    garage_notes: HOLD_NOTE,
    status: 'confirmed', job_status: 'BOOKED',
    created_at: now.toISOString(),
  };
}

export const holdLeadRow = (h, bookingId) => ({
  fname: h.fname, lname: h.lname, phone: h.phone, email: '',
  source: 'phone', campaign: 'ai_receptionist',
  vehicle: h.vehicle, requested_service: h.problem || h.service,
  status: 'new', booking_id: bookingId,
});

const fmtPhone = p => { const d = digits(p); return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : (p || 'unknown number'); };

export function holdAlert(h, bookingId) {
  return {
    text: [
      `📞 AI phone booking, waiting for your OK`,
      `${h.fname} ${h.lname}`.trim() + ` (${fmtPhone(h.phone)})`,
      `${spokenSlot(h.date, h.time)} · ${h.service}`,
      h.vehicle ? `Vehicle: ${h.vehicle}` : null,
      `Address: ${h.address}`,
      h.problem ? `Problem: ${h.problem}` : null,
      '',
      'It is on your calendar now. Confirm keeps it; Decline cancels it.',
    ].filter(v => v != null).join('\n'),
    reply_markup: { inline_keyboard: [[
      { text: '✅ Confirm', callback_data: `rcpt:ok:${bookingId}` },
      { text: '❌ Decline', callback_data: `rcpt:no:${bookingId}` },
    ]] },
  };
}

// Telegram button data -> { decision: 'ok'|'no', bookingId } or null.
export function parseReceptionistCallback(data) {
  const m = String(data ?? '').match(/^rcpt:(ok|no):(GID-[\w-]{1,40})$/);
  return m ? { decision: m[1], bookingId: m[2] } : null;
}

// Text for the owner to paste in Google Voice after confirming or declining.
export function customerText(decision, b) {
  const name = b.fname ? ` ${b.fname}` : '';
  return decision === 'ok'
    ? `Hi${name}, this is GID Garage. You're confirmed for ${spokenSlot(b.date, b.time)}. We'll come to ${b.service_address || 'the address you gave'}. Reply here if anything changes.`
    : `Hi${name}, this is GID Garage. Sorry, we can't make ${spokenSlot(b.date, b.time)} work. Reply here and we'll find another time.`;
}

export const CALL_OUTCOMES = ['booked', 'quote_requested', 'price_shopper', 'missed', 'spam', 'other'];

// Sent while the caller is still on the line, so the owner can call them back at once.
export const urgentCallText = ({ phone, reason, emergency = true }) => [
  emergency ? '🚨 URGENT: a caller needs you now' : '🙋 A caller wants to talk to you',
  `Call back: ${fmtPhone(phone)}`,
  clean(reason, 600) || '(no details yet)',
  'They may still be on the phone with the AI. A summary follows when the call ends.',
].join('\n');

// Each answer during an emergency, sent as it's said.
export const urgentFollowupText = ({ phone, reason, asked }) => [
  `📍 ${fmtPhone(phone)} on the line now`,
  clean(asked, 160) ? `Asked: ${clean(asked, 160)}` : null,
  `Caller: ${clean(reason, 600)}`,
].filter(Boolean).join('\n');

export function callSummaryText({ phone, name, outcome, summary, transferred, seconds }) {
  const mins = seconds ? ` · ${Math.max(1, Math.round(seconds / 60))} min` : '';
  return [
    `📞 Call from ${name ? `${name} (${fmtPhone(phone)})` : fmtPhone(phone)}${mins}`,
    `Outcome: ${outcome}${transferred ? ' · transferred to you' : ''}`,
    clean(summary, 1500) || '(no summary)',
  ].join('\n');
}
