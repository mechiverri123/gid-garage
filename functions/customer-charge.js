// Cloudflare Pages Function — PUBLIC, no Cloudflare Access required
// POST /customer-charge  { customerId, amountCents, subtotal, description, bookingId }
// → Charges the Stripe customer's saved card and finalizes the booking —
//   DB write, payment event (for the admin notification poll), and receipt
//   email — all in this one call.
//
// Why this exists separately from admin-charge.js: that endpoint requires a
// Cloudflare Access JWT, which only your own logged-in browser ever has. A
// customer clicking "Pay Now" from their email has no Access session, so the
// admin-charge.js call (and any follow-up adminPost() calls) would 401 before
// ever reaching Stripe. This mirrors the same Stripe logic but is reachable
// by customers, and does the entire DB write here instead of depending on
// further Access-gated calls afterward.

import { reportError } from './_lib/sentry.js';
import { alertFailure } from './_lib/alerts.js';
import { rowIsCancelled } from '../shared/business-rules.js';
import { warrantyEmailHtml } from '../shared/warranty-policy.js';

const GBP_REVIEW_URL = 'https://g.page/r/CdERSypGqVdlEBM/review';

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');


function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', ...corsHeaders() },
  });
}

export async function onRequestPost({ request, env }) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const { customerId, amountCents, subtotal, taxAmount, description, bookingId } = payload;
  if (!customerId || !amountCents || !bookingId) {
    return json({ error: 'Missing required fields' }, 400);
  }
  if (amountCents < 50) {
    return json({ error: 'Amount must be at least $0.50' }, 400);
  }

  const supabaseUrl = env.SUPABASE_URL ?? env.VITE_SUPABASE_URL;
  const stripeKey = env.STRIPE_SECRET_KEY;
  const supabaseKey = env.SUPABASE_SERVICE_KEY;
  const brevoKey = env.BREVO_API_KEY;
  if (!supabaseUrl || !stripeKey || !supabaseKey) {
    return json({ error: 'Server not configured' }, 500);
  }

  const base = `${supabaseUrl}/rest/v1`;
  const headers = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
    'Content-Type': 'application/json',
  };

  async function brevoSend(emailPayload) {
    if (!brevoKey) { console.warn('BREVO_API_KEY not set'); return; }
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': brevoKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(emailPayload),
    });
    if (!r.ok) throw new Error(`Brevo send failed: ${r.status} ${await r.text()}`);
  }

  // Current AZ TPT rate as a decimal — only used as a fallback if the client
  // didn't send an explicit taxAmount. Falls back to the historical Flagstaff
  // rate if the settings row is ever missing.
  async function fetchCurrentTaxRate() {
    try {
      const r = await fetch(`${base}/business_settings?id=eq.default&select=tax_rate`, { headers });
      if (!r.ok) return 0.09386;
      const rows = await r.json();
      return rows?.[0]?.tax_rate != null ? Number(rows[0].tax_rate) : 0.09386;
    } catch {
      return 0.09386;
    }
  }

  async function stripeChargeTimestamp(chargeId) {
    if (!chargeId) return null;
    try {
      const r = await fetch(`https://api.stripe.com/v1/charges/${encodeURIComponent(chargeId)}`, {
        headers: { Authorization: `Bearer ${stripeKey}` },
      });
      if (!r.ok) return null;
      const charge = await r.json();
      return Number.isFinite(Number(charge.created)) ? new Date(Number(charge.created) * 1000).toISOString() : null;
    } catch { return null; }
  }

  try {
    // Pull current state — needed to detect prior partial payments and to
    // build the receipt email.
    const checkRes = await fetch(
      `${base}/bookings?id=eq.${encodeURIComponent(bookingId)}&select=status,job_status,stripe_transaction_id,amount_paid,payments,fname,lname,email,vehicle,service`,
      { headers }
    );
    if (!checkRes.ok) return json({ error: await checkRes.text() }, 502);
    const rows = await checkRes.json();
    const existing = rows?.[0];
    if (!existing) return json({ error: 'Booking not found' }, 404);
    // Never charge a card for a job the owner cancelled (paying it also flipped it back to PAID/completed).
    if (rowIsCancelled(existing)) return json({ error: 'This job was cancelled, so there is nothing to pay. Please call us at 480-757-0476.' }, 409);

    if (existing.job_status === 'PAID') {
      // The charge already succeeded on a prior attempt (that's why we hit
      // this branch on retry) — but if that first attempt's response never
      // made it back to the client, its closing entry never got appended to
      // payments, and revenue-by-month tracking (which sums payments[]) would
      // silently miss it for any booking that already had a partial payment.
      // Back-fill it here if it's missing.
      const existingPayments = existing.payments
        ? (typeof existing.payments === 'string' ? JSON.parse(existing.payments) : existing.payments)
        : [];
      const chargeId = existing.stripe_transaction_id;
      const alreadyLogged = existingPayments.some(p => p.stripeId === chargeId);
      if (!alreadyLogged && chargeId) {
        const amountPaidSoFar = Number(existing.amount_paid) || 0;
        const backfillAmount = subtotal != null ? Number(subtotal) - amountPaidSoFar : amountCents / 100;
        const updatedPayments = [...existingPayments, {
          id: crypto.randomUUID(),
          amount: Math.round(backfillAmount * 100) / 100,
          method: 'Card (Self-Pay)',
          note: amountPaidSoFar > 0 ? 'Remaining balance' : '',
          at: (await stripeChargeTimestamp(chargeId)) || new Date().toISOString(),
          stripeId: chargeId,
        }];
        const backfillRes = await fetch(`${base}/bookings?id=eq.${encodeURIComponent(bookingId)}`, {
          method: 'PATCH',
          headers: { ...headers, Prefer: 'return=minimal' },
          body: JSON.stringify({
            amount_paid: Math.round((amountPaidSoFar + backfillAmount) * 100) / 100,
            payments: JSON.stringify(updatedPayments),
          }),
        });
        if (!backfillRes.ok) throw new Error(`Payment backfill failed: ${backfillRes.status} ${await backfillRes.text()}`);
      }
      return json({
        error: 'already_paid',
        chargeId: existing.stripe_transaction_id,
        amount: subtotal,
        message: 'This booking has already been paid.',
      }, 409);
    }

    const amountPaidSoFar = Number(existing.amount_paid) || 0;
    const existingPayments = existing.payments
      ? (typeof existing.payments === 'string' ? JSON.parse(existing.payments) : existing.payments)
      : [];

    // Idempotency key — same booking + amount can never double charge
    const idempotencyKey = `${bookingId}-${amountCents}-${Math.round(amountPaidSoFar * 100)}`;

    const chargeRes = await fetch('https://api.stripe.com/v1/charges', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': idempotencyKey,
      },
      body: new URLSearchParams({
        amount: String(amountCents),
        currency: 'usd',
        customer: customerId,
        description: description ?? `GID Garage — ${bookingId}`,
      }).toString(),
    });
    const charge = await chargeRes.json();
    if (charge.error) throw new Error(charge.error.message);

    const chargedAmount = amountCents / 100;
    // Prefer the tax amount the client actually computed (which correctly
    // excludes tax-exempt line items, e.g. the Mobile Service Fee) over a flat
    // rate on the whole subtotal — that flat-rate fallback is what caused the
    // invoice to show one total ("Total Due") while the Pay button asked for
    // a different, higher one. Only fall back to the flat rate if the client
    // didn't send a tax figure at all.
    const currentTaxRate = await fetchCurrentTaxRate();
    const effectiveTaxRate = existing.tax_rate_snapshot != null ? Number(existing.tax_rate_snapshot) : currentTaxRate;
    const finalTaxAmount = taxAmount != null
      ? Math.round(Number(taxAmount) * 100) / 100
      : (subtotal != null ? Math.round(Number(subtotal) * effectiveTaxRate * 100) / 100 : 0);
    const newAmountPaid = Math.round((amountPaidSoFar + chargedAmount) * 100) / 100;

    // If there was a prior partial payment, log this charge as its own entry
    // so revenue-by-month tracking (which sums individual payment dates) sees
    // it, instead of just collapsing into a single opaque total.
    const updatedPayments = [...existingPayments, {
          id: crypto.randomUUID(),
          amount: chargedAmount,
          method: 'Card (Self-Pay)',
          note: amountPaidSoFar > 0 ? 'Remaining balance' : '',
          at: new Date().toISOString(),
          stripeId: charge.id,
        }];

    const paidAt = new Date().toISOString();
    const bookingPatchRes = await fetch(`${base}/bookings?id=eq.${encodeURIComponent(bookingId)}`, {
      method: 'PATCH',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({
        stripe_transaction_id: charge.id,
        invoice_amount: subtotal != null ? Number(subtotal) : chargedAmount,
        tax_amount: finalTaxAmount,
        tax_rate_snapshot: effectiveTaxRate,
        amount_paid: newAmountPaid,
        payments: JSON.stringify(updatedPayments),
        paid_at: paidAt,
        job_status: 'PAID',
        status: 'completed',
      }),
    });
    if (!bookingPatchRes.ok) throw new Error(`Stripe charged successfully, but booking update failed: ${bookingPatchRes.status} ${await bookingPatchRes.text()}`);

    // Payment event — feeds the existing admin notification poll
    try {
      await fetch(`${base}/payment_events`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'return=minimal' },
        body: JSON.stringify({ booking_id: bookingId, event_type: 'paid', amount: chargedAmount, error_message: null }),
      });
    } catch (e) { console.error('Payment event write failed:', e.message); }

    // Receipt email
    try {
      const customerName = `${existing.fname || ''} ${existing.lname || ''}`.trim();
      await brevoSend({
        sender: { name: 'GID Garage', email: 'bookings@gidgarage.com' },
        to: [{ email: existing.email, name: customerName }],
        subject: `Payment Received — ${existing.vehicle || 'Your Vehicle'} — GID Garage`,
        htmlContent: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;background:#0f0f0f;color:#fff;padding:32px;"><img src="https://gidgarage.com/banner.PNG" alt="GID Garage" style="width:100%;display:block;height:auto;margin-bottom:24px;"/><h2 style="color:#22c55e;font-size:22px;margin:0 0 8px;">✅ Payment Received</h2><p style="color:#9ca3af;margin:0 0 16px;">Hi ${escapeHtml(existing.fname || '')}, thanks — we've received your payment of $${newAmountPaid.toFixed(2)} for ${escapeHtml(existing.vehicle || 'your vehicle')}.</p><div style="margin:24px 0;padding-top:20px;border-top:1px solid #1f2937;text-align:center;"><p style="color:#9ca3af;font-size:12px;margin:0 0 10px;">Happy with the work? A quick review helps a lot:</p><a href="${GBP_REVIEW_URL}" style="display:inline-block;background:#16a34a;color:#fff;text-decoration:none;font-weight:700;font-size:11px;padding:10px 24px;letter-spacing:0.05em;text-transform:uppercase;">⭐ Leave a Review</a></div><p style="color:#4b5563;font-size:11px;margin-top:24px;">Questions? Call or text <strong style="color:#9ca3af;">480-757-0476</strong> — GID Garage, Flagstaff AZ</p>${warrantyEmailHtml()}</div>`,
      });
    } catch (e) { await alertFailure(env, { where: 'email', detail: e.message }); }

    return json({
      chargeId: charge.id,
      amount: chargedAmount,
      amountPaid: newAmountPaid,
      payments: updatedPayments,
      last4: charge.payment_method_details?.card?.last4 ?? '****',
    });

  } catch (err) {
    console.error('customer-charge error:', err);
    await reportError(env, err, { source: 'customer-charge', bookingId });
    // Best-effort decline event so it surfaces in the admin notification poll
    try {
      await fetch(`${base}/payment_events`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'return=minimal' },
        body: JSON.stringify({ booking_id: bookingId, event_type: 'declined', amount: amountCents / 100, error_message: err.message ?? 'Charge failed' }),
      });
    } catch { /* non-critical */ }
    return json({ error: err.message ?? 'Charge failed' }, 500);
  }
}

export async function onRequestOptions() {
  return new Response(null, { headers: { ...corsHeaders(), 'Access-Control-Allow-Methods': 'POST, OPTIONS' } });
}
