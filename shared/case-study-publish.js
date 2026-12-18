// Case Studies tool (/jarvis/case-studies, owner 2026-12-18): turn a finished job into a
// public case study, preview it, and publish it as a commit (the site redeploys from git).
// Pure rules here; the server is functions/jarvis/case-study-data.js, the screen
// src/caseStudies/CaseStudyStudio.tsx. Tests: tests/case-study-publish.test.js
//
// Owner rules (2026-12-18): only jobs where something was actually fixed; no screenshots
// or photos of text; photos the right way up; no customer details anywhere.

export const CASE_DATA_PATH = 'shared/case-studies-data.js';
export const SITEMAP_PATH = 'public/sitemap.xml';
export const SITE = 'https://gidgarage.com';
const HEADER = '// Published case studies (real jobs). The Case Studies tool (/jarvis/case-studies) rewrites this\n// file when the owner publishes or removes one; keep it plain JSON inside the array.\n// Rules: shared/case-study-publish.js. Tests: tests/site-pages.test.js, tests/case-study-publish.test.js\nexport const CASE_STUDY_DATA = ';
const FIELDS = ['slug', 'serviceId', 'month', 'vehicle', 'mileage', 'title', 'description', 'h1', 'complaint', 'diagnosis', 'repair', 'outcome', 'lesson', 'photos'];
const TEXT = ['month', 'vehicle', 'title', 'description', 'h1', 'complaint', 'diagnosis', 'repair', 'outcome', 'lesson'];
// Phone numbers (other than ours), emails, booking ids, street addresses, VINs.
const PRIVATE = /\d{3}[-. )]{0,2}\d{3}[-. ]?\d{4}|@[a-z0-9-]+\.|GID-\d+|\b\d{2,6}\s+[A-Za-z0-9 .]{2,30}\b(St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd|Way|Ct|Court|Pl|Loop|Trl|Trail|Cir)\b\.?|\b[A-HJ-NPR-Z0-9]{17}\b/i;

export const parseCaseData = text => {
  const s = String(text || '');
  return JSON.parse(s.slice(s.indexOf('['), s.lastIndexOf(']') + 1));
};
export const caseDataFile = list => `${HEADER}${JSON.stringify(list.map(c => Object.fromEntries(FIELDS.map(k => [k, c[k] ?? null]))), null, 2)};\n`;

export const slugify = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90).replace(/-+$/, '');

// Everything wrong with a study, in plain words ([] = ok to publish).
export function validateCaseStudy(cs, { serviceIds = [] } = {}) {
  const e = [];
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(cs?.slug || '') || cs.slug.length > 90) e.push('The page address (slug) must be lowercase words joined by dashes.');
  if (!serviceIds.includes(cs?.serviceId)) e.push('Pick which service page it belongs on.');
  for (const k of TEXT) if (!String(cs?.[k] || '').trim()) e.push(`"${k}" is empty.`);
  if (String(cs?.title || '').length > 70 || !/Flagstaff/.test(cs?.title || '')) e.push('The title must be 70 characters or less and include "Flagstaff".');
  if (String(cs?.description || '').length > 170) e.push('The description must be 170 characters or less.');
  if (!Array.isArray(cs?.photos) || !cs.photos.length) e.push('Add at least one photo.');
  else if (cs.photos.length > 10) e.push('Use 10 photos at most.');
  for (const p of cs?.photos || []) {
    if (!/^\/case\/[a-z0-9-]+\.(webp|jpg)$/.test(p?.src || '')) e.push(`Bad photo path: ${p?.src}`);
    if (!String(p?.alt || '').trim()) e.push('Every photo needs a caption.');
  }
  const text = JSON.stringify(Object.fromEntries(FIELDS.filter(k => k !== 'photos').map(k => [k, cs?.[k]]))) + JSON.stringify((cs?.photos || []).map(p => p.alt));
  if (PRIVATE.test(text.replace(/480-757-0476/g, ''))) e.push('It contains something private (a phone number, email, address, VIN or booking id). Take it out.');
  return e;
}

// New list with the study added (or replaced when the slug already exists).
export const withStudy = (list, cs) => (list.some(c => c.slug === cs.slug) ? list.map(c => (c.slug === cs.slug ? cs : c)) : [...list, cs]);
export const withoutStudy = (list, slug) => list.filter(c => c.slug !== slug);

const loc = slug => `${SITE}/case-studies/${slug}`;
export function sitemapWith(xml, slug, ymd) {
  const line = `  <url><loc>${loc(slug)}</loc><lastmod>${ymd}</lastmod></url>\n`;
  let s = sitemapWithout(xml, slug);
  const last = s.lastIndexOf('/case-studies/');
  const at = last >= 0 ? s.indexOf('\n', last) + 1 : s.lastIndexOf('</urlset>');
  s = s.slice(0, at) + line + s.slice(at);
  return s.replace(/(<loc>https:\/\/gidgarage\.com\/case-studies<\/loc><lastmod>)[^<]*/, `$1${ymd}`);
}
export const sitemapWithout = (xml, slug) => String(xml).split('\n').filter(l => !l.includes(`<loc>${loc(slug)}</loc>`)).join('\n');

// Looks like a phone screenshot or a picture of text: PNG, or a very tall frame.
export const looksLikeScreenshot = ({ key = '', width = 0, height = 0 } = {}) => /\.png$/i.test(key) || (width && height && Math.max(width, height) / Math.min(width, height) >= 1.9);

// The facts the AI drafts from: the work, never the customer.
export function draftInput(row, photoNotes = []) {
  const scrub = s => String(s || '').replace(/Address:[^|\n]*/gi, '').replace(PRIVATE, '[removed]').replace(/\[External lead\]\s*/g, '').trim();
  let lines = [];
  try { lines = (typeof row.line_items === 'string' ? JSON.parse(row.line_items) : row.line_items || []).map(l => l.label).filter(Boolean); } catch { lines = []; }
  return {
    date: row.date || null, vehicle: row.vehicle || null, mileage: row.mileage || null,
    customerRequest: scrub(row.notes), workNotes: scrub(row.estimate_notes),
    lineItems: lines.filter(l => !/fee|discount|tax|deposit|credit|due/i.test(l)),
    photoNotes: photoNotes.map(scrub).filter(Boolean),
  };
}

export const DRAFT_SYSTEM = [
  'You turn one real mobile-mechanic job into a short public case study for the GID Garage website (Flagstaff, AZ).',
  'Use ONLY the facts given. Never invent symptoms, causes, readings, parts, prices or customer statements. No prices at all. No customer names or places.',
  'If nothing was actually repaired or replaced (diagnosis only, nothing wrong, customer declined, job unfinished), return {"fixed": false, "why": "..."} and nothing else.',
  'Otherwise return one JSON object, no markdown: {"fixed": true, "serviceId", "vehicle", "mileage", "title", "description", "h1", "complaint", "diagnosis", "repair", "outcome", "lesson", "photoCaptions"}.',
  'serviceId: one of the given ids (brakes, oil, diag, suspension, battery, ppi, audio, repair; "repair" for general repairs).',
  'vehicle: year make model and engine if known, e.g. "2006 Toyota 4Runner 4.0L V6". mileage: "about 125,000 miles" rounded, or null.',
  'title: under 60 characters, then " | GID Garage Flagstaff" (total 70 or less). description: one sentence, 170 characters or less.',
  'h1: "<year make model>: <the problem in a few words>". complaint, diagnosis, repair, outcome: 1 to 3 plain sentences each. lesson: one or two sentences a car owner can use.',
  'Plain, calm, confident wording. No hype, no exclamation marks, no em dashes.',
  'photoCaptions: one short caption per photo note, same order (what the photo shows).',
].join('\n');

// The model's reply -> a draft, or { fixed: false, why }.
export function parseDraft(text) {
  const s = String(text || '');
  const j = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  if (j.fixed === false) return { fixed: false, why: String(j.why || 'Nothing was repaired on this job.') };
  return { fixed: true, ...Object.fromEntries(['serviceId', 'vehicle', 'mileage', 'title', 'description', 'h1', 'complaint', 'diagnosis', 'repair', 'outcome', 'lesson'].map(k => [k, j[k] ?? null])), photoCaptions: Array.isArray(j.photoCaptions) ? j.photoCaptions.map(String) : [] };
}

export const monthOf = ymd => {
  const [y, m] = String(ymd || '').split('-').map(Number);
  return y && m ? `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1]} ${y}` : '';
};
