// Outside-world monitors for the SEO sync (functions/_lib/seo/sync.js runs them
// like any provider, on their cadence):
//   search_news    daily   Google Search Status Dashboard (core/spam/ranking
//                          updates), Google Search Central blog, Bing Webmaster blog
//   indexnow       weekly  tells Bing / IndexNow engines about the site's pages
//                          (Bing's index feeds ChatGPT search and Copilot)
//   ai_visibility  weekly  asks an AI assistant (Claude + live web search) the
//                          questions local customers ask, records whether GID
//                          Garage is named and who is
// State lives in R2 (GID_PHOTOS, private/) so no new tables are needed.
// Tests: tests/seo-monitors.test.js

import { ProviderError } from './google-auth.js';
import { readJson, writeJson } from '../jarvis-feeds.js';
import { anthropicUsd, pricing, budgetMonth } from '../ai-budget.js';
import { textSearch } from '../google-maps.js';
import { PLACES } from '../../../shared/seo/service-area.js';
import { CORE_SEARCHES } from '../../../shared/seo/agent.js';
import { phoenixYmd } from '../../../shared/business-metrics.js';

export const NEWS_KEY = 'private/seo-search-news.json';
export const AI_KEY = 'private/seo-ai-visibility.json';
export const INDEXNOW_KEY = '5f1c3a9e7b2d4c8f9a6e1b3d7c2f8a4e'; // public by design: served at /<key>.txt
const SITE = 'https://gidgarage.com';

// ---- search engine news -------------------------------------------------------------------

const decode = s => String(s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
export function parseRss(xml = '', source) {
  return [...String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => {
    const tag = t => decode(m[1].match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1]);
    const date = new Date(tag('pubDate'));
    return { id: `${source}:${tag('guid') || tag('link')}`, source, title: tag('title'), url: tag('link'), date: Number.isFinite(date.getTime()) ? date.toISOString() : null, summary: tag('description').slice(0, 280) };
  }).filter(i => i.title && i.url);
}

// Google Search Status Dashboard incidents: ranking updates and serving issues.
export function parseIncidents(json = []) {
  return (Array.isArray(json) ? json : []).map(i => ({
    id: `google_status:${i.id}`, source: 'google_status', title: i.external_desc, date: i.begin, end: i.end || null,
    url: `https://status.search.google.com/incidents/${i.id}`,
    summary: decode(i.most_recent_update?.text || '').slice(0, 280),
    kind: /core update/i.test(i.external_desc) ? 'core_update' : /spam update/i.test(i.external_desc) ? 'spam_update' : /update/i.test(i.external_desc) ? 'ranking_update' : 'incident',
  }));
}

// How much an item matters to a local mobile-mechanic site.
const LOCAL = /\b(local|business profile|maps|review|near me)\b/i;
const AI = /\b(ai|llm|gemini|copilot|chatgpt|ai overviews?|ai mode)\b/i;
const RANKING = /\b(core update|spam update|ranking|helpful content|algorithm)\b/i;
const TECH = /\b(search console|structured data|crawl|index|javascript|sitemap|core web vitals|page experience)\b/i;
export function relevance(item) {
  const t = `${item.title} ${item.summary}`;
  if (item.kind && item.kind !== 'incident') return { level: 'high', why: 'Google ranking update — positions can move for every site while it rolls out.' };
  if (LOCAL.test(t)) return { level: 'high', why: 'Local search / Business Profile change.' };
  if (AI.test(t)) return { level: 'medium', why: 'AI search change — affects how assistants find and cite local businesses.' };
  if (RANKING.test(t)) return { level: 'medium', why: 'Ranking-related guidance.' };
  if (TECH.test(t)) return { level: 'low', why: 'Technical SEO / tooling change.' };
  return { level: 'info', why: 'General news.' };
}

export function mergeNews(stored = [], fresh = [], now = new Date()) {
  const byId = new Map(stored.map(i => [i.id, i]));
  const added = [];
  for (const f of fresh) {
    const cur = byId.get(f.id);
    if (!cur) { const n = { ...f, ...relevanceFields(f), firstSeen: now.toISOString() }; byId.set(f.id, n); added.push(n); }
    else byId.set(f.id, { ...cur, ...f, ...relevanceFields(f), firstSeen: cur.firstSeen }); // updates (e.g. an update's end date)
  }
  const items = [...byId.values()].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 150);
  return { items, added };
}
const relevanceFields = f => { const r = relevance(f); return { relevance: r.level, why: r.why }; };

// Google ranking updates rolling out now (no end date yet).
export const ongoingUpdates = (items = []) => items.filter(i => i.source === 'google_status' && i.kind && i.kind !== 'incident' && !i.end);

export const searchNews = {
  id: 'search_news', label: 'Search engine updates (Google status, Google & Bing blogs)', category: 'research', env: [], docs: 'monitors', snapshot: true,
  status(env) { return env.GID_PHOTOS ? { status: 'connected', missing: [], note: 'Free public feeds, checked daily.' } : { status: 'not_configured', missing: ['GID_PHOTOS (R2 binding)'], note: 'Needs the R2 bucket to remember what it has seen.' }; },
  async sync(ctx) {
    const get = async (url, as) => { const r = await ctx.fetch(url, { headers: { 'User-Agent': 'GID-Garage-SEO-Monitor/1.0' } }); if (!r.ok) throw new ProviderError('error', `${url}: HTTP ${r.status}`); return as === 'json' ? r.json() : r.text(); };
    const results = await Promise.allSettled([
      get('https://status.search.google.com/incidents.json', 'json').then(parseIncidents),
      get('https://developers.google.com/search/blog/feed.xml').then(x => parseRss(x, 'google_blog')),
      get('https://blogs.bing.com/webmaster/feed').then(x => parseRss(x, 'bing_blog').slice(0, 20)),
    ]);
    const fresh = results.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
    if (!fresh.length) throw new ProviderError('error', 'No search news feed could be read.');
    const stored = (await readJson(ctx.env.GID_PHOTOS, NEWS_KEY))?.items || [];
    const { items, added } = mergeNews(stored, fresh, ctx.now);
    await writeJson(ctx.env.GID_PHOTOS, NEWS_KEY, { checkedAt: new Date(ctx.now).toISOString(), items });
    const failed = results.filter(r => r.status === 'rejected').length;
    return { rows: added.length, detail: `${added.length} new item${added.length === 1 ? '' : 's'}${ongoingUpdates(items).length ? `; Google update rolling out: ${ongoingUpdates(items).map(i => i.title).join(', ')}` : ''}${failed ? ` (${failed} feed failed)` : ''}` };
  },
};

// ---- IndexNow -----------------------------------------------------------------------------------

export const indexNow = {
  id: 'indexnow', label: 'IndexNow (Bing, Yandex, Seznam — feeds ChatGPT search & Copilot)', category: 'search', env: [], docs: 'monitors', snapshot: true,
  status(env) { return env.GID_PHOTOS ? { status: 'connected', missing: [], note: 'Weekly: submits the sitemap pages. Google does not use IndexNow (use Search Console there).' } : { status: 'not_configured', missing: ['GID_PHOTOS (R2 binding)'], note: 'Records each submission in R2.' }; },
  async sync(ctx) {
    const sm = await ctx.fetch(`${SITE}/sitemap.xml`);
    if (!sm.ok) throw new ProviderError('error', `sitemap: HTTP ${sm.status}`);
    // Newest first (by <lastmod>), so a small daily quota goes to the pages that changed.
    const entries = [...(await sm.text()).matchAll(/<url>([\s\S]*?)<\/url>/g)].map(m => ({ loc: m[1].match(/<loc>\s*([^<\s]+)/)?.[1], mod: m[1].match(/<lastmod>\s*([^<\s]+)/)?.[1] || '' })).filter(e => e.loc);
    const urlList = entries.sort((a, b) => b.mod.localeCompare(a.mod)).map(e => e.loc).slice(0, 500);
    const submit = url => ctx.fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: 'gidgarage.com', key: INDEXNOW_KEY, keyLocation: `${SITE}/${INDEXNOW_KEY}.txt`, urlList }),
    });
    let res = await submit('https://api.indexnow.org/indexnow');
    // The shared endpoint rate-limits Cloudflare's IPs (429); Bing's own endpoint shares submissions with the rest.
    if (res.status !== 200 && res.status !== 202) res = await submit('https://www.bing.com/indexnow');
    // Both rate-limit Cloudflare's shared IPs (429 every week since 2026-12-12; the same request from
    // a home connection gets 200). Bing Webmaster's own API is keyed, not IP-limited: up to its daily quota.
    let via = 'IndexNow';
    if (res.status !== 200 && res.status !== 202 && ctx.env.BING_WEBMASTER_API_KEY && ctx.env.BING_SITE_URL) {
      const api = m => `https://ssl.bing.com/webmaster/api.svc/json/${m}?apikey=${ctx.env.BING_WEBMASTER_API_KEY}`;
      const q = await ctx.fetch(`${api('GetUrlSubmissionQuota')}&siteUrl=${encodeURIComponent(ctx.env.BING_SITE_URL)}`);
      const daily = q.ok ? Number((await q.json().catch(() => ({})))?.d?.DailyQuota) || 0 : 0;
      if (daily > 0) {
        const some = urlList.slice(0, daily);
        res = await ctx.fetch(api('SubmitUrlBatch'), { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ siteUrl: ctx.env.BING_SITE_URL, urlList: some }) });
        if (res.ok) { urlList.length = some.length; via = 'Bing Webmaster API'; }
      }
    }
    // 200 = accepted, 202 = accepted pending key check.
    if (res.status !== 200 && res.status !== 202) throw new ProviderError('error', `IndexNow: HTTP ${res.status}`);
    await writeJson(ctx.env.GID_PHOTOS, 'private/seo-indexnow.json', { at: new Date(ctx.now).toISOString(), status: res.status, urls: urlList });
    return { rows: urlList.length, detail: `${urlList.length} pages submitted via ${via} (HTTP ${res.status})` };
  },
};

// ---- AI visibility --------------------------------------------------------------------------------

export const AI_QUESTIONS = [
  'What is the best mobile mechanic in Flagstaff, Arizona?',
  'I need my brakes done at my house in Flagstaff AZ. Who should I call?',
  'Who does mobile oil changes in Flagstaff, Arizona?',
];

// Read one answer: is GID named, at what position among businesses, who else, was gidgarage.com cited.
export function readAnswer(content = []) {
  const text = content.filter(b => b.type === 'text').map(b => b.text).join('');
  const cited = content.flatMap(b => (b.type === 'text' ? (b.citations || []).map(c => c.url) : []))
    .concat(content.flatMap(b => (b.type === 'web_search_tool_result' && Array.isArray(b.content) ? b.content.map(r => r.url) : [])));
  const json = text.match(/BUSINESSES:\s*(\[[\s\S]*?\])/)?.[1];
  let businesses = [];
  try { businesses = JSON.parse(json || '[]').map(String).slice(0, 10); } catch { /* model skipped the list */ }
  const answer = text.replace(/BUSINESSES:[\s\S]*$/, '').trim();
  const isGid = s => /\bgid\s*garage\b/i.test(s);
  const rank = businesses.findIndex(isGid);
  return {
    mentioned: isGid(answer) || rank >= 0, rank: rank >= 0 ? rank + 1 : null, businesses,
    gidCited: cited.some(u => /gidgarage\.com/i.test(String(u))), sources: [...new Set(cited.map(u => { try { return new URL(u).hostname; } catch { return null; } }).filter(Boolean))].slice(0, 12),
    answer: answer.slice(0, 1200),
  };
}

// One Claude Haiku call with live web search near Flagstaff; usage is summed into `usage`.
export async function claudeSearch(ctx, usage, { prompt, system, maxUses = 1, maxTokens = 700 }, info = {}) {
  const res = await ctx.fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': ctx.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001', max_tokens: maxTokens,
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: maxUses, user_location: { type: 'approximate', city: 'Flagstaff', region: 'Arizona', country: 'US', timezone: 'America/Phoenix' } }],
      ...(system ? { system } : {}),
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ProviderError(res.status === 401 ? 'needs_authorization' : 'error', `Anthropic: HTTP ${res.status} ${body.error?.message || ''}`.trim());
  for (const [k, v] of Object.entries(body.usage || {})) {
    if (typeof v === 'number') usage[k] = (usage[k] || 0) + v;
    else if (k === 'server_tool_use') usage.web_search_requests = (usage.web_search_requests || 0) + Number(v?.web_search_requests || 0);
  }
  info.stopReason = body.stop_reason || null;
  return body.content || [];
}

// Cost into the shared Jarvis AI budget (web searches are $10 per 1,000).
export async function recordSearchCost(ctx, usage, fallbackSearches) {
  const searches = Number(usage.web_search_requests || 0) || fallbackSearches;
  const usd = anthropicUsd(usage, pricing(ctx.env)) + searches * 0.01;
  await ctx.store.rpc('jarvis_add_usage', { p_month: budgetMonth(new Date(ctx.now)), p_provider: 'anthropic', p_units: (usage.input_tokens || 0) + (usage.output_tokens || 0), p_usd: usd }).catch(() => {});
  return usd;
}

// URLs of the pages a search returned (the search results, not the model's prose).
export const searchResultUrls = (content = []) => content.flatMap(b => (b.type === 'web_search_tool_result' && Array.isArray(b.content) ? b.content.map(r => r.url).filter(Boolean) : []));

export const aiVisibility = {
  id: 'ai_visibility', label: 'AI assistant answers (Claude + web search)', category: 'research', env: ['ANTHROPIC_API_KEY'], docs: 'monitors', snapshot: true,
  status(env) {
    if (!env.GID_PHOTOS) return { status: 'not_configured', missing: ['GID_PHOTOS (R2 binding)'], note: '' };
    return env.ANTHROPIC_API_KEY ? { status: 'connected', missing: [], note: `Weekly, ${AI_QUESTIONS.length} questions (~$0.05/week incl. web search).` } : { status: 'not_configured', missing: ['ANTHROPIC_API_KEY'], note: '' };
  },
  async sync(ctx) {
    const results = []; const usage = {};
    for (const q of AI_QUESTIONS) {
      const content = await claudeSearch(ctx, usage, {
        maxUses: 2, maxTokens: 700, prompt: q,
        system: 'Answer the way a helpful assistant answers a local customer: search the web, then recommend specific businesses briefly. After the answer, on its own line, write BUSINESSES: followed by a JSON array of the business names you recommended, in order.',
      });
      results.push({ question: q, ...readAnswer(content) });
    }
    const usd = await recordSearchCost(ctx, usage, results.length * 2);
    const history = (await readJson(ctx.env.GID_PHOTOS, AI_KEY))?.runs || [];
    const run = { at: new Date(ctx.now).toISOString(), model: 'claude-haiku-4-5 + web search', results };
    await writeJson(ctx.env.GID_PHOTOS, AI_KEY, { runs: [run, ...history].slice(0, 26) });
    const hits = results.filter(r => r.mentioned).length;
    return { rows: results.length, detail: `GID Garage named in ${hits} of ${results.length} answers ($${usd.toFixed(3)})` };
  },
};

// ---- Google Maps position (daily) -----------------------------------------------------------------
// Google's own Places search (the official API, never a scrape) run from each town
// for every tracked search: GID's place in the list. Very close to the Maps app for
// that search there, not identical (Maps also weighs each searcher's history).
// ID + name only keeps each search in the Places "Pro" free tier (36 a day).
export const RANK_AREAS = ['Flagstaff', 'Doney Park', 'Kachina Village', 'Munds Park', 'Bellemont', 'Sedona'];
export const rankChecks = () => CORE_SEARCHES.flatMap(keyword => RANK_AREAS.map(name => ({ keyword, ...PLACES.find(p => p.name === name) })));
const isGid = (r, placeId) => (placeId && r.place_id === placeId) || /\bgid garage\b/i.test(r.name || '');
export const placeIn = (results, placeId) => { const i = results.findIndex(r => isGid(r, placeId)); return i < 0 ? null : i + 1; };

export const mapsRank = {
  id: 'maps_rank', label: 'Google Maps position (every tracked search from 6 towns, daily)', category: 'local', env: ['GOOGLE_PLACES_API_KEY'], optionalEnv: ['GOOGLE_PLACE_ID'], docs: 'monitors', snapshot: true,
  status(env) { return env.GOOGLE_PLACES_API_KEY ? { status: 'connected', missing: [], note: `Daily, ${rankChecks().length} Google Places searches (free tier).` } : { status: 'not_configured', missing: ['GOOGLE_PLACES_API_KEY'], note: '' }; },
  async sync(ctx) {
    const all = rankChecks();
    const offset = ctx.batch?.offset ?? 0;
    const slice = all.slice(offset, offset + (ctx.batch?.limit ?? all.length));
    const end = offset + slice.length;
    const placeId = ctx.env.GOOGLE_PLACE_ID;
    const rows = await Promise.all(slice.map(async c => {
      const results = await textSearch(ctx.env.GOOGLE_PLACES_API_KEY, c.keyword, { lat: c.lat, lng: c.lng, radius: 8000, fields: 'places.id,places.displayName,places.primaryTypeDisplayName' }, ctx.fetch)
        .catch(e => { throw new ProviderError(e.denied ? 'needs_authorization' : 'error', `Places: ${e.message}`); });
      const rank = placeIn(results, placeId);
      return {
        keyword: c.keyword, area_name: c.name, lat: c.lat, lng: c.lng, observed_on: phoenixYmd(ctx.now), rank, in_local_pack: rank != null && rank <= 3,
        // Top 3 rivals with their main Google category, plus GID's own ({you:true}) to compare.
        competitors: [...results.filter(r => !isGid(r, placeId)).slice(0, 3).map(r => ({ name: r.name, category: r.category || null })),
          ...results.filter(r => isGid(r, placeId)).slice(0, 1).map(r => ({ name: r.name, category: r.category || null, you: true }))], method: 'api', note: 'Automatic: Google Places search from this town',
      };
    }));
    await ctx.store.insert('seo_rank_observations', rows);
    const part = end < all.length || offset ? ` (${offset + 1}-${end} of ${all.length})` : '';
    return { rows: rows.length, detail: `${rows.length} searches checked${part}: top 3 in ${rows.filter(r => r.in_local_pack).length}, shown in ${rows.filter(r => r.rank != null).length}`, next: end < all.length ? end : null };
  },
};

export const MONITOR_PROVIDERS = [searchNews, indexNow, aiVisibility, mapsRank];
