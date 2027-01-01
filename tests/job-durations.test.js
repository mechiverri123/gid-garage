import test from 'node:test';
import assert from 'node:assert/strict';
import { busySlots, takenFromRows, isBookableSlot } from '../shared/booking-slots.js';
import { predictDurations, scopeOf } from '../functions/_lib/job-durations.js';

const D = '2026-12-31'; // Thursday: 1:30–7 PM slots

test('signed 1:30 job predicted 2 h blocks through 4 PM (2 h + 1 h buffer)', () => {
  const taken = takenFromRows([{ id: 'a', date: D, time: '1:30 PM', signed_at: '2026-12-29T20:00:00Z' }], { a: { hours: 2 } })[D];
  assert.deepEqual(taken, ['1:30 PM', '2:00 PM', '2:30 PM', '3:00 PM', '3:30 PM', '4:00 PM']);
  assert.equal(isBookableSlot(D, '2:00 PM', { today: '2026-12-30', taken }), false);
  assert.equal(isBookableSlot(D, '4:30 PM', { today: '2026-12-30', taken }), true);
});

test('unsigned or not-yet-predicted jobs keep only their own slot', () => {
  assert.deepEqual(takenFromRows([{ id: 'a', date: D, time: '1:30 PM', signed_at: null }], { a: { hours: 3 } })[D], ['1:30 PM']);
  assert.deepEqual(takenFromRows([{ id: 'b', date: D, time: '1:30 PM', signed_at: 'x' }], {})[D], ['1:30 PM']);
  assert.deepEqual(busySlots(D, 'weird', 2), ['weird']);
});

test('slots less than 2 h before a booked job are taken (1:30 was offered before a 3 PM job)', () => {
  const F = '2027-01-01'; // Friday: 1:30–7 PM
  const taken = takenFromRows([{ id: 'a', date: F, time: '3:00 PM', signed_at: null }])[F];
  assert.deepEqual(taken.sort(), ['1:30 PM', '2:00 PM', '2:30 PM', '3:00 PM'].sort());
  assert.equal(isBookableSlot(F, '1:30 PM', { today: '2026-12-31', taken }), false);
  // exactly 2 h before is fine, and a job at the first slot blocks nothing earlier
  assert.equal(takenFromRows([{ id: 'b', date: F, time: '3:30 PM', signed_at: null }])[F].includes('1:30 PM'), false);
  assert.deepEqual(takenFromRows([{ id: 'c', date: F, time: '1:30 PM', signed_at: null }])[F], ['1:30 PM']);
});

test('predictDurations: one AI call per job, again only when the scope changes, past jobs dropped', async () => {
  const store = { 'private/job-durations.json': JSON.stringify({ old: { hours: 1, scope: 'x' }, keep: { hours: 4, scope: 'Brakes' } }) };
  const env = { ANTHROPIC_API_KEY: 'k', GID_PHOTOS: { get: async k => store[k] ? { json: async () => JSON.parse(store[k]) } : null, put: async (k, v) => { store[k] = v; } } };
  const rows = [{ id: 'keep', line_items: [{ label: 'Brakes', type: 'labor' }] }, { id: 'new', line_items: [{ label: 'Water pump', type: 'labor' }, { label: 'Mobile fee', type: 'mobile' }] }];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => rows });
  const calls = [];
  try {
    const r = await predictDurations({ env, base: 'b', headers: {}, today: '2026-12-30', suggest: async a => { calls.push(a.service); return { hours: 3.5 }; } });
    assert.equal(r.predicted, 1);
  } finally { globalThis.fetch = realFetch; }
  assert.deepEqual(calls, ['Water pump']);
  const saved = JSON.parse(store['private/job-durations.json']);
  assert.deepEqual(Object.keys(saved).sort(), ['keep', 'new']);
  assert.equal(saved.new.hours, 3.5);
  assert.equal(scopeOf({ line_items: [], service: 'oil' }), 'oil');
  assert.equal(scopeOf({ line_items: '[{"label":"Mobile Service Fee","type":"labor"},{"label":"Diagnostic Fee","type":"labor"}]', estimate_notes: 'no start' }), 'Diagnostic Fee; no start');
});
