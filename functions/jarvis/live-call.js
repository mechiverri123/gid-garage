// Cloudflare Pages Function — GET /jarvis/live-call (owner only): the current or last phone call, line by line,
// for the /jarvis/phone page. Under /jarvis/* so Access fronts it (CLAUDE.md §0); the JWT is verified here too.
// Josh writes it through /hooks/receptionist `live`; shared/live-call.js.
import { verifyAccess } from '../_lib/access-auth.js';
import { LIVE_CALL_KEY, isLive } from '../../shared/live-call.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function handleLiveCall({ request, env, verify = verifyAccess }) {
  const auth = await verify(request, env);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const call = env.GID_PHOTOS ? await env.GID_PHOTOS.get(LIVE_CALL_KEY).then(o => o && o.json()).catch(() => null) : null;
  return json({ call, live: isLive(call) });
}

export const onRequestGet = ctx => handleLiveCall(ctx);
