// /garage-photos — PUBLIC. The homepage "From the Garage" photos (shared/garage-gallery.js).
// GET            -> [{ src, caption }]  the current picks (not hidden), cached 10 minutes
// GET ?id=<id>   -> that photo, only if it is a current pick (job photo keys never leave R2)
// GET ?id=&exp=&sig= -> a photo being judged, for the AI only (10-minute signed link, never cached)
import { serveR2 } from './_lib/safe-media.js';
import { readGallery, judgeLinkOk } from './_lib/gallery.js';
import { publicList, servableKey, galleryCopyKey } from '../shared/garage-gallery.js';

export async function onRequestGet({ request, env }) {
  const bucket = env.GID_PHOTOS;
  if (!bucket) return new Response('[]', { headers: { 'Content-Type': 'application/json' } });
  const state = await readGallery(bucket);
  const params = new URL(request.url).searchParams;
  const id = params.get('id');
  if (id && params.has('sig')) {
    if (!/^[a-f0-9]{12}$/.test(id) || !(await judgeLinkOk(env, id, params.get('exp'), params.get('sig')))) return new Response('Not found', { status: 404 });
    return serveR2(bucket, galleryCopyKey(id), request, 'private, no-store');
  }
  if (!id) return new Response(JSON.stringify(publicList(state)), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=600' } });
  if (!/^[a-f0-9]{12}$/.test(id) || !servableKey(state, id)) return new Response('Not found', { status: 404 });
  return serveR2(bucket, galleryCopyKey(id), request, 'public, max-age=86400');
}
