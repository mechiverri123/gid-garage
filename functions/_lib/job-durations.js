// How long signed jobs will take, so the booking calendar doesn't offer 2 PM
// when a signed 1:30 job is still being worked (owner, 2026-12-30). The AI
// labor-hours estimate (labor-hours.js, budget-governed) runs once per job and
// again only if its scope changes; results live in R2, never the database.
// The proactive worker calls predictDurations every 10 minutes.
// Tests: tests/job-durations.test.js
import { takenFromRows } from '../../shared/booking-slots.js';
import { suggestLaborHours } from './labor-hours.js';

export const DURATIONS_KEY = 'private/job-durations.json';
const PER_RUN = 3;

export async function readDurations(env) {
  try { return (await (await env.GID_PHOTOS?.get(DURATIONS_KEY))?.json()) || {}; } catch { return {}; }
}

// The one "which times are taken" query: website calendar, next-visit page,
// phone receptionist. { 'YYYY-MM-DD': [times] }.
export async function takenByDate({ base, headers, env, from, to }) {
  const [res, durations] = await Promise.all([
    fetch(`${base}/bookings?select=id,date,time,signed_at&date=gte.${from}&date=lte.${to}&status=not.in.(cancelled,pending)`, { headers }),
    readDurations(env),
  ]);
  if (!res.ok) throw new Error(`bookings: ${res.status}`);
  return takenFromRows(await res.json(), durations);
}

const lines = v => { try { const a = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(a) ? a : []; } catch { return []; } };
export const scopeOf = row => [
  ...lines(row.line_items).filter(i => i && !['discount', 'mobile'].includes(i.type) && !/mobile service fee/i.test(i.label || '')).map(i => i.label),
  row.estimate_notes,
].filter(Boolean).join('; ').slice(0, 800) || String(row.service || '');

export async function predictDurations({ env, base, headers, today, suggest = suggestLaborHours }) {
  if (!env.GID_PHOTOS || !env.ANTHROPIC_API_KEY) return { predicted: 0 };
  const res = await fetch(`${base}/bookings?select=id,service,vehicle,vin,line_items,estimate_notes&signed_at=not.is.null&date=gte.${today}&status=not.in.(cancelled,pending)`, { headers });
  if (!res.ok) throw new Error(`bookings: ${res.status}`);
  const rows = await res.json();
  const old = await readDurations(env);
  const next = {};
  for (const r of rows) if (old[r.id]) next[r.id] = old[r.id]; // past jobs drop out
  let predicted = 0;
  for (const r of rows) {
    const scope = scopeOf(r);
    if (!scope || next[r.id]?.scope === scope || predicted >= PER_RUN) continue;
    const s = await suggest({ base, headers, env, vin: r.vin, vehicle: r.vehicle, service: scope });
    next[r.id] = { hours: s.hours, scope, at: new Date().toISOString() };
    predicted++;
  }
  if (predicted || Object.keys(next).length !== Object.keys(old).length) {
    await env.GID_PHOTOS.put(DURATIONS_KEY, JSON.stringify(next), { httpMetadata: { contentType: 'application/json' } });
  }
  return { predicted };
}
