import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { alertFailure, healthDiff, joshHeartbeat, joshResults, planAlert, problemText, scrub } from '../functions/_lib/alerts.js';
import { onRequest } from '../functions/_middleware.js';

const bucket = () => { const m = new Map(); return { m, get: async k => m.has(k) ? { json: async () => JSON.parse(m.get(k)) } : null, put: async (k, v) => { m.set(k, v); } }; };
function rig(ok = true) {
  const sent = []; const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body).text); return new Response('{}', { status: ok ? 200 : 500 }); };
  return { sent, env: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_OWNER_CHAT_ID: '1', GID_PHOTOS: bucket() }, done: () => { globalThis.fetch = real; } };
}
const H = 3600000;

test('every function has a line in _routes.json, so the failure alerts cover it and it is reachable', () => {
  const include = JSON.parse(fs.readFileSync('public/_routes.json', 'utf8')).include;
  const walk = (dir, at = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(f => f.name.startsWith('_') ? [] : f.isDirectory() ? walk(`${dir}/${f.name}`, `${at}/${f.name}`) : [`${at}/${f.name.replace(/\.js$/, '')}`]);
  assert.deepEqual([...include].sort(), walk('functions').sort());
  // A page listed here would skip _redirects and stop loading.
  const pages = [...fs.readFileSync('public/_redirects', 'utf8').matchAll(/^(\/\S*)\s+\/app-shell/gm)].map(m => m[1]);
  for (const p of pages) assert.ok(!include.includes(p), p);
});

test('an alert has the error code and no customer details or keys', () => {
  const t = problemText({ where: 'email', code: 401, detail: 'Key xkeysib-0a9f8e7d6c5b4a3f2e1d0c9b rejected for jane@x.com 928-555-0142 see https://a.b/c?key=1' });
  assert.match(t, /Email \(Brevo\)\nError 401: Key/);
  assert.match(t, /confirmations/);
  assert.doesNotMatch(t, /xkeysib-0a|jane|0142|https/);
  assert.equal(scrub(null), '');
});

test('the same failure is sent once per 6 hours; a storm is capped; declined cards are not failures', () => {
  const now = 1e12, p = { where: 'api-customer', code: 502, detail: 'booking 123 failed' };
  const a = planAlert({}, p, now);
  assert.ok(a);
  assert.equal(planAlert(a, { ...p, detail: 'booking 999 failed' }, now + H), null);
  assert.ok(planAlert(a, p, now + 7 * H));
  assert.equal(planAlert({}, { where: 'customer-charge', code: 500, detail: 'Your card was declined.' }, now), null);
  let s = {}; for (let i = 0; i < 12; i++) s = planAlert(s, { where: `w${i}`, detail: 'x' }, now);
  assert.equal(planAlert(s, { where: 'w99', detail: 'x' }, now), null);
});

test('one message when it breaks, one when it is fixed, a reminder a day later', () => {
  const t = 1e12, down = [{ name: 'stripe', ok: false, code: 503, detail: 'x' }];
  const a = healthDiff({}, down, t);
  assert.match(a.messages[0], /PROBLEM: Stripe\nError 503/);
  assert.equal(healthDiff(a.broken, down, t + H).messages.length, 0);
  assert.match(healthDiff(a.broken, down, t + 25 * H).messages[0], /STILL BROKEN/);
  const fixed = healthDiff(a.broken, [{ name: 'stripe', ok: true }], t + H);
  assert.deepEqual([fixed.messages, fixed.broken], [['FIXED: Stripe is working again.'], {}]);
  assert.deepEqual(healthDiff(a.broken, [], t).broken, a.broken); // not checked this time: unchanged
});

test("Josh's server going quiet is a problem; never having reported is not", () => {
  assert.deepEqual(joshResults(null), []);
  assert.equal(joshResults({ at: 1e12, checks: [{ name: 'brain', ok: true }] }, 1e12 + 10 * 60000)[0].code, 'NO SIGNAL');
  assert.equal(joshResults({ at: 1e12, checks: [{ name: 'brain', ok: true }] }, 1e12 + 2 * 60000).length, 2);
});

test('his heartbeat is stored, his errors are sent, and a stopped scheduler is noticed', async () => {
  const r = rig();
  try {
    await r.env.GID_PHOTOS.put('private/health.json', JSON.stringify({ at: Date.now() - 20 * 60000 }));
    await joshHeartbeat(r.env, { checks: [{ name: 'brain', ok: false, code: 429, detail: 'quota' }], events: [{ where: 'twilio', code: '32011', detail: 'SIP error' }] });
    assert.equal(r.sent.length, 2);
    assert.match(r.sent[0], /Twilio\nError 32011: SIP error/);
    assert.match(r.sent[1], /Scheduled jobs/);
    assert.equal(JSON.parse(r.env.GID_PHOTOS.m.get('private/health-josh.json')).checks[0].code, '429');
  } finally { r.done(); }
});

test('the wrapper reports 5xx and crashes and passes every response through untouched', async () => {
  const r = rig(); const waits = [];
  const run = next => onRequest({ request: new Request('https://gidgarage.com/api-customer'), env: r.env, next, waitUntil: p => waits.push(p) });
  try {
    const good = new Response('fine');
    assert.equal(await run(async () => good), good);
    assert.equal((await run(async () => new Response('no', { status: 401 }))).status, 401);
    assert.equal(waits.length, 0);
    const bad = await run(async () => new Response(JSON.stringify({ error: 'db is down' }), { status: 502 }));
    assert.deepEqual(await bad.json(), { error: 'db is down' });
    await assert.rejects(run(async () => { throw new Error('boom'); }));
    await Promise.all(waits);
    assert.match(r.sent.join('\n'), /Customer pages\nError 502: db is down/);
    assert.match(r.sent.join('\n'), /Error CRASH: boom/);
  } finally { r.done(); }
});

test('a broken store or Telegram never throws into the request', async () => {
  const r = rig();
  try {
    assert.equal(await alertFailure({ ...r.env, GID_PHOTOS: { get: async () => null, put: async () => { throw new Error('r2'); } } }, { where: 'x', detail: 'y' }), false);
    assert.equal(await alertFailure({}, { where: 'x', detail: 'y' }), false);
  } finally { r.done(); }
});

test('a call Josh misses rings the owner, and only Twilio can use the route', async () => {
  const { onRequestPost, phoneSignature } = await import('../functions/hooks/phone.js');
  const r = rig(); const waits = []; r.env.RECEPTIONIST_SECRET = 's';
  const call = async (form, sig) => {
    const u = `https://gidgarage.com/hooks/phone?cell=%2B19285550100&sig=${sig ?? await phoneSignature('s', '+19285550100')}`;
    return onRequestPost({ request: new Request(u, { method: 'POST', body: new URLSearchParams(form) }), env: r.env, waitUntil: p => waits.push(p) });
  };
  try {
    assert.equal((await call({}, 'nope')).status, 403);
    assert.match(await (await call({ CallSid: 'x' })).text(), /timeout="12".*<Sip>sip:\+19284370557@/);
    assert.match(await (await call({ DialCallStatus: 'completed' })).text(), /<Hangup\/>/);
    assert.equal(waits.length, 0);
    assert.match(await (await call({ DialCallStatus: 'no-answer' })).text(), /\+19285550100<\/Dial><Say>/);
    await Promise.all(waits);
    assert.match(r.sent[0], /Josh missed a call/);
  } finally { r.done(); }
});
