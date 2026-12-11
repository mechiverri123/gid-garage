// AI phone receptionist: slot rules, the /hooks/receptionist endpoint, and the
// Telegram Confirm/Decline buttons. Supabase and Telegram are faked.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { phoneOpenings, validateHold, parseReceptionistCallback, HOLD_NOTE, spokenSlot } from '../shared/phone-receptionist.js';
import { handleReceptionist } from '../functions/_lib/receptionist.js';
import { onRequestPost as telegramHook } from '../functions/jarvis-telegram.js';
import { fakeSupabase, fakeFetch } from './fake-supabase.js';
import { phoenixToday } from '../shared/business-rules.js';
import { addDays } from '../shared/booking-slots.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_KEY: 'svc', RECEPTIONIST_SECRET: 'phone-secret', TELEGRAM_BOT_TOKEN: 'bot', TELEGRAM_OWNER_CHAT_ID: '4242', TELEGRAM_WEBHOOK_SECRET: 'hook-secret' };

function wire(db) {
  const { fetchImpl } = fakeFetch(db, []);
  const sent = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'api.telegram.org') {
      sent.push({ method: u.pathname.split('/').pop(), ...JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, result: {} }), { headers: { 'Content-Type': 'application/json' } });
    }
    return fetchImpl(url, init);
  };
  return sent;
}

const call = (action, args, secret = 'phone-secret') => handleReceptionist({
  request: new Request('https://gidgarage.com/hooks/receptionist', { method: 'POST', headers: { 'X-GID-Receptionist': secret }, body: JSON.stringify({ action, args }) }),
  env: ENV,
}).then(async r => ({ status: r.status, body: await r.json() }));

test('openings: never today, skip taken and blackout, spread across days', () => {
  const today = '2026-12-14'; // Monday
  const out = phoneOpenings({ today, takenByDate: { '2026-12-15': ['1:30 PM'] }, blackout: ['2026-12-16'] });
  assert.equal(out.length, 6);
  assert.ok(out.every(o => o.date > today && o.date !== '2026-12-16'));
  assert.ok(!out.some(o => o.date === '2026-12-15' && o.time === '1:30 PM'));
  assert.ok(out.filter(o => o.date === '2026-12-15').length <= 2);
  assert.equal(spokenSlot('2026-12-15', '2:00 PM'), 'Tuesday, December 15 at 2:00 PM');
});

test('hold validation: needs name, 10-digit phone, address and a bookable slot', () => {
  const ctx = { today: '2026-12-14', taken: ['2:00 PM'] };
  const good = { name: 'Sam Tran', phone: '+1 (928) 555-0100', address: '1 Main St', date: '2026-12-15', time: '2:30 PM', service: 'brakes' };
  assert.equal(validateHold(good, ctx).hold.phone, '9285550100');
  assert.equal(validateHold({ ...good, service: 'teleport' }, ctx).hold.service, 'other');
  assert.equal(validateHold({ ...good, time: '2:00 PM' }, ctx).error, 'slot_unavailable');
  assert.equal(validateHold({ ...good, date: '2026-12-14' }, ctx).error, 'slot_unavailable');
  assert.match(validateHold({ ...good, phone: '555' }, ctx).error, /10-digit/);
  assert.match(validateHold({ ...good, address: '' }, ctx).error, /address/);
});

test('phone never offers or holds a slot before 9 AM, weekends included', () => {
  const ctx = { today: '2026-12-10' }; // Thursday; Dec 12 is a Saturday
  const sat = phoneOpenings({ ...ctx, from: '2026-12-12', days: 1 });
  assert.equal(sat[0].time, '9:00 AM');
  const early = { name: 'Sam', phone: '9285550100', address: '1 Main St', date: '2026-12-12', service: 'oil' };
  assert.equal(validateHold({ ...early, time: '5:00 AM' }, ctx).error, 'slot_unavailable');
  assert.ok(validateHold({ ...early, time: '9:00 AM' }, ctx).hold);
});

test('callback data: only our exact format parses', () => {
  assert.deepEqual(parseReceptionistCallback('rcpt:ok:GID-123'), { decision: 'ok', bookingId: 'GID-123' });
  assert.equal(parseReceptionistCallback('rcpt:ok:GID-1;drop'), null);
  assert.equal(parseReceptionistCallback('other'), null);
});

test('endpoint: wrong secret is refused before anything runs', async () => {
  globalThis.fetch = async () => { throw new Error('should not fetch'); };
  assert.equal((await call('info', {}, 'nope')).status, 401);
  assert.equal((await call('info', {}, '')).status, 401);
});

test('endpoint: info is public site wording only', async () => {
  wire(fakeSupabase({}));
  const { body } = await call('info');
  assert.ok(body.result.services.some(s => /Oil/.test(s.name)));
  assert.match(body.result.warranty, /30-day/i);
  assert.match(body.result.warranty, /does not warrant customer-supplied parts/);
  assert.ok(body.result.not_offered.includes('Wheel alignment'));
  const { not_offered: no, ask_owner: ask, also_offered: yes } = body.result;
  for (const w of [/timing belt/, /caliper/, /Body work/, /Windshield/, /Engine replacement/, /head gasket/, /clutch/, /Air conditioning/, /Tire mounting/, /key/, /RVs/, /exotic/, /dealership/, /hydraulic lift/, /^Towing/]) assert.ok(no.some(s => w.test(s)), `should be turned down: ${w}`);
  for (const w of [/Water pump/, /Fuel pump/]) assert.ok(ask.some(s => w.test(s)) && !no.some(s => w.test(s)), `should ask the owner: ${w}`);
  for (const w of [/Batteries/, /Stuck shifter/, /private seller.*Marketplace/]) assert.ok(yes.some(s => w.test(s)));
  assert.match(body.result.hours, /Sunday 9:00 AM to/);
  assert.match(body.result.business, /^Get It Done Garage/);
  assert.ok(!/\bGID\b/.test(JSON.stringify(body.result)));
});

test('endpoint: hold books the slot, logs a phone lead, sends Telegram buttons; limit per caller', async () => {
  const date = addDays(phoenixToday(), 2);
  const db = fakeSupabase({ bookings: [], leads: [], blackout_dates: [], jarvis_text_messages: [] });
  const sent = wire(db);
  const args = { name: 'Sam Tran', phone: '928-555-0100', vehicle: '2012 Honda Civic', address: '1 Main St', problem: 'Grinding brakes', service: 'brakes', date, time: '5:00 PM' };
  const first = await call('hold', args);
  assert.equal(first.body.result.held, true);
  const b = db.tables.bookings[0];
  assert.equal(b.job_status, 'BOOKED');
  assert.equal(b.garage_notes, HOLD_NOTE);
  assert.equal(db.tables.leads[0].source, 'phone');
  assert.equal(db.tables.leads[0].campaign, 'ai_receptionist');
  const msg = sent.find(s => s.method === 'sendMessage');
  assert.equal(msg.chat_id, '4242');
  assert.equal(msg.reply_markup.inline_keyboard[0][0].callback_data, `rcpt:ok:${b.id}`);

  assert.equal((await call('hold', args)).body.result.reason, 'slot_unavailable'); // same slot now taken
  await call('hold', { ...args, time: '5:30 PM' });
  assert.equal((await call('hold', { ...args, time: '6:00 PM' })).body.result.reason, 'limit_reached');
});

test('endpoint: urgent alerts the owner mid-call, and says so if Telegram refuses it', async () => {
  const sent = wire(fakeSupabase({ jarvis_text_messages: [] }));
  const r = await call('urgent', { phone: '+19285550100', reason: 'Stranded on I-17.' });
  assert.equal(r.body.result.alerted, true);
  assert.equal(sent[0].chat_id, '4242');
  assert.match(sent[0].text, /URGENT[\s\S]*928-555-0100[\s\S]*I-17/);
  await call('urgent', { phone: '+19285550100', reason: 'Asked for a person.', emergency: false });
  assert.match(sent[1].text, /^🙋 A caller wants to talk to you/);
  await call('urgent', { phone: '+19285550100', reason: 'Mile marker 320.', asked: 'Where are you?', followup: true });
  assert.match(sent[2].text, /928-555-0100 on the line now\nAsked: Where are you\?\nCaller: Mile marker 320\./);
  const inner = globalThis.fetch;
  globalThis.fetch = async (u, i) => (new URL(u).hostname === 'api.telegram.org' ? new Response('{}', { status: 500 }) : inner(u, i));
  assert.equal((await call('urgent', { phone: '+19285550100', reason: 'x' })).body.result.alerted, false);
});

test('endpoint: call summary goes to the calls log and Telegram', async () => {
  const db = fakeSupabase({ calls: [], jarvis_text_messages: [] });
  const sent = wire(db);
  await call('call_summary', { phone: '+19285550100', name: 'Sam', outcome: 'quote_requested', summary: 'Wants a brake quote.', seconds: 95 });
  assert.equal(db.tables.calls[0].outcome, 'quote_requested');
  assert.equal(db.tables.calls[0].phone, '9285550100');
  assert.match(sent[0].text, /Call from Sam \(928-555-0100\) · 2 min/);
});

function button(data, chatId = 4242) {
  return telegramHook({
    request: new Request('https://gidgarage.com/hooks/telegram', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({ update_id: 2, callback_query: { id: 'cb1', data, from: { id: chatId }, message: { message_id: 9, chat: { id: chatId } } } }),
    }),
    env: ENV,
  });
}

const heldDb = () => fakeSupabase({
  bookings: [{ id: 'GID-1', fname: 'Sam', phone: '9285550100', date: '2026-12-15', time: '2:30 PM', status: 'confirmed', job_status: 'BOOKED', garage_notes: HOLD_NOTE, service_address: '1 Main St' }],
  leads: [{ id: 'L1', booking_id: 'GID-1', status: 'new' }],
});

test('Telegram Confirm keeps the job, marks the lead booked, gives a text to paste; second tap does nothing', async () => {
  const db = heldDb();
  const sent = wire(db);
  await button('rcpt:ok:GID-1');
  assert.equal(db.tables.bookings[0].job_status, 'BOOKED');
  assert.match(db.tables.bookings[0].garage_notes, /Confirmed/);
  assert.equal(db.tables.leads[0].status, 'booked');
  assert.match(sent.find(s => s.method === 'sendMessage').text, /You're confirmed for Tuesday, December 15 at 2:30 PM/);
  sent.length = 0;
  await button('rcpt:no:GID-1');
  assert.equal(db.tables.bookings[0].job_status, 'BOOKED');
  assert.equal(sent.find(s => s.method === 'answerCallbackQuery').text, 'Already handled.');
});

test('Telegram Decline cancels like the admin button and marks the lead lost', async () => {
  const db = heldDb();
  wire(db);
  await button('rcpt:no:GID-1');
  assert.equal(db.tables.bookings[0].job_status, 'CANCELLED');
  assert.equal(db.tables.bookings[0].status, 'cancelled');
  assert.equal(db.tables.leads[0].status, 'lost');
});

test('Telegram buttons from any other chat are ignored', async () => {
  const db = heldDb();
  wire(db);
  await button('rcpt:no:GID-1', 999);
  assert.equal(db.tables.bookings[0].job_status, 'BOOKED');
});
