// Live call transcript for /jarvis/phone (owner, 2026-12-13). Josh posts each line as it's said;
// one call is kept (the current or last one) in R2 private/live-call.json, never in the database.
// Tests: tests/live-call.test.js

export const LIVE_CALL_KEY = 'private/live-call.json';
export const MAX_LINES = 300;
export const ROLES = ['caller', 'josh', 'event'];

// A line for this call. A different room starts a new call; the old one is replaced.
export function addLine(state, { room, phone, role, text, at }) {
  const t = String(text || '').trim().slice(0, 1000);
  if (!room || !ROLES.includes(role) || !t) return state;
  const call = state && state.room === room ? state : { room: String(room), phone: String(phone || ''), started: at, ended: null, lines: [] };
  return { ...call, lines: [...call.lines, { role, text: t, at }].slice(-MAX_LINES) };
}

export function endCall(state, { room, at }) {
  return state && state.room === room && !state.ended ? { ...state, ended: at } : state;
}

// The owner tapped Jump in (join) or Listen (listen) on /jarvis/phone: only for the call that's live right now.
export function requestJoin(state, { room, at, kind = 'join' }, now = Date.now()) {
  if (!['join', 'listen'].includes(kind)) return state;
  return state && state.room === room && isLive(state, now) ? { ...state, [kind]: at } : state;
}

// A call that never got its end (Josh's server restarted mid-call) stops showing as live after 20 minutes.
export function isLive(state, now = Date.now()) {
  if (!state || state.ended) return false;
  const last = state.lines.length ? state.lines[state.lines.length - 1].at : state.started;
  return now - new Date(last).getTime() < 20 * 60000;
}
