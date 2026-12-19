import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../functions/ppi-photo.js';

const KEY = 'bookings/PPI-1/1-a.jpg';
const row = { checklist: [{ id: 'i1', photos: [{ key: KEY }] }] };
const fetchImpl = async () => new Response(JSON.stringify([row]));
const store = new Map([[KEY, 'big'], [`small/${KEY}`, 'small'], ['bookings/PPI-1/2-b.jpg', 'unlisted'], ['bookings/GID-9/x.jpg', 'job']]);
const bucket = {
  head: async k => (store.has(k) ? {} : null),
  get: async k => (store.has(k) ? { body: store.get(k), size: store.get(k).length, httpMetadata: { contentType: 'image/jpeg' } } : null),
};
const env = { GID_PHOTOS: bucket, SUPABASE_URL: 'https://x' };
const get = q => onRequestGet({ request: new Request(`https://gidgarage.com/ppi-photo?${q}`), env, fetchImpl });

test('serves only photos listed on that inspection; small copy unless full', async () => {
  assert.equal(await (await get(`id=PPI-1&key=${encodeURIComponent(KEY)}`)).text(), 'small');
  assert.equal(await (await get(`id=PPI-1&key=${encodeURIComponent(KEY)}&full=1`)).text(), 'big');
  assert.equal((await get(`id=PPI-1&key=${encodeURIComponent('bookings/PPI-1/2-b.jpg')}`)).status, 404, 'not on the checklist');
  assert.equal((await get(`id=PPI-1&key=${encodeURIComponent('bookings/GID-9/x.jpg')}`)).status, 400, 'another folder');
  assert.equal((await get(`id=GID-9&key=${encodeURIComponent('bookings/GID-9/x.jpg')}`)).status, 400, 'job photos are never served');
  assert.equal((await get(`id=PPI-1&key=${encodeURIComponent('bookings/PPI-1/../GID-9/x.jpg')}`)).status, 400);
});
