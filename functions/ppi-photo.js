// /ppi-photo?id=PPI-…&key=bookings/PPI-…/…[&full=1] — PUBLIC (customer inspection report).
// PPI photos are stored under bookings/ (admin-only via /admin-photo-serve), so customers
// couldn't load any of them. This serves a photo ONLY if that exact key is listed on that
// inspection's checklist. Without full=1 it serves the small copy (small/<key>, 1600px,
// made once for the photos uploaded before 2026-12-18; new uploads are already
// shrunk on the phone, see shrinkForUpload in src/JobOps.tsx) when there is one, for weak signal.
import { serveR2 } from './_lib/safe-media.js';

export async function onRequestGet({ request, env, fetchImpl = (...a) => fetch(...a) }) {
  const url = new URL(request.url);
  const id = url.searchParams.get('id') || '';
  const key = url.searchParams.get('key') || '';
  if (!/^PPI-[\w-]+$/.test(id) || !key.startsWith(`bookings/${id}/`) || key.includes('..')) return new Response('Invalid', { status: 400 });
  const base = `${env.SUPABASE_URL ?? env.VITE_SUPABASE_URL}/rest/v1`;
  const headers = { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` };
  const res = await fetchImpl(`${base}/ppi_inspections?id=eq.${encodeURIComponent(id)}&select=checklist`, { headers });
  if (!res.ok) return new Response('Unavailable', { status: 502 });
  const [row] = await res.json();
  let list = row?.checklist;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }
  const listed = Array.isArray(list) && list.some(it => (it.photos || []).some(p => p?.key === key));
  if (!listed) return new Response('Not found', { status: 404 });
  const bucket = env.GID_PHOTOS;
  if (!bucket) return new Response('R2 bucket not configured', { status: 500 });
  if (url.searchParams.get('full') !== '1' && await bucket.head(`small/${key}`)) return serveR2(bucket, `small/${key}`, request, 'public, max-age=604800');
  return serveR2(bucket, key, request, 'public, max-age=604800');
}
