// Cloudflare Pages Function — GET /jarvis/live-call (owner only): the current or last phone call, line by line,
// for the /jarvis/phone page. Under /jarvis/* so Access fronts it (CLAUDE.md §0); the JWT is verified here too.
// Josh writes it through /hooks/receptionist `live`; shared/live-call.js.
import { verifyAccess } from '../_lib/access-auth.js';
import { LIVE_CALL_KEY, isLive, requestJoin } from '../../shared/live-call.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function handleLiveCall({ request, env, verify = verifyAccess }) {
  const auth = await verify(request, env);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const call = env.GID_PHOTOS ? await env.GID_PHOTOS.get(LIVE_CALL_KEY).then(o => o && o.json()).catch(() => null) : null;
  if (request.method === 'POST') {
    // Jump in: Josh sees this within 3 seconds and rings the owner's cell (same as texting "jump in").
    const body = await request.json().catch(() => ({}));
    const next = requestJoin(call, { room: String(body.room || ''), at: new Date().toISOString(), kind: body.kind === 'listen' ? 'listen' : 'join' });
    if (next === call) return json({ error: 'That call is no longer live.' }, 409);
    await env.GID_PHOTOS.put(LIVE_CALL_KEY, JSON.stringify(next), { httpMetadata: { contentType: 'application/json' } });
    return json({ ok: true, call: next, live: true });
  }
  return json({ call, live: isLive(call) });
}

export const onRequestGet = ctx => handleLiveCall(ctx);
export const onRequestPost = ctx => handleLiveCall(ctx);
