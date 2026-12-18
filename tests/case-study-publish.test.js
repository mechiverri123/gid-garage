import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseCaseData, caseDataFile, validateCaseStudy, withStudy, withoutStudy, sitemapWith, sitemapWithout,
  looksLikeScreenshot, draftInput, parseDraft, slugify, monthOf,
} from '../shared/case-study-publish.js';
import { CASE_STUDY_DATA } from '../shared/case-studies-data.js';
import { SERVICE_PAGES } from '../shared/site-pages.js';

const serviceIds = SERVICE_PAGES.map(p => p.serviceId);
const good = {
  slug: '2010-sample-sedan-power-steering-line', serviceId: 'repair', month: 'November 2026', vehicle: '2009 Cadillac DTS', mileage: 'about 125,000 miles',
  title: '2009 Cadillac DTS Power Steering Line | GID Garage Flagstaff', description: 'A cut power steering line, replaced on site.', h1: '2009 Cadillac DTS: Power Steering Line',
  complaint: 'c', diagnosis: 'd', repair: 'r', outcome: 'o', lesson: 'l', photos: [{ src: '/case/dts-line.webp', alt: 'New line' }],
};

test('data file round-trips, and the tool would rewrite it byte for byte', () => {
  const text = readFileSync(new URL('../shared/case-studies-data.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual(parseCaseData(text), CASE_STUDY_DATA);
  assert.equal(caseDataFile(CASE_STUDY_DATA), text);
});

test('every published case study passes the publish checks', () => {
  for (const c of CASE_STUDY_DATA) assert.deepEqual(validateCaseStudy(c, { serviceIds }), [], c.slug);
});

test('publish checks: private details, title, service, photos', () => {
  assert.deepEqual(validateCaseStudy(good, { serviceIds }), []);
  const bad = patch => validateCaseStudy({ ...good, ...patch }, { serviceIds }).join(' ');
  assert.match(bad({ complaint: 'Call Dana at 928-555-0100' }), /private/);
  assert.match(bad({ outcome: 'Done at 1234 N Fort Valley Rd' }), /private/);
  assert.match(bad({ diagnosis: 'VIN 5NPD84LF0JH357894' }), /private/);
  assert.match(bad({ lesson: 'Job GID-1795799756268' }), /private/);
  assert.match(bad({ title: 'No town in this one' }), /Flagstaff/);
  assert.match(bad({ serviceId: 'tires' }), /service page/);
  assert.match(bad({ photos: [] }), /photo/);
  assert.match(bad({ photos: [{ src: 'https://evil.example/x.png', alt: 'x' }] }), /Bad photo path/);
  assert.match(bad({ slug: 'Bad Slug' }), /slug/);
  assert.doesNotMatch(bad({ outcome: 'Call us at 480-757-0476.' }), /private/); // our own number is fine
});

test('adding, replacing and removing; sitemap kept in step', () => {
  const list = withStudy(CASE_STUDY_DATA, good);
  assert.equal(list.length, CASE_STUDY_DATA.length + 1);
  assert.equal(withStudy(list, { ...good, h1: 'changed' }).length, list.length);
  assert.equal(withoutStudy(list, good.slug).length, CASE_STUDY_DATA.length);
  const xml = readFileSync(new URL('../public/sitemap.xml', import.meta.url), 'utf8');
  const added = sitemapWith(xml, good.slug, '2026-12-19');
  assert.match(added, /<loc>https:\/\/gidgarage.com\/case-studies\/2010-sample-sedan-power-steering-line<\/loc><lastmod>2026-12-19<\/lastmod>/);
  assert.match(added, /<loc>https:\/\/gidgarage.com\/case-studies<\/loc><lastmod>2026-12-19</);
  assert.ok(added.indexOf(good.slug) < added.indexOf('/privacy'), 'goes with the other case studies');
  assert.equal(sitemapWith(added, good.slug, '2026-12-19').split(good.slug).length, 2, 'never listed twice');
  assert.doesNotMatch(sitemapWithout(added, good.slug), new RegExp(good.slug));
});

test('screenshots are flagged; the AI never sees the address, phone or prices', () => {
  assert.ok(looksLikeScreenshot({ key: 'customer/x/IMG_1.PNG' }));
  assert.ok(looksLikeScreenshot({ key: 'a.jpg', width: 1179, height: 2556 }));
  assert.ok(!looksLikeScreenshot({ key: 'a.jpg', width: 900, height: 1200 }));
  const input = draftInput({
    date: '2026-11-16', vehicle: '2009 Cadillac DTS', mileage: '125534', notes: 'Address: 12 Pine St, Flagstaff | Call 928-555-0100',
    estimate_notes: '[External lead] Line cut on heat shield.', line_items: JSON.stringify([{ label: 'Mobile Service Fee', amount: 25 }, { label: 'Power Steering Line', amount: 180 }]),
  }, ['Old vs new line']);
  const text = JSON.stringify(input);
  assert.doesNotMatch(text, /Pine|555-0100|180|Mobile Service Fee|External lead/);
  assert.deepEqual(input.lineItems, ['Power Steering Line']);
  assert.equal(input.workNotes, 'Line cut on heat shield.');
});

test('AI reply: a draft, or "nothing was fixed"', () => {
  assert.deepEqual(parseDraft('```json\n{"fixed": false, "why": "Diagnosis only"}\n```'), { fixed: false, why: 'Diagnosis only' });
  const d = parseDraft('{"fixed": true, "serviceId": "repair", "title": "T | GID Garage Flagstaff", "photoCaptions": ["a", "b"]}');
  assert.equal(d.fixed, true); assert.equal(d.serviceId, 'repair'); assert.deepEqual(d.photoCaptions, ['a', 'b']); assert.equal(d.lesson, null);
  assert.equal(slugify('2009 Cadillac DTS: Power Steering Line!'), '2009-cadillac-dts-power-steering-line');
  assert.equal(monthOf('2026-11-16'), 'November 2026');
});

test('publish: one commit with the photo, the data file and the sitemap; refused without the token', async () => {
  const { handleCaseStudies } = await import('../functions/jarvis/case-study-data.js');
  const data = readFileSync(new URL('../shared/case-studies-data.js', import.meta.url), 'utf8');
  const xml = readFileSync(new URL('../public/sitemap.xml', import.meta.url), 'utf8');
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    const ok = b => new Response(typeof b === 'string' ? b : JSON.stringify(b));
    if (url.endsWith('/git/ref/heads/master')) return ok({ object: { sha: 'head' } });
    if (url.endsWith('/git/commits/head')) return ok({ tree: { sha: 'base' } });
    if (url.includes('/contents/shared/case-studies-data.js')) return ok(data);
    if (url.includes('/contents/public/sitemap.xml')) return ok(xml);
    if (url.endsWith('/git/trees')) return ok({ sha: 'tree' });
    if (url.endsWith('/git/commits')) return ok({ sha: 'newcommit' });
    if (url.endsWith('/git/refs/heads/master')) return ok({});
    throw new Error(`unexpected ${url}`);
  };
  const store = new Map();
  const bucket = { get: async k => (store.has(k) ? { json: async () => JSON.parse(store.get(k)) } : null), put: async (k, v) => store.set(k, v) };
  const sha = 'a'.repeat(40);
  const req = body => new Request('https://gidgarage.com/jarvis/case-study-data', { method: 'POST', body: JSON.stringify(body) });
  const body = { action: 'publish', jobId: 'GID-1', study: { ...good, photos: [{ src: `/case/${good.slug}-1.webp`, alt: 'New line' }] }, photos: [{ path: `public/case/${good.slug}-1.webp`, sha }] };
  const env = { GITHUB_TOKEN: 't', GID_PHOTOS: bucket, SUPABASE_URL: 'https://x' };
  const res = await handleCaseStudies({ request: req(body), env, verify: async () => ({ ok: true }), fetchImpl });
  assert.equal(res.status, 200, await res.clone().text());
  const tree = calls.find(c => c.url.endsWith('/git/trees')).body.tree;
  assert.deepEqual(tree.map(t => t.path), ['shared/case-studies-data.js', 'public/sitemap.xml', `public/case/${good.slug}-1.webp`]);
  assert.equal(parseCaseData(tree[0].content).at(-1).slug, good.slug);
  assert.match(tree[1].content, new RegExp(good.slug));
  assert.equal(calls.find(c => c.url.endsWith('/git/refs/heads/master') && c.method === 'PATCH').body.sha, 'newcommit');
  assert.equal(JSON.parse(store.get('private/case-studies-published.json'))['GID-1'], good.slug);

  const leaky = await handleCaseStudies({ request: req({ ...body, study: { ...body.study, outcome: 'Call 928-555-0100' } }), env, verify: async () => ({ ok: true }), fetchImpl });
  assert.equal(leaky.status, 400);
  const noToken = await handleCaseStudies({ request: req(body), env: { ...env, GITHUB_TOKEN: '' }, verify: async () => ({ ok: true }), fetchImpl });
  assert.match((await noToken.json()).error, /GITHUB_TOKEN/);
  const denied = await handleCaseStudies({ request: req(body), env, verify: async () => ({ ok: false, status: 403, error: 'no' }), fetchImpl });
  assert.equal(denied.status, 403);
});
