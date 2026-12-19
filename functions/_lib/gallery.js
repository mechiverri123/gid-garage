// Daily homepage photo picker (rules: shared/garage-gallery.js). Reads finished jobs' photos
// from R2, asks Claude Haiku to judge a few new ones per run, and saves the picks in R2.
// Read-only toward bookings. Budget-governed (Jarvis AI budget).
import { readBudget, addUsage, anthropicUsd, pricing } from './ai-budget.js';
import { readJson, writeJson } from './jarvis-feeds.js';
import { GALLERY_KEY, PER_RUN, MAX_BYTES, emptyState, candidates, cleanJpeg, galleryCopyKey, JUDGE_SYSTEM, parseJudge, withVerdict } from '../../shared/garage-gallery.js';

const MODEL = 'claude-haiku-4-5-20251001';
const SITE = 'https://gidgarage.com';
const LINK_MS = 10 * 60 * 1000;

// The AI fetches the cleaned copy itself through a 10-minute signed link, so this worker
// never base64-encodes a photo. Encoding 6 photos in JS cost ~260 ms of CPU per run and,
// running hourly in the every-minute worker, got the whole site held strictly to the free
// plan's 10 ms limit (cron calls failing, 2026-12-18).
async function hmac(env, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(`gallery-judge:${env.SUPABASE_SERVICE_KEY}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)))].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function judgeLink(env, id, now = Date.now()) {
  const exp = now + LINK_MS;
  return `${SITE}/garage-photos?id=${id}&exp=${exp}&sig=${await hmac(env, `${id}.${exp}`)}`;
}
export async function judgeLinkOk(env, id, exp, sig, now = Date.now()) {
  if (!env.SUPABASE_SERVICE_KEY || !/^\d{13}$/.test(String(exp)) || Number(exp) < now || Number(exp) > now + LINK_MS) return false;
  const want = await hmac(env, `${id}.${exp}`);
  return typeof sig === 'string' && sig.length === want.length && [...want].every((ch, i) => ch === sig[i]);
}

export async function runGalleryPick({ env, fetchImpl = (...a) => fetch(...a), now = new Date(), limit = PER_RUN }) {
  const bucket = env.GID_PHOTOS;
  if (!bucket) throw new Error('GID_PHOTOS is not bound.');
  if (!env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set.');
  const base = `${env.SUPABASE_URL ?? env.VITE_SUPABASE_URL}/rest/v1`;
  const headers = { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` };
  // Recent jobs at any stage except cancelled (photos are R2 keys listed on the bookings rows).
  const q = new URLSearchParams({ select: 'id,date,status,job_status,job_photos,admin_photos', order: 'date.desc', limit: '150' });
  const res = await fetchImpl(`${base}/bookings?${q}`, { headers });
  if (!res.ok) throw new Error(`Could not load jobs (${res.status}).`);
  let state = { ...emptyState(), ...((await readJson(bucket, GALLERY_KEY)) || {}) };
  const jobs = (await res.json()).filter(j => j.job_status !== 'CANCELLED' && String(j.status || '').toLowerCase() !== 'cancelled');
  const todo = candidates(jobs, state);
  const budget = await readBudget({ base, headers, env, now, fetchImpl });
  if (budget.state === 'blocked') return { judged: 0, picked: 0, left: todo.length, detail: 'AI budget used up' };
  let judged = 0, picked = 0;
  for (const c of todo) {
    if (judged >= limit) break;
    const at = now.toISOString();
    const obj = await bucket.get(c.key);
    if (!obj) { state = withVerdict(state, c, { ok: false, score: 0, why: 'missing' }, { at }); continue; }
    if (obj.size > MAX_BYTES) { await obj.arrayBuffer().catch(() => {}); state = withVerdict(state, c, { ok: false, score: 0, why: 'full-size original' }, { at }); continue; }
    const clean = cleanJpeg(await obj.arrayBuffer());
    if (!clean) { state = withVerdict(state, c, { ok: false, score: 0, why: 'not a readable JPEG' }, { at }); continue; }
    // A "rotate me" flag would be lost with the camera data, and the photo would show sideways.
    if (clean.orientation !== 1) { state = withVerdict(state, c, { ok: false, score: 0, why: 'stored sideways' }, { at }); continue; }
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    // The homepage serves this cleaned copy (no camera data), never the job photo itself.
    await bucket.put(galleryCopyKey(id), clean.bytes, { httpMetadata: { contentType: 'image/jpeg' } });
    const r = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: 150, system: JUDGE_SYSTEM, messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'url', url: await judgeLink(env, id, now.getTime()) } },
        { type: 'text', text: c.note ? `Mechanic's note on this photo: ${c.note}` : 'Judge this photo.' },
      ] }] }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { await bucket.delete(galleryCopyKey(id)).catch(() => {}); throw new Error(`AI error: ${body?.error?.message || r.status}`); }
    await addUsage({ base, headers, provider: 'anthropic', units: (body.usage?.input_tokens || 0) + (body.usage?.output_tokens || 0), usd: anthropicUsd(body.usage || {}, pricing(env)), now, fetchImpl });
    const v = parseJudge((body.content || []).filter(b => b.type === 'text').map(b => b.text).join(''));
    if (!v.ok) await bucket.delete(galleryCopyKey(id)).catch(() => {});
    state = withVerdict(state, c, v, { id, at });
    judged++; if (v.ok) picked++;
  }
  await writeJson(bucket, GALLERY_KEY, state);
  return { judged, picked, left: Math.max(0, todo.length - judged), total: state.picked.length, detail: `${judged} photos judged, ${picked} picked, ${state.picked.length} on the homepage` };
}

export const readGallery = async bucket => ({ ...emptyState(), ...((await readJson(bucket, GALLERY_KEY)) || {}) });
export const saveGallery = (bucket, state) => writeJson(bucket, GALLERY_KEY, state);
