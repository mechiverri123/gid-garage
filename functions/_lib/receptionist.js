// POST /hooks/receptionist — the AI phone receptionist's only door into GID
// (phone-agent/agent.py). Deliberately narrow: it can read public facts and
// open slot times, hold one slot, and report a call. It cannot read jobs,
// customers or money, and it uses its own secret (RECEPTIONIST_SECRET), never
// the Jarvis one, so a leaked phone-agent key can't reach owner tools.
//
// Body: { action, args }
//   info                                   -> services, area, hours, warranty, FAQ (public site text)
//   eta          { since }                 -> { eta: "about 20 minutes away" | null } (the owner's Telegram reply, minutes only)
//   openings     { from?, service? }                 -> [{ date, time, spoken }]
//   hold         { name, phone, vehicle, address, problem, service, date, time }
//                                          -> { held: true, id, spoken } | { held: false, reason }
//   urgent       { phone, reason, emergency?, followup?, asked? } -> { alerted: true } (Telegram to the owner during the call)
//   call_summary { phone, name?, outcome, summary, transferred?, seconds? } -> { logged: true }
//   call_log     { phone, name?, outcome, summary, seconds?, transcript, call_sid?, recording? (base64 MP3) }
//                                          -> emailed to info@gidgarage.com, never stored in the database
//   heartbeat    { checks, events }        -> his server reporting in every 2 minutes (_lib/alerts.js)
//   live         { room, phone?, role, text } / live_end { room } -> the live transcript on /jarvis/phone (R2 only, one call kept)
// Rules: shared/phone-receptionist.js. Tests: tests/phone-receptionist.test.js

import { safeEqual } from './access-auth.js';
import { LIVE_CALL_KEY, addLine, endCall } from '../../shared/live-call.js';
import { alertFailure, joshHeartbeat } from './alerts.js';
import { phoenixToday } from '../../shared/business-rules.js';
import { addDays, phoenixHour, WEEKDAY_SLOTS, WEEKEND_SLOTS } from '../../shared/booking-slots.js';
import { SERVICE_PAGES, AREAS, HOW_IT_WORKS, PHONE } from '../../shared/site-pages.js';
import { WARRANTY_SUMMARY } from '../../shared/warranty-policy.js';
import {
  CALL_OUTCOMES, MAX_HOLDS_PER_PHONE_PER_DAY, callLeadRow, callLogEmail, callSummaryText, digits, holdAlert, holdBookingRow, holdLeadRow,
  PHONE_ALSO_OFFERED, PHONE_ANSWERS, PHONE_ASK_OWNER, PHONE_NOT_OFFERED, isPhoneSlot, callStartedText, parseBusy, parseEta, parseJoin, phoneOpenings, spokenName, spokenSlot, urgentCallText, urgentFollowupText, validateHold,
} from '../../shared/phone-receptionist.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function receptionistInfo() {
  const range = all => { const s = all.filter(isPhoneSlot); return `${s[0]} to ${s[s.length - 1]}`; };
  return JSON.parse(spokenName(JSON.stringify({
    business: 'GID Garage, a mobile mechanic in Flagstaff, Arizona. We come to the customer: home, work or wherever the vehicle is parked.',
    phone: PHONE,
    hours: `Appointments Monday to Friday ${range(WEEKDAY_SLOTS)}, Saturday and Sunday ${range(WEEKEND_SLOTS)}. Same-day only when the call comes in before noon.`,
    services: SERVICE_PAGES.map(p => ({ name: p.label, about: p.description.replace(/\s*Call [\d-]+\.?$/, ''), pricing: (p.pricing || []).map(x => `${x.label}: ${x.detail}`) })),
    answers: PHONE_ANSWERS,
    also_offered: PHONE_ALSO_OFFERED,
    not_offered: PHONE_NOT_OFFERED,
    ask_owner: PHONE_ASK_OWNER,
    area: `Within about 30 miles of Flagstaff: ${AREAS.map(a => a.name).join(', ')}.`,
    how_it_works: HOW_IT_WORKS.map(h => `${h.title}: ${h.text}`),
    warranty: WARRANTY_SUMMARY,
  })));
}

export async function handleReceptionist({ request, env }) {
  if (!env.RECEPTIONIST_SECRET || !safeEqual(request.headers.get('X-GID-Receptionist') || '', env.RECEPTIONIST_SECRET)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const supabaseUrl = env.SUPABASE_URL ?? env.VITE_SUPABASE_URL;
  if (!supabaseUrl || !env.SUPABASE_SERVICE_KEY) return json({ ok: false, error: 'Server not configured' }, 500);

  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const a = body?.args || {};

  const base = `${supabaseUrl}/rest/v1`;
  const headers = { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' };
  const get = async (path) => { const r = await fetch(`${base}/${path}`, { headers }); if (!r.ok) throw new Error(`${path.split('?')[0]}: ${r.status}`); return r.json(); };
  const insert = (table, row) => fetch(`${base}/${table}`, { method: 'POST', headers: { ...headers, Prefer: 'return=representation' }, body: JSON.stringify(row) });
  const telegram = async (msg) => {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_OWNER_CHAT_ID) return false;
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_OWNER_CHAT_ID, disable_web_page_preview: true, ...msg }),
    });
    if (!r.ok) console.error('receptionist telegram failed:', r.status);
    // Same history table Telegram Jarvis reads, so a reply like "move it to 3" has context.
    await insert('jarvis_text_messages', { chat_id: String(env.TELEGRAM_OWNER_CHAT_ID), role: 'assistant', content: msg.text.slice(0, 3900), telegram_message_id: null }).catch(() => {});
    return r.ok;
  };
  const today = phoenixToday();
  const blackoutDates = async () => (await get(`blackout_dates?select=date&date=gte.${today}`).catch(() => [])).map(b => b.date);
  // Same "taken" rule as the website calendar (api-customer booked-slots-range).
  const takenByDate = async (from, to) => {
    const out = {};
    for (const r of await get(`bookings?select=date,time&date=gte.${from}&date=lte.${to}&status=not.in.(cancelled,pending)`)) (out[r.date] ||= []).push(r.time);
    return out;
  };

  try {
    switch (body?.action) {
      case 'heartbeat':
        return json({ ok: true, result: await joshHeartbeat(env, a) });

      case 'live':
      case 'live_end': {
        if (!env.GID_PHOTOS) return json({ ok: true, result: { saved: false } });
        const prev = await env.GID_PHOTOS.get(LIVE_CALL_KEY).then(o => o && o.json()).catch(() => null);
        const at = new Date().toISOString();
        const next = body.action === 'live' ? addLine(prev, { ...a, at }) : endCall(prev, { room: a.room, at });
        if (next !== prev) await env.GID_PHOTOS.put(LIVE_CALL_KEY, JSON.stringify(next), { httpMetadata: { contentType: 'application/json' } });
        return json({ ok: true, result: { saved: next !== prev } });
      }

      case 'info':
        return json({ ok: true, result: receptionistInfo() });

      case 'openings': {
        const from = /^\d{4}-\d{2}-\d{2}$/.test(String(a.from || '')) ? a.from : null;
        const start = from && from > today ? from : today;
        const [taken, blackout] = await Promise.all([takenByDate(start, addDays(start, 14)), blackoutDates()]);
        return json({ ok: true, result: phoneOpenings({ today, nowHour: phoenixHour(), service: a.service, takenByDate: taken, blackout, from,
          ...(from ? { perDay: 24, limit: 24 } : {}) }) }); // they asked about a day: give all of it
      }

      case 'hold': {
        const date = String(a.date || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ ok: true, result: { held: false, reason: 'Pick a date from the openings first.' } });
        const [taken, blackout] = await Promise.all([takenByDate(date, date), blackoutDates()]);
        const v = validateHold(a, { today, nowHour: phoenixHour(), taken: taken[date] || [], blackout });
        if (v.error) return json({ ok: true, result: { held: false, reason: v.error } });
        const h = v.hold;

        const since = new Date(Date.now() - 24 * 3600000).toISOString();
        const recent = await get(`leads?select=phone,status&source=eq.phone&campaign=eq.ai_receptionist&created_at=gte.${since}`);
        if (recent.filter(l => l.status !== 'lost' && digits(l.phone) === h.phone).length >= MAX_HOLDS_PER_PHONE_PER_DAY) {
          return json({ ok: true, result: { held: false, reason: 'limit_reached' } });
        }

        const id = `GID-${Date.now()}`;
        const res = await insert('bookings', holdBookingRow(h, { id }));
        if (!res.ok) {
          const text = await res.text();
          // A unique-slot clash means someone took it between the check and now.
          if (/23505|duplicate|unique/i.test(text)) return json({ ok: true, result: { held: false, reason: 'slot_unavailable' } });
          throw new Error(`booking insert ${res.status}`);
        }
        await insert('leads', holdLeadRow(h, id)).catch(e => console.error('receptionist lead insert failed:', e.message));
        await telegram(holdAlert(h, id));
        return json({ ok: true, result: { held: true, id, spoken: spokenSlot(h.date, h.time) } });
      }

      case 'eta': {
        const since = new Date(a.since || NaN);
        if (Number.isNaN(since.getTime()) || Date.now() - since.getTime() > 5 * 60000) return json({ ok: true, result: { eta: null } });
        const rows = await get(`jarvis_text_messages?select=content,created_at&role=eq.user&chat_id=eq.${encodeURIComponent(env.TELEGRAM_OWNER_CHAT_ID || '')}&created_at=gte.${since.toISOString()}&order=created_at.desc&limit=5`);
        const live = a.room && env.GID_PHOTOS ? await env.GID_PHOTOS.get(LIVE_CALL_KEY).then(o => o && o.json()).catch(() => null) : null;
        const tapped = kind => (live && live.room === a.room && live[kind] && new Date(live[kind]) >= since ? live[kind] : null);
        return json({ ok: true, result: { eta: rows.map(r => parseEta(r.content)).find(Boolean) || null, busy: rows.some(r => parseBusy(r.content)), join: rows.find(r => parseJoin(r.content))?.created_at || tapped('join'), listen: tapped('listen') } });
      }

      // Silent: it's there if he wants to jump in, and doesn't buzz him for every call.
      case 'call_started':
        return json({ ok: true, result: { sent: await telegram({ text: callStartedText(a), disable_notification: true }) } });

      case 'urgent':
        return json({ ok: true, result: { alerted: await telegram({ text: a.followup === true ? urgentFollowupText(a) : urgentCallText(a) }) } });

      case 'call_summary': {
        const outcome = CALL_OUTCOMES.includes(a.outcome) ? a.outcome : 'other';
        const seconds = Number.isFinite(Number(a.seconds)) ? Math.round(Number(a.seconds)) : null;
        const leadRow = callLeadRow({ ...a, outcome });
        const lead = leadRow && await insert('leads', leadRow).then(r => (r.ok ? r.json() : []))
          .then(rows => rows[0] || null).catch(e => { console.error('receptionist call lead insert failed:', e.message); return null; });
        await insert('calls', {
          lead_id: lead?.id || null,
          phone: digits(a.phone) || null, direction: 'inbound', outcome, source: 'phone',
          duration_seconds: seconds, notes: `AI receptionist: ${String(a.summary || '').slice(0, 1500)}`,
        });
        await telegram({ text: callSummaryText({ phone: a.phone, name: a.name, outcome, summary: a.summary, transferred: a.transferred === true, seconds }) });
        return json({ ok: true, result: { logged: true } });
      }

      // Owner, 2026-12-11: every call word for word, with the recording attached, to review what Josh gets wrong.
      case 'call_log': {
        const outcome = CALL_OUTCOMES.includes(a.outcome) ? a.outcome : 'other';
        const seconds = Number.isFinite(Number(a.seconds)) ? Math.round(Number(a.seconds)) : null;
        if (env.BREVO_API_KEY) {
          const mail = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify(callLogEmail({ ...a, outcome, seconds })),
          }).catch(e => ({ ok: false, status: e.name, text: async () => e.message }));
          if (!mail.ok) await alertFailure(env, { where: 'email', code: mail.status, detail: `Call log: ${await mail.text()}` });
        }
        return json({ ok: true, result: { sent: true } });
      }

      default:
        return json({ ok: false, error: 'Unsupported action. Use info, openings, hold, eta, urgent, call_summary or call_log.' }, 400);
    }
  } catch (e) {
    console.error('receptionist error:', e.message);
    return json({ ok: false, error: 'Something went wrong on our side.' }, 500);
  }
}
