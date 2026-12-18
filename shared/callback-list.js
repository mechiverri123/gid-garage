// The evening callback list on Telegram (owner, 2026-12-18): everyone from the last
// 24 hours who still needs a call or text back, with a line on what we know.
// Replaces the "Lead follow-ups (60)" alert that kept growing.
// Tests: tests/callback-list.test.js

const SOURCES = { phone: 'Josh call', website_booking: 'Website booking', website_form: 'Website form', meta_ads: 'Facebook ad' };
const digits = p => String(p || '').replace(/\D/g, '').slice(-10);
const fmtPhone = p => { const d = digits(p); return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : ''; };
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

// leads: rows created in the window. calls: Josh calls in the window (calls table).
export function callbackList({ leads = [], calls = [] }) {
  const out = [];
  const seen = new Set();
  // A booked or closed lead means that number needs no callback, even if they also called.
  for (const l of leads) if (['booked', 'lost'].includes(String(l.status || '').toLowerCase()) || l.booking_id) seen.add(digits(l.phone));
  for (const l of leads) {
    const d = digits(l.phone);
    if (seen.has(d) || l.last_contacted_at) continue;
    if (d) seen.add(d);
    const name = `${l.fname || ''} ${l.lname || ''}`.trim();
    const about = [l.vehicle, l.requested_service, l.notes].map(x => String(x || '').trim()).filter(Boolean).join(' · ');
    out.push({ name: name || 'No name', phone: fmtPhone(l.phone), source: SOURCES[l.source] || l.source || 'Lead', about: clip(about || 'No details given', 160) });
  }
  // Josh calls that never became a lead (hung up, price question, no details): still worth a call back.
  for (const c of calls) {
    const d = digits(c.phone);
    if (c.lead_id || ['spam', 'booked'].includes(c.outcome) || !d || seen.has(d)) continue;
    seen.add(d);
    const about = String(c.notes || '').replace(/^AI receptionist:\s*/, '').trim();
    out.push({ name: 'Caller', phone: fmtPhone(c.phone), source: 'Josh call', about: clip(about || 'No details', 160) });
  }
  return out;
}

export function callbackText(items) {
  if (!items.length) return null;
  return [`Callback list (${items.length})`, ...items.map(i => `• ${i.name}${i.phone ? ` · ${i.phone}` : ''} · ${i.source}\n  ${i.about}`)].join('\n');
}
