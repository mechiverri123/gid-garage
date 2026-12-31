/**
 * google-reviews — Cloudflare Pages Function (public, GET)
 * Serves GID Garage's live Google rating + reviews to the homepage widget.
 *
 * Caches the result in the GID_PHOTOS R2 bucket (same one backups/photos use)
 * under cache/google-reviews.json, refreshing at most once every 6 hours —
 * this keeps it fast, avoids hammering the Places API, and stays well within
 * free-tier quota even with real site traffic.
 *
 * Setup required (Cloudflare Pages → Settings → Environment variables):
 *   - GOOGLE_PLACES_API_KEY  — from Google Cloud Console: enable "Places API (New)"
 *     (and "Routes API" for mileage), create an API key, restrict it to those APIs.
 *   - GOOGLE_PLACE_ID        — GID Garage's Place ID. Look it up for free at
 *     https://developers.google.com/maps/documentation/places/web-service/place-id
 *     (search "GID Garage" + your address, copy the Place ID it shows you).
 *
 * Google's API only ever returns up to 5 reviews (their ToS caps it, not a
 * limitation of this code), sorted by "most relevant."
 */

import { placeDetails } from './_lib/google-maps.js';

const CACHE_KEY = 'cache/google-reviews.json';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

async function fetchFromGoogle(env) {
  const apiKey = env.GOOGLE_PLACES_API_KEY;
  const placeId = env.GOOGLE_PLACE_ID;
  if (!apiKey || !placeId) return null;

  const result = await placeDetails(apiKey, placeId, ['name', 'rating', 'user_ratings_total', 'reviews']);
  return {
    fetchedAt: new Date().toISOString(),
    rating: result.rating ?? null,
    totalReviews: result.user_ratings_total ?? null,
    reviews: (result.reviews || []).slice(0, 5).map(r => ({
      author: r.author_name,
      authorPhoto: r.profile_photo_url ?? null,
      rating: r.rating,
      relativeTime: r.relative_time_description,
      text: r.text,
    })),
  };
}

// Test links (<branch>.gid-garage.pages.dev) have no Google key, so they read
// these public reviews from the live site; only those origins get CORS.
const PREVIEW_ORIGIN = /^https:\/\/[a-z0-9-]+\.gid-garage\.pages\.dev$/;

// "6 new in the last 30 days": today's count minus the weekly SEO snapshot
// (seo_review_snapshots, subject own) from 30+ days ago. Recency matters more to
// people than a perfect score (BrightLocal 2026). null if there's no history.
export async function recentGain(env, total, now = Date.now(), fetchImpl = fetch) {
  const url = env.SUPABASE_URL ?? env.VITE_SUPABASE_URL, key = env.SUPABASE_SERVICE_KEY;
  if (!url || !key || total == null) return null;
  try {
    const cutoff = new Date(now - 30 * 86400000).toISOString();
    const r = await fetchImpl(`${url}/rest/v1/seo_review_snapshots?select=review_count&subject=eq.own&captured_at=lte.${cutoff}&review_count=not.is.null&order=captured_at.desc&limit=1`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    const base = r.ok ? (await r.json())[0]?.review_count : null;
    return base == null ? null : Math.max(0, Number(total) - Number(base));
  } catch { return null; }
}

export async function onRequestGet({ env, request }) {
  const bucket = env.GID_PHOTOS;
  const origin = request?.headers?.get('Origin') || '';
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=1800', Vary: 'Origin',
    ...(PREVIEW_ORIGIN.test(origin) ? { 'Access-Control-Allow-Origin': origin } : {}) };

  let cached = null;
  if (bucket) {
    try {
      const obj = await bucket.get(CACHE_KEY);
      if (obj) cached = JSON.parse(await obj.text());
    } catch { /* treat as no cache */ }
  }

  let fetchError = null;
  const isStale = !cached || (Date.now() - new Date(cached.fetchedAt).getTime() > CACHE_TTL_MS);
  if (isStale) {
    try {
      const fresh = await fetchFromGoogle(env);
      if (fresh) {
        fresh.newLast30 = await recentGain(env, fresh.totalReviews);
        cached = fresh;
        if (bucket) await bucket.put(CACHE_KEY, JSON.stringify(fresh), { httpMetadata: { contentType: 'application/json' } });
      } else {
        const k = env.GOOGLE_PLACES_API_KEY, p = env.GOOGLE_PLACE_ID;
        fetchError = `apiKey: present=${!!k} length=${(k||'').length} | placeId: present=${!!p} length=${(p||'').length} value="${p||''}"`;
      }
    } catch (err) {
      console.error('google-reviews fetch failed:', err.message);
      fetchError = err.message;
      // Fall through and serve the stale cache (if any) rather than nothing
    }
  }

  if (!cached) {
    return new Response(JSON.stringify({ configured: false, error: fetchError }), { status: 200, headers });
  }
  return new Response(JSON.stringify({ configured: true, ...cached }), { status: 200, headers });
}
