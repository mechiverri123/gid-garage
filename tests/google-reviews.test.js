import test from 'node:test';
import assert from 'node:assert/strict';
import { recentGain } from '../functions/google-reviews.js';

const env = { SUPABASE_URL: 'https://x', SUPABASE_SERVICE_KEY: 'k' };
const reply = rows => async url => { reply.url = url; return { ok: true, json: async () => rows }; };

test('new reviews = today minus the snapshot from 30+ days ago', async () => {
  const now = Date.parse('2026-12-31T00:00:00Z');
  assert.equal(await recentGain(env, 41, now, reply([{ review_count: 35 }])), 6);
  assert.match(reply.url, /captured_at=lte\.2026-12-01/);
});

test('no history, no key or a failed read gives null (nothing shown)', async () => {
  assert.equal(await recentGain(env, 41, Date.now(), reply([])), null);
  assert.equal(await recentGain({}, 41), null);
  assert.equal(await recentGain(env, 41, Date.now(), async () => { throw new Error('down'); }), null);
  assert.equal(await recentGain(env, 30, Date.now(), reply([{ review_count: 35 }])), 0); // never negative
});
