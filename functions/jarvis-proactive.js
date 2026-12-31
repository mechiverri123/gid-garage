// Cloudflare Pages Function — POST /jarvis-proactive
// GID Jarvis proactive owner assistant.
//
// Called once per minute by the existing Supabase pg_cron job.
// Caller must send X-GID-Proactive-Secret matching TELEGRAM_WEBHOOK_SECRET.
//
// Existing Cloudflare env vars reused:
//   TELEGRAM_BOT_TOKEN
//   TELEGRAM_WEBHOOK_SECRET
//   TELEGRAM_OWNER_CHAT_ID
//   SUPABASE_URL (or VITE_SUPABASE_URL)
//   SUPABASE_SERVICE_KEY
//
// Optional env vars:
//   JARVIS_MORNING_BRIEF_HOUR=8       (America/Phoenix, default 8)
//   JARVIS_EVENING_PREVIEW_HOUR=19    (America/Phoenix, default 19)
//
// Behavior:
// - Due reminders are pushed exactly once.
// - Morning brief is sent once/day only when there is something useful to say.
// - Lead alerts are sent only when the set of leads needing attention changes.
// - Unpaid-invoice alerts are sent only when the outstanding set changes.
// - Evening preview is sent once/day only when tomorrow/action items exist.
// - Proactive business alerts are quiet overnight.

import { resolvePeriodWindow, collectedRevenue, jobFromRow } from '../shared/business-metrics.js';
import { leadFollowUpReason, unpaidJobs, isCancelled, reminderRepeatDays, nextRepeatDue } from '../shared/business-rules.js';
import { createSeoStore } from './_lib/seo/store.js';
import { createSeoOps } from './_lib/seo/ops.js';
import { runHealth } from './_lib/alerts.js';
import { runGalleryPick } from './_lib/gallery.js';
import { predictDurations } from './_lib/job-durations.js';
import { callbackList, callbackText } from '../shared/callback-list.js';
import { pollMetaLeads, newLeadAlert, readJson, writeJson } from './_lib/jarvis-feeds.js';

const TZ = 'America/Phoenix';
const HISTORY_TEXT_LIMIT = 12000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function normalizeId(value) {
  return String(value ?? '').trim();
}

function money(value) {
  return Number(value || 0).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function supabaseConfig(env) {
  return {
    url: env.SUPABASE_URL ?? env.VITE_SUPABASE_URL,
    key: env.SUPABASE_SERVICE_KEY,
  };
}

function phoenixParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  return Object.fromEntries(parts.map(p => [p.type, p.value]));
}

function phoenixDateString(date = new Date()) {
  const p = phoenixParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

function addDate(dateString, days) {
  const [y, m, d] = String(dateString).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function localDayEndIso(dateString) {
  // Arizona/Phoenix stays UTC-07:00 year-round.
  return new Date(`${dateString}T23:59:59.999-07:00`).toISOString();
}

function configuredHour(value, fallback) {
  if (value == null || String(value).trim() === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : fallback;
}

function cleanTime(value) {
  if (!value) return '';
  const raw = String(value).trim();
  const match = raw.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return raw;
  let hour = Number(match[1]);
  const minute = match[2];
  const suffix = hour >= 12 ? 'PM' : 'AM';
  hour = hour % 12 || 12;
  return `${hour}:${minute} ${suffix}`;
}

function personName(row) {
  return `${row?.fname || ''} ${row?.lname || ''}`.trim() || row?.email || row?.phone || 'Unnamed';
}

function jobLine(job) {
  const time = cleanTime(job.time);
  const pieces = [time, personName(job), job.vehicle, job.service].filter(Boolean);
  return `• ${pieces.join(' — ')}`;
}

async function telegramRequest(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new Error(`Telegram ${method} failed: ${data?.description || `HTTP ${res.status}`}`);
  }
  return data.result;
}

async function sendTelegramText(token, chatId, text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  for (let i = 0; i < clean.length; i += 3900) {
    await telegramRequest(token, 'sendMessage', {
      chat_id: chatId,
      text: clean.slice(i, i + 3900),
      disable_web_page_preview: true,
    });
  }
}

async function sbRequest(env, path, options = {}) {
  const { url, key } = supabaseConfig(env);
  if (!url || !key) throw new Error('Supabase environment variables are incomplete.');
  const res = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function sbGet(env, table, params) {
  const qs = new URLSearchParams(params).toString();
  return (await sbRequest(env, `${table}?${qs}`)) || [];
}

async function sbPatch(env, table, filter, fields) {
  return sbRequest(env, `${table}?${filter}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(fields),
  });
}

async function getState(env, key) {
  const rows = await sbGet(env, 'jarvis_proactive_state', {
    select: 'key,value,updated_at',
    key: `eq.${key}`,
    limit: '1',
  });
  return rows[0] || null;
}

async function setState(env, key, value) {
  const encoded = encodeURIComponent(key);
  const existing = await getState(env, key);
  if (existing) {
    await sbPatch(env, 'jarvis_proactive_state', `key=eq.${encoded}`, {
      value,
      updated_at: new Date().toISOString(),
    });
    return;
  }
  await sbRequest(env, 'jarvis_proactive_state', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ key, value, updated_at: new Date().toISOString() }),
  });
}

async function saveAssistantHistory(env, chatId, content) {
  const clean = String(content || '').trim();
  if (!clean) return;
  await sbRequest(env, 'jarvis_text_messages', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      chat_id: String(chatId),
      role: 'assistant',
      content: clean.slice(0, HISTORY_TEXT_LIMIT),
      telegram_message_id: null,
    }),
  }).catch(() => {});
}

// Same follow-up rule as Jarvis chat and the action center (shared/business-rules.js).
function leadAttentionRows(rows, now) {
  return rows
    .map(l => ({ ...l, followUpReason: leadFollowUpReason(l, now) }))
    .filter(l => l.followUpReason)
    .sort((a, b) => {
      const av = a.follow_up_at ? new Date(a.follow_up_at).getTime() : new Date(a.created_at).getTime();
      const bv = b.follow_up_at ? new Date(b.follow_up_at).getTime() : new Date(b.created_at).getTime();
      return av - bv;
    });
}

function unpaidFingerprint(rows) {
  return rows
    .map(j => `${j.id}|${j.balance}|${j.job_status || ''}`)
    .sort()
    .join('||');
}

async function loadSnapshot(env, now, withCollected = true) {
  const today = phoenixDateString(now);
  const tomorrow = addDate(today, 1);

  const [todayJobsRaw, tomorrowJobsRaw, leads, reminders, invoicedJobs, paidJobs] = await Promise.all([
    sbGet(env, 'bookings', {
      select: 'id,fname,lname,vehicle,service,date,time,job_status,status,estimate_amount,invoice_amount,amount_paid,paid_at',
      date: `eq.${today}`,
      order: 'time.asc',
      limit: '40',
    }),
    sbGet(env, 'bookings', {
      select: 'id,fname,lname,vehicle,service,date,time,job_status,status,estimate_amount,invoice_amount,amount_paid,paid_at',
      date: `eq.${tomorrow}`,
      order: 'time.asc',
      limit: '40',
    }),
    sbGet(env, 'leads', {
      select: 'id,created_at,fname,lname,phone,email,vehicle,requested_service,status,follow_up_at,last_contacted_at',
      order: 'created_at.desc',
      limit: '200',
    }),
    sbGet(env, 'jarvis_reminders', {
      select: 'id,title,notes,due_at,status,notified_at',
      status: 'eq.open',
      order: 'due_at.asc',
      limit: '100',
    }),
    // Unpaid = COMPLETED or INVOICED with a balance incl. tax (shared/business-rules.js).
    sbGet(env, 'bookings', {
      select: 'id,fname,lname,vehicle,service,job_status,status,estimate_amount,invoice_amount,tax_amount,amount_paid,paid_at,date,time',
      job_status: 'in.(COMPLETED,INVOICED)',
      order: 'date.desc',
      limit: '100',
    }),
    // Same rows as the dashboard so "collected" matches it (shared/business-metrics.js).
    // Only the morning brief uses it, so the 2,000-row scan runs only in that window
    // (every minute it blew the free plan's 10 ms CPU limit).
    withCollected ? sbGet(env, 'bookings', {
      select: 'id,job_status,status,paid_at,amount_paid,invoice_amount,tax_amount,parts_cost,payments',
      order: 'date.desc,time.desc',
      limit: '2000',
    }) : [],
  ]);

  const activeJob = job => !isCancelled(jobFromRow(job)); // status OR job_status cancelled
  const todayJobs = todayJobsRaw.filter(activeJob);
  const tomorrowJobs = tomorrowJobsRaw.filter(activeJob);
  const leadAttention = leadAttentionRows(leads, now);
  const unpaidById = new Map(unpaidJobs(invoicedJobs.map(jobFromRow)).map(u => [u.job.id, u.balance]));
  const unpaid = invoicedJobs.filter(j => unpaidById.has(j.id)).map(j => ({ ...j, balance: unpaidById.get(j.id) }));
  const todayEnd = new Date(localDayEndIso(today)).getTime();
  const tomorrowEnd = new Date(localDayEndIso(tomorrow)).getTime();
  const remindersToday = reminders.filter(r => new Date(r.due_at).getTime() <= todayEnd);
  const remindersByTomorrow = reminders.filter(r => new Date(r.due_at).getTime() <= tomorrowEnd);
  const collected7d = collectedRevenue(paidJobs.map(jobFromRow), resolvePeriodWindow('last_7_days', now).inWindow).total;
  const unpaidTotal = unpaid.reduce((sum, j) => sum + j.balance, 0);

  return {
    today,
    tomorrow,
    todayJobs,
    tomorrowJobs,
    leadAttention,
    unpaid,
    remindersToday,
    remindersByTomorrow,
    collected7d,
    unpaidTotal,
  };
}

function formatUnpaidAlert(rows) {
  const total = rows.reduce((sum, j) => sum + j.balance, 0);
  if (rows.length === 1) return `Payment outstanding: ${personName(rows[0])} — ${money(rows[0].balance)}.`;
  const shown = rows.slice(0, 5).map(j => `• ${personName(j)} — ${money(j.balance)}`);
  const extra = rows.length > 5 ? `\n+${rows.length - 5} more` : '';
  return `Outstanding balances: ${rows.length} totaling ${money(total)}\n${shown.join('\n')}${extra}`;
}

// Website bookings -> one Telegram note each (the owner email only fires once the
// card step finishes, so a customer who stops there left no alert at all).
// Confirmed: alert right away. Still pending after 10 min: "didn't finish". Tested.
export function websiteBookingAlerts(leads, bookingsById, sentIds, now) {
  const out = [];
  for (const l of leads) {
    if (sentIds.includes(l.id)) continue;
    if (l.source === 'website_form') {
      const bits = [l.requested_service, l.vehicle].filter(Boolean).join(' · ');
      out.push({ id: l.id, text: `New quote request from the website: ${personName(l)}${l.phone ? ` (${l.phone})` : ''}${bits ? ` — ${bits}` : ''}.` });
      continue;
    }
    const b = bookingsById.get(l.booking_id);
    if (!b || sentIds.includes(l.id) || isCancelled(jobFromRow(b))) continue;
    const confirmed = b.status === 'confirmed';
    if (!confirmed && now - new Date(l.created_at) < 10 * 60000) continue;
    const when = `${b.date} at ${b.time}`;
    const who = `${personName(b)}${b.phone ? ` (${b.phone})` : ''}`;
    out.push({ id: l.id, text: confirmed
      ? `New website booking: ${who} — ${b.service || 'service'}, ${when}. ${b.vehicle || ''}`.trim()
      : `${who} started booking ${b.service || 'a service'} for ${when} but didn't finish (no card saved, no confirmation email went out). Worth a call or text.` });
  }
  return out;
}

// Customer actions logged in payment_events (also the admin page's push alerts,
// which only show while /admin is open) -> one Telegram line each. Tested.
export function customerEventAlert(ev, b) {
  const who = b ? personName(b) : 'A customer';
  const amt = ev.amount != null ? ` ${money(ev.amount)}` : '';
  const what = b ? ` — ${[b.vehicle, b.service].filter(Boolean).join(', ')}` : '';
  switch (ev.event_type) {
    case 'signed': return `Estimate signed: ${who}${amt}${what}.`;
    case 'paid': return `Payment received: ${who}${amt}${what}.`;
    case 'declined': return `Card declined: ${who}${amt}${ev.error_message ? ` (${ev.error_message})` : ''}.`;
    case 'estimate_declined': return `${who} declined the estimate${what}. Worth a call.`;
    case 'cancelled': return `${who} cancelled their appointment${b ? ` (${b.date} ${b.time})` : ''}${what}. That slot is open again.`;
    default: return null;
  }
}

function formatMorningBrief(snapshot) {
  const lines = ['Morning brief'];

  if (snapshot.todayJobs.length) {
    lines.push('', `Today — ${snapshot.todayJobs.length} job${snapshot.todayJobs.length === 1 ? '' : 's'}`);
    lines.push(...snapshot.todayJobs.slice(0, 6).map(jobLine));
    if (snapshot.todayJobs.length > 6) lines.push(`+${snapshot.todayJobs.length - 6} more`);
  }

  const attention = [];
  if (snapshot.leadAttention.length) attention.push(`${snapshot.leadAttention.length} lead follow-up${snapshot.leadAttention.length === 1 ? '' : 's'}`);
  if (snapshot.remindersToday.length) attention.push(`${snapshot.remindersToday.length} reminder${snapshot.remindersToday.length === 1 ? '' : 's'} due/overdue`);
  if (snapshot.unpaid.length) attention.push(`${snapshot.unpaid.length} unpaid (${money(snapshot.unpaidTotal)})`);
  if (attention.length) lines.push('', `Needs attention — ${attention.join(' · ')}`);

  if (snapshot.tomorrowJobs.length) {
    lines.push('', `Tomorrow — ${snapshot.tomorrowJobs.length} job${snapshot.tomorrowJobs.length === 1 ? '' : 's'}`);
    lines.push(...snapshot.tomorrowJobs.slice(0, 3).map(jobLine));
    if (snapshot.tomorrowJobs.length > 3) lines.push(`+${snapshot.tomorrowJobs.length - 3} more`);
  }

  lines.push('', `Collected last 7 days — ${money(snapshot.collected7d)}`);
  return lines.join('\n');
}

function formatEveningPreview(snapshot) {
  const lines = ['Tomorrow preview'];

  if (snapshot.tomorrowJobs.length) {
    lines.push('', `${snapshot.tomorrowJobs.length} job${snapshot.tomorrowJobs.length === 1 ? '' : 's'} scheduled`);
    lines.push(...snapshot.tomorrowJobs.slice(0, 8).map(jobLine));
    if (snapshot.tomorrowJobs.length > 8) lines.push(`+${snapshot.tomorrowJobs.length - 8} more`);
  }

  const actionItems = [];
  if (snapshot.leadAttention.length) actionItems.push(`${snapshot.leadAttention.length} lead follow-up${snapshot.leadAttention.length === 1 ? '' : 's'}`);
  if (snapshot.remindersByTomorrow.length) actionItems.push(`${snapshot.remindersByTomorrow.length} open reminder${snapshot.remindersByTomorrow.length === 1 ? '' : 's'} due by tomorrow`);
  if (snapshot.unpaid.length) actionItems.push(`${snapshot.unpaid.length} unpaid`);
  if (actionItems.length) lines.push('', `Still open — ${actionItems.join(' · ')}`);

  return lines.join('\n');
}

async function deliverDueReminders(env, botToken, chatId, now, actions) {
  const rows = await sbGet(env, 'jarvis_reminders', {
    select: 'id,title,notes,due_at,status,notified_at',
    status: 'eq.open',
    notified_at: 'is.null',
    due_at: `lte.${now.toISOString()}`,
    order: 'due_at.asc',
    limit: '20',
  });
  if (!rows.length) return;

  const text = rows.length === 1
    ? `Reminder: ${rows[0].title}${rows[0].notes ? `\n${rows[0].notes}` : ''}`
    : `Reminders due:\n${rows.map(r => `• ${r.title}`).join('\n')}`;

  await sendTelegramText(botToken, chatId, text);
  await saveAssistantHistory(env, chatId, text);

  const notifiedAt = new Date().toISOString();
  for (const row of rows) {
    await sbPatch(env, 'jarvis_reminders', `id=eq.${encodeURIComponent(row.id)}`, {
      notified_at: notifiedAt,
      updated_at: notifiedAt,
    });
    // Repeating reminder ("Repeats every 14 days" in the notes): open the next one.
    const days = reminderRepeatDays(row.notes);
    if (days) {
      await sbRequest(env, 'jarvis_reminders', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ title: row.title, notes: row.notes, due_at: nextRepeatDue(row.due_at, days, now), status: 'open' }) });
      actions.push(`reminder_repeat:${days}d`);
    }
  }
  actions.push(`reminders:${rows.length}`);
}

// Weekly local-SEO briefing: Mondays at JARVIS_SEO_BRIEF_HOUR (default 9),
// once per week, only when there is real local data to report.
async function maybeSeoWeeklyBrief(env, botToken, chatId, parts, snapshot, actions, now) {
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(now);
  if (weekday !== 'Mon' || Number(parts.hour) !== configuredHour(env.JARVIS_SEO_BRIEF_HOUR, 9) || Number(parts.minute) > 29) return;
  const stateKey = `seo_weekly:${snapshot.today}`;
  if (await getState(env, stateKey)) return;
  const { url, key } = supabaseConfig(env);
  const { text } = await createSeoOps({ store: createSeoStore({ supabaseUrl: url, serviceKey: key }), env, now }).briefing();
  if (!text) {
    await setState(env, stateKey, { skipped: true, reason: 'no_local_seo_data', checked_at: new Date().toISOString() });
    actions.push('seo_weekly:quiet');
    return;
  }
  const message = `Local SEO — last 7 days

${text}`;
  await sendTelegramText(botToken, chatId, message);
  await saveAssistantHistory(env, chatId, message);
  await setState(env, stateKey, { sent_at: new Date().toISOString() });
  actions.push('seo_weekly:sent');
}

async function maybeMorningBrief(env, botToken, chatId, parts, snapshot, actions) {
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const configured = configuredHour(env.JARVIS_MORNING_BRIEF_HOUR, 8);
  if (hour !== configured || minute > 29) return;

  const stateKey = `morning_brief:${snapshot.today}`;
  if (await getState(env, stateKey)) return;

  // A completely empty day does not deserve a notification just to say it is empty.
  const meaningful = snapshot.todayJobs.length || snapshot.tomorrowJobs.length || snapshot.leadAttention.length || snapshot.remindersToday.length || snapshot.unpaid.length;
  if (!meaningful) {
    await setState(env, stateKey, { skipped: true, reason: 'nothing_meaningful', checked_at: new Date().toISOString() });
    actions.push('morning_brief:quiet');
    return;
  }

  const text = formatMorningBrief(snapshot);
  await sendTelegramText(botToken, chatId, text);
  await saveAssistantHistory(env, chatId, text);
  await setState(env, stateKey, { sent_at: new Date().toISOString() });

  // The morning brief already surfaced the unpaid set. Seed its
  // fingerprints so the same minute does not immediately send duplicate alerts.
  await setState(env, 'unpaid_attention_fingerprint', {
    fingerprint: unpaidFingerprint(snapshot.unpaid),
    count: snapshot.unpaid.length,
    synced_by: 'morning_brief',
  });

  actions.push('morning_brief');
}

// Evening callback list (owner, 2026-12-18): who from the last 24 hours still needs a call or
// text back, with what we know. Once a day; nothing is sent when nobody needs one.
async function maybeCallbackList(env, botToken, chatId, parts, snapshot, actions, now) {
  if (Number(parts.hour) !== configuredHour(env.JARVIS_CALLBACK_HOUR, 18) || Number(parts.minute) > 29) return;
  const stateKey = `callback_list:${snapshot.today}`;
  if (await getState(env, stateKey)) return;
  const since = new Date(now.getTime() - 24 * 3600000).toISOString();
  const [leads, calls] = await Promise.all([
    sbGet(env, 'leads', { select: 'id,fname,lname,phone,source,vehicle,requested_service,notes,status,booking_id,last_contacted_at', created_at: `gte.${since}`, order: 'created_at.asc', limit: '100' }),
    sbGet(env, 'calls', { select: 'phone,outcome,lead_id,notes', source: 'eq.phone', direction: 'eq.inbound', notes: 'like.AI receptionist:*', created_at: `gte.${since}`, order: 'created_at.asc', limit: '100' }),
  ]);
  const text = callbackText(callbackList({ leads, calls }));
  if (text) {
    await sendTelegramText(botToken, chatId, text);
    await saveAssistantHistory(env, chatId, text);
  }
  await setState(env, stateKey, { sent_at: new Date().toISOString(), empty: !text });
  actions.push(text ? 'callback_list' : 'callback_list:quiet');
}

async function maybeUnpaidAlert(env, botToken, chatId, parts, snapshot, actions) {
  const hour = Number(parts.hour);
  if (hour < 8 || hour > 20) return;

  const unpaid = snapshot.unpaid;
  const fingerprint = unpaidFingerprint(unpaid);
  const stateKey = 'unpaid_attention_fingerprint';
  const prior = await getState(env, stateKey);
  const priorFingerprint = String(prior?.value?.fingerprint || '');

  if (!unpaid.length) {
    if (priorFingerprint) await setState(env, stateKey, { fingerprint: '', count: 0 });
    return;
  }
  if (fingerprint === priorFingerprint) return;

  const text = formatUnpaidAlert(unpaid);
  await sendTelegramText(botToken, chatId, text);
  await saveAssistantHistory(env, chatId, text);
  await setState(env, stateKey, {
    fingerprint,
    count: unpaid.length,
    total: snapshot.unpaidTotal,
    sent_at: new Date().toISOString(),
  });
  actions.push(`unpaid_alert:${unpaid.length}`);
}

async function maybeEveningPreview(env, botToken, chatId, parts, snapshot, actions) {
  const configured = configuredHour(env.JARVIS_EVENING_PREVIEW_HOUR, 19);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  if (hour !== configured || minute > 29) return;

  const stateKey = `evening_preview:${snapshot.today}`;
  if (await getState(env, stateKey)) return;

  const meaningful = snapshot.tomorrowJobs.length || snapshot.leadAttention.length || snapshot.remindersByTomorrow.length || snapshot.unpaid.length;
  if (!meaningful) {
    await setState(env, stateKey, { skipped: true, reason: 'nothing_meaningful', checked_at: new Date().toISOString() });
    actions.push('evening_preview:quiet');
    return;
  }

  const text = formatEveningPreview(snapshot);
  await sendTelegramText(botToken, chatId, text);
  await saveAssistantHistory(env, chatId, text);
  await setState(env, stateKey, { sent_at: new Date().toISOString() });
  actions.push('evening_preview');
}

export async function onRequestPost({ request, env }) {
  const supplied = request.headers.get('X-GID-Proactive-Secret') || '';
  if (!env.TELEGRAM_WEBHOOK_SECRET || supplied !== env.TELEGRAM_WEBHOOK_SECRET) {
    return json({ ok: false }, 403);
  }

  const botToken = env.TELEGRAM_BOT_TOKEN;
  const chatId = normalizeId(env.TELEGRAM_OWNER_CHAT_ID);
  const { url, key } = supabaseConfig(env);
  if (!botToken || !chatId || !url || !key) {
    return json({ ok: false, error: 'Required Telegram/Supabase environment variables are incomplete.' }, 500);
  }

  const now = new Date();
  const parts = phoenixParts(now);
  const actions = [];
  const errors = [];

  // Reminders are independent of the business-intelligence snapshot so a
  // temporary problem with bookings/leads never blocks a due reminder.
  try {
    await deliverDueReminders(env, botToken, chatId, now, actions);
  } catch (error) {
    console.error('jarvis-proactive reminder error:', error);
    errors.push(`reminders: ${String(error?.message || error)}`);
  }

  // Is everything still working? Josh's server every 5 minutes, outside services hourly.
  if (Number(parts.minute) % 5 === 2 && env.GID_PHOTOS) {
    try {
      const sent = await runHealth(env, (table, params) => sbGet(env, table, params), { hourly: Number(parts.minute) === 7 });
      if (sent) actions.push(`health_alert:${sent}`);
    } catch (error) {
      errors.push(`health: ${String(error?.message || error)}`);
    }
  }

  // Homepage "From the Garage" photos: judge up to 6 new job photos once an hour
  // (newest first; nothing new = one cheap read). Isolated: never blocks anything else.
  if (Number(parts.minute) === 23 && env.GID_PHOTOS && env.ANTHROPIC_API_KEY) {
    try {
      const r = await runGalleryPick({ env, fetchImpl: (u, i) => fetch(u, i), now });
      if (r.judged) actions.push(`gallery:${r.picked}/${r.judged}`);
    } catch (error) {
      errors.push(`gallery: ${String(error?.message || error)}`);
    }
  }

  // Signed jobs: AI-predicted length, so the booking calendar keeps them busy
  // (functions/_lib/job-durations.js). Every 10 minutes, at most 3 AI calls.
  if (Number(parts.minute) % 10 === 4 && env.GID_PHOTOS && env.ANTHROPIC_API_KEY) {
    try {
      const { url, key } = supabaseConfig(env);
      const r = await predictDurations({ env, base: `${url}/rest/v1`, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, today: phoenixDateString(now) });
      if (r.predicted) actions.push(`durations:${r.predicted}`);
    } catch (error) {
      errors.push(`durations: ${String(error?.message || error)}`);
    }
  }

  // Facebook/Instagram lead forms -> leads, every 5 minutes, 6 a.m.–10 p.m.
  // (overnight leads are picked up and announced at 6). Isolated: a Meta
  // problem never blocks reminders or the briefings.
  const hourNow = Number(parts.hour);
  if (Number(parts.minute) % 5 === 0 && hourNow >= 6 && hourNow < 22 && env.GID_PHOTOS) {
    try {
      const out = await pollMetaLeads({
        env, bucket: env.GID_PHOTOS,
        sbGet: (table, params) => sbGet(env, table, params),
        sbInsert: async (table, row) => (await sbRequest(env, table, { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) }))?.[0] || row,
      });
      for (const lead of out.imported.filter(l => l.fresh)) {
        const text = newLeadAlert(lead);
        await sendTelegramText(botToken, chatId, text);
        await saveAssistantHistory(env, chatId, text);
      }
      if (out.imported.length) actions.push(`meta_leads:${out.imported.length}`);
    } catch (error) {
      // Logged and shown in the Facebook panel; not a cron failure (reminders etc. still ran).
      console.error('jarvis-proactive meta leads error:', error);
      actions.push(`meta_leads_error: ${String(error?.message || error).slice(0, 200)}`);
    }
  }

  // A new Google ranking update (from the SEO search_news monitor): one Telegram
  // note when it starts, checked twice an hour in the daytime. Isolated like the leads.
  if (Number(parts.minute) % 30 === 0 && hourNow >= 7 && hourNow < 21 && env.GID_PHOTOS) {
    try {
      const items = (await readJson(env.GID_PHOTOS, 'private/seo-search-news.json'))?.items || [];
      const sent = (await readJson(env.GID_PHOTOS, 'private/seo-news-alerted.json'))?.ids || [];
      const fresh = items.filter(i => i.source === 'google_status' && i.kind && i.kind !== 'incident' && !sent.includes(i.id) && now - new Date(i.date) < 7 * 86400000);
      for (const i of fresh) {
        const text = `Google started the ${i.title} on ${String(i.date).slice(0, 10)}. Search positions can move for up to two weeks while it rolls out; nothing to do unless GID's numbers are still down after it ends. ${i.url}`;
        await sendTelegramText(botToken, chatId, text);
        await saveAssistantHistory(env, chatId, text);
      }
      if (fresh.length) {
        await writeJson(env.GID_PHOTOS, 'private/seo-news-alerted.json', { ids: [...sent, ...fresh.map(i => i.id)].slice(-100) });
        actions.push(`search_update_alert:${fresh.length}`);
      }
    } catch (error) {
      actions.push(`search_update_alert_error: ${String(error?.message || error).slice(0, 200)}`);
    }
  }

  // Briefings and lead/unpaid alerts are checked every 5 minutes, not every minute
  // (each check reads bookings and leads; Workers free plan = 10 ms CPU a request).
  // Website bookings (finished or abandoned at the card step) and quote requests, every 5 minutes.
  if (Number(parts.minute) % 5 === 0) {
    try {
      const leads = await sbGet(env, 'leads', { select: 'id,booking_id,created_at,source,fname,lname,phone,vehicle,requested_service', source: 'in.(website_booking,website_form)', created_at: `gte.${new Date(now - 6 * 3600000).toISOString()}`, limit: '20' });
      if (leads.length) {
        const ids = leads.filter(l => l.source !== 'website_form').map(l => l.booking_id).filter(Boolean);
        const bookings = ids.length ? await sbGet(env, 'bookings', { select: 'id,fname,lname,phone,service,vehicle,date,time,status,job_status', id: `in.(${ids.map(i => `"${i}"`).join(',')})` }) : [];
        const sent = (await getState(env, 'website_booking_alerts'))?.value?.ids || [];
        const alerts = websiteBookingAlerts(leads, new Map(bookings.map(b => [b.id, b])), sent, now);
        for (const a of alerts) {
          await sendTelegramText(botToken, chatId, a.text);
          await saveAssistantHistory(env, chatId, a.text);
        }
        if (alerts.length) {
          await setState(env, 'website_booking_alerts', { ids: [...sent, ...alerts.map(a => a.id)].slice(-100) });
          actions.push(`website_booking_alert:${alerts.length}`);
        }
      }
    } catch (error) {
      actions.push(`website_booking_alert_error: ${String(error?.message || error).slice(0, 200)}`);
    }
  }

  // Signed estimates, customer payments, declines and cancellations, every 5 minutes.
  if (Number(parts.minute) % 5 === 0) {
    try {
      const seen = (await getState(env, 'customer_event_alerts'))?.value?.after;
      if (!seen) {
        // First run: start from now so past events are never replayed.
        await setState(env, 'customer_event_alerts', { after: now.toISOString() });
      } else {
        const events = await sbGet(env, 'payment_events', { select: 'id,booking_id,event_type,amount,error_message,created_at', created_at: `gt.${seen}`, order: 'created_at.asc', limit: '20' });
        if (events.length) {
          const ids = [...new Set(events.map(e => e.booking_id).filter(Boolean))];
          const rows = ids.length ? await sbGet(env, 'bookings', { select: 'id,fname,lname,vehicle,service,date,time', id: `in.(${ids.map(i => `"${i}"`).join(',')})` }) : [];
          const byId = new Map(rows.map(r => [r.id, r]));
          const lines = events.map(e => customerEventAlert(e, byId.get(e.booking_id))).filter(Boolean);
          if (lines.length) {
            const text = lines.join('\n');
            await sendTelegramText(botToken, chatId, text);
            await saveAssistantHistory(env, chatId, text);
            actions.push(`customer_event_alert:${lines.length}`);
          }
          await setState(env, 'customer_event_alerts', { after: events[events.length - 1].created_at });
        }
      }
    } catch (error) {
      actions.push(`customer_event_alert_error: ${String(error?.message || error).slice(0, 200)}`);
    }
  }

  let snapshot = null;
  const morning = hourNow === configuredHour(env.JARVIS_MORNING_BRIEF_HOUR, 8) && Number(parts.minute) <= 29;
  if (Number(parts.minute) % 5 === 0) try {
    snapshot = await loadSnapshot(env, now, morning);
  } catch (error) {
    console.error('jarvis-proactive snapshot error:', error);
    errors.push(`snapshot: ${String(error?.message || error)}`);
  }

  if (snapshot) {
    for (const task of [
      () => maybeMorningBrief(env, botToken, chatId, parts, snapshot, actions),
      () => maybeCallbackList(env, botToken, chatId, parts, snapshot, actions, now),
      () => maybeUnpaidAlert(env, botToken, chatId, parts, snapshot, actions),
      () => maybeEveningPreview(env, botToken, chatId, parts, snapshot, actions),
      () => maybeSeoWeeklyBrief(env, botToken, chatId, parts, snapshot, actions, now),
    ]) {
      try {
        await task();
      } catch (error) {
        console.error('jarvis-proactive intelligence task error:', error);
        errors.push(String(error?.message || error));
      }
    }
  }

  return json({
    ok: errors.length === 0,
    phoenix_time: `${phoenixDateString(now)} ${parts.hour}:${parts.minute}`,
    actions,
    errors,
  }, errors.length ? 500 : 200);
}
