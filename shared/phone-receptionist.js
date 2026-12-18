// AI phone receptionist rules (phone-agent/ → /hooks/receptionist).
// Pure functions only: openings offered on a call, the held booking row, the
// owner's Telegram texts and the Confirm/Decline button data.
// Slots come from shared/booking-slots.js, the same rules as the website form.
// Tests: tests/phone-receptionist.test.js

import { addDays, isBookableSlot, slotHour, slotMinutes, slotsForDate } from './booking-slots.js';

// Canonical bookings.service values (see the admin service picker).
export const PHONE_SERVICES = ['oil', 'brakes', 'diag', 'suspension', 'audio', 'full', 'other'];
export const SERVICE_ICON = { oil: '🛢️', brakes: '🛑', diag: '🔍', suspension: '🔧', audio: '🔊', full: '✅', other: '🔧' };

// A caller can hold at most this many slots a day, so a prank call can't fill the calendar.
export const MAX_HOLDS_PER_PHONE_PER_DAY = 2;

// Phone-only rules (owner, 2026-12-10); the website form keeps its own hours.
// It offered a 5 AM Saturday: calls only get slots from 9 AM on.
export const PHONE_EARLIEST_HOUR = 9;
export const isPhoneSlot = t => slotHour(t) >= PHONE_EARLIEST_HOUR;
// Same-day visits, phone only (owner, 2026-12-10; the website stays next-day):
// the call has to come in before noon, and the job has to be done by about 5 PM,
// so longer jobs need an earlier start. Two hours' notice.
const LATEST_TODAY = { oil: 16 * 60, brakes: 14 * 60 };
export function isPhoneBookable(date, time, { today, nowHour = 24, taken = [], blackout = [], service = 'other' }) {
  if (!isPhoneSlot(time)) return false;
  if (date !== today) return isBookableSlot(date, time, { today, taken, blackout });
  const at = slotMinutes(time);
  return nowHour < 12 && at >= (nowHour + 2) * 60 && at <= (LATEST_TODAY[service] ?? 15 * 60)
    && !blackout.includes(date) && slotsForDate(date).includes(time) && !taken.includes(time);
}

// How the owner answers these himself (2026-12-10), reworded as "we".
export const PHONE_ANSWERS = {
  oil_change_price: 'Always give both parts together: $79.99 for full synthetic up to 5 quarts with the filter and a multi-point inspection, and $10.99 for each quart after 5. Many trucks and bigger engines take more than 5.',
  price_of_brakes_or_any_job_without_a_listed_price: "The mechanic will text or call with a quote for their exact vehicle, and he'll reach out if he has other questions. Never give a number.",
  why_the_diagnostic_fee: 'It is $99.99. We bring the knowledge and the diagnostic tools to them, and that takes time and resources. It covers stranded calls, check engine lights, and "something is wrong and I don\'t know what".',
  // Owner, 2026-12-11. Wins over the website's "leaks: free estimate" line. Kept soft on purpose: a speech about fees makes people hang up.
  leaks: "Usually with any leak like that, we like to get a diagnosis first. I'll let the mechanic know and he can reach out with more details. (Only if they ask what it costs: the diagnostic is $99.99.)",
  does_the_fee_go_toward_the_repair: 'No. The $99.99 covers coming out and finding the problem; the repair is quoted separately, and they see that price before any work starts.',
  another_shop_is_cheaper: "Totally fair to compare. With a regular shop you still have to get the car there, wait around, and cover any extra fees they add once it's on the lift. Our price covers bringing everything to your driveway, quality parts, and a 30-day workmanship warranty.",
  how_to_pay: 'Cash or card. Most people just tap to pay on the mechanic\'s terminal when the job is done, or we can send a payment link.',
  // Owner, 2026-12-15: never give a job length on the phone.
  how_long: "Never give a time. Say the mechanic can let them know how long it'll take when he reaches out.",
  where_we_can_work: 'Driveways, apartments, parking lots and street parking are all okay. They don\'t have to be there as long as we can get to the keys. If a spot looks unsafe, we tell them before starting.',
  own_parts: 'Yes, they can supply their own parts. Please make sure they are the right ones for the vehicle: if they aren\'t, there is an extra mobile charge for a parts run, plus the cost of the parts. We don\'t warranty parts the customer supplies.',
  // His invoices split these prices, e.g. $25 mobile fee + $74.99 = the $99.99 diagnostic, and the website says the fee is included.
  mobile_fee: 'There is a standard $25 mobile service fee on every visit. It is already included in the $79.99 oil change and the $99.99 diagnostic, so never add it to those. Repair quotes include it too.',
  // Owner, 2026-12-11: 50 miles is the hard limit.
  outside_30_miles: "Every town listed in area is inside 30 miles, with no extra charge. Between 30 and 50 miles from Flagstaff we still come, for an extra $3 for each mile over 30, on top of the normal price; don't work out a total. More than 50 miles is a hard no: Phoenix, Prescott, Winslow, Tuba City, the Grand Canyon, Page, Payson, Kingman, Holbrook, Show Low. If you aren't sure how far a place is (Cottonwood, Camp Verde, Cameron), say the mechanic will check the distance and get back to them.",
  same_day: 'Only if find_openings lists a time for today. Otherwise say we don\'t have anything left today and offer the next openings.',
  experience: 'Fully licensed and insured, with 8 years of experience.',
  // Owner, 2026-12-18: $175 flat, same as the website. Many callers say "inspection" for a diagnostic.
  pre_purchase_inspection: "$175 flat, only for a used car they are thinking of BUYING from a private seller (not a dealership, exotic or classic): we check it where it's parked, scan it, inspect it hands-on and send a written report with photos. Many callers say 'inspection', 'check it out' or 'look it over' when something is wrong with their own car (a noise, a light, a leak, it won't start): that is the $99.99 diagnostic, never the $175. If you can't tell, ask: 'Are you looking at buying this car, or is something going on with it?'",
};

// The owner's reply to "where's the mechanic?", e.g. "20 minutes out". Strict on
// purpose: nothing else he types to Jarvis may ever be read to a caller.
export function parseEta(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/[’]/g, "'");
  if (/^(i'?m |i am )?(here|outside|pulling up|almost there|right around the corner)[.!]?$/.test(t)) return 'just about there';
  if (/^(i'?m |i am |about |like |maybe |in )*(half an hour|30)( out| away)?[.!]?$/.test(t)) return 'about 30 minutes away';
  if (/^(i'?m |i am |about |like |maybe |in )*(an|1|one) hour( out| away)?[.!]?$/.test(t)) return 'about an hour away';
  const m = t.match(/^(?:tell (?:them|him|her) )?(?:i'?ll be there in |be there in |i'?m |i am |about |like |around |maybe |in )*(\d{1,3})\s*(?:m|mins?|minutes?)?(?: (?:out|away))?[.!]?$/);
  return m && Number(m[1]) >= 1 && Number(m[1]) <= 180 ? `about ${Number(m[1])} minutes away` : null;
}

// The owner telling a caller he can't talk: "not available". Strict, like parseEta.
export const parseBusy = text => /^(sorry,? )?(i'?m |i am )?(not available|unavailable|busy|tied up|on a job|can'?t talk|not free)( right now| rn| at the moment)?[.!]?$/
  .test(String(text ?? '').trim().toLowerCase().replace(/[’]/g, "'"));

// The owner asking for the live call: "jump in". Distinct wording, so it can't be mistaken for an answer to Jarvis.
export const parseJoin = text => /^(jump in|jumping in|i'?m jumping in|let me jump in|put me (on|through)|connect me)( now)?[.!]?$/
  .test(String(text ?? '').trim().toLowerCase().replace(/[’]/g, "'"));

export const callStartedText = ({ phone }) => `📞 Josh just picked up a call from ${fmtPhone(phone)}. Reply "jump in" any time to take it: your phone rings, press 1.`;

// The owner's own service list (2026-12-10). Turned down on the call:
export const PHONE_NOT_OFFERED = [
  'Anything with engine timing: timing belts, timing chains, timing components',
  'Brake caliper replacement (most brake jobs only need pads and rotors, which we do, so still offer a visit for brake noise or worn brakes)',
  'Body work, dents, paint or collision repair',
  'Windshields and auto glass',
  'Engine replacement, engine swap, engine rebuild, head gaskets or any internal engine repair',
  'Transmission repair, swap or rebuild, and clutches (anything that opens the transmission)',
  'Air conditioning',
  'Catalytic converters and exhaust',
  'Wheel alignment',
  'Tire mounting and balancing',
  'Immobilizer, key and theft-lock programming',
  'RVs, for any service',
  'Pre-purchase inspections on exotic or classic cars, or on vehicles sold by a dealership',
  'Welding',
  'Towing (we have no tow truck and no shop to tow a vehicle to; we come to where it is parked, and a tow company is the right call if it has to be moved)',
  'Heavy, shop-bound jobs: anything needing a hydraulic lift, heavy shop machinery or sterile engine-building conditions',
];
// Depends on the vehicle: take details, the mechanic decides. Never a yes or a no.
export const PHONE_ASK_OWNER = [
  'Water pump (depends on the vehicle; if it is leaking, treat it as a leak)',
  'Fuel pump or fuel tank removal (some fuel pumps can be reached from the top without dropping the tank)',
  'Transmission problems that may not need the transmission opened',
  // Owner, 2026-12-11
  'Any job on a diesel: yes, we work on diesels, and the mechanic will reach out about it',
  "Any job on a heavy-duty truck (3500, F-350 and bigger, commercial trucks, semis): we don't specialize in heavy-duty trucks, but the mechanic can take a look and see if it's something we can do",
  'Any other repair not listed under services or not_offered',
];
// A plain yes, with the limits that go with it.
export const PHONE_ALSO_OFFERED = [
  'Brake pads and rotors',
  'Batteries and no-starts',
  'Stuck shifter',
  // Owner, 2026-12-11: yes to all of these; he texts the price himself.
  'Wheel bearings, alternators, starters, thermostats, serpentine belts, spark plugs and ignition coils',
  'Transmission fluid changes',
  'Headlights and other light bulbs',
  'Coolant exchange (drain and refill). A full coolant flush has to be done in a shop, so offer the exchange instead',
  'Power windows that stopped working: yes, we diagnose it first',
  'Radiator replacement, once the leak is confirmed (a leaking radiator is a leak)',
  'Pre-purchase inspections on ordinary cars and light trucks bought from a private seller (Facebook Marketplace, OfferUp, Craigslist and the like), not a dealership: $175 flat, see pre_purchase_inspection',
];
// Said out loud, the business is "Get It Done Garage".
export const spokenName = s => String(s).replace(/\bGID\b( Garage)?/g, 'Get It Done Garage');

export const digits = s => String(s ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

// Up to `limit` open slots from `from` (default today) on, at most
// `perDay` per day so the caller hears a spread of days, not one afternoon.
export function phoneOpenings({ today, nowHour = 24, service = 'other', takenByDate = {}, blackout = [], from = null, days = 14, limit = 6, perDay = 2 }) {
  const out = [];
  const start = from && from > today ? from : today;
  for (let i = 0; i < days && out.length < limit; i++) {
    const date = addDays(start, i);
    const taken = takenByDate[date] || [];
    // Leave two hours around booked jobs, so a caller isn't offered a time he's still working.
    const clear = t => !taken.some(b => Math.abs(slotMinutes(b) - slotMinutes(t)) < 120);
    const open = slotsForDate(date).filter(t => clear(t) && isPhoneBookable(date, t, { today, nowHour, taken, blackout, service }));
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
export function validateHold(input, { today, nowHour = 24, taken = [], blackout = [] }) {
  const name = clean(input?.name, 80);
  const phone = digits(input?.phone);
  const date = clean(input?.date, 10);
  const time = clean(input?.time, 8);
  const service = PHONE_SERVICES.includes(input?.service) ? input.service : 'other';
  if (!name) return { error: 'Missing the caller name.' };
  if (phone.length !== 10) return { error: 'Need a 10-digit callback number.' };
  if (!clean(input?.address)) return { error: 'Missing the service address.' };
  if (!isPhoneBookable(date, time, { today, nowHour, taken, blackout, service })) return { error: 'slot_unavailable' };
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

// A call that wants work becomes a lead, so Jarvis follow-up sees it (holds make their own).
// Own campaign: the hold limit counts 'ai_receptionist' leads per phone.
export const callLeadRow = ({ phone, name, outcome, summary }) => {
  if (!['booked', 'quote_requested'].includes(outcome) || digits(phone).length !== 10) return null;
  const [fname = '', ...rest] = String(name || '').trim().split(/\s+/);
  return {
    fname: fname.slice(0, 60), lname: rest.join(' ').slice(0, 60), phone: digits(phone), email: '',
    source: 'phone', campaign: 'ai_receptionist_call',
    requested_service: String(summary || '').slice(0, 300), status: 'new',
  };
};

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
  'They may still be on the phone with the AI. Reply "jump in" to take the call now, or "not available" and it will tell them you\'ll get back to them. A summary follows when the call ends.',
].join('\n');

// Each answer during an emergency, sent as it's said.
export const urgentFollowupText = ({ phone, reason, asked }) => [
  `📍 ${fmtPhone(phone)} on the line now`,
  clean(asked, 160) ? `Asked: ${clean(asked, 160)}` : null,
  `Caller: ${clean(reason, 600)}`,
].filter(Boolean).join('\n');

export function callLogEmail({ phone, name, outcome, summary, seconds, transcript, call_sid, recording }, now = new Date()) {
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const when = now.toLocaleString('en-US', { timeZone: 'America/Phoenix', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const who = clean(name, 80) || fmtPhone(phone);
  const audio = /^[A-Za-z0-9+/=]{100,}$/.test(String(recording || ''));
  // Twilio records every call (trunk setting); this opens it in his Twilio account.
  const listen = /^CA[0-9a-f]{32}$/.test(String(call_sid)) ? `<p><a href="https://www.twilio.com/console/voice/calls/logs/${call_sid}">Listen to the recording</a> (log in to Twilio)${audio ? '. The recording is also attached.' : ''}</p>` : '';
  const length = seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : 'unknown';
  return {
    ...(audio ? { attachment: [{ name: `call-${now.toLocaleString('sv-SE', { timeZone: 'America/Phoenix' }).slice(0, 16).replace(' ', '-').replace(':', '')}.mp3`, content: recording }] } : {}),
    sender: { name: 'Josh Call Log', email: 'bookings@gidgarage.com' },
    to: [{ email: 'info@gidgarage.com', name: 'GID Garage' }],
    subject: `Josh call: ${who} - ${outcome.replace(/_/g, ' ')} - ${when}`,
    htmlContent: `<div style="font-family:sans-serif;font-size:15px;line-height:1.5;color:#111"><p><b>${esc(who)}</b> · ${esc(fmtPhone(phone))}<br>${esc(when)} · length ${length} · ${esc(outcome.replace(/_/g, ' '))}</p><p>${esc(summary)}</p>${listen}<hr><div style="white-space:pre-wrap">${esc(String(transcript).slice(0, 60000))}</div></div>`,
  };
}

export function callSummaryText({ phone, name, outcome, summary, transferred, seconds }) {
  const mins = seconds ? ` · ${Math.max(1, Math.round(seconds / 60))} min` : '';
  return [
    `📞 Call from ${name ? `${name} (${fmtPhone(phone)})` : fmtPhone(phone)}${mins}`,
    `Outcome: ${outcome}${transferred ? ' · transferred to you' : ''}`,
    clean(summary, 1500) || '(no summary)',
  ].join('\n');
}
