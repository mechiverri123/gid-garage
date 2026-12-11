// POST /hooks/phone?cell=+1...&sig=... — what Twilio does with a call to Josh's number (owner, 2026-12-11).
// Try Josh for 12 seconds; if he doesn't pick up, ring the owner's cell and message him.
// The SIP trunk's "disaster recovery" only covers LiveKit being unreachable: with Josh himself
// down, callers heard 50 seconds of ringing and nothing else.
// Set on the Twilio number by phone-agent/route-calls.cjs. The signature (RECEPTIONIST_SECRET over the
// cell number) keeps anyone else from using or reading it. If this site is down, Twilio uses the
// number's fallback URL, which does the same without the message.
import { safeEqual } from '../_lib/access-auth.js';
import { alertFailure } from '../_lib/alerts.js';

const JOSH = 'sip:+19284370557@4vtnrvvkiqi.sip.livekit.cloud;transport=tcp';
const xml = body => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, { headers: { 'Content-Type': 'text/xml' } });

export async function phoneSignature(secret, cell) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`phone:${cell}`)))].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost({ request, env, waitUntil }) {
  const q = new URL(request.url).searchParams;
  const cell = `+${(q.get('cell') || '').replace(/\D/g, '')}`;
  if (!env.RECEPTIONIST_SECRET || !safeEqual(q.get('sig') || '', await phoneSignature(env.RECEPTIONIST_SECRET, cell))) return new Response('Forbidden', { status: 403 });

  const form = await request.formData().catch(() => new FormData());
  const status = form.get('DialCallStatus');
  if (!status) {
    const next = `/hooks/phone?cell=${encodeURIComponent(cell)}&amp;sig=${q.get('sig')}`;
    return xml(`<Dial answerOnBridge="true" timeout="12" action="${next}"><Sip>${JOSH}</Sip></Dial>`);
  }
  // Josh talked to them, or they hung up while it rang.
  if (status === 'completed' || status === 'answered' || status === 'canceled') return xml('<Hangup/>');
  waitUntil(alertFailure(env, { where: 'missed-call', code: form.get('DialSipResponseCode') || status, detail: `Josh didn't pick up (${status})` }));
  return xml(`<Dial answerOnBridge="true" timeout="25">${cell}</Dial><Say>Sorry we missed you. Please text us at 4 8 0, 7 5 7, 0 4 7 6, and we'll get right back to you. Goodbye.</Say>`);
}
