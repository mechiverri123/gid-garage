// Homepage "From the Garage" photos, picked automatically from finished jobs (owner, 2026-12-18).
// A daily job (functions/_lib/gallery.js, run by /seo-sync as the "gallery_pick" monitor) asks
// Claude Haiku to judge each new job photo: only sharp, well-lit, upright shots of the work or
// parts, and never a face, plate, VIN, screen, paper, house or anything with text. Picked photos
// are served by the public /garage-photos route, and the homepage rotates through them.
// The owner can hide any of them from /jarvis/case-studies. Tests: tests/garage-gallery.test.js

export const GALLERY_KEY = 'private/gallery/state.json';
export const MAX_PICKED = 40;      // newest kept on the homepage pool
export const MIN_SCORE = 7;        // out of 10
export const MAX_BYTES = 1_500_000; // bigger files are old full-size uploads: too slow for the homepage
export const PER_RUN = 6;          // photos judged per daily run (cost ~0.2¢ each)
export const PER_PRESS = 12;       // "Pick new photos now" (runs outside the daily request budget)

export const emptyState = () => ({ judged: {}, picked: [], hidden: [] });
// JPEG only: job photos are JPEGs; PNGs are usually screenshots.
export const isPhotoKey = k => typeof k === 'string' && /\.jpe?g$/i.test(k) && !k.startsWith('private/') && !k.startsWith('gallery/');
export const galleryCopyKey = id => `gallery/${id}.jpg`;

// Every job photo key not judged yet, newest job first.
export function candidates(jobs, state) {
  const seen = new Set();
  const out = [];
  for (const j of jobs) {
    for (const col of ['job_photos', 'admin_photos']) {
      let list = j[col];
      if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }
      for (const p of Array.isArray(list) ? list : []) {
        const key = p?.key;
        if (!isPhotoKey(key) || seen.has(key) || state.judged[key]) continue;
        seen.add(key);
        out.push({ key, date: j.date || null, note: String(p.note || '').slice(0, 120) });
      }
    }
  }
  return out;
}

// Camera data can carry GPS (a customer's home) or a "rotate me" flag. The homepage copy
// drops every metadata block (APP1 EXIF/XMP, APP13 IPTC, comments); pixels are untouched.
// Returns { bytes, orientation } or null if it isn't a JPEG we can read.
export function cleanJpeg(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const keep = [b.subarray(0, 2)];
  let i = 2, orientation = 1;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xda) { keep.push(b.subarray(i)); break; } // start of scan: the image data follows
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) return null;
    const seg = b.subarray(i, i + 2 + len);
    if (m === 0xe1) orientation = exifOrientation(seg.subarray(4)) || orientation;
    if (m !== 0xe1 && m !== 0xed && m !== 0xfe) keep.push(seg);
    i += 2 + len;
  }
  if (i + 4 > b.length) return null;
  const out = new Uint8Array(keep.reduce((n, s) => n + s.length, 0));
  let o = 0; for (const s of keep) { out.set(s, o); o += s.length; }
  return { bytes: out, orientation };
}
function exifOrientation(p) {
  if (!(p[0] === 0x45 && p[1] === 0x78 && p[2] === 0x69 && p[3] === 0x66)) return null;
  const t = p.subarray(6), le = t[0] === 0x49;
  const u16 = k => (le ? t[k] | (t[k + 1] << 8) : (t[k] << 8) | t[k + 1]);
  const u32 = k => (le ? (t[k] | (t[k + 1] << 8) | (t[k + 2] << 16) | (t[k + 3] << 24)) >>> 0 : ((t[k] << 24) | (t[k + 1] << 16) | (t[k + 2] << 8) | t[k + 3]) >>> 0);
  const ifd = u32(4);
  if (ifd + 2 > t.length) return null;
  for (let e = 0, n = u16(ifd); e < n; e++) { const at = ifd + 2 + e * 12; if (at + 12 > t.length) break; if (u16(at) === 0x0112) return u16(at + 8); }
  return null;
}

export const JUDGE_SYSTEM = [
  "You pick photos for the homepage of GID Garage, a mobile mechanic in Flagstaff, AZ. Judge ONE photo from a real job.",
  'Reject (ok:false) if ANY of these are visible or likely: a person\'s face; a license plate; a VIN sticker or VIN plate; any readable paper, receipt, invoice, label close-up or screen (phone, scan tool, dashboard display); a house, house number, street sign or other location clue; a screenshot; the photo is blurry, dark, sideways or upside down; it is mostly ground, sky or an unrelated object; nothing about car repair is clear.',
  'Accept a clear, sharp, well-lit, upright photo whose obvious subject is the vehicle or the work on it: the repair, a part (old vs new), the engine bay, brakes, suspension, or the vehicle itself (outside or inside) as long as nothing personal shows.',
  'For a whole-vehicle shot, the license plate must be absent, cropped out or fully unreadable, and the background must not show a house number, street sign, mailbox, people or anything that tells where it is.',
  'Score 1-10 for how good it would look on a professional homepage (10 = crisp, well framed, interesting).',
  'Caption: 2 to 6 plain words naming what is shown, e.g. "New front brake pads", "Old vs new strut", "Pickup ready to go". No customer details.',
  'Reply with JSON only: {"ok": true|false, "score": 1-10, "caption": "...", "why": "short reason"}',
].join('\n');

export function parseJudge(text) {
  const s = String(text || '');
  try {
    const j = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
    const score = Math.max(0, Math.min(10, Number(j.score) || 0));
    return { ok: j.ok === true && score >= MIN_SCORE, score, caption: String(j.caption || '').replace(/[<>]/g, '').trim().slice(0, 60), why: String(j.why || '').slice(0, 120) };
  } catch { return { ok: false, score: 0, caption: '', why: 'unreadable verdict' }; }
}

// Add a judged photo; keep the newest MAX_PICKED picks.
export function withVerdict(state, c, verdict, { id, at }) {
  const judged = { ...state.judged, [c.key]: { ok: verdict.ok, score: verdict.score, why: verdict.why, at } };
  let picked = state.picked;
  if (verdict.ok && verdict.caption) {
    picked = [{ id, key: c.key, caption: verdict.caption, score: verdict.score, date: c.date, at }, ...picked.filter(p => p.key !== c.key)]
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || b.score - a.score)
      .slice(0, MAX_PICKED);
  }
  return { ...state, judged, picked };
}

// What the homepage gets: picks that aren't hidden, served by id (no job ids in the URL).
export const publicList = state => state.picked.filter(p => !state.hidden.includes(p.key)).map(p => ({ src: `/garage-photos?id=${p.id}`, caption: p.caption }));
export const servableKey = (state, id) => state.picked.find(p => p.id === id && !state.hidden.includes(p.key))?.key || null;
