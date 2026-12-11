// POST /hooks/page-error — a page crashed in someone's browser (src/reportError.ts).
// Public, so it's kept harmless: same-site only, 200 characters, links removed, at most 5 a day.
import { alertFailure } from '../_lib/alerts.js';
import { readJson, writeJson } from '../_lib/jarvis-feeds.js';

const KEY = 'private/page-errors.json';

export async function onRequestPost({ request, env }) {
  const done = new Response(null, { status: 204 });
  if (request.headers.get('Origin') !== new URL(request.url).origin) return done;
  const text = await request.text();
  let b = null;
  if (text.length < 2000) try { b = JSON.parse(text); } catch { /* ignored */ }
  if (!b?.message) return done;
  const day = Math.floor(Date.now() / 86400000);
  const seen = await readJson(env.GID_PHOTOS, KEY);
  const count = seen?.day === day ? seen.count : 0;
  if (count >= 5) return done;
  const page = String(b.page || '').replace(/[^a-z/-]/gi, '').slice(0, 40);
  if (await alertFailure(env, { where: 'page', detail: `${page} ${String(b.message).slice(0, 200)}` })) await writeJson(env.GID_PHOTOS, KEY, { day, count: count + 1 });
  return done;
}
