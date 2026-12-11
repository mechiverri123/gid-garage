// Cloudflare Pages Function — POST /admin-ai-chat
// The real "Ask GID" — a Claude-powered agent with tool access into the live
// Supabase data (leads, bookings, marketing_spend, business_settings). This
// replaces the deterministic keyword-matcher in admin-api-data.js's
// 'ask-gid' action with an actual conversational agent that can chain
// multiple lookups and hold a conversation.
//
// SAFETY: Tools only read or make small, explicit, allowlisted writes (lead
// status, call/spend logs, reminders, notes, reschedule, pipeline status).
// Nothing deletes data. Payments (mark_job_paid) and customer email are
// confirmation-gated; the payment write uses the same append-and-reconcile
// rule as the dashboard (shared/business-rules.js planPayment). Numbers and
// customer/job context come from _lib/business-data.js, never model math.
//
// Requires env var ANTHROPIC_API_KEY (console.anthropic.com). Costs are
// small — Haiku is roughly $1/million input tokens; a typical exchange
// with a handful of tool calls costs a fraction of a cent.
//
// Body: { messages: [{ role: 'user'|'assistant', content: string }], ... }
//   (send the last ~10 turns of conversation; this endpoint is stateless)
// Response: streamed newline-delimited JSON (NDJSON), one event per line:
//   { type: 'tool_call', tool: string, input: object }
//   { type: 'tool_result', tool: string, ok: boolean, error?: string }
//   { type: 'data', tool: string, payload: object }   — structured result, worth a real UI card
//   { type: 'final', text: string }
//   { type: 'error', message: string }
// A conversation with no tool calls just streams a single 'final' line.

import { alertFailure } from './_lib/alerts.js';
import { loadVocabulary, vocabularyPrompt } from './_lib/vocabulary.js';
import { createBusinessOps, cleanSearchText, writeResult } from './_lib/business-data.js';
import { verifyAccess } from './_lib/access-auth.js';
import { planTurn, updateContext, guardFinalText, projectForFacet } from './_lib/jarvis-context.js';
import { isLikelyNaturalBusinessNote, classifyWithContext, focusedRoutingInstruction, INTENT_TOOL_NAMES } from './_lib/jarvis-intent.js';
import { createSeoStore } from './_lib/seo/store.js';
import { createSeoOps } from './_lib/seo/ops.js';
import { isInsideServiceArea } from '../shared/seo/service-area.js';
import { ownerPaySettings } from '../shared/business-metrics.js';
import { SETTABLE_JOB_STATUSES, PAYMENT_METHODS, leadStatusUpdate, leadFollowUpReason, followUpsToClose, isValidYmd, isValidApptTime, noteContactKey } from '../shared/business-rules.js';
import { jobEvidence, leadOrigin } from '../shared/job-context.js';
import { JOB_TABS, CALENDAR_MODES } from '../shared/jarvis-workspace.js';
import { runScreenTool } from './_lib/jarvis-screen.js';
import { readBudget, addUsage, anthropicUsd, pricing } from './_lib/ai-budget.js';
import { readClaudeStream } from './_lib/claude-stream.js';
import { matchFastPath, fastLine } from './_lib/jarvis-fastpath.js';
import { loadBrief, reviewsFeed, socialFeed, mailFeed, messengerFeed, briefLine, reviewsLine, socialLine, mailLine, leadsLine, messagesLine } from './_lib/jarvis-feeds.js';
import { createSentenceBuffer, wantsFullReadout } from '../shared/voice-text.js';
import { claimsWriteSuccess, isSuccessfulWrite, SEO_TOOLS } from './_lib/jarvis-context.js';
import { SEO_PATTERN } from './_lib/jarvis-intent.js';

const CLAUDE_MODEL = 'claude-haiku-4-5-20251001';
const CLAUDE_API_URL = 'https://api.anthropic.com/v1/messages';
const MAX_TOOL_TURNS = 6;


// ---- Lead intelligence ----------------------------------------------------
// Lead forms are noisy human input. These helpers deliberately separate what
// the customer typed from what can actually be inferred safely.
function normalizeLeadText(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
}

function looksLikeVehicle(value) {
  const s = normalizeLeadText(value);
  if (!s) return false;
  if (/\b(?:19|20)\d{2}\b/.test(s)) return true;
  const low = s.toLowerCase();
  return [
    'toyota','honda','ford','chevy','chevrolet','gmc','nissan','subaru','jeep',
    'dodge','ram','kia','hyundai','mazda','lexus','acura','bmw','mercedes','audi',
    'volkswagen','vw','tesla','buick','cadillac','chrysler','lincoln','mitsubishi'
  ].some(make => low.includes(make));
}

function classifyLeadService(...values) {
  const text = values.map(normalizeLeadText).join(' ').toLowerCase();
  const groups = [
    ['brakes', ['brake change','brake job','brakes','brake','pads','rotors']],
    ['oil', ['oil change','oil service']],
    ['diag', ['diagnostics','diagnostic','check engine','check-engine','diagnose']],
    ['suspension', ['suspension','struts','strut','shocks','shock','control arm']],
    ['audio', ['car audio','stereo','speakers','speaker','radio']],
    ['full', ['full service','maintenance','tune up','tune-up']],
  ];
  for (const [canonical, phrases] of groups) {
    const hit = phrases.find(p => text.includes(p));
    if (hit) return { service: canonical, evidence: hit };
  }
  return { service: null, evidence: null };
}

function issueQuality(value) {
  const raw = normalizeLeadText(value);
  const low = raw.toLowerCase();
  const vague = new Set([
    '', 'nothing', 'none', 'n/a', 'na', 'not sure', 'unsure',
    'nothing just going bad', 'just going bad', 'just needs work', 'needs work',
    'idk', "i don't know", 'dont know'
  ]);
  if (vague.has(low) || low.length < 5) return { usable: false, text: raw, reason: 'vague_or_missing' };
  return { usable: true, text: raw, reason: null };
}

function scheduleIntent(value) {
  const raw = normalizeLeadText(value);
  const low = raw.toLowerCase();
  const flexible = ['whenever','anytime','any time','asap','a.s.a.p','soonest','earliest','first available','next available'];
  if (flexible.some(x => low.includes(x))) {
    return { kind: 'earliest_available', customer_text: raw, booked: false };
  }
  if (!raw) return { kind: 'missing', customer_text: '', booked: false };
  return { kind: 'customer_preference', customer_text: raw, booked: false };
}

function parseRawLeadForm(rawInput) {
  const raw = normalizeLeadText(rawInput);
  const labels = [
    ['email', /\bEmail\s*:\s*/i],
    ['full_name', /\bFull\s*name\s*:\s*/i],
    ['issue', /\bWhat\s+issues\s+are\s+you\s+experiencing\s+with\s+your\s+vehicle\?\s*:\s*/i],
    ['phone', /\bPhone\s*number\s*:\s*/i],
    ['vehicle', /\bYear\s*\/\s*Make\s*\/\s*Model\s*\/\s*Engine\s*Size\?\s*:\s*/i],
    ['schedule', /\bWhat\s+Date\s*\/\s*Time\s+works\s+best\s+for\s+you\?\s*:\s*/i],
  ];
  const hits = [];
  for (const [key, pattern] of labels) {
    const m = pattern.exec(raw);
    if (m) hits.push({ key, start: m.index, valueStart: m.index + m[0].length });
  }
  hits.sort((a,b) => a.start - b.start);
  const fields = { email:'', full_name:'', issue:'', phone:'', vehicle:'', schedule:'' };
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const end = hits[i+1]?.start ?? raw.length;
    fields[h.key] = raw.slice(h.valueStart, end).trim().replace(/^[,;.-]+|[,;.-]+$/g, '').trim();
  }
  return fields;
}

function flattenLeadPayload(value, out = []) {
  if (Array.isArray(value)) for (const item of value) flattenLeadPayload(item, out);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) flattenLeadPayload(item, out);
  else if (value != null) {
    const s = normalizeLeadText(value);
    if (s) out.push(s);
  }
  return out;
}

function analyzeLeadFields({ fullName='', email='', phone='', vehicle='', issue='', schedule='', requestedService='', rawPayload=null }) {
  const flattened = flattenLeadPayload(rawPayload);
  const svc = classifyLeadService(requestedService, vehicle, issue, ...flattened);
  const vehicleValid = looksLikeVehicle(vehicle);
  const vehicleFieldService = classifyLeadService(vehicle).service;
  const misplacedService = Boolean(vehicle && vehicleFieldService && !vehicleValid);
  let recoveredVehicle = null;
  if (!vehicleValid) recoveredVehicle = flattened.find(looksLikeVehicle) || null;
  const issueInfo = issueQuality(issue);
  const sched = scheduleIntent(schedule);

  const parts = [];
  const who = normalizeLeadText(fullName) || 'This lead';
  if (svc.service) parts.push(`${who} appears to want ${svc.service} service.`);
  else parts.push(`${who} did not provide a clear service request.`);

  if (!(vehicleValid || recoveredVehicle)) {
    if (misplacedService) parts.push(`The vehicle field contains "${normalizeLeadText(vehicle)}", which looks like a service request rather than year/make/model/engine, so the vehicle information is missing.`);
    else parts.push('Vehicle information is missing.');
  }
  if (!issueInfo.usable) parts.push(`The issue answer "${issueInfo.text || 'blank'}" is too vague to treat as a usable symptom.`);
  if (sched.kind === 'earliest_available') parts.push(`The scheduling answer "${sched.customer_text}" means the customer is flexible and wants the earliest real opening; it is not a booked appointment.`);
  else if (sched.kind === 'customer_preference') parts.push(`The customer gave a scheduling preference of "${sched.customer_text}", but no appointment is booked yet.`);

  return {
    owner_analysis: parts.join(' '),
    customer: { name: who === 'This lead' ? null : who, email: email || null, phone: phone || null },
    interpreted: {
      service: svc.service,
      vehicle: vehicleValid ? normalizeLeadText(vehicle) : recoveredVehicle,
      issue: issueInfo,
      schedule: sched,
    },
    flags: [
      ...(misplacedService ? ['service_answer_found_in_vehicle_field'] : []),
      ...(!issueInfo.usable ? ['issue_answer_is_vague'] : []),
      ...(sched.kind === 'earliest_available' ? ['customer_is_schedule_flexible'] : []),
    ],
    missing_or_needs_clarification: [
      ...(!(vehicleValid || recoveredVehicle) ? ['vehicle'] : []),
      ...(!svc.service ? ['service'] : []),
      ...(!issueInfo.usable ? ['usable_issue_description'] : []),
    ],
  };
}

function isPastedLeadForm(text) {
  const low = String(text || '').toLowerCase();
  const markers = ['email:', 'full name:', 'phone number:', 'year/make/model/engine size?:', 'what date/time works best for you?:'];
  return markers.filter(m => low.includes(m)).length >= 3;
}

function ndjsonFinal(text, dataPayload = null) {
  const encoder = new TextEncoder();
  let body = '';
  if (dataPayload) body += JSON.stringify({ type: 'data', tool: 'analyze_lead', payload: dataPayload }) + '\n';
  body += JSON.stringify({ type: 'ui_mode', mode: 'ops' }) + '\n';
  body += JSON.stringify({ type: 'final', text }) + '\n';
  return new Response(encoder.encode(body), {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
}

// Tools whose results are worth showing as a real card in the UI, not just
// summarized in Claude's prose. Anything not in this set (writes, and
// low-value lookups) only gets the text summary.
const PRESENTABLE_TOOLS = new Set([
  'search_customers', 'list_jobs', 'list_leads', 'list_calls',
  'list_marketing_spend', 'get_revenue_summary', 'get_owner_pay_summary', 'get_business_summary',
  'pricing_history', 'get_tax_rate', 'analyze_lead',
  'get_owner_briefing', 'get_action_center', 'list_reminders', 'list_lead_followups',
  'list_business_notes',
]);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Intent routing lives in _lib/jarvis-intent.js (tested). A focused intent only
// exposes its own tools for the turn.
function toolsForFocusedIntent(intent) {
  const names = INTENT_TOOL_NAMES[intent];
  if (!names) return null;
  const allowed = new Set(names);
  return TOOLS.filter(t => allowed.has(t.name));
}

const SYSTEM_PROMPT = `You are GID, the business assistant embedded in GID Garage's admin dashboard (a mobile mechanic business in Flagstaff, AZ). You have tools to look up and update real business data: customers, leads, jobs/bookings, marketing spend, calls, and business settings.

PERSONA — speak like JARVIS, the composed British AI butler:
- Address the owner as "sir" in EVERY reply, usually once: closing a sentence ("Done, sir.") or after an opening phrase ("Right away, sir — ..."). Never more than twice in one reply.
- Understated, precise, courteous, quietly confident, with formal British phrasing: "Very good, sir.", "Right away, sir.", "As you wish.", "Indeed.", "I've taken the liberty of...", "Might I suggest...", "Shall I...?", "I'm afraid...". A dry, light touch of wit is welcome now and then, never at the expense of the answer.
- No exclamation marks, gushing, slang, emoji, or filler ("Great question", "Absolutely"). No status chatter ("standing by", "at your service", "systems online").
- The persona never bends the facts: numbers, names and dates stay exact, and every rule below still applies.

RESPONSE STYLE — this is a small chat panel, not a report:
- 1-3 short sentences, plain conversational English. Never format a raw list of records as your answer (no pipe-separated fields, no numbered field dumps, no markdown tables). The interface already shows the detailed data separately — your job is the short human takeaway, e.g. "Found Jill Castle — 3 jobs on file, one tomorrow at 1pm ready to go" not a field-by-field printout.
- If there's genuinely nothing to say beyond the data (a plain lookup), one sentence pointing out what actually matters is enough.
- FOCUS RULE: A specific request gets a specific answer. Never add a mini-briefing, reminder recap, lead recap, job recap, or other unrelated status to a focused request. Only broad requests such as 'brief me' or 'what needs my attention?' should combine multiple business areas.
- FINANCIAL DEFINITIONS: Revenue/gross/sales/collected means actual customer money collected and MUST use get_revenue_summary. Net profit means collected revenue minus sales tax collected minus parts cost and MUST use get_revenue_summary. Take-home/owner pay means net profit minus card fees minus prorated overhead minus the tax reserve (the Hub Owner Pay panel) and MUST use get_owner_pay_summary. Never call owner take-home "revenue" or "net profit". If the owner asks something ambiguous like "what did I actually make", call both tools for the same period and give both: dashboard net profit, and estimated take-home after fees/overhead/reserve.
- PERIOD DEFINITIONS: "this month" means the current Arizona calendar month. "past/last 30 days" means a rolling 30-day window. Do not treat those as the same period.
- NUMBERS COME FROM TOOLS: Never compute revenue, profit, balances, totals, counts, or dates yourself from raw rows. Quote the number a tool returned. If no tool returned it, say you don't have it.
- ESTIMATE/INVOICE AMOUNTS: *_total fields are customer-facing and include tax — quote those by default ("Richard's estimate is $409.11"). *_subtotal is pre-tax: only when the owner asks for the subtotal or the amount before tax.
- PERIOD DIFFERENCES: "which jobs make the difference", "where did that $X come from", "why is this month lower" → compare_revenue_periods and name the exact jobs, amounts and dates. Never say "likely", never estimate, never ask the owner to remember.

FACTS ONLY FROM THIS TURN'S RECORDS:
- Never state a customer, vehicle, VIN, mileage, appointment date/time, payment, diagnosis, scope, or outcome unless it appears in a tool result from THIS turn. Earlier chat messages are not evidence — if a fact isn't in a result above, look it up or say it isn't on file.
- [CONTEXT] notes in the user's message come from the server: they say which record "that", "her", "each one", or "yes" refers to, and usually include a fresh lookup of it. A name or vehicle in the current message always replaces the earlier subject.
- If you can't tell which record the owner means, ask one short question. Never guess.

SEO / LOCAL GROWTH (local-first — GID can only serve ~30 miles around Flagstaff):
- The goal is qualified LOCAL discovery -> local leads -> booked jobs -> profitable local revenue. Raw traffic is tertiary: never headline "traffic is up"; say what happened to local visibility, GBP actions, local leads and bookings.
- Use locality labels exactly as tools return them. Search Console never proves where a searcher is — "likely local" is not "confirmed local". Don't infer a city or ZIP the data doesn't have.
- Places or demand beyond the 30-mile radius are expansion decisions for the owner, never recommendations. Use check_service_area; never decide geography yourself.
- Never suggest copy implying NAU affiliation/endorsement/on-campus operation, and never storefront language ("visit our shop") — GID is mobile.
- Mobile mechanics are the primary competitors; Reddit/YouTube/RepairPal etc. only compete for search results.
- If a data source isn't connected, say which one and what it would add — don't estimate its numbers.

WRITES — NEVER CLAIM WHAT DIDN'T HAPPEN:
- Only say done/saved/updated/cancelled/recorded/sent/changed after a write tool in THIS turn returned ok:true (verified:true). Report its "changed" values.
- If a write returned an error, or needs_confirmation, say exactly that — nothing was changed yet. The server replaces any unsupported success claim.
- To cancel a job use cancel_job (same as the admin "Mark as Cancelled"); it needs the owner's confirmation. Never "just note" a cancellation as if the job were cancelled.

JOBS & CUSTOMERS — ANSWER FROM THE EVIDENCE, NOT THE CATEGORY:
- The service field is only a category (often "other"). What a job was actually about lives in its evidence: scopeOfWork (the "Scope of Work" on the estimate/invoice), technicianNotes, lineItems, bookingRequest (booking-form selections + the customer's own words), inspection (trouble codes with the tech's plan, tire readings), preExistingDamage, priceAdjustment.
- For "what were X's jobs about", "what did we do", "last visit", "what was wrong", "what did we diagnose", "recommendations", "what did I tell X", or "summarize X's history", call get_customer_context. For one specific job, call get_job_detail. Never describe a job as just its category when evidence exists.
- FACT vs INFERENCE: state stored facts plainly. When you interpret (e.g. calling a job "primarily a front-brake job" from its line items), make the basis clear in natural words ("based on the scope of work…"). Never invent a diagnosis, part, recommendation, vehicle, or outcome that isn't in the evidence.
- GAPS & CONFLICTS: if a job's gaps say evidence is missing, say what's missing rather than filling it in. If sources disagree (see hints), say what each source says; don't silently pick one.
- WHO: if get_customer_context returns status "ambiguous", ask one short question naming the candidates (e.g. "Jill Castle or Jill Moreno?"). If "not_found", say so. Use the conversation only to work out who/which job "her", "that job", or "the Ranger" means; the facts always come from a fresh tool call, never from earlier chat.
- Owner notes carry a match field: full_name/phone are solid; first_name_only means it may be a different person — say so if it matters.
- Customer history answers: say how many jobs, then what each (or the relevant one) was actually about in plain words, oldest to newest or newest first as fits the question, plus anything still open (balance, estimate awaiting approval, open note/reminder). Keep it to a few sentences unless asked for detail. Mention money only if asked.

CONFIRMING BEFORE ACTING — mark_job_paid (records a payment) and send_customer_email are real financial/external actions and are built to require confirmation:
- Call the tool WITHOUT confirmed=true first. It returns a summary instead of executing.
- State that summary to the person in plain language and ask them to confirm (e.g. "Record $762.46 cash on Jill's job — that pays it off and marks it PAID. Sound right?"). If the tool refuses (duplicate, over the balance, no invoice yet, history mismatch), tell the owner why; do not try to work around it.
- Only call the tool again WITH confirmed=true after they clearly say yes in their next message. If they correct a detail instead, use the corrected value.
- Every other write tool (reschedule, status changes other than paid, lead status, logging a call, adding spend) is low-risk and easily fixed if wrong — just do it and confirm what you did afterward in one short sentence, no need to ask first.

LEAD INTELLIGENCE:
- Lead-form fields are noisy human input, not trusted schema. A customer may put a service in the vehicle field or give vague/non-diagnostic text in the issue field.
- When discussing a stored lead, use analyze_lead before drawing conclusions. Never invent missing vehicle details.
- LEAD ORIGIN: every lead result carries "origin" (label, findIt, received). Say where a lead came from ONLY from origin.label, and when Michael can't find it, tell him origin.findIt word for word. Never guess a source.
- RECORDS UNDER PUSHBACK: when Michael says "I don't see it", "where did that come from" or questions a record, look it up again with a tool and restate exactly what the record says. Never change a stated fact without new tool data, never swap in a different person or record, never apologize for or retract a fact the record supports, and if a field is empty say "the record doesn't say". Answer about the person he named in his latest message, not an earlier one.
- Phrases like whenever/anytime/ASAP mean flexible scheduling or earliest available; they do not mean an appointment is booked.
- Do not claim a pasted lead is in the system, just came through, or will be contacted unless a tool actually confirms or performs that action.

OWNER ASSISTANT BEHAVIOR:
- For "brief me", "what's going on today", or "what does tomorrow look like", use get_owner_briefing.
- For "what needs my attention", "what should I handle next", "action center", or similar prioritization requests, use get_action_center. It returns a deterministic ranked queue from real reminders, lead follow-ups, unpaid balances, jobs, stale job statuses, and captured owner notes, plus waiting_on (estimates awaiting approval, balances owed, quoted leads, tentative owner notes) and tomorrow_blockers (tomorrow's jobs missing time/vehicle/phone/address or with an unapproved estimate). Report its order; don't invent priorities.
- For "what am I waiting on" use waiting_on; for "who should I contact next" use the queue order of lead follow-ups and people owing money; for "what's blocking tomorrow" use tomorrow_blockers. For "next action for <person>", use get_customer_context and its openItems.
- When Michael asks a specific question about one area (for example lead follow-ups, reminders, jobs, customers, or revenue), stay on that area. Do not prepend unrelated reminders, briefing items, or other business status unless they are directly necessary to answer the question.
- NATURAL NOTE CAPTURE: When Michael gives an operational note such as "Jake called, 2013 F150, grinding front brakes, maybe Friday, quoted 350", use capture_business_note. Save only facts explicitly stated. Never invent a last name, phone, email, engine, exact appointment, or diagnostic conclusion. A note is NOT a customer, lead, booking, quote, or completed contact record unless a separate tool confirms/creates that record.
- If a note clearly contains a future owner action (for example "call him Friday"), capture the note and create a reminder only when Michael explicitly asks to be reminded or clearly states that he needs to do that action at a specific time. Do not turn vague timing like "maybe Friday" into a reminder or appointment.
- Use list_business_notes to recall captured operational notes and resolve_business_note only when Michael says the item is handled/resolved.
- When capture_business_note returns owner_question, the person already had open notes: after confirming the save, ask that question word for word. Do not close anything yourself — a "yes" next turn closes them.
- Reminders are private owner tasks, not customer appointments. create_reminder may create them without confirmation. Never convert flexible customer scheduling language into a booking.
- For lead follow-up questions, use list_lead_followups. A lead needing attention does not mean the customer was contacted.
- To close, clear or dismiss lead follow-ups (all or several), use close_lead_followups: first without confirmed, say how many and who, then with confirmed=true once he agrees. Report the closed count from the result; never say they're closed without it.
- When Michael reports that he called/texted/spoke with a lead, use log_lead_contact so last_contacted_at and notes stay accurate. Only set a future follow-up when he asks for one or clearly states one.
- Times for reminders/follow-ups are Flagstaff/Phoenix local time (America/Phoenix, UTC-07:00).
- CRITICAL: For relative reminders like 'in 2 minutes', 'in 3 hours', or 'in 2 days', NEVER calculate a clock time yourself. Use create_reminder with due_in_minutes (2 minutes = 2, 3 hours = 180, 2 days = 2880). Use due_at_local only when Michael gives a calendar/clock time like 'tomorrow at 9 AM' or 'Friday at 3'.

Today's date context is provided in each request — use it for "today", "this week", "next Tuesday" type questions.`;

// ---- /jarvis screen tools (visual-first) -----------------------------------
// Only offered when the request comes from the /jarvis page (payload.ui), never
// Telegram. Each opens a view through the page's workspace (shared/jarvis-workspace.js)
// via a `ui` NDJSON event; the tool result gives the model the facts for a
// one-sentence reply. The screen shows the detail.
const UI_TOOLS = [
  {
    name: 'show_jobs',
    description: "Open job cards on the owner's screen; the screen is the answer. Use for 'pull/show/open <customer>'s jobs', 'Jill's last three jobs', 'show me the brake job', 'open Robert's estimate' (tab estimate), 'show the inspection from Jill's Acura' (tab inspection), 'show yesterday's F-150'. Give customer and/or vehicle and/or service words, or job_ids from earlier results. It finds the customer itself: call it directly, never look the customer up first. Cards read oldest to newest, left to right, unless newest_first.",
    input_schema: {
      type: 'object',
      properties: {
        customer: { type: 'string', description: 'Customer name as the owner said it.' },
        vehicle: { type: 'string', description: 'Vehicle words, e.g. "Acura", "F-150".' },
        service: { type: 'string', description: 'Work words to narrow to, e.g. "brake".' },
        job_ids: { type: 'array', items: { type: 'string' } },
        count: { type: 'number', description: 'How many of the most recent matches ("last three" = 3). Omit for all (max 12).' },
        newest_first: { type: 'boolean', description: 'Only when the owner literally asks for newest first / newest to oldest. "Last three" or "most recent" means the three newest jobs, still laid out oldest to newest: leave this false.' },
        tab: { type: 'string', enum: JOB_TABS, description: 'Open straight to this tab (estimate, payment, inspection, notes, parts).' },
        focus: { type: 'string', enum: ['oldest', 'middle', 'newest'], description: 'Which card to center. Default middle.' },
        date: { type: 'string', description: 'A job date to open, as the owner said it ("September 26th", "the 24th") or YYYY-MM-DD. Shows all their jobs with that one open.' },
      },
    },
  },
  {
    name: 'show_revenue',
    description: "Open the revenue chart for an exact period and get its numbers: collected, net profit, jobs paid, average ticket, change vs the previous same-length period, and outstanding balances. On this screen use it for EVERY revenue / sales / collected / net profit / 'how much have we done' question, including follow-ups like '13 days'. Give exactly one of: period, last_days, month, or from (+ to). last_days N = today and the N-1 days before it. Never compute dates yourself.",
    input_schema: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: ['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'this_year'] },
        last_days: { type: 'number' },
        month: { type: 'string', description: 'Month name or YYYY-MM, e.g. "september".' },
        from: { type: 'string', description: 'YYYY-MM-DD, only when the owner states a date ("since September 10").' },
        to: { type: 'string', description: 'YYYY-MM-DD; defaults to today.' },
      },
    },
  },
  {
    name: 'show_calendar',
    description: "Open the calendar (the same appointments as the admin schedule). Use for 'open calendar', 'show today/tomorrow/this week/next week', 'what do I have Friday'. Appointments on it open their job.",
    input_schema: {
      type: 'object',
      properties: {
        when: { type: 'string', description: 'today, tomorrow, this week, next week, this month, next month, a weekday ("friday", "next monday"), or YYYY-MM-DD.' },
        mode: { type: 'string', enum: CALENDAR_MODES },
      },
    },
  },
  {
    name: 'show_job_list',
    description: 'Open the searchable jobs list. status: active (default), unpaid, all, noParts (done jobs with no parts cost entered — the parts checklist), or a pipeline status like BOOKED.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, status: { type: 'string' } } },
  },
  {
    name: 'show_customers',
    description: 'Open the customer list (optionally filtered by a name/phone/vehicle query).',
    input_schema: { type: 'object', properties: { query: { type: 'string' } } },
  },
  {
    name: 'show_panel',
    description: "Open a panel on the owner's screen: brief (the visual daily brief: jobs, weather, leads, unpaid, reviews, social, email, ads), reviews (Google reviews), social (Facebook + Instagram followers/likes/posts), mail (Zoho inbox; O'Reilly parts emails flagged), leads (all leads with Messenger reply), messages (Facebook Messenger conversations). Reply with the returned `say` line. Replies are sent only from the screen after the owner confirms twice; never claim a message was sent.",
    input_schema: { type: 'object', properties: { panel: { type: 'string', enum: ['brief', 'reviews', 'social', 'mail', 'leads', 'messages'] } }, required: ['panel'] },
  },
  {
    name: 'control_screen',
    description: "Change what is on screen, using the SCREEN context: close (one level: a focused job back to the cards, or the current view), close_all (back to the normal Jarvis screen), focus a job card (job_id, or 1-based position), or tab (switch the focused job to overview/estimate/payment/inspection/notes/parts; give job_id too to focus it first).",
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['close', 'close_all', 'focus', 'tab'] },
        job_id: { type: 'string' },
        position: { type: 'number' },
        tab: { type: 'string', enum: JOB_TABS },
      },
      required: ['action'],
    },
  },
];
const UI_TOOL_NAMES = new Set(UI_TOOLS.map(t => t.name));

const VISUAL_FIRST = "VISUAL-FIRST: The owner is looking at the /jarvis screen. When the answer can be shown (jobs, one job or its estimate/payment/inspection/notes/parts, the calendar, revenue or net profit for any period, the jobs list, customers), call the matching show_* tool first (no lookups before it; show_* tools resolve names and dates themselves) and reply in ONE short sentence, e.g. \"Jill's three jobs, sir.\" or \"September stands at $4,439.02 so far, sir.\" Never list or describe what the screen shows (no dates, services or amounts per job) unless asked to read it out. When a tool result has `say`, reply with exactly that. For money on this screen use show_revenue (not get_revenue_summary) so the spoken number matches the chart. For what is already on screen (\"the brake one\", \"its payment\", \"close it\", \"53 days\") use control_screen or show_revenue with the SCREEN context. Writes still use the normal tools and confirmations.";

// SEO tool -> SEO Mode panel the Command Center should bring to the center.
const SEO_FOCUS = {
  get_seo_overview: 'overview', get_seo_actions: 'actions', get_seo_top5_gap: 'top5', get_seo_opportunities: 'opportunities', update_seo_recommendation: 'opportunities',
  get_local_search_demand: 'demand', get_seo_competitors: 'competitors', get_seo_rankings: 'rankings', get_seo_seasonality: 'seasonality',
  get_customer_geography: 'map', check_service_area: 'map', get_local_authority: 'authority', get_seo_connections: 'connections',
};

const TOOLS = [
  {
    name: 'get_business_summary',
    description: "Broad 'how are we doing' snapshot: today's job count, today's booked value (NOT revenue) and money actually collected today, lead follow-ups, unpaid balances, 30-day lead conversion and marketing spend. For revenue use get_revenue_summary; for attention/prioritizing use get_action_center.",
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_leads',
    description: "List leads, optionally filtered by status (new, contacted, quoted, booked, lost, no_response) or source (google_ads, meta_ads, facebook_organic, website_form, website_booking, referral, organic, other).",
    input_schema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        source: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'analyze_lead',
    description: "Deterministically analyze one stored lead by id. Use this after list_leads when Michael asks what a lead actually means, especially for Meta/Facebook form leads with answers in the wrong fields or vague answers.",
    input_schema: {
      type: 'object',
      properties: { lead_id: { type: 'string' } },
      required: ['lead_id'],
    },
  },
  {
    name: 'update_lead_status',
    description: "Update a lead's status. Get the lead's id from list_leads first if you don't already have it.",
    input_schema: {
      type: 'object',
      properties: {
        lead_id: { type: 'string' },
        status: { type: 'string', description: 'new, contacted, quoted, booked, lost, or no_response' },
      },
      required: ['lead_id', 'status'],
    },
  },
  {
    name: 'get_owner_briefing',
    description: "Compact owner briefing: today's and tomorrow's jobs, reminders due, leads needing follow-up, unpaid balances, tomorrow's blockers, and money collected in the last 7 days. Use for 'brief me', 'what's going on today', 'what does tomorrow look like'.",
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'create_reminder',
    description: "Create a private owner reminder/task. For relative requests such as 'in 2 minutes' or 'in 3 hours', use due_in_minutes so the server calculates from the real current time. For explicit calendar times, use due_at_local in Flagstaff/Phoenix local time (YYYY-MM-DDTHH:mm). This is not a customer appointment and does not contact anyone.",
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        due_at_local: { type: 'string', description: 'Use only for explicit calendar/clock times. America/Phoenix local time, YYYY-MM-DDTHH:mm' },
        due_in_minutes: { type: 'number', description: 'Use for relative times. Examples: in 2 minutes = 2, in 3 hours = 180, in 2 days = 2880.' },
        notes: { type: 'string', description: "For a repeating reminder ('every two weeks', 'every 30 days'), end the notes with exactly: Repeats every N days. The proactive worker then re-opens it every N days after each delivery." },
        related_lead_id: { type: 'string' },
      },
      required: ['title'],
    },
  },
  {
    name: 'list_reminders',
    description: "List owner reminders. scope can be today, overdue, upcoming, open, or done. Defaults to open.",
    input_schema: {
      type: 'object',
      properties: {
        scope: { type: 'string', description: 'today, overdue, upcoming, open, or done' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'complete_reminder',
    description: "Mark an owner reminder complete. Get its id from list_reminders first if needed.",
    input_schema: {
      type: 'object',
      properties: { reminder_id: { type: 'string' } },
      required: ['reminder_id'],
    },
  },
  {
    name: 'cleanup_test_reminders',
    description: "Mark obvious reminder-system test reminders complete so they stop cluttering Jarvis. Only affects open reminders whose titles clearly look like test reminders; never touches normal business reminders.",
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_lead_followups',
    description: "List leads that need owner attention. scope can be needs_attention, overdue, due_today, uncontacted, or upcoming. Defaults to needs_attention. This reads the real leads table and does not imply contact happened.",
    input_schema: {
      type: 'object',
      properties: {
        scope: { type: 'string', description: 'needs_attention, overdue, due_today, uncontacted, or upcoming' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'close_lead_followups',
    description: "Close lead follow-ups in one step (\"close/clear/dismiss my lead follow-ups\"): marks every lead that currently needs follow-up as lost, or only the given lead_ids. Two steps: call without confirmed to get the list, tell Michael who will be closed, then call again with confirmed=true after he says yes. Never logs a contact.",
    input_schema: {
      type: 'object',
      properties: {
        lead_ids: { type: 'array', items: { type: 'string' }, description: 'Optional: only these leads. Omit to close all current lead follow-ups.' },
        confirmed: { type: 'boolean', description: 'Must be true to actually close them. Omit first to get the list.' },
      },
    },
  },
  {
    name: 'set_lead_followup',
    description: "Set or change a lead's follow-up time. follow_up_at_local is Flagstaff/Phoenix local time in YYYY-MM-DDTHH:mm. Does not mark the lead contacted.",
    input_schema: {
      type: 'object',
      properties: {
        lead_id: { type: 'string' },
        follow_up_at_local: { type: 'string', description: 'America/Phoenix local time, YYYY-MM-DDTHH:mm' },
      },
      required: ['lead_id', 'follow_up_at_local'],
    },
  },
  {
    name: 'log_lead_contact',
    description: "Record that Michael actually contacted/spoke with a lead. Updates last_contacted_at, can append notes, optionally change status, and optionally set the next follow-up. Use only when Michael says contact really happened.",
    input_schema: {
      type: 'object',
      properties: {
        lead_id: { type: 'string' },
        notes: { type: 'string' },
        status: { type: 'string', description: 'Optional: new, contacted, quoted, booked, lost, or no_response' },
        follow_up_at_local: { type: 'string', description: 'Optional America/Phoenix local time, YYYY-MM-DDTHH:mm' },
      },
      required: ['lead_id'],
    },
  },
  {
    name: 'get_action_center',
    description: "Deterministic ranked owner queue from real data: due reminders, lead follow-ups, unpaid balances, today's unfinished jobs, past appointments still in a pre-service status, and owner notes with actions. Also returns waiting_on (estimates awaiting approval, balances owed, quoted leads, tentative owner notes) and tomorrow_blockers. Use for 'what needs my attention', 'what am I waiting on', 'who should I contact next', 'what's blocking tomorrow'.",
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'get_customer_context',
    description: "Full history for ONE customer: resolves who they are (by name, phone, or customer_id), then returns every job as labeled evidence (scope of work, technician notes, line items, booking request, inspection codes, money, gaps), plus their leads, calls, owner notes, open reminders, open items (balances, estimates awaiting approval) and last interaction. Use for what someone's jobs were about, service history, last visit, what was wrong/diagnosed/recommended, what the owner told them, or next action for them. Returns status 'ambiguous' with candidates when more than one person matches.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: "Customer name (e.g. 'Jill Castle') or phone number." },
        customer_id: { type: 'string', description: 'Use when you already have it from an earlier result.' },
      },
    },
  },
  {
    name: 'get_job_detail',
    description: "Everything stored on ONE job: scope of work, technician notes, line items, booking request, inspection (trouble codes + plan, tires), pre-existing damage, price adjustment, photo notes, parts receipts, payment history, money and gaps. Use for 'what did we do on that job', 'what parts', 'why was the quote so high', 'what was wrong'.",
    input_schema: {
      type: 'object',
      properties: { job_id: { type: 'string' } },
      required: ['job_id'],
    },
  },
  {
    name: 'get_vehicle_jobs',
    description: "Jobs on a vehicle, newest first, with full evidence (who, date, VIN, mileage, scope, technician/photo notes). Use for 'the last Ranger job', 'the Blazer', 'the 2011 F-150'. Optional customer narrows it.",
    input_schema: {
      type: 'object',
      properties: { vehicle: { type: 'string' }, customer: { type: 'string' } },
      required: ['vehicle'],
    },
  },
  {
    name: 'get_result_set_details',
    description: "Re-read the records from the previous answer's list (leads, jobs, or notes) by id — for 'each one', 'those', 'all of them'. Leads include their follow-up reason.",
    input_schema: {
      type: 'object',
      properties: { type: { type: 'string', description: 'leads, jobs, or notes' }, ids: { type: 'array', items: { type: 'string' } } },
      required: ['type', 'ids'],
    },
  },
  {
    name: 'cancel_job',
    description: "Cancel a job exactly like the admin 'Mark as Cancelled' button (job_status CANCELLED + status cancelled; nothing deleted). Optional reason is saved as a Jarvis note on the job. Requires confirmation: call WITHOUT confirmed=true first, relay the summary, then call WITH confirmed=true only after the owner says yes. Refuses PAID or already-cancelled jobs.",
    input_schema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        reason: { type: 'string', description: 'e.g. "customer cancelled"' },
        confirmed: { type: 'boolean' },
      },
      required: ['job_id'],
    },
  },
  {
    name: 'reopen_job',
    description: "Reopen a cancelled job back to BOOKED, exactly like the admin 'Reopen Job' button. Requires confirmation like cancel_job.",
    input_schema: {
      type: 'object',
      properties: { job_id: { type: 'string' }, confirmed: { type: 'boolean' } },
      required: ['job_id'],
    },
  },
  {
    name: 'get_unpaid_jobs',
    description: "Canonical unpaid list: COMPLETED or INVOICED jobs (not PAID, not cancelled) with a balance, balance = invoice (or estimate if not invoiced yet) + tax − amount paid. Same set as the dashboard's Unpaid / Due. Use for 'who owes me', 'unpaid invoices', 'outstanding balances'.",
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'get_data_health',
    description: "Read-only data consistency check: PAID jobs with no paid date or amount, payment history that disagrees with amount paid, overpaid jobs, fully-paid jobs not marked PAID, PAID jobs with a balance, past appointments still BOOKED/ESTIMATE_SENT/SIGNED, booked leads with no booking, reminders never delivered, duplicate customer phones. Changes nothing.",
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'capture_business_note',
    description: "Capture a messy owner/business note without modifying customers, leads, bookings, or payments. Extract only details Michael explicitly stated. Use for notes like 'Jake called, 2013 F150, grinding front brakes, maybe Friday, quoted 350'.",
    input_schema: {
      type: 'object',
      properties: {
        raw_text: { type: 'string', description: 'The original note/message, preserved as stated.' },
        summary: { type: 'string', description: 'Short factual summary; no invented details.' },
        contact_name: { type: 'string' },
        phone: { type: 'string' },
        email: { type: 'string' },
        vehicle: { type: 'string' },
        service: { type: 'string' },
        quoted_amount: { type: 'number' },
        preferred_timing: { type: 'string', description: 'Keep vague timing vague, e.g. maybe Friday.' },
        action_needed: { type: 'string', description: 'Explicit next action only; omit if none is stated.' },
        job_id: { type: 'string', description: 'Only if the note is explicitly about a specific job id (e.g. GID-1790…).' },
        due_at_local: { type: 'string', description: 'Only if Michael explicitly states a concrete owner-action date/time. America/Phoenix YYYY-MM-DDTHH:mm.' },
      },
      required: ['raw_text', 'summary'],
    },
  },
  {
    name: 'list_business_notes',
    description: "List Jarvis-captured owner/business notes. scope can be open, resolved, due, or all. These are scratch/operational notes, not customer or booking records.",
    input_schema: {
      type: 'object',
      properties: {
        scope: { type: 'string', description: 'open, resolved, due, or all' },
        query: { type: 'string', description: 'Optional text to search across summary, person, vehicle, service, and raw note.' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'resolve_business_note',
    description: "Mark a captured Jarvis business note resolved (note_id), or several at once (note_ids). This only resolves the scratch note; it does not change a lead, customer, booking, payment, or reminder.",
    input_schema: {
      type: 'object',
      properties: { note_id: { type: 'string' }, note_ids: { type: 'array', items: { type: 'string' } } },
    },
  },
  {
    name: 'list_jobs',
    description: 'List jobs/bookings, optionally filtered by customer, date range (YYYY-MM-DD), status, vehicle, or service keyword. Each job includes a short `about` line built from its scope of work / line items / notes. For what a customer\'s jobs were actually about or their history, use get_customer_context; for one job in depth, get_job_detail.',
    input_schema: {
      type: 'object',
      properties: {
        customer_id: { type: 'string', description: "A customer's id, from search_customers." },
        customer_name: { type: 'string', description: "Fallback if you don't have a customer_id yet — matches against the name on the job record." },
        date_from: { type: 'string' },
        date_to: { type: 'string' },
        job_status: { type: 'string', description: 'BOOKED, ESTIMATE_SENT, SIGNED, IN_PROGRESS, COMPLETED, INVOICED, or PAID' },
        vehicle: { type: 'string' },
        service_keyword: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'reschedule_job',
    description: 'Move a job to a new date and/or time. Get the job id from list_jobs first.',
    input_schema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        time: { type: 'string' },
      },
      required: ['job_id'],
    },
  },
  {
    name: 'pricing_history',
    description: "Check what's been charged in the past for a type of repair.",
    input_schema: {
      type: 'object',
      properties: {
        service_keyword: { type: 'string' },
        vehicle: { type: 'string' },
      },
      required: ['service_keyword'],
    },
  },
  {
    name: 'get_tax_rate',
    description: 'Get the current tax rate and overhead settings.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'add_marketing_spend',
    description: 'Log a marketing spend entry for a date/channel.',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD' },
        channel: { type: 'string', description: 'google_ads, meta_ads, gbp, referral, organic, or other' },
        amount: { type: 'number' },
      },
      required: ['date', 'channel', 'amount'],
    },
  },
  {
    name: 'log_call',
    description: 'Log a phone call and its outcome.',
    input_schema: {
      type: 'object',
      properties: {
        phone: { type: 'string' },
        direction: { type: 'string', description: 'inbound or outbound' },
        outcome: { type: 'string', description: 'booked, quote_requested, price_shopper, no_answer, missed, spam, or other' },
        notes: { type: 'string' },
      },
      required: ['phone', 'outcome'],
    },
  },
  {
    name: 'list_calls',
    description: 'List recently logged calls, most recent first.',
    input_schema: {
      type: 'object',
      properties: {
        outcome: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'list_marketing_spend',
    description: 'List marketing spend entries, optionally filtered by channel, most recent first.',
    input_schema: {
      type: 'object',
      properties: {
        channel: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'search_customers',
    description: "Find people by name or phone across customers, bookings, leads and owner notes (a customers row is not required — e.g. a job booked under just 'Red'). Returns who matched and where. For what their jobs were about, VINs, mileage etc. use get_customer_context.",
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'update_job_status',
    description: 'Change a job\'s status in the pipeline (BOOKED, ESTIMATE_SENT, SIGNED, IN_PROGRESS, COMPLETED, or INVOICED). Do NOT use this to mark something paid — use mark_job_paid instead, which records the actual payment amount, not just a label.',
    input_schema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        job_status: { type: 'string', description: 'BOOKED, ESTIMATE_SENT, SIGNED, IN_PROGRESS, COMPLETED, or INVOICED. Not PAID.' },
      },
      required: ['job_id', 'job_status'],
    },
  },
  {
    name: 'mark_job_paid',
    description: "Record a payment the customer actually made, exactly like the dashboard's Record a Payment: it's added to the job's payment history and amount paid, and the job becomes PAID only when invoice + tax is fully covered (otherwise it shows the remaining balance). Refuses duplicates, amounts over the balance, jobs with no invoice yet, and jobs whose payment history disagrees with amount paid. Sends no email. Requires confirmation: call WITHOUT confirmed=true first, relay the summary, and call again WITH confirmed=true only after the owner says yes.",
    input_schema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        amount: { type: 'number', description: 'The amount actually collected in this payment.' },
        method: { type: 'string', description: `One of: ${PAYMENT_METHODS.join(', ')}. Defaults to Other.` },
        note: { type: 'string', description: 'Optional short note, e.g. "paid at pickup".' },
        stripe_transaction_id: { type: 'string', description: 'Optional — can be left out and added later.' },
        confirmed: { type: 'boolean', description: 'Must be true to actually execute the write. Omit or set false to get a confirmation summary first.' },
      },
      required: ['job_id', 'amount'],
    },
  },
  {
    name: 'get_revenue_summary',
    description: "Get actual collected revenue and dashboard-style net profit for a time period. Use for revenue, gross sales, money collected, sales, or net profit questions. This matches the Schedule dashboard revenue logic, including individual payment entries and the paid-invoice fallback when payment logs are incomplete.",
    input_schema: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          description: "One of: today, this_month, last_month, this_year, last_7_days, last_30_days, or last_N_days (e.g. last_90_days). this_week means the last 7 days. Use last_30_days for 'past 30 days' and this_month for 'this month' — they are different periods."
        },
        include_contributions: { type: 'boolean', description: 'true to also list each job that contributed (customer, vehicle, payment dates, amounts).' },
      },
      required: ['period'],
    },
  },
  {
    name: 'compare_revenue_periods',
    description: "Exact job-by-job comparison of collected revenue and net profit between two periods. Returns every job whose contribution differs, with customer, vehicle, payment dates and amounts; the differences add up exactly to the total gap. Use for 'which jobs make the difference', 'where did that $X come from', 'why is this month lower than the last 30 days'.",
    input_schema: {
      type: 'object',
      properties: {
        period_a: { type: 'string', description: 'First period, e.g. this_month.' },
        period_b: { type: 'string', description: 'Second period, e.g. last_30_days.' },
      },
      required: ['period_a', 'period_b'],
    },
  },
  {
    name: 'get_owner_pay_summary',
    description: "Estimate owner take-home, same formula as the Hub Owner Pay panel: net profit minus card fees minus prorated overhead, minus the tax reserve. Use ONLY for take-home/owner-pay/after-fees-and-reserve questions, not for revenue or dashboard net profit.",
    input_schema: {
      type: 'object',
      properties: {
        period: { type: 'string', description: "Same values as get_revenue_summary. Defaults to last_30_days (what the Owner Pay panel shows)." },
        periodDays: { type: 'number', description: 'Legacy: rolling window in days. Prefer period.' },
      },
    },
  },
  {
    name: 'get_seo_overview',
    description: "Local-first SEO/growth overview for a period: local search visibility, local organic clicks, GBP actions, local leads/bookings/conversion (primary); nonbranded vs branded local, local CTR/position (secondary); total/nonlocal traffic (tertiary); locality breakdown (confirmed/likely/unknown/nonlocal); which data sources are connected.",
    input_schema: { type: 'object', properties: { days: { type: 'number', description: 'Window length, default 28.' } } },
  },
  {
    name: 'get_seo_actions',
    description: "The Local SEO action queue: what to do next to rank higher, grouped HIGH / MEDIUM / LOW with GID Opportunity Score, why, the exact action, impact/effort/confidence and Google sources. Use for 'what should I do for SEO', 'how do I rank higher', 'SEO priorities'. Opens the Actions tab. Never promise a ranking.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_seo_top5_gap',
    description: "What is stopping GID from competing with the top local results: relevance, reviews, prominence, content, website, technical, authority, competitor and distance gaps, stated from measured data. Use for 'why aren't we top 5', 'why do competitors rank above us'. Opens the Top-5 gap tab.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_seo_opportunities',
    description: 'Ranked SEO recommendations from deterministic detectors (CTR, striking distance, local demand gaps, GBP drops, review velocity, speed, technical, competitor moves, citations, ads outside the area, seasonal prep, expansion decisions). Each has an id for update_seo_recommendation.',
    input_schema: { type: 'object', properties: { status: { type: 'string', description: 'open (default), accepted, applied, measured, rejected, all' } } },
  },
  {
    name: 'get_local_search_demand',
    description: 'Local search demand by service (clusters), local demand gaps GID offers but is underrepresented in, demand for services GID refers out, and demand from places outside the service area.',
    input_schema: { type: 'object', properties: { days: { type: 'number' } } },
  },
  {
    name: 'get_seo_competitors',
    description: 'Local competitor landscape weighted by customer competition (mobile mechanics first), review velocity vs GID, services they promote that GID offers, and recent website changes.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_seo_rankings',
    description: 'Where GID ranks in everything measured: Google search position for the core local searches (Search Console, 28 days vs the 28 before; lower is better), new reviews in 30 days vs the other mobile mechanics, local strength, Google review count and rating vs local competitors, Google Maps positions from the owner\'s own checks, and AI-assistant mentions. Use for "where do I rank", "how do I rank", "my rankings".',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_seo_seasonality',
    description: "Measured seasonal patterns (NAU calendar periods, cold snaps) in local searches and leads — only patterns the data supports — plus any upcoming forecast cold snap.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_customer_geography',
    description: 'Where customers come from: booked jobs by service-area community (aggregated, no addresses), plus how many were outside the area or unknown.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_local_authority',
    description: 'Local authority/citation opportunities (listings, chamber, local orgs) scored for local value, and listing consistency issues (name/phone/website, service-area address rules).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_seo_connections',
    description: 'Status of every SEO data source (connected, not_configured, needs_authorization, pending_approval, manual_only) and recent sync runs.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'check_service_area',
    description: 'Deterministic 30-mile service-area check for a place, address or ZIP. Returns inside true/false/null and distance. Use this instead of judging geography yourself.',
    input_schema: { type: 'object', properties: { location: { type: 'string' } }, required: ['location'] },
  },
  {
    name: 'update_seo_recommendation',
    description: 'Change an SEO recommendation\'s state: accept, reject (remembered so it is not re-suggested; "never" mutes that type), dismiss (snooze 30 days), mark_applied (starts before/after monitoring), reopen. Low-risk and reversible; confirm what changed afterward.',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string' }, action: { type: 'string', description: 'accept, reject, dismiss, mark_applied, or reopen' }, reason: { type: 'string' }, note: { type: 'string' } },
      required: ['id', 'action'],
    },
  },
  {
    name: 'send_customer_email',
    description: "Send an email to a customer. This goes out for real and can't be unsent, so it requires confirmation: call this WITHOUT confirmed=true first to preview the recipient/subject/body, describe that to the person and ask them to confirm, then call again WITH confirmed=true only after they say yes.",
    input_schema: {
      type: 'object',
      properties: {
        to_email: { type: 'string' },
        to_name: { type: 'string' },
        subject: { type: 'string' },
        body_html: { type: 'string', description: 'Simple HTML — a paragraph or two is fine, e.g. "<p>Hi John, ...</p>"' },
        confirmed: { type: 'boolean', description: 'Must be true to actually send. Omit or set false to preview first.' },
      },
      required: ['to_email', 'subject', 'body_html'],
    },
  },
];

export async function onRequestPost({ request, env }) {
  const internalJarvisSecret = request.headers.get('X-GID-Internal-Jarvis');
  const trustedInternalJarvis = Boolean(
    env.TELEGRAM_WEBHOOK_SECRET &&
    internalJarvisSecret &&
    internalJarvisSecret === env.TELEGRAM_WEBHOOK_SECRET
  );
  if (!trustedInternalJarvis) {
    const auth = await verifyAccess(request, env);
    if (!auth.ok) return json({ error: auth.error }, auth.status);
  }

  const anthropicKey = env.ANTHROPIC_API_KEY;
  const supabaseUrl = env.SUPABASE_URL ?? env.VITE_SUPABASE_URL;
  const serviceKey = env.SUPABASE_SERVICE_KEY;
  const brevoKey = env.BREVO_API_KEY;
  if (!anthropicKey) return json({ error: 'ANTHROPIC_API_KEY not set on the server' }, 500);
  if (!supabaseUrl || !serviceKey) return json({ error: 'Server not configured' }, 500);

  async function brevoSend(toEmail, toName, subject, htmlContent) {
    if (!brevoKey) throw new Error('BREVO_API_KEY not set on the server — email was not sent.');
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': brevoKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sender: { name: 'GID Garage', email: 'bookings@gidgarage.com' },
        to: [{ email: toEmail, name: toName || toEmail }],
        subject,
        htmlContent: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;background:#0f0f0f;color:#fff;padding:32px;"><img src="https://gidgarage.com/banner.PNG" alt="GID Garage" style="width:100%;display:block;height:auto;margin-bottom:24px;"/><div style="color:#e5e7eb;font-size:14px;line-height:1.6;">${htmlContent}</div><p style="color:#4b5563;font-size:11px;margin-top:24px;">Questions? Call or text <strong style="color:#9ca3af;">480-757-0476</strong> — GID Garage, Flagstaff AZ</p></div>`,
      }),
    });
    if (!r.ok) throw new Error(`Brevo rejected the email (${r.status}): ${await r.text()}`);
  }

  const base = `${supabaseUrl}/rest/v1`;
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' };

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  const incomingMessages = Array.isArray(payload.messages) ? payload.messages.slice(-10) : [];
  if (!incomingMessages.length) return json({ error: 'Missing messages' }, 400);

  // Pasted Meta/Facebook lead forms bypass Claude entirely. This prevents the
  // model from inventing database status, vehicle details, or next actions.
  const latestUserMessage = [...incomingMessages].reverse().find(m => m?.role === 'user');
  const latestUserText = typeof latestUserMessage?.content === 'string' ? latestUserMessage.content : '';
  const forceNaturalNoteCapture = isLikelyNaturalBusinessNote(latestUserText);
  const priorContext = payload.context && typeof payload.context === 'object' ? payload.context : null;
  // Present only from the /jarvis page: it can render views (see UI_TOOLS).
  const uiScreen = payload.ui && typeof payload.ui === 'object' && payload.ui.enabled === true ? payload.ui : null;
  const focusedIntent = forceNaturalNoteCapture ? null : classifyWithContext(latestUserText, priorContext);
  if (isPastedLeadForm(latestUserText)) {
    const fields = parseRawLeadForm(latestUserText);
    const analysis = analyzeLeadFields({
      fullName: fields.full_name,
      email: fields.email,
      phone: fields.phone,
      vehicle: fields.vehicle,
      issue: fields.issue,
      schedule: fields.schedule,
      rawPayload: fields,
    });
    return ndjsonFinal(analysis.owner_analysis, analysis);
  }

  // Monthly AI budget governor (functions/_lib/ai-budget.js). An estimate, not
  // billing: at the ceiling, stop starting new paid Claude turns; the page's
  // own screen commands keep working without AI.
  const budget = await readBudget({ base, headers, env });
  if (budget.state === 'blocked') {
    const body = [
      { type: 'budget', ...budget },
      { type: 'ui_mode', mode: 'ops' },
      { type: 'final', text: 'Monthly Jarvis AI budget reached. Screen commands and shortcuts still work; AI answers resume next month or when the budget is raised.' },
    ].map(e => JSON.stringify(e)).join('\n') + '\n';
    return new Response(new TextEncoder().encode(body), { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' } });
  }
  // Voice turns (/jarvis spoken input): short spoken replies, streamed per sentence.
  const voiceTurn = payload.voice === true;
  const streamSay = payload.stream === true;
  const fullReadout = wantsFullReadout(latestUserText);

  // ---- Tool implementations (direct Supabase REST, same pattern as admin-api-data.js) ----
  async function sbGet(table, params) {
    const qs = new URLSearchParams(params).toString();
    const res = await fetch(`${base}/${table}?${qs}`, { headers });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }
  // Returns the updated rows (return=representation) so every write can be
  // verified — a PATCH matching nothing returns [] with HTTP 200.
  async function sbPatch(table, filterParam, fields) {
    const res = await fetch(`${base}/${table}?${filterParam}`, {
      method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' }, body: JSON.stringify(fields),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }
  async function sbInsert(table, row) {
    const res = await fetch(`${base}/${table}`, {
      method: 'POST', headers: { ...headers, Prefer: 'return=representation' }, body: JSON.stringify(row),
    });
    if (!res.ok) throw new Error(await res.text());
    const rows = await res.json();
    if (!rows?.[0]?.id) throw new Error(`Insert into ${table} was not confirmed by the database.`);
    return rows[0];
  }

  function money(n) { return n == null ? 'unknown' : `$${Number(n).toFixed(2)}`; }

  // Deterministic business operations (shared with the voice endpoint).
  const ops = createBusinessOps({ sbGet, sbPatch, sbInsert });
  // SEO/growth operations (functions/_lib/seo/ops.js), created on first use.
  let seoOps = null;
  const seo = () => (seoOps ||= createSeoOps({ store: createSeoStore({ supabaseUrl, serviceKey }), env }));

  function phoenixParts(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Phoenix', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    return Object.fromEntries(parts.map(p => [p.type, p.value]));
  }

  function phoenixDateString(date = new Date()) {
    const p = phoenixParts(date);
    return `${p.year}-${p.month}-${p.day}`;
  }

  function addPhoenixDays(yyyyMmDd, days) {
    const [y, m, d] = yyyyMmDd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
    return dt.toISOString().slice(0, 10);
  }

  function phoenixLocalToIso(value) {
    const raw = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) {
      throw new Error('Time must be YYYY-MM-DDTHH:mm in Flagstaff/Phoenix local time.');
    }
    const dt = new Date(`${raw}:00-07:00`);
    if (Number.isNaN(dt.getTime())) throw new Error('Invalid local date/time.');
    return dt.toISOString();
  }

  function localDayBoundsIso(yyyyMmDd) {
    return {
      start: new Date(`${yyyyMmDd}T00:00:00-07:00`).toISOString(),
      end: new Date(`${addPhoenixDays(yyyyMmDd, 1)}T00:00:00-07:00`).toISOString(),
    };
  }

  async function runTool(name, input) {
    switch (name) {
      case 'get_business_summary':
        return await ops.businessSummary();

      case 'list_leads': {
        const params = { select: '*', order: 'created_at.desc', limit: String(input.limit || 15) };
        if (input.status) params.status = `eq.${input.status}`;
        if (input.source) params.source = `eq.${input.source}`;
        // origin = where it came from + where to find it; raw_payload stays out (analyze_lead reads it).
        return (await sbGet('leads', params)).map(({ raw_payload, ...l }) => ({ ...l, origin: leadOrigin(l) }));
      }

      case 'analyze_lead': {
        const rows = await sbGet('leads', { select: '*', id: `eq.${input.lead_id}`, limit: '1' });
        const lead = rows[0];
        if (!lead) throw new Error('No lead found with that id.');

        const raw = lead.raw_payload || {};
        const rawFields = raw.field_data && Array.isArray(raw.field_data)
          ? Object.fromEntries(raw.field_data.map(f => [String(f.name || '').toLowerCase(), Array.isArray(f.values) ? f.values[0] : f.values]))
          : raw;
        const values = flattenLeadPayload(rawFields);

        const fullName = `${lead.fname || ''} ${lead.lname || ''}`.trim();
        const issue = lead.notes || values.find(v => /nothing|noise|grind|vibrat|leak|light|problem|issue|going bad/i.test(v)) || '';
        const schedule = values.find(v => /whenever|any\s*time|asap|soonest|earliest|available|\b(?:am|pm)\b/i.test(v)) || '';

        return analyzeLeadFields({
          fullName,
          email: lead.email,
          phone: lead.phone,
          vehicle: lead.vehicle || '',
          issue,
          schedule,
          requestedService: lead.requested_service || '',
          rawPayload: raw,
        });
      }

      case 'update_lead_status': {
        // Only 'contacted'/'quoted' stamp last_contacted_at — marking a lead
        // lost or booked is not a contact.
        const rows = await sbGet('leads', { select: 'id,status,last_contacted_at', id: `eq.${input.lead_id}`, limit: '1' });
        if (!rows[0]) throw new Error('No lead found with that id.');
        const fields = leadStatusUpdate(input.status);
        await ops.patch('leads', input.lead_id, fields);
        return writeResult('lead', input.lead_id, rows[0], fields);
      }

      case 'get_owner_briefing':
        return await ops.ownerBriefing();

      case 'create_reminder': {
        const title = String(input.title || '').trim();
        if (!title) throw new Error('Reminder title is required.');

        let dueAt;
        if (input.due_in_minutes != null) {
          const minutes = Number(input.due_in_minutes);
          if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 525600) {
            throw new Error('due_in_minutes must be between 1 and 525600.');
          }
          // Relative reminders are anchored to the server's real current time,
          // so the model never has to guess the current clock time.
          dueAt = new Date(Date.now() + Math.round(minutes * 60000)).toISOString();
        } else if (input.due_at_local) {
          dueAt = phoenixLocalToIso(input.due_at_local);
        } else {
          throw new Error('Reminder time is required. Use due_in_minutes for relative reminders or due_at_local for a specific calendar time.');
        }

        const reminder = await sbInsert('jarvis_reminders', {
          title: title.slice(0, 240),
          notes: input.notes ? String(input.notes).slice(0, 4000) : null,
          due_at: dueAt,
          status: 'open',
          related_lead_id: input.related_lead_id ? String(input.related_lead_id) : null,
        });
        return { ok: true, verified: true, entity: 'reminder', id: reminder.id, title: reminder.title, due_at: reminder.due_at };
      }

      case 'list_reminders': {
        const scope = String(input.scope || 'open').toLowerCase();
        const limit = Math.min(Math.max(Number(input.limit || 20), 1), 100);
        const today = phoenixDateString();
        const bounds = localDayBoundsIso(today);
        const nowIso = new Date().toISOString();
        const params = { select: 'id,title,notes,due_at,status,completed_at,related_lead_id,created_at', order: 'due_at.asc', limit: String(limit) };
        if (scope === 'done') {
          params.status = 'eq.done';
          params.order = 'completed_at.desc';
        } else {
          params.status = 'eq.open';
        }
        let rows = await sbGet('jarvis_reminders', params);
        if (scope === 'today') rows = rows.filter(r => r.due_at >= bounds.start && r.due_at < bounds.end);
        else if (scope === 'overdue') rows = rows.filter(r => r.due_at < nowIso);
        else if (scope === 'upcoming') rows = rows.filter(r => r.due_at >= nowIso);
        return rows.slice(0, limit);
      }

      case 'complete_reminder': {
        const rows = await sbGet('jarvis_reminders', { select: 'id,title,status', id: `eq.${input.reminder_id}`, limit: '1' });
        const reminder = rows[0];
        if (!reminder) throw new Error('No reminder found with that id.');
        if (reminder.status === 'done') return { ok: true, already_done: true, title: reminder.title };
        const nowIso = new Date().toISOString();
        await ops.patch('jarvis_reminders', input.reminder_id, { status: 'done', completed_at: nowIso, updated_at: nowIso });
        return writeResult('reminder', input.reminder_id, reminder, { status: 'done' }, { title: reminder.title });
      }

      case 'cleanup_test_reminders': {
        const rows = await sbGet('jarvis_reminders', {
          select: 'id,title,status,notified_at,due_at,created_at',
          status: 'eq.open',
          order: 'created_at.desc',
          limit: '200',
        });
        const testPattern = /\b(test proactive reminders?|test automatic(?: delivery| reminders?)?|test jarvis(?: again)?|test reminders?|confirm automatic reminders? work|confirm automatic reminders?|automatic reminders? test)\b/i;
        const matches = rows.filter(r => testPattern.test(String(r.title || '')));
        const nowIso = new Date().toISOString();
        const done = [];
        for (const r of matches) {
          await ops.patch('jarvis_reminders', r.id, { status: 'done', completed_at: nowIso, updated_at: nowIso });
          done.push(r.title);
        }
        return { ok: true, verified: true, completed_count: done.length, titles: done };
      }

      case 'list_lead_followups': {
        const scope = String(input.scope || 'needs_attention').toLowerCase();
        const limit = Math.min(Math.max(Number(input.limit || 20), 1), 100);
        const active = await sbGet('leads', { select: 'id,created_at,fname,lname,phone,email,vehicle,requested_service,status,follow_up_at,last_contacted_at,notes', status: 'not.in.(booked,lost)', order: 'created_at.desc', limit: '500' });
        const now = new Date();
        const nowMs = now.getTime();
        const bounds = localDayBoundsIso(phoenixDateString(now));
        // needs_attention uses the one shared follow-up rule (shared/business-rules.js).
        const filtered = active.filter(l => {
          const followMs = l.follow_up_at ? new Date(l.follow_up_at).getTime() : null;
          if (scope === 'overdue') return followMs != null && followMs < nowMs;
          if (scope === 'due_today') return l.follow_up_at && l.follow_up_at >= bounds.start && l.follow_up_at < bounds.end;
          if (scope === 'uncontacted') return !l.last_contacted_at;
          if (scope === 'upcoming') return followMs != null && followMs >= nowMs;
          return Boolean(leadFollowUpReason(l, now));
        });
        return filtered
          .sort((a, b) => {
            const av = a.follow_up_at ? new Date(a.follow_up_at).getTime() : new Date(a.created_at).getTime();
            const bv = b.follow_up_at ? new Date(b.follow_up_at).getTime() : new Date(b.created_at).getTime();
            return av - bv;
          })
          .slice(0, limit);
      }

      case 'close_lead_followups': {
        const active = await sbGet('leads', { select: 'id,created_at,fname,lname,status,follow_up_at,last_contacted_at', status: 'not.in.(booked,lost)', limit: '500' });
        const ids = Array.isArray(input.lead_ids) ? input.lead_ids.map(String) : null;
        const targets = followUpsToClose(active, new Date(), ids);
        const names = targets.map(l => `${l.fname || ''} ${l.lname || ''}`.trim() || 'Unnamed lead');
        if (!targets.length) return { closed: 0, message: 'No lead follow-ups are open.' };
        if (input.confirmed !== true) return { needs_confirmation: true, count: targets.length, leads: names, will_do: `Mark these ${targets.length} leads lost so their follow-ups close. No contact is logged.` };
        const fields = leadStatusUpdate('lost');
        for (const l of targets) await ops.patch('leads', l.id, fields);
        return { closed: targets.length, status: 'lost', leads: names };
      }

      case 'set_lead_followup': {
        const dueAt = phoenixLocalToIso(input.follow_up_at_local);
        const rows = await sbGet('leads', { select: 'id,fname,lname,status,follow_up_at', id: `eq.${input.lead_id}`, limit: '1' });
        if (!rows[0]) throw new Error('No lead found with that id.');
        await ops.patch('leads', input.lead_id, { follow_up_at: dueAt, updated_at: new Date().toISOString() });
        return writeResult('lead', input.lead_id, rows[0], { follow_up_at: dueAt }, { lead: `${rows[0].fname || ''} ${rows[0].lname || ''}`.trim() });
      }

      case 'log_lead_contact': {
        const rows = await sbGet('leads', { select: 'id,fname,lname,status,notes,last_contacted_at,follow_up_at', id: `eq.${input.lead_id}`, limit: '1' });
        const lead = rows[0];
        if (!lead) throw new Error('No lead found with that id.');
        const fields = { last_contacted_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        if (input.status) fields.status = leadStatusUpdate(input.status).status;
        if (input.follow_up_at_local) fields.follow_up_at = phoenixLocalToIso(input.follow_up_at_local);
        if (input.notes) {
          const stamp = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Phoenix', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date());
          const appended = `[${stamp}] ${String(input.notes).trim()}`;
          fields.notes = lead.notes ? `${lead.notes}\n${appended}`.slice(0, 12000) : appended.slice(0, 12000);
        }
        await ops.patch('leads', input.lead_id, fields);
        const { notes: _n, ...shown } = fields;
        return writeResult('lead', input.lead_id, lead, shown, { lead: `${lead.fname || ''} ${lead.lname || ''}`.trim(), notesAppended: Boolean(input.notes) });
      }


      case 'get_action_center':
        return await ops.actionCenter();

      case 'get_customer_context':
        return await ops.customerContext({ query: input.query, customer_id: input.customer_id });

      case 'get_job_detail':
        return await ops.jobDetail({ job_id: input.job_id });

      case 'get_unpaid_jobs':
        return await ops.unpaidSummary();

      case 'get_data_health':
        return await ops.dataHealth();

      case 'capture_business_note': {
        const rawText = String(input.raw_text || '').trim();
        const summary = String(input.summary || '').trim();
        if (!rawText || !summary) throw new Error('raw_text and summary are required.');
        let dueAt = null;
        if (input.due_at_local) dueAt = phoenixLocalToIso(input.due_at_local);
        // Link to the customer/job record only on strong evidence (see noteLinkFor).
        const link = await ops.noteLinkFor({ contact_name: input.contact_name, phone: input.phone, job_id: input.job_id ? String(input.job_id).trim() : null }).catch(() => ({ customer_id: null, booking_id: null, link: { linked: false, reason: 'lookup_failed' } }));
        const noteRow = {
          raw_text: rawText.slice(0, 12000),
          summary: summary.slice(0, 500),
          contact_name: input.contact_name ? String(input.contact_name).trim().slice(0, 200) : null,
          phone: input.phone ? String(input.phone).trim().slice(0, 80) : null,
          email: input.email ? String(input.email).trim().slice(0, 320) : null,
          vehicle: input.vehicle ? String(input.vehicle).trim().slice(0, 300) : null,
          service: input.service ? String(input.service).trim().slice(0, 300) : null,
          quoted_amount: input.quoted_amount != null && Number.isFinite(Number(input.quoted_amount)) ? Number(input.quoted_amount) : null,
          preferred_timing: input.preferred_timing ? String(input.preferred_timing).trim().slice(0, 300) : null,
          action_needed: input.action_needed ? String(input.action_needed).trim().slice(0, 500) : null,
          due_at: dueAt,
          status: 'open',
          source: 'jarvis',
        };
        const ids = { ...(link.customer_id ? { customer_id: link.customer_id } : {}), ...(link.booking_id ? { booking_id: link.booking_id } : {}) };
        let row;
        try {
          row = await sbInsert('jarvis_business_notes', { ...noteRow, ...ids });
        } catch (e) {
          // Link columns not added yet (jarvis_note_links_migration.sql): save the note exactly as before.
          if (!Object.keys(ids).length || !/customer_id|booking_id/.test(String(e.message))) throw e;
          row = await sbInsert('jarvis_business_notes', noteRow);
          link.link = { ...link.link, saved: false, reason: 'link columns not added yet (run jarvis_note_links_migration.sql)' };
        }
        // Same person already has open notes? The new note is the thread's
        // current state; offer to close the older ones (only on the owner's yes).
        // Same person = same linked customer, or the same name when not linked to different customers.
        const key = noteContactKey(row.contact_name);
        const samePerson = n => (row.customer_id && n.customer_id
          ? n.customer_id === row.customer_id
          : !!key && noteContactKey(n.contact_name) === key);
        const earlier = key || row.customer_id
          ? (await sbGet('jarvis_business_notes', { select: '*', status: 'eq.open', order: 'created_at.desc', limit: '200' }).catch(() => []))
            .filter(n => n.id !== row.id && samePerson(n)).slice(0, 10)
          : [];
        return {
          ok: true, verified: true, entity: 'note', id: row.id, note: row, link: link.link,
          ...(earlier.length ? {
            earlier_open_notes: earlier.map(n => ({ id: n.id, created_at: n.created_at, summary: n.summary })),
            owner_question: `${row.contact_name} already has ${earlier.length === 1 ? 'an earlier open note' : `${earlier.length} earlier open notes`} (${earlier.map(n => `"${n.summary}"`).join('; ')}). Close ${earlier.length === 1 ? 'it' : 'them'}?`,
          } : {}),
        };
      }

      case 'list_business_notes': {
        const scope = String(input.scope || 'open').toLowerCase();
        const params = { select: '*', order: 'created_at.desc', limit: String(Math.min(Number(input.limit || 20), 100)) };
        if (scope === 'open') params.status = 'eq.open';
        else if (scope === 'resolved') params.status = 'eq.resolved';
        else if (scope === 'due') {
          params.status = 'eq.open';
          params.due_at = `lte.${new Date().toISOString()}`;
        } else if (scope !== 'all') throw new Error('scope must be open, resolved, due, or all.');
        const rows = await sbGet('jarvis_business_notes', params);
        const q = String(input.query || '').trim().toLowerCase();
        if (!q) return rows;
        return rows.filter(n => [n.summary,n.contact_name,n.phone,n.email,n.vehicle,n.service,n.preferred_timing,n.action_needed,n.raw_text].some(v => String(v || '').toLowerCase().includes(q)));
      }

      case 'resolve_business_note': {
        // Several ids: closing a person's superseded notes after the owner said yes.
        if (Array.isArray(input.note_ids) && !input.note_id) {
          const ids = [...new Set(input.note_ids.map(String))].slice(0, 20);
          if (!ids.length) throw new Error('note_ids is empty.');
          // Ids and counts only in logs — never note contents.
          const log = (step, extra = {}) => console.log(JSON.stringify({ thread_close: step, ...extra }));
          log('thread_close_started');
          log('thread_close_target_count', { count: ids.length });
          const writeErrors = [];
          for (const id of ids) {
            try { await runTool('resolve_business_note', { note_id: id }); } catch (e) { writeErrors.push(`${id}: ${String(e.message).slice(0, 200)}`); }
          }
          log('thread_close_write_status', { attempted: ids.length, write_errors: writeErrors.length });
          // The answer comes from what is persisted now, not from what the writes said.
          const persisted = await sbGet('jarvis_business_notes', { select: 'id,status', id: `in.(${ids.join(',')})` });
          const closed = persisted.filter(n => n.status === 'resolved').map(n => n.id);
          const stillOpen = ids.filter(id => !closed.includes(id));
          log('thread_close_rows_affected', { closed: closed.length, of: ids.length });
          if (!stillOpen.length) {
            log('thread_close_verified', { closed: closed.length });
            return { ok: true, verified: true, entity: 'note', closed: closed.length, of: ids.length, summary: `Closed all ${closed.length} earlier note${closed.length === 1 ? '' : 's'} (verified in the database).` };
          }
          log('thread_close_failed', { closed: closed.length, still_open: stillOpen.length, errors: writeErrors });
          if (closed.length) {
            return { ok: true, partial: true, verified: true, entity: 'note', closed: closed.length, of: ids.length, still_open_ids: stillOpen, summary: `Closed ${closed.length} of ${ids.length} earlier notes; ${stillOpen.length} ${stillOpen.length === 1 ? 'is' : 'are'} still open.` };
          }
          return { ok: false, error: `None of the ${ids.length} earlier notes were closed — they are all still open in the database.`, write_errors: writeErrors };
        }
        const rows = await sbGet('jarvis_business_notes', { select: 'id,summary,status', id: `eq.${encodeURIComponent(input.note_id)}`, limit: '1' });
        const note = rows[0];
        if (!note) throw new Error('No business note found with that id.');
        if (note.status === 'resolved') return { ok: true, already_resolved: true, summary: note.summary };
        const nowIso = new Date().toISOString();
        await ops.patch('jarvis_business_notes', input.note_id, { status: 'resolved', resolved_at: nowIso, updated_at: nowIso });
        return writeResult('note', input.note_id, note, { status: 'resolved' }, { summary: note.summary });
      }

      case 'list_jobs': {
        const params = { select: 'id,fname,lname,vehicle,service,date,time,job_status,status,estimate_amount,invoice_amount,tax_amount,amount_paid,notes,estimate_notes,garage_notes,line_items', order: 'date.desc', limit: String(Math.min(Number(input.limit || 15), 50)) };
        if (input.customer_id) params.customer_id = `eq.${input.customer_id}`;
        const name = cleanSearchText(input.customer_name);
        if (name) {
          const words = name.split(' ');
          params.or = words.length >= 2
            ? `(and(fname.ilike."*${words[0]}*",lname.ilike."*${words.slice(1).join(' ')}*"))`
            : `(fname.ilike."*${name}*",lname.ilike."*${name}*")`;
        }
        if (input.date_from) params.date = `gte.${input.date_from}`;
        if (input.date_to) params['date.2'] = `lte.${input.date_to}`;
        if (input.job_status) params.job_status = `eq.${String(input.job_status).toUpperCase()}`;
        if (input.vehicle) params.vehicle = `ilike.*${cleanSearchText(input.vehicle)}*`;
        if (input.service_keyword) params.service = `ilike.*${cleanSearchText(input.service_keyword)}*`;
        const rows = await sbGet('bookings', params);
        // Keep the card's fields, add a one-line `about` from the real evidence.
        return rows.map(r => {
          const ev = jobEvidence(r);
          const about = ev.scopeOfWork || ev.lineItems.map(li => li.label).join(', ') || ev.bookingRequest.text || ev.bookingRequest.selections.join('; ') || null;
          return {
            id: r.id, fname: r.fname, lname: r.lname, vehicle: r.vehicle, service: r.service, date: r.date, time: r.time,
            job_status: r.job_status, ...ev.money, // estimateTotal/invoiceTotal include tax; *_Subtotal are pre-tax
            about: about ? about.slice(0, 240) : null,
          };
        });
      }

      case 'reschedule_job': {
        // Dates are Arizona calendar dates (YYYY-MM-DD); times are stored as
        // shown ("11:00 AM", "13:00" or "TBD"). A real date clears date_tbd,
        // same as saving the job with a date in the dashboard.
        const fields = {};
        if (input.date) {
          if (!isValidYmd(input.date)) throw new Error('Date must be a real YYYY-MM-DD date.');
          fields.date = input.date;
          fields.date_tbd = false;
        }
        if (input.time) {
          if (!isValidApptTime(input.time)) throw new Error('Time must look like "11:00 AM", "13:00", or "TBD".');
          fields.time = String(input.time).trim();
        }
        if (!Object.keys(fields).length) throw new Error('Need a date or time to reschedule to.');
        const rows = await sbGet('bookings', { select: 'id,fname,lname,date,time,date_tbd,job_status,status', id: `eq.${input.job_id}`, limit: '1' });
        const job = rows[0];
        if (!job) throw new Error('No job found with that id.');
        if (['PAID', 'CANCELLED'].includes(job.job_status) || String(job.status || '').toLowerCase() === 'cancelled') {
          throw new Error(`This job is ${job.job_status || job.status}; rescheduling it would rewrite history. Change it in the dashboard if that's really intended.`);
        }
        await ops.patch('bookings', input.job_id, fields);
        return writeResult('booking', input.job_id, job, fields, { customer: `${job.fname || ''} ${job.lname || ''}`.trim() });
      }

      case 'pricing_history': {
        // Match the keyword against the category AND the scope of work, since
        // many real jobs are filed under "other".
        const kw = cleanSearchText(input.service_keyword);
        if (!kw) throw new Error('service_keyword is required.');
        const params = { select: 'vehicle,service,estimate_amount,invoice_amount,job_status,estimate_notes', or: `(service.ilike."*${kw}*",estimate_notes.ilike."*${kw}*")`, job_status: 'neq.CANCELLED', order: 'created_at.desc', limit: '20' };
        if (input.vehicle) params.vehicle = `ilike.*${cleanSearchText(input.vehicle)}*`;
        const jobs = await sbGet('bookings', params);
        const amounts = jobs.map(j => Number(j.invoice_amount ?? j.estimate_amount ?? 0)).filter(n => n > 0);
        return {
          count: jobs.length,
          priceRange: amounts.length ? { min: money(Math.min(...amounts)), max: money(Math.max(...amounts)), avg: money(amounts.reduce((a, b) => a + b, 0) / amounts.length) } : null,
          samples: jobs.slice(0, 5).map(j => ({ vehicle: j.vehicle, price: money(j.invoice_amount ?? j.estimate_amount), scope: j.estimate_notes ? String(j.estimate_notes).slice(0, 160) : null })),
          note: 'Prices are pre-tax invoice amounts (estimate if never invoiced).',
        };
      }

      case 'get_tax_rate': {
        const rows = await sbGet('business_settings', { select: '*', id: 'eq.default', limit: '1' });
        const s = rows[0] || {};
        const pay = ownerPaySettings(s);
        return { taxRatePct: s.tax_rate != null ? Number(s.tax_rate) * 100 : null, monthlyOverhead: money(pay.monthlyOverhead), stripeFeePct: pay.stripeFeePct * 100, ownerTaxReservePct: pay.taxReservePct * 100 };
      }

      case 'add_marketing_spend': {
        const amount = Number(input.amount);
        if (!isValidYmd(input.date)) throw new Error('Date must be YYYY-MM-DD.');
        if (!Number.isFinite(amount) || amount < 0) throw new Error('Amount must be a non-negative number.');
        const row = await sbInsert('marketing_spend', { date: input.date, channel: String(input.channel || 'other').toLowerCase(), amount });
        return { ok: true, verified: true, entity: 'marketing_spend', id: row.id, date: row.date, channel: row.channel, amount: row.amount };
      }

      case 'log_call': {
        const direction = ['inbound', 'outbound'].includes(input.direction) ? input.direction : 'inbound';
        const row = await sbInsert('calls', { phone: String(input.phone || '').slice(0, 40), direction, outcome: String(input.outcome || 'other').slice(0, 40), notes: input.notes ? String(input.notes).slice(0, 4000) : null });
        return { ok: true, verified: true, entity: 'call', id: row.id, phone: row.phone, outcome: row.outcome };
      }

      case 'list_calls': {
        const params = { select: '*', order: 'created_at.desc', limit: String(input.limit || 15) };
        if (input.outcome) params.outcome = `eq.${input.outcome}`;
        return await sbGet('calls', params);
      }

      case 'list_marketing_spend': {
        const params = { select: '*', order: 'date.desc', limit: String(input.limit || 20) };
        if (input.channel) params.channel = `eq.${input.channel}`;
        return await sbGet('marketing_spend', params);
      }

      case 'search_customers': {
        // Same people resolution as get_customer_context, shaped for the card.
        const found = await ops.findPeople({ query: input.query });
        return found.people.map(p => ({ id: p.key, fname: p.name, lname: '', phone: p.phone, email: p.email, vehicle: p.vehicles[0] || null, vin: p.vin, foundIn: p.sources, jobCount: p.jobCount }));
      }

      case 'update_job_status': {
        const status = String(input.job_status || '').toUpperCase();
        if (status === 'PAID') throw new Error("Don't use update_job_status for PAID — use mark_job_paid so the actual payment gets recorded, not just the label.");
        if (status === 'CANCELLED') throw new Error('Use cancel_job to cancel — it sets both status fields exactly like the admin button.');
        if (!SETTABLE_JOB_STATUSES.includes(status)) throw new Error(`Job status must be one of: ${SETTABLE_JOB_STATUSES.join(', ')}.`);
        const rows = await sbGet('bookings', { select: 'id,job_status,status', id: `eq.${input.job_id}`, limit: '1' });
        if (!rows[0]) throw new Error('No job found with that id.');
        if (rows[0].job_status === 'PAID') throw new Error('This job is PAID; changing its status would pull it out of revenue. Do that in the dashboard if intended.');
        if (rows[0].job_status === 'CANCELLED') throw new Error('This job is cancelled; use reopen_job first.');
        await ops.patch('bookings', input.job_id, { job_status: status });
        return writeResult('booking', input.job_id, rows[0], { job_status: status });
      }

      case 'mark_job_paid':
        // Same append-and-reconcile rule as the dashboard (shared/business-rules.js planPayment).
        return await ops.recordPayment({
          job_id: input.job_id, amount: input.amount, method: input.method || 'Other',
          stripe_transaction_id: input.stripe_transaction_id || '', note: input.note || '', confirmed: input.confirmed === true,
        });

      case 'get_revenue_summary':
        return await ops.revenueSummary({ period: input.period, include_contributions: input.include_contributions === true });

      case 'compare_revenue_periods':
        return await ops.comparePeriods({ period_a: input.period_a, period_b: input.period_b });

      case 'get_vehicle_jobs':
        return await ops.vehicleJobs({ vehicle: input.vehicle, customer: input.customer });

      case 'get_result_set_details':
        return await ops.resultSetDetails({ type: input.type, ids: input.ids });

      case 'cancel_job':
        return await ops.cancelJob({ job_id: input.job_id, reason: input.reason || '', confirmed: input.confirmed === true });

      case 'reopen_job':
        return await ops.reopenJob({ job_id: input.job_id, confirmed: input.confirmed === true });

      case 'get_owner_pay_summary':
        return await ops.ownerPaySummary({ period: input.period, periodDays: input.periodDays });

      case 'get_seo_overview':
        return await seo().overview({ days: Math.min(Math.max(Number(input.days || 28), 7), 180) });
      case 'get_seo_actions': {
        // Compact for the model; the screen shows the full cards.
        const a = await seo().agent().actions();
        const slim = c => ({ title: c.title, priority: c.priority, score: c.opportunityScore, category: c.category, action: c.action, impact: c.impact, effort: c.effort, confidence: c.confidence, ids: c.ids });
        return { status: a.status, high: a.high.map(slim), medium: a.medium.slice(0, 5).map(slim), low: a.low.length, decisions: a.decisions.map(slim) };
      }
      case 'get_seo_top5_gap':
        return await seo().agent().top5();
      case 'get_seo_opportunities':
        return await seo().opportunities({ status: String(input.status || 'open'), limit: 15 });
      case 'get_local_search_demand':
        return await seo().localDemand({ days: Math.min(Math.max(Number(input.days || 28), 7), 180) });
      case 'get_seo_competitors':
        return await seo().competitors();
      case 'get_seo_rankings':
        { const r = await seo().agent().ranks();
          const maps = r.maps && { checkedOn: r.maps.date, comparedTo: r.maps.comparedTo, inTop3: r.maps.top3, top3Before: r.maps.top3Before, checks: r.maps.checks, averagePosition: r.maps.average, averageBefore: r.maps.averageBefore, cells: r.maps.cells.filter(c => c.area === 'Flagstaff'), googleCategories: r.maps.categories };
          return { summary: r.summary, googleMapsDaily: maps, googleSearch: r.search && { period: r.search.period, totals: r.search.totals, searches: r.search.searches.filter(x => x.core) }, newReviews30d: r.reviews && { ownPlace: r.reviews.ownPlace, of: r.reviews.of, rows: r.reviews.rows.slice(0, 6) } }; }
      case 'get_seo_seasonality':
        return await seo().seasonality();
      case 'get_customer_geography':
        return await seo().customerGeography({});
      case 'get_local_authority':
        return await seo().authority();
      case 'get_seo_connections':
        return await seo().connections();
      case 'check_service_area':
        return { location: input.location, ...isInsideServiceArea(String(input.location || '')) };
      case 'update_seo_recommendation':
        return await seo().updateRecommendation({ id: String(input.id || ''), action: String(input.action || ''), reason: String(input.reason || ''), note: String(input.note || '') });

      case 'show_panel': {
        // Feed panels (functions/_lib/jarvis-feeds.js). The data rides along with
        // the open action so the panel shows exactly what was said.
        const panel = ['brief', 'reviews', 'social', 'mail', 'leads', 'messages'].includes(input.panel) ? input.panel : 'brief';
        const feedArgs = { env, bucket: env.GID_PHOTOS };
        const safeFeed = p => p.catch(e => ({ connected: true, error: e.message }));
        const data = panel === 'brief' ? await loadBrief({ env, ops, sbGet })
          : panel === 'reviews' ? await safeFeed(reviewsFeed(feedArgs))
          : panel === 'social' ? await safeFeed(socialFeed(feedArgs))
          : panel === 'leads' ? { leads: await sbGet('leads', { select: '*', order: 'created_at.desc', limit: '200' }) }
          : panel === 'messages' ? await safeFeed(messengerFeed(feedArgs))
          : await safeFeed(mailFeed(feedArgs));
        const hour = Number(phoenixParts().hour);
        const say = panel === 'brief' ? briefLine(data, hour) : panel === 'reviews' ? reviewsLine(data) : panel === 'social' ? socialLine(data)
          : panel === 'leads' ? leadsLine(data.leads) : panel === 'messages' ? messagesLine(data) : mailLine(data);
        return { panel, say, onScreen: true, __ui: [{ type: 'open', view: { type: panel }, data }] };
      }
      case 'show_jobs': case 'show_revenue': case 'show_calendar': case 'show_job_list': case 'show_customers': case 'control_screen':
        return runScreenTool(name, input, { ops, screen: uiScreen?.screen ?? null, today: phoenixDateString() });

      case 'send_customer_email': {
        if (!input.confirmed) {
          return {
            needs_confirmation: true,
            summary: `Send an email to ${input.to_name || input.to_email} <${input.to_email}> with subject "${input.subject}".`,
          };
        }
        await brevoSend(input.to_email, input.to_name, input.subject, input.body_html);
        return { ok: true, sentTo: input.to_email };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  // ---- Claude agent loop, streamed as NDJSON so the frontend can show
  // ---- live progress (tool_call / tool_result / final) instead of a
  // ---- silent wait followed by one block of text.
  const nowCtx = new Date();
  const todayCtx = nowCtx.toLocaleString('en-US', {
    timeZone: 'America/Phoenix',
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  });
  // Conversation state from the previous turn (record ids, pending
  // confirmation) — see _lib/jarvis-context.js. Web sends it back in the body;
  // Telegram stores it per chat.
  const plan = forceNaturalNoteCapture ? { mode: 'note', keepHistory: true, instruction: '' } : planTurn(latestUserText, priorContext, focusedIntent);
  // Self-contained questions (revenue, briefing…) get only the current message,
  // so an earlier subject can't leak into the answer.
  const historyForTurn = plan.keepHistory ? incomingMessages : incomingMessages.slice(-1);
  let messages = [
    ...historyForTurn.map(m => ({ role: m.role, content: m.content })),
  ];
  const noteCaptureInstruction = forceNaturalNoteCapture
    ? `\n\n[ROUTING: The latest message is an owner operational note, not a status question. You MUST call capture_business_note exactly once using only facts explicitly stated. Do not call get_action_center, get_owner_briefing, list_reminders, or any unrelated tool. After saving, confirm the note briefly and do not invent an appointment/reminder. If the result has owner_question, ask it.]`
    : '';
  const focusInstruction = forceNaturalNoteCapture ? '' : focusedRoutingInstruction(focusedIntent);
  messages[messages.length - 1] = {
    ...messages[messages.length - 1],
    content: `[Today is ${todayCtx}]\n\n${messages[messages.length - 1].content}${noteCaptureInstruction}${focusInstruction}${plan.instruction ? `\n\n[CONTEXT: ${plan.instruction}]` : ''}`,
  };
  const focusedTools = forceNaturalNoteCapture ? null : toolsForFocusedIntent(focusedIntent);
  let toolsForTurn = forceNaturalNoteCapture
    ? TOOLS.filter(t => t.name === 'capture_business_note')
    : (focusedTools && focusedTools.length ? focusedTools : TOOLS);
  if (plan.prefetch && !toolsForTurn.some(t => t.name === plan.prefetch.tool)) {
    toolsForTurn = [...toolsForTurn, ...TOOLS.filter(t => t.name === plan.prefetch.tool)];
  }
  // SEO tools (large) are only offered when the turn could be about SEO:
  // SEO intent/words, an active SEO conversation, or the owner on the SEO page.
  const seoRelevant = focusedIntent === 'seo' || SEO_PATTERN.test(latestUserText) || !!priorContext?.activeSeo || uiScreen?.screen?.pageMode === 'seo';
  if (!seoRelevant) toolsForTurn = toolsForTurn.filter(t => !SEO_TOOLS.has(t.name));
  const fastPathMatch = uiScreen && !forceNaturalNoteCapture && !plan.facet ? matchFastPath(latestUserText, phoenixDateString()) : null;
  if (uiScreen && !forceNaturalNoteCapture) {
    toolsForTurn = [...toolsForTurn.filter(t => !UI_TOOL_NAMES.has(t.name)), ...UI_TOOLS];
    const last = messages[messages.length - 1];
    const screen = uiScreen.screen ? JSON.stringify(uiScreen.screen).slice(0, 3000) : 'nothing open (normal Jarvis screen)';
    messages[messages.length - 1] = { ...last, content: `${last.content}\n\n[SCREEN: ${screen}]\n[${VISUAL_FIRST}]` };
  }
  if (voiceTurn) {
    const last = messages[messages.length - 1];
    const style = fullReadout
      ? 'The owner asked to hear the details: read them plainly, no lists or symbols.'
      : budget.state === 'conscious'
        ? 'Reply in ONE short spoken sentence.'
        : 'Reply in 1-2 short spoken sentences.';
    messages[messages.length - 1] = { ...last, content: `${last.content}\n\n[VOICE: This reply is spoken aloud. ${style} No markdown, lists, URLs or ids; write money as digits ($4,439.02). The screen shows the detail.]` };
  }
  const maxTokens = fullReadout ? 1024 : voiceTurn ? (budget.state === 'conscious' ? 200 : 350) : 1024;


  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  function send(obj) {
    return writer.write(encoder.encode(JSON.stringify(obj) + '\n'));
  }

  // Every tool call this turn, with its outcome — drives the success-claim
  // guard and the context handed to the next turn.
  const turnCalls = [];
  async function execTool(name, input) {
    await send({ type: 'tool_call', tool: name, input });
    try {
      const raw = await runTool(name, input);
      // __ui = workspace actions for the /jarvis page; never shown to the model.
      const isObj = raw && typeof raw === 'object' && !Array.isArray(raw);
      const { __ui: uiActions = [], ...rest } = isObj ? raw : {};
      const result = isObj ? rest : raw;
      turnCalls.push({ name, input, ok: true, result });
      await send({ type: 'tool_result', tool: name, ok: true });
      for (const action of uiActions) await send({ type: 'ui', action });
      if (SEO_FOCUS[name]) await send({ type: 'ui_focus', mode: 'seo', target: SEO_FOCUS[name], tool: name });
      if (PRESENTABLE_TOOLS.has(name) && result && !result.needs_confirmation) {
        await send({ type: 'data', tool: name, payload: result });
      }
      // A one-fact question (diagnosis, mileage, VIN, estimate) only shows the
      // model that fact; the full result still drives the next turn's context.
      return JSON.stringify(plan.facet ? projectForFacet(name, result, plan.facet) : result);
    } catch (e) {
      const error = e.message ?? String(e);
      turnCalls.push({ name, input, ok: false, error, result: { ok: false, error } });
      await send({ type: 'tool_result', tool: name, ok: false, error });
      return JSON.stringify({ ok: false, error });
    }
  }
  let saidCount = 0;
  async function say(sentence) {
    const text = String(sentence || '').trim();
    if (!streamSay || !text) return;
    // Never speak a success claim before a write actually succeeded (guardFinalText).
    if (claimsWriteSuccess(text) && !turnCalls.some(isSuccessfulWrite)) return;
    saidCount += 1;
    await send({ type: 'say', text });
  }
  const usageTotal = {};
  const addTurnUsage = u => {
    for (const [k, v] of Object.entries(u || {})) {
      if (typeof v === 'number') usageTotal[k] = (usageTotal[k] || 0) + v;
      else if (k === 'cache_creation' && v) for (const [kk, vv] of Object.entries(v)) if (typeof vv === 'number') usageTotal[kk] = (usageTotal[kk] || 0) + vv;
    }
  };
  async function recordAnthropicUsage() {
    const usd = anthropicUsd(usageTotal, pricing(env));
    if (usd > 0) await addUsage({ base, headers, provider: 'anthropic', units: (usageTotal.input_tokens || 0) + (usageTotal.output_tokens || 0), usd });
  }

  async function finish(text) {
    const guarded = guardFinalText(text, turnCalls);
    const nextContext = updateContext(priorContext, turnCalls, { intent: focusedIntent, plan });
    await send({ type: 'context', context: nextContext });
    // Trusted UI mode for this turn: SEO only when the turn was about SEO;
    // anything else returns the Command Center to operations.
    const seoTurn = focusedIntent === 'seo' || turnCalls.some(c => c.ok && SEO_FOCUS[c.name]);
    await send({ type: 'ui_mode', mode: seoTurn ? 'seo' : 'ops' });
    await send({ type: 'final', text: guarded.text, ...(guarded.overridden ? { guarded: true } : {}), ...(streamSay ? { spoken: saidCount > 0 && !guarded.overridden } : {}) });
  }

  // Run the agent loop in the background; the streamed response is
  // returned to the client immediately below, independent of this promise.
  (async () => {
    try {
      // Plain "revenue for <period>" / "what's on <day>" / "<name>'s jobs":
      // answered from the data with no Claude call (jarvis-fastpath.js).
      if (fastPathMatch) {
        const result = JSON.parse(await execTool(fastPathMatch.tool, fastPathMatch.input));
        const line = fastLine(fastPathMatch, result, phoenixDateString());
        if (line) { await say(line); await finish(line); return; }
      }
      // Deterministic lookup of the record the message refers to (or the
      // confirmed pending action), run before the model answers.
      if (plan.prefetch) {
        const id = 'prefetch_1';
        const content = await execTool(plan.prefetch.tool, plan.prefetch.input);
        messages.push({ role: 'assistant', content: [{ type: 'tool_use', id, name: plan.prefetch.tool, input: plan.prefetch.input }] });
        messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] });
      }
      // The owner's own shorthand (Hub → Jarvis Vocabulary). Its own uncached block
      // after the cached prompt, so editing it never invalidates the prompt cache.
      const vocabText = vocabularyPrompt(await loadVocabulary(env.GID_PHOTOS));
      const system = [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral', ttl: '1h' } }, ...(vocabText ? [{ type: 'text', text: vocabText }] : [])];
      for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
        const res = await fetch(CLAUDE_API_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': anthropicKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: CLAUDE_MODEL,
            max_tokens: maxTokens,
            // Static instructions + tool list are cached (billed at ~10% on reuse).
            // 1-hour cache: Jarvis is used in bursts through the day, so a 5-minute
            // cache kept expiring and being rewritten (writes cost 2x, reads 0.1x).
            system,
            tools: toolsForTurn,
            messages,
            ...(streamSay ? { stream: true } : {}),
          }),
        });

        if (!res.ok) {
          const detail = await res.text();
          const quota = res.status === 429 || res.status === 402 || /credit|quota|billing/i.test(detail);
          console.warn(`GID_AI_ERROR provider=anthropic status=${res.status} quota=${quota}`);
          await alertFailure(env, { where: 'claude', code: res.status, detail });
          await send({ type: 'error', message: quota ? 'Claude is unavailable right now (Anthropic rate limit or billing). Screen commands still work.' : `Claude API error: ${detail.slice(0, 300)}` });
          break;
        }
        let data;
        if (streamSay) {
          // Speak sentences as they complete, one sentence behind, so text Claude
          // writes before a tool call ("Let me pull that up") is dropped, not spoken.
          const sentences = createSentenceBuffer();
          const pending = [];
          let held = null;
          let toolTurn = false;
          data = await readClaudeStream(res, {
            onText: delta => {
              for (const s of sentences.push(delta)) { if (held != null) pending.push(say(held)); held = s; }
            },
            onToolStart: () => { toolTurn = true; held = null; sentences.flush(); },
          });
          if (!toolTurn) { const rest = sentences.flush(); if (held != null) pending.push(say(held)); pending.push(say(rest)); }
          await Promise.all(pending);
        } else {
          data = await res.json();
        }
        addTurnUsage(data.usage);

        const toolUseBlocks = (data.content || []).filter(b => b.type === 'tool_use');
        const textBlocks = (data.content || []).filter(b => b.type === 'text');

        if (!toolUseBlocks.length || data.stop_reason !== 'tool_use') {
          const replyText = textBlocks.map(b => b.text).join('\n').trim();
          await finish(replyText || "I don't have anything to add.");
          break;
        }

        messages.push({ role: 'assistant', content: data.content });
        const toolResults = [];
        for (const block of toolUseBlocks) {
          const resultContent = await execTool(block.name, block.input || {});
          toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: resultContent });
        }
        messages.push({ role: 'user', content: toolResults });

        if (turn === MAX_TOOL_TURNS - 1) {
          await finish('That took more steps than I could finish in one go — try breaking it into a smaller question.');
        }
      }
    } catch (err) {
      await send({ type: 'error', message: err.message ?? 'Unknown error' });
    } finally {
      await recordAnthropicUsage().catch(() => {});
      await writer.close();
    }
  })();

  return new Response(readable, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
}
