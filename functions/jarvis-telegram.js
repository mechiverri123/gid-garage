// Cloudflare Pages Function — POST /jarvis-telegram
// Private Telegram text bridge for GID Jarvis.
//
// Required Cloudflare environment variables:
//   TELEGRAM_BOT_TOKEN
//   TELEGRAM_WEBHOOK_SECRET
//   TELEGRAM_OWNER_CHAT_ID
//   SUPABASE_URL (or VITE_SUPABASE_URL)
//   SUPABASE_SERVICE_KEY
//   ANTHROPIC_API_KEY (already used by admin-ai-chat.js)
//
// This function reuses the existing /admin-ai-chat agent directly, so Telegram
// gets the same Claude prompt, business tools, safety checks, and Supabase data
// as the Command Center. It does NOT route through LiveKit or alter voice.

import { onRequestPost as runAdminAI } from './admin-ai-chat.js';
import { cancelJobPlan, leadStatusUpdate } from '../shared/business-rules.js';
import { jobFromRow } from '../shared/business-metrics.js';
import { HOLD_NOTE, customerText, parseReceptionistCallback } from '../shared/phone-receptionist.js';

const HISTORY_LIMIT = 12;
const TELEGRAM_TEXT_LIMIT = 3900;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

// One JSON line per boundary so Cloudflare logs show where a message stopped.
// Never pass tokens, secrets, chat ids or message text in here.
function trace(step, extra = {}) {
  console.log(JSON.stringify({ telegram: step, ...extra }));
}

function normalizeId(value) {
  return String(value ?? '').trim();
}

async function telegramRequest(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    const detail = data?.description || `HTTP ${res.status}`;
    throw new Error(`Telegram ${method} failed: ${detail}`);
  }
  return data.result;
}

async function sendTelegramText(token, chatId, text, replyToMessageId = null) {
  const clean = String(text || '').trim() || 'I could not produce a response.';
  const chunks = [];
  for (let i = 0; i < clean.length; i += TELEGRAM_TEXT_LIMIT) {
    chunks.push(clean.slice(i, i + TELEGRAM_TEXT_LIMIT));
  }

  for (let i = 0; i < chunks.length; i++) {
    await telegramRequest(token, 'sendMessage', {
      chat_id: chatId,
      text: chunks[i],
      ...(i === 0 && replyToMessageId ? { reply_parameters: { message_id: replyToMessageId } } : {}),
      disable_web_page_preview: true,
    });
  }
}

function supabaseConfig(env) {
  return {
    url: env.SUPABASE_URL ?? env.VITE_SUPABASE_URL,
    key: env.SUPABASE_SERVICE_KEY,
  };
}

async function loadHistory(env, chatId) {
  const { url, key } = supabaseConfig(env);
  if (!url || !key) return [];

  const endpoint = new URL(`${url}/rest/v1/jarvis_text_messages`);
  endpoint.searchParams.set('select', 'role,content,created_at');
  endpoint.searchParams.set('chat_id', `eq.${chatId}`);
  endpoint.searchParams.set('order', 'created_at.desc');
  endpoint.searchParams.set('limit', String(HISTORY_LIMIT));

  const res = await fetch(endpoint.toString(), {
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
    },
  });
  if (!res.ok) return [];

  const rows = await res.json().catch(() => []);
  return rows
    .reverse()
    .filter(row => row?.role === 'user' || row?.role === 'assistant')
    .map(row => ({ role: row.role, content: String(row.content || '') }))
    .filter(row => row.content);
}

async function saveMessage(env, chatId, role, content, telegramMessageId = null) {
  const { url, key } = supabaseConfig(env);
  if (!url || !key) return;

  await fetch(`${url}/rest/v1/jarvis_text_messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${key}`,
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({
      chat_id: String(chatId),
      role,
      content: String(content || '').slice(0, 12000),
      telegram_message_id: telegramMessageId == null ? null : String(telegramMessageId),
    }),
  }).catch(() => {});
}

async function clearHistory(env, chatId) {
  const { url, key } = supabaseConfig(env);
  if (!url || !key) return;

  await fetch(`${url}/rest/v1/jarvis_text_messages?chat_id=eq.${encodeURIComponent(String(chatId))}`, {
    method: 'DELETE',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Prefer: 'return=minimal',
    },
  }).catch(() => {});
}

// Structured conversation state (record ids, pending confirmation) between
// turns — see _lib/jarvis-context.js. Stored in the existing
// jarvis_proactive_state key/value table, one row per chat. No migration.
const contextKey = chatId => `telegram_context:${chatId}`;

async function loadContext(env, chatId) {
  const { url, key } = supabaseConfig(env);
  if (!url || !key) return null;
  const endpoint = new URL(`${url}/rest/v1/jarvis_proactive_state`);
  endpoint.searchParams.set('select', 'value');
  endpoint.searchParams.set('key', `eq.${contextKey(chatId)}`);
  endpoint.searchParams.set('limit', '1');
  const res = await fetch(endpoint.toString(), { headers: { apikey: key, Authorization: `Bearer ${key}` } }).catch(() => null);
  if (!res?.ok) return null;
  const rows = await res.json().catch(() => []);
  const value = rows[0]?.value;
  if (!value) return null;
  try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; }
}

async function saveContext(env, chatId, context) {
  const { url, key } = supabaseConfig(env);
  if (!url || !key) return;
  await fetch(`${url}/rest/v1/jarvis_proactive_state?on_conflict=key`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${key}`,
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({ key: contextKey(chatId), value: context == null ? null : JSON.stringify(context), updated_at: new Date().toISOString() }),
  }).catch(() => {});
}

async function extractFinalText(response) {
  const raw = await response.text();
  let finalText = '';
  let errorText = '';
  let context = null;

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === 'final' && event.text) finalText = String(event.text);
      if (event.type === 'context' && event.context) context = event.context;
      if (event.type === 'error' && event.message) errorText = String(event.message);
    } catch {
      // Ignore malformed/non-NDJSON lines; the admin endpoint normally emits NDJSON.
    }
  }

  if (!response.ok && !errorText) errorText = `Jarvis request failed (${response.status}).`;
  if (errorText) throw new Error(errorText);
  return { finalText: finalText || 'I did not get a text response. Nothing was changed unless I explicitly confirmed it.', context };
}

// Confirm / Decline on an AI phone booking (shared/phone-receptionist.js).
// Confirm keeps the job and marks the lead booked; Decline cancels the job
// exactly like the admin button and marks the lead lost. Either way the owner
// gets a ready-to-paste text for the customer. Only acts once per booking.
async function handleReceptionistButton(env, botToken, ownerChatId, cq) {
  const answer = text => telegramRequest(botToken, 'answerCallbackQuery', { callback_query_id: cq.id, text });
  if (normalizeId(cq.message?.chat?.id) !== ownerChatId || normalizeId(cq.from?.id) !== ownerChatId) return; // owner only
  const parsed = parseReceptionistCallback(cq.data);
  if (!parsed) return answer('Unknown button.');
  const { url, key } = supabaseConfig(env);
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const id = encodeURIComponent(parsed.bookingId);
  const rows = await fetch(`${url}/rest/v1/bookings?select=*&id=eq.${id}`, { headers }).then(r => (r.ok ? r.json() : []));
  const b = rows[0];
  if (!b) return answer('That booking is gone.');
  if (b.garage_notes !== HOLD_NOTE) return answer('Already handled.');
  const patch = (path, fields) => fetch(`${url}/rest/v1/${path}`, { method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' }, body: JSON.stringify(fields) });
  const ok = parsed.decision === 'ok';
  const fields = ok ? { garage_notes: '📞 Booked by the AI phone line. Confirmed by you.' } : { ...cancelJobPlan(jobFromRow(b)).fields, garage_notes: '📞 Booked by the AI phone line. Declined by you.' };
  // Guarded on the hold note, so a double tap can't act twice.
  const res = await patch(`bookings?id=eq.${id}&garage_notes=eq.${encodeURIComponent(HOLD_NOTE)}`, fields);
  if (!res.ok) return answer('Could not update the booking. Try again or use admin.');
  if (!(await res.json()).length) return answer('Already handled.');
  await patch(`leads?booking_id=eq.${id}`, leadStatusUpdate(ok ? 'booked' : 'lost')).catch(() => {});
  await answer(ok ? 'Confirmed.' : 'Declined and cancelled.');
  await telegramRequest(botToken, 'editMessageReplyMarkup', { chat_id: ownerChatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
  await sendTelegramText(botToken, ownerChatId, `${ok ? '✅ Confirmed' : '❌ Declined'}. Text this to ${b.phone || 'the customer'} in Google Voice:\n\n${customerText(parsed.decision, b)}`);
}

export async function onRequestPost({ request, env }) {
  const botToken = env.TELEGRAM_BOT_TOKEN;
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET;
  const ownerChatId = normalizeId(env.TELEGRAM_OWNER_CHAT_ID);

  trace('telegram_received');
  if (!botToken || !webhookSecret || !ownerChatId) {
    trace('telegram_rejected', { reason: 'env_incomplete', missing: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_OWNER_CHAT_ID'].filter(k => !env[k]) });
    return json({ ok: false, error: 'Telegram environment variables are incomplete.' }, 500);
  }

  const suppliedSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
  if (suppliedSecret !== webhookSecret) {
    trace('telegram_rejected', { reason: suppliedSecret ? 'secret_mismatch' : 'secret_missing' });
    return json({ ok: false }, 403);
  }
  trace('telegram_authenticated');

  const update = await request.json().catch(() => null);
  if (update?.callback_query) {
    await handleReceptionistButton(env, botToken, ownerChatId, update.callback_query)
      .catch(e => trace('receptionist_button_failed', { error: String(e?.message || e).replace(/bot\d+:[\w-]+/g, 'bot<redacted>').slice(0, 300) }));
    return json({ ok: true });
  }
  const message = update?.message;
  if (!message) { trace('telegram_ignored', { reason: 'no_message' }); return json({ ok: true }); }

  const chatId = normalizeId(message.chat?.id);
  const messageId = message.message_id;
  const text = String(message.text || '').trim();

  // Completely ignore every Telegram chat except the configured owner chat.
  if (!chatId || chatId !== ownerChatId) { trace('telegram_ignored', { reason: 'not_owner_chat' }); return json({ ok: true }); }
  trace('owner_authorized');
  if (!text) {
    await sendTelegramText(botToken, chatId, 'Text messages only for now.', messageId);
    return json({ ok: true });
  }

  if (text === '/start') {
    await sendTelegramText(botToken, chatId, 'Jarvis text link is online. Ask me about GID Garage the same way you do in Command Center.', messageId);
    return json({ ok: true });
  }

  if (text === '/clear') {
    await Promise.all([clearHistory(env, chatId), saveContext(env, chatId, null)]);
    await sendTelegramText(botToken, chatId, 'Conversation context cleared.', messageId);
    return json({ ok: true });
  }

  let step = 'send_typing';
  try {
    await telegramRequest(botToken, 'sendChatAction', { chat_id: chatId, action: 'typing' });

    const [history, priorContext] = await Promise.all([loadHistory(env, chatId), loadContext(env, chatId)]);
    const messages = [...history, { role: 'user', content: text }].slice(-HISTORY_LIMIT);

    // Call the existing business agent in-process. No public HTTP round-trip,
    // no Cloudflare Access issue, and no duplicated business-tool logic.
    const internalRequest = new Request('https://internal.gidgarage/admin-ai-chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GID-Internal-Jarvis': webhookSecret,
      },
      body: JSON.stringify({ messages, context: priorContext }),
    });
    step = 'jarvis_called';
    trace(step, { historyMessages: history.length, hasContext: !!priorContext });
    const aiResponse = await runAdminAI({ request: internalRequest, env });
    step = 'jarvis_response';
    const { finalText, context } = await extractFinalText(aiResponse);
    trace('jarvis_response_received', { status: aiResponse.status, chars: finalText.length });

    await Promise.all([
      saveMessage(env, chatId, 'user', text, messageId),
      saveMessage(env, chatId, 'assistant', finalText, null),
      saveContext(env, chatId, context),
    ]);

    step = 'telegram_send';
    trace('telegram_send_started');
    await sendTelegramText(botToken, chatId, finalText, messageId);
    trace('telegram_send_success');
    return json({ ok: true });
  } catch (error) {
    trace('telegram_failed', { step, error: String(error?.message || error).replace(/bot\d+:[\w-]+/g, 'bot<redacted>').slice(0, 300) });
    const publicMessage = 'Jarvis hit an error processing that message. Nothing was changed unless I explicitly confirmed it.';
    await sendTelegramText(botToken, chatId, publicMessage, messageId).catch(e => trace('telegram_failed', { step: 'error_notice_send', error: String(e?.message || e).slice(0, 300) }));
    return json({ ok: true }); // Return 200 so Telegram does not retry the same update repeatedly.
  }
}
