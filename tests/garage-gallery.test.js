import test from 'node:test';
import assert from 'node:assert/strict';
import { candidates, cleanJpeg, parseJudge, withVerdict, publicList, servableKey, emptyState, MAX_PICKED, GALLERY_KEY } from '../shared/garage-gallery.js';
import { runGalleryPick } from '../functions/_lib/gallery.js';
import { onRequestGet } from '../functions/garage-photos.js';

// A tiny JPEG: SOI, optional EXIF (big-endian TIFF, orientation tag, a fake GPS pointer), JFIF, SOS + data.
const exifSeg = orient => { const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 2, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orient, 0, 0, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]; const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]; return [0xff, 0xe1, 0, body.length + 2, ...body]; };
const jpeg = (orient = 0) => new Uint8Array([0xff, 0xd8, ...(orient ? exifSeg(orient) : []), 0xff, 0xe0, 0, 7, 0x4a, 0x46, 0x49, 0x46, 0, 0xff, 0xda, 0, 2, 9, 9, 9, 0xff, 0xd9]);

test('candidates: job photos only, no videos or private keys, nothing judged twice', () => {
  const jobs = [{ date: '2026-12-10', job_photos: JSON.stringify([{ key: 'customer/GID-1/a.jpg' }, { key: 'customer/GID-1/v.mov' }]), admin_photos: [{ key: 'bookings/GID-1/b.jpg', note: 'new pads' }, { key: 'bookings/GID-1/shot.png' }, { key: 'private/x.jpg' }] }];
  assert.deepEqual(candidates(jobs, emptyState()).map(c => c.key), ['customer/GID-1/a.jpg', 'bookings/GID-1/b.jpg']);
  assert.deepEqual(candidates(jobs, { ...emptyState(), judged: { 'customer/GID-1/a.jpg': {} } }).map(c => c.key), ['bookings/GID-1/b.jpg']);
});

test('verdicts: score floor, caption cleaned, newest kept, hidden never public', () => {
  assert.equal(parseJudge('{"ok":true,"score":6,"caption":"x"}').ok, false, 'below 7 is not picked');
  assert.deepEqual(parseJudge('```json\n{"ok":true,"score":9,"caption":"New <b>pads</b>","why":"sharp"}\n```'), { ok: true, score: 9, caption: 'New bpads/b', why: 'sharp' });
  assert.equal(parseJudge('nonsense').ok, false);
  let st = emptyState();
  for (let i = 0; i < MAX_PICKED + 5; i++) st = withVerdict(st, { key: `k${i}.jpg`, date: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}` }, { ok: true, score: 8, caption: 'Part' }, { id: `${String(i).padStart(12, '0')}`, at: 'now' });
  assert.equal(st.picked.length, MAX_PICKED);
  st.hidden = [st.picked[0].key];
  assert.equal(publicList(st).length, MAX_PICKED - 1);
  assert.equal(servableKey(st, st.picked[0].id), null, 'hidden photo is not served');
  assert.equal(servableKey(st, st.picked[1].id), st.picked[1].key);
  const c = cleanJpeg(jpeg(1));
  assert.equal(c.orientation, 1);
  assert.ok(!Buffer.from(c.bytes).includes(Buffer.from('Exif')), 'camera data removed');
  assert.deepEqual([...c.bytes], [...jpeg(0)], 'everything else kept byte for byte');
  assert.equal(cleanJpeg(jpeg(6)).orientation, 6);
  assert.equal(cleanJpeg(new Uint8Array([1, 2, 3])), null);
});

test('daily run: strips camera data, skips sideways and big originals, picks the good one, records usage', async () => {
  const objs = { 'a.jpg': jpeg(1), 'side.jpg': jpeg(6), 'big.jpg': new Uint8Array(1_600_000) };
  const store = new Map();
  const bucket = {
    get: async k => (k.startsWith('gallery/') ? (store.has(k) ? { size: store.get(k).length, body: store.get(k), httpMetadata: { contentType: 'image/jpeg' } } : null) : k === GALLERY_KEY ? (store.has(k) ? { json: async () => JSON.parse(store.get(k)) } : null)
      : objs[k] ? { size: objs[k].length, httpMetadata: { contentType: 'image/jpeg' }, arrayBuffer: async () => objs[k].buffer } : null),
    put: async (k, v) => store.set(k, v), delete: async k => store.delete(k), head: async k => (store.has(k) ? {} : null),
  };
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push(url);
    if (url.includes('/bookings?')) return new Response(JSON.stringify([{ date: '2026-12-15', job_photos: [{ key: 'a.jpg' }, { key: 'side.jpg' }, { key: 'big.jpg' }] }]));
    if (url.includes('api.anthropic.com')) {
      const body = JSON.parse(init.body);
      const src = body.messages[0].content[0].source;
      assert.equal(src.type, 'url', 'no base64 from the worker');
      // The AI's fetch of the signed link gets the cleaned copy; a forged link gets nothing.
      const got = await onRequestGet({ request: new Request(src.url), env });
      assert.equal(got.status, 200);
      assert.ok(!Buffer.from(await got.arrayBuffer()).includes(Buffer.from('Exif')));
      assert.equal((await onRequestGet({ request: new Request(src.url.replace(/sig=./, 'sig=0')), env })).status, 404);
      return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"ok":true,"score":9,"caption":"New brake pads"}' }], usage: { input_tokens: 1500, output_tokens: 20 } }));
    }
    return new Response('[]'); // budget reads / usage writes
  };
  const env = { GID_PHOTOS: bucket, ANTHROPIC_API_KEY: 'k', SUPABASE_URL: 'https://x', SUPABASE_SERVICE_KEY: 's' };
  const r = await runGalleryPick({ env, fetchImpl, now: new Date() });
  assert.equal(r.judged, 1); assert.equal(r.picked, 1);
  assert.equal(calls.filter(u => u.includes('anthropic')).length, 1, 'only the clean, small photo goes to the AI');
  const st = JSON.parse(store.get(GALLERY_KEY));
  assert.equal(st.judged['side.jpg'].why, 'stored sideways');
  const copy = store.get(`gallery/${st.picked[0].id}.jpg`);
  assert.ok(copy && !Buffer.from(copy).includes(Buffer.from('Exif')), 'the homepage copy has no camera data');
  assert.equal(st.judged['big.jpg'].why, 'full-size original');
  assert.equal(st.picked[0].caption, 'New brake pads');

  const list = await (await onRequestGet({ request: new Request('https://gidgarage.com/garage-photos'), env })).json();
  assert.deepEqual(list, [{ src: `/garage-photos?id=${st.picked[0].id}`, caption: 'New brake pads' }]);
  assert.doesNotMatch(JSON.stringify(list), /a\.jpg|GID-/, 'job keys never leave the server');
  assert.equal((await onRequestGet({ request: new Request('https://gidgarage.com/garage-photos?id=ffffffffffff'), env })).status, 404);
});
