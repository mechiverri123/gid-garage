// Cloudflare Pages Function — /jarvis/case-study-data (owner only; under /jarvis/* so Access
// protects it, and the Access JWT is verified here too). Backs the Case Studies tool.
// GET  ?action=jobs                      finished jobs with photos, newest first (+ which are published)
// GET  ?action=job&id=                    one job's photos (keys + notes) for the editor
// POST { action: 'draft', id }            AI draft from the job's notes (Haiku, AI budget); { fixed:false } if nothing was fixed
// POST { action: 'blob', data }           one processed photo (base64 webp/jpeg) -> GitHub blob sha
// POST { action: 'publish', jobId, study, photos: [{ path, sha }] }  one commit: photos + data file + sitemap
// POST { action: 'remove', slug }         one commit taking a case study down
// GET  ?action=gallery                    homepage photo picks (shared/garage-gallery.js)
// POST { action: 'gallery-hide', id, hidden }  hide/show one on the homepage
// POST { action: 'gallery-run' }           judge new job photos now (same as the daily run)
// Publishing needs GITHUB_TOKEN (fine-grained: this repo, Contents read/write). The site
// redeploys from the commit, so a published page is live a couple of minutes later.
// Rules: shared/case-study-publish.js. Tests: tests/case-study-publish.test.js
import { verifyAccess } from '../_lib/access-auth.js';
import { readJson, writeJson } from '../_lib/jarvis-feeds.js';
import { readBudget, addUsage, anthropicUsd, pricing } from '../_lib/ai-budget.js';
import { SERVICE_PAGES } from '../../shared/site-pages.js';
import { phoenixToday } from '../../shared/business-rules.js';
import { runGalleryPick, readGallery, saveGallery } from '../_lib/gallery.js';
import { PER_PRESS } from '../../shared/garage-gallery.js';
import {
  CASE_DATA_PATH, SITEMAP_PATH, parseCaseData, caseDataFile, validateCaseStudy, withStudy, withoutStudy,
  sitemapWith, sitemapWithout, draftInput, DRAFT_SYSTEM, parseDraft, monthOf, slugify,
} from '../../shared/case-study-publish.js';

const MODEL = 'claude-haiku-4-5-20251001';
const PUBLISHED_KEY = 'private/case-studies-published.json'; // { jobId: slug }, so a job isn't offered twice
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const photosOf = row => ['job_photos', 'admin_photos'].flatMap(k => { try { const v = typeof row[k] === 'string' ? JSON.parse(row[k]) : row[k]; return Array.isArray(v) ? v : []; } catch { return []; } })
  .filter(p => p?.key && !/\.(mov|mp4|webm)$/i.test(p.key) && !p.key.startsWith('private/'));

export async function handleCaseStudies({ request, env, verify = verifyAccess, fetchImpl = (...a) => fetch(...a), now = new Date() }) {
  const auth = await verify(request, env);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const base = `${env.SUPABASE_URL ?? env.VITE_SUPABASE_URL}/rest/v1`;
  const headers = { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` };
  const bucket = env.GID_PHOTOS;
  const sb = async q => { const r = await fetchImpl(`${base}/bookings?${new URLSearchParams(q)}`, { headers }); if (!r.ok) throw new Error(`Could not load jobs (${r.status}).`); return r.json(); };
  const oneJob = async id => { const [row] = await sb({ select: 'id,date,vehicle,mileage,service,job_status,notes,estimate_notes,line_items,job_photos,admin_photos', id: `eq.${id}`, limit: '1' }); if (!row) throw new Error('No job with that id.'); return row; };

  const repo = env.GITHUB_REPO || 'mechiverri123/gid-garage';
  const branch = env.GITHUB_BRANCH || 'master';
  const gh = async (path, init = {}) => {
    if (!env.GITHUB_TOKEN) throw new Error('Publishing is not set up yet: add GITHUB_TOKEN in Cloudflare Pages settings.');
    const r = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, { ...init, headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: init.raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', 'User-Agent': 'gid-case-studies', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
    if (!r.ok) throw new Error(`GitHub ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return init.raw ? r.text() : r.json();
  };
  // One commit on top of the branch: changed text files plus photo blobs (or deletions).
  const commit = async (message, edit, blobs = []) => {
    const ref = await gh(`/git/ref/heads/${branch}`);
    const head = ref.object.sha;
    const baseTree = (await gh(`/git/commits/${head}`)).tree.sha;
    const [data, sitemap] = await Promise.all([CASE_DATA_PATH, SITEMAP_PATH].map(p => gh(`/contents/${p}?ref=${head}`, { raw: true })));
    const out = edit(parseCaseData(data), sitemap);
    const tree = await gh('/git/trees', { method: 'POST', body: JSON.stringify({ base_tree: baseTree, tree: [
      { path: CASE_DATA_PATH, mode: '100644', type: 'blob', content: caseDataFile(out.list) },
      { path: SITEMAP_PATH, mode: '100644', type: 'blob', content: out.sitemap },
      ...blobs.map(b => ({ path: b.path, mode: '100644', type: 'blob', sha: b.sha })),
    ] }) });
    const c = await gh('/git/commits', { method: 'POST', body: JSON.stringify({ message, tree: tree.sha, parents: [head] }) });
    await gh(`/git/refs/heads/${branch}`, { method: 'PATCH', body: JSON.stringify({ sha: c.sha }) });
    return c.sha;
  };

  try {
    const url = new URL(request.url);
    if (request.method === 'GET') {
      const action = url.searchParams.get('action');
      if (action === 'jobs') {
        const rows = await sb({ select: 'id,date,vehicle,job_status,estimate_notes,job_photos,admin_photos', job_status: 'in.(PAID,COMPLETED,INVOICED)', order: 'date.desc', limit: '200' });
        const published = (await readJson(bucket, PUBLISHED_KEY)) || {};
        return json({ jobs: rows.map(r => ({ id: r.id, date: r.date, vehicle: r.vehicle, photos: photosOf(r).length, about: String(r.estimate_notes || '').replace(/\[External lead\]\s*/g, '').slice(0, 140), published: published[r.id] || null })).filter(j => j.photos) });
      }
      if (action === 'gallery') {
        const st = await readGallery(bucket);
        return json({ photos: st.picked.map(p => ({ id: p.id, caption: p.caption, score: p.score, date: p.date, src: `/garage-photos?id=${p.id}`, preview: `/admin-photo-serve?key=${encodeURIComponent(p.key)}`, hidden: st.hidden.includes(p.key) })), judged: Object.keys(st.judged).length });
      }
      if (action === 'job') {
        const row = await oneJob(url.searchParams.get('id'));
        return json({ id: row.id, date: row.date, vehicle: row.vehicle, photos: photosOf(row).map(p => ({ key: p.key, note: p.note || '' })) });
      }
      return json({ error: 'Unknown action.' }, 400);
    }

    const body = await request.json().catch(() => ({}));
    if (body.action === 'draft') {
      if (!env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set.');
      const row = await oneJob(body.id);
      const photos = photosOf(row);
      const facts = { ...draftInput(row, photos.map(p => p.note || '')), serviceIds: SERVICE_PAGES.map(p => p.serviceId) };
      const budget = await readBudget({ base, headers, env, now, fetchImpl });
      if (budget.state === 'blocked') throw new Error('The monthly AI budget is used up (Settings → Usage).');
      const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODEL, max_tokens: 1200, system: DRAFT_SYSTEM, messages: [{ role: 'user', content: JSON.stringify(facts) }] }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`AI error: ${out?.error?.message || res.status}`);
      await addUsage({ base, headers, provider: 'anthropic', units: (out.usage?.input_tokens || 0) + (out.usage?.output_tokens || 0), usd: anthropicUsd(out.usage || {}, pricing(env)), now, fetchImpl });
      const d = parseDraft((out.content || []).filter(b => b.type === 'text').map(b => b.text).join(''));
      if (!d.fixed) return json({ draft: d });
      const { photoCaptions, fixed, ...rest } = d;
      return json({ draft: { fixed: true, ...rest, month: monthOf(row.date), slug: slugify(`${rest.h1 || row.vehicle}`.replace(':', '')), photoCaptions } });
    }
    if (body.action === 'gallery-hide') {
      const st = await readGallery(bucket);
      const pick = st.picked.find(p => p.id === body.id);
      if (!pick) return json({ error: 'That photo is not in the homepage list.' }, 400);
      st.hidden = body.hidden ? [...new Set([...st.hidden, pick.key])] : st.hidden.filter(k => k !== pick.key);
      await saveGallery(bucket, st);
      return json({ ok: true });
    }
    if (body.action === 'gallery-run') return json(await runGalleryPick({ env, fetchImpl, now, limit: PER_PRESS }));
    if (body.action === 'blob') {
      const data = String(body.data || '');
      if (!/^(UklGR|\/9j\/)/.test(data)) return json({ error: 'Photos must be WebP or JPEG.' }, 400); // RIFF/WebP or JPEG magic
      if (data.length > 1_600_000) return json({ error: 'That photo is too big (max about 1.2 MB).' }, 400);
      const b = await gh('/git/blobs', { method: 'POST', body: JSON.stringify({ content: data, encoding: 'base64' }) });
      return json({ sha: b.sha });
    }
    if (body.action === 'publish') {
      const study = { ...body.study };
      const photos = Array.isArray(body.photos) ? body.photos : [];
      if (photos.some(p => !/^public\/case\/[a-z0-9-]+\.(webp|jpg)$/.test(p.path || '') || !/^[0-9a-f]{40}$/.test(p.sha || ''))) return json({ error: 'Bad photo upload.' }, 400);
      const errors = validateCaseStudy(study, { serviceIds: SERVICE_PAGES.map(p => p.serviceId) });
      if (study.photos?.some(p => !photos.some(u => `/${u.path.replace(/^public\//, '')}` === p.src))) errors.push('A photo is missing its upload.');
      if (errors.length) return json({ error: errors.join(' ') }, 400);
      const ymd = phoenixToday(now);
      const sha = await commit(`Case study: ${study.vehicle} (published from the Case Studies tool)`, (list, sitemap) => ({ list: withStudy(list, study), sitemap: sitemapWith(sitemap, study.slug, ymd) }), photos);
      if (body.jobId) { const map = (await readJson(bucket, PUBLISHED_KEY)) || {}; map[body.jobId] = study.slug; await writeJson(bucket, PUBLISHED_KEY, map); }
      return json({ ok: true, commit: sha, url: `https://gidgarage.com/case-studies/${study.slug}` });
    }
    if (body.action === 'remove') {
      const slug = String(body.slug || '');
      if (!/^[a-z0-9-]+$/.test(slug)) return json({ error: 'Which case study?' }, 400);
      const sha = await commit(`Case study removed: ${slug} (Case Studies tool)`, (list, sitemap) => {
        if (!list.some(c => c.slug === slug)) throw new Error('That case study is not on the site.');
        return { list: withoutStudy(list, slug), sitemap: sitemapWithout(sitemap, slug) };
      });
      const map = (await readJson(bucket, PUBLISHED_KEY)) || {};
      for (const k of Object.keys(map)) if (map[k] === slug) delete map[k];
      await writeJson(bucket, PUBLISHED_KEY, map);
      return json({ ok: true, commit: sha });
    }
    return json({ error: 'Unknown action.' }, 400);
  } catch (e) {
    return json({ error: e.message || String(e) }, 400); // shown to the owner; not a site outage
  }
}

export const onRequest = context => handleCaseStudies(context);
