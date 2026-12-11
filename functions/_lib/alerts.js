// Failure alerts to the owner's Telegram, with the error code (owner, 2026-12-11).
//   alertFailure()  one-off failures: any website function that answers 5xx
//                   (functions/_middleware.js), emails that didn't send, Josh's own errors.
//                   The same problem is sent at most once every 6 hours.
//   runHealth()     standing checks from the every-minute worker (jarvis-proactive.js):
//                   one message when something breaks, one when it works again,
//                   and a daily reminder while it stays broken.
// Josh's server (phone-agent/watch.py) reports in every 2 minutes through
// /hooks/receptionist `heartbeat`. Each side notices when the other goes quiet.
// State is in R2, not Supabase, so a database outage can still be reported.
// Tests: tests/alerts.test.js

import { readJson, writeJson } from './jarvis-feeds.js';
import { readBackupStatus } from './backup.js';
import { phoenixHour } from '../../shared/booking-slots.js';

const SENT_KEY = 'private/alerts-sent.json';
const HEALTH_KEY = 'private/health.json';
const JOSH_KEY = 'private/health-josh.json';
const MIN = 60_000, HOUR = 60 * MIN;
const REPEAT_MS = 6 * HOUR;
const MAX_PER_HOUR = 12;

// What it means for him, by check name or function path.
const MEANS = {
  josh: 'Josh may not be answering calls. Check your missed calls.',
  'josh-line': 'Josh isn\'t connected to the phone line. Calls may not be answered.',
  site: 'Customers may not be able to open the website.',
  brain: "Josh's main AI isn't answering. His backup should be handling calls.",
  'brain-backup': "Josh's backup AI and his voice run on this account (xAI).",
  hearing: "Josh's hearing (Deepgram) isn't working. His backup should be handling calls.",
  twilio: 'Twilio carries the phone line. If the balance runs out, calls stop.',
  'missed-call': 'Your cell rang instead. If you missed it too, check your recent calls and call them back.',
  scheduled: 'Reminders, lead alerts and the morning brief have stopped.',
  email: 'Booking confirmations, invoices and receipts may not be sending.',
  stripe: 'Card payments may not be working.',
  claude: 'Jarvis and the AI summaries may not be working.',
  'jarvis-voice': "Jarvis can't talk until this is fixed. Typing still works.",
  'jarvis-hearing': "Jarvis can't hear you until this is fixed. Typing still works.",
  telegram: 'Messages you send Jarvis may not be getting through.',
  backup: 'Your business data has no fresh backup.',
  leads: 'New Facebook and Instagram leads may not be coming in.',
  'api-customer': 'A customer was using the website (booking, estimate or invoice) when this happened.',
  'save-card': 'A customer was finishing a booking when this happened. Check today\'s bookings.',
  'customer-charge': 'A customer was paying when this happened. Check Stripe before charging again.',
  'customer-upload-photo': "A customer's photo didn't upload.",
  'customer-upload-video': "A customer's video didn't upload.",
  'lead-capture': 'A new lead may not have been saved.',
  'hooks/receptionist': 'Josh was on a call or checking in when this happened.',
  'hooks/proactive': 'A reminder or alert may be late.',
  'cron-backup-database': 'Tonight\'s backup failed.',
};
const LABEL = {
  josh: 'Josh\'s server', 'josh-line': 'Josh\'s phone line', site: 'Website', brain: 'Josh\'s main AI (Google)', 'brain-backup': 'Josh\'s voice and backup AI (xAI)',
  hearing: 'Josh\'s hearing (Deepgram)', twilio: 'Twilio', scheduled: 'Scheduled jobs', email: 'Email (Brevo)', stripe: 'Stripe', claude: 'Claude AI', 'jarvis-voice': 'Jarvis voice (Cartesia)',
  'jarvis-hearing': 'Jarvis hearing (Deepgram)', telegram: 'Telegram', backup: 'Database backup', leads: 'Facebook leads',
  'api-customer': 'Customer pages', 'admin-api-data': 'Admin', 'admin-ai-chat': 'Jarvis chat', 'save-card': 'Saving a card', 'customer-charge': 'Customer payment', 'admin-charge': 'Charging a card',
  'hooks/receptionist': 'Josh\'s link to the website', 'hooks/proactive': 'Reminders and alerts', 'cron-backup-database': 'Database backup', 'cron-review-followups': 'Review request emails', 'lead-capture': 'Lead capture',
  'josh-log': 'Josh', 'missed-call': 'Josh missed a call', page: 'A website page crashed',
};
const label = name => LABEL[name] || (name.startsWith('seo:') ? `SEO: ${name.slice(4).replace(/_/g, ' ')}` : name);

// Error text goes to a chat app: no keys, customer contact details or links.
export function scrub(text) {
  return String(text ?? '')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/\+?1?[\s.(-]*\d{3}[\s.)-]*\d{3}[\s.-]*\d{4}\b/g, '[phone]')
    .replace(/\b(?=[\w-]*\d)[\w-]{24,}\b/g, '[id]')
    .replace(/\s+/g, ' ').trim().slice(0, 300);
}

export function problemText({ where, code, detail }) {
  const error = [code ? `Error ${code}` : '', scrub(detail)].filter(Boolean).join(': ');
  return [`PROBLEM: ${label(where)}`, error, MEANS[where]].filter(Boolean).join('\n');
}

async function sendOwner(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_OWNER_CHAT_ID || !text) return false;
  const hour = phoenixHour();
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    // Overnight it arrives without a sound.
    body: JSON.stringify({ chat_id: env.TELEGRAM_OWNER_CHAT_ID, text: text.slice(0, 3900), disable_web_page_preview: true, disable_notification: hour < 7 || hour >= 22 }),
  });
  return r.ok;
}

// A customer's card being turned down isn't a system failure, and already has its own alert.
const NOT_A_FAILURE = /card (was |has been )?(declined|expired)|insufficient funds|expired card|security code|card number|does not support this type of purchase/i;

/** Pure: should this go out now? Returns the new sent-list, or null to stay quiet. */
export function planAlert(sent, { where, code, detail }, now = Date.now()) {
  if (NOT_A_FAILURE.test(String(detail || ''))) return null;
  const recent = Object.fromEntries(Object.entries(sent || {}).filter(([, at]) => now - at < REPEAT_MS));
  // Numbers and ids change between two copies of the same error.
  const key = `${where}|${scrub(detail).replace(/\d+/g, '#').slice(0, 80) || code}`;
  if (recent[key] || Object.values(recent).filter(at => now - at < HOUR).length >= MAX_PER_HOUR) return null;
  return { ...recent, [key]: now };
}

/** Never throws: reporting a problem must not cause one. */
export async function alertFailure(env, problem) {
  try {
    // ponytail: read-then-write, so two failures in the same instant can both send. A duplicate message is harmless.
    const next = planAlert(await readJson(env.GID_PHOTOS, SENT_KEY), problem);
    if (!next) return false;
    await writeJson(env.GID_PHOTOS, SENT_KEY, next);
    return await sendOwner(env, problemText(problem));
  } catch (e) { console.error('alertFailure:', e?.message); return false; }
}

/** Pure: compare fresh check results with what was already broken. */
export function healthDiff(broken, results, now = Date.now()) {
  const next = { ...(broken || {}) }, messages = [];
  for (const r of results) {
    const was = next[r.name];
    if (r.ok) {
      if (was) { messages.push(`FIXED: ${label(r.name)} is working again.`); delete next[r.name]; }
    } else if (!was) {
      messages.push(problemText({ where: r.name, code: r.code, detail: r.detail }));
      next[r.name] = { since: now, told: now };
    } else if (now - was.told > 24 * HOUR && !r.name.startsWith('seo:')) {
      messages.push(`STILL BROKEN since ${new Date(was.since).toLocaleDateString('en-US', { timeZone: 'America/Phoenix', month: 'short', day: 'numeric' })}\n${problemText({ where: r.name, code: r.code, detail: r.detail })}`);
      next[r.name] = { ...was, told: now };
    }
  }
  return { broken: next, messages };
}

/** Josh's last report as check results. Silence for 6 minutes means his server is down. */
export function joshResults(josh, now = Date.now()) {
  if (!josh?.at) return [];
  const quiet = Math.round((now - josh.at) / MIN);
  return quiet > 6
    ? [{ name: 'josh', ok: false, code: 'NO SIGNAL', detail: `Nothing from his server for ${quiet} minutes` }]
    : [{ name: 'josh', ok: true }, ...(josh.checks || [])];
}

async function probe(name, url, init) {
  let last;
  for (let i = 0; i < 2; i++) {
    if (i) await new Promise(r => setTimeout(r, 2000)); // one blip isn't an outage
    try {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
      const text = await r.text();
      if (r.ok) return { name, ok: true, text };
      let detail = text;
      try { const j = JSON.parse(text); detail = j.error?.message || j.message || j.error || j.err_msg || text; } catch { /* not json */ }
      last = { name, ok: false, code: r.status, detail };
    } catch (e) { last = { name, ok: false, code: e.name === 'TimeoutError' ? 'TIMEOUT' : 'NO ANSWER', detail: e.message }; }
  }
  return last;
}

async function hourlyResults(env, sbGet, now) {
  const bearer = k => ({ headers: { Authorization: `Bearer ${k}` } });
  const jobs = [
    env.BREVO_API_KEY && probe('email', 'https://api.brevo.com/v3/account', { headers: { 'api-key': env.BREVO_API_KEY } }),
    env.STRIPE_SECRET_KEY && probe('stripe', 'https://api.stripe.com/v1/charges?limit=1', bearer(env.STRIPE_SECRET_KEY)),
    // A real one-word request: it's the only way to notice the credit ran out. About a penny a month.
    env.ANTHROPIC_API_KEY && probe('claude', 'https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
    }),
    env.CARTESIA_API_KEY && probe('jarvis-voice', 'https://api.cartesia.ai/voices?limit=1', { headers: { Authorization: `Bearer ${env.CARTESIA_API_KEY}`, 'X-API-Key': env.CARTESIA_API_KEY, 'Cartesia-Version': '2026-08-14' } }),
    env.DEEPGRAM_API_KEY && probe('jarvis-hearing', 'https://api.deepgram.com/v1/projects', { headers: { Authorization: `Token ${env.DEEPGRAM_API_KEY}` } }),
    env.TELEGRAM_BOT_TOKEN && probe('telegram', `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getWebhookInfo`).then(r => {
      if (!r.ok) return r;
      const info = JSON.parse(r.text).result || {};
      const stuck = info.pending_update_count > 0 && info.last_error_date && now - info.last_error_date * 1000 < HOUR;
      return stuck ? { name: 'telegram', ok: false, code: 'STUCK', detail: `${info.pending_update_count} messages waiting. ${info.last_error_message}` } : { name: 'telegram', ok: true };
    }),
    readBackupStatus(env).then(b => {
      if (!b?.lastBackupAt) return null;
      const hours = Math.round((now - new Date(b.lastBackupAt)) / HOUR);
      return hours > 36 ? { name: 'backup', ok: false, code: 'OVERDUE', detail: `Last backup was ${hours} hours ago` } : { name: 'backup', ok: true };
    }),
    readJson(env.GID_PHOTOS, 'private/jarvis-meta-leads.json').then(s => s && (s.lastError ? { name: 'leads', ok: false, code: 'SYNC', detail: s.lastError } : { name: 'leads', ok: true })),
    sbGet('seo_provider_status', { select: 'provider,status,last_error' }).then(rows => rows.filter(r => !r.provider.startsWith('__')).map(r => r.status === 'error' ? { name: `seo:${r.provider}`, ok: false, detail: r.last_error } : { name: `seo:${r.provider}`, ok: true })),
  ].filter(Boolean);
  return (await Promise.allSettled(jobs)).flatMap(r => (r.status === 'fulfilled' && r.value) || []).flat();
}

/** Called every 5 minutes by jarvis-proactive.js; the outside services are checked once an hour. */
export async function runHealth(env, sbGet, { hourly = false } = {}) {
  const now = Date.now();
  const state = (await readJson(env.GID_PHOTOS, HEALTH_KEY)) || {};
  const results = [...joshResults(await readJson(env.GID_PHOTOS, JOSH_KEY), now), ...(hourly ? await hourlyResults(env, sbGet, now) : [])];
  const { broken, messages } = healthDiff(state.broken, results, now);
  // Saved only after it's sent, so an alert Telegram refused is tried again in 5 minutes.
  if (messages.length && !(await sendOwner(env, messages.join('\n\n')))) throw new Error('health alert was not delivered');
  await writeJson(env.GID_PHOTOS, HEALTH_KEY, { at: now, broken, ...(hourly ? { checked: results.map(r => `${r.name}:${r.ok ? 'ok' : r.code}`) } : { checked: state.checked }) });
  return messages.length;
}

/** Josh's server checking in: { checks: [{name, ok, code, detail}], events: [{where, code, detail}] }. */
export async function joshHeartbeat(env, a) {
  const now = Date.now();
  const str = (v, n) => String(v ?? '').slice(0, n);
  const checks = (Array.isArray(a.checks) ? a.checks : []).slice(0, 12).map(c => ({ name: str(c.name, 30), ok: c.ok === true, code: str(c.code, 30), detail: str(c.detail, 300) }));
  await writeJson(env.GID_PHOTOS, JOSH_KEY, { at: now, checks });
  for (const e of (Array.isArray(a.events) ? a.events : []).slice(0, 5)) await alertFailure(env, { where: str(e.where, 30), code: str(e.code, 30), detail: str(e.detail, 300) });
  // The worker that would notice this is the one that stopped, so it's checked from here.
  const health = await readJson(env.GID_PHOTOS, HEALTH_KEY);
  const quiet = health?.at ? Math.round((now - health.at) / MIN) : 0;
  if (quiet > 15) await alertFailure(env, { where: 'scheduled', code: 'STOPPED', detail: 'The every-minute job (Supabase cron) has not run for over 15 minutes' });
  return { ok: true, worker_quiet_minutes: quiet, broken: Object.keys(health?.broken || {}), checked: health?.checked || [] };
}
