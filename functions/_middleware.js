// Wraps every function on the site: an answer of 500 or worse (or a crash)
// also messages the owner with the error. It never changes the response.
// public/_routes.json keeps static pages out of here; every new function needs
// a line there (tests/alerts.test.js checks).
import { alertFailure } from './_lib/alerts.js';

export async function onRequest({ request, env, next, waitUntil }) {
  const where = new URL(request.url).pathname.replace(/^\/|\/$/g, '');
  let res;
  try { res = await next(); } catch (e) {
    waitUntil(alertFailure(env, { where, code: 'CRASH', detail: e?.message || String(e) }));
    throw e;
  }
  if (res.status >= 500) {
    const copy = res.clone();
    waitUntil((async () => {
      const text = await copy.text().catch(() => '');
      let detail = text;
      try { const j = JSON.parse(text); detail = j.error || j.errors?.join('; ') || text; } catch { /* plain text */ }
      await alertFailure(env, { where, code: res.status, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
    })());
  }
  return res;
}
