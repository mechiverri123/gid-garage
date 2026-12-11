import { alertFailure } from './_lib/alerts.js';
// Cloudflare Pages Function — runs server-side
// POST /save-card  { token, bookingId, name, email }
// → Creates Stripe Customer + saves to Supabase

const escapeHtml = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export async function onRequestPost({ request, env }) {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  try {
    const { token, bookingId, name, email } = await request.json();

    if (!token || !bookingId) {
      return new Response(JSON.stringify({ error: 'Missing token or bookingId' }), {
        status: 400, headers: { 'Content-Type': 'application/json', ...corsHeaders },
      });
    }

    const supabaseUrl = env.SUPABASE_URL ?? env.VITE_SUPABASE_URL;
    const stripeKey = env.STRIPE_SECRET_KEY;
    const supabaseKey = env.SUPABASE_SERVICE_KEY;

    // 1. Create Stripe Customer
    const customerParams = new URLSearchParams();
    if (name) customerParams.append('name', name);
    if (email) customerParams.append('email', email);
    customerParams.append('metadata[booking_id]', bookingId);

    const customerRes = await fetch('https://api.stripe.com/v1/customers', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: customerParams.toString(),
    });
    const customer = await customerRes.json();
    if (customer.error) throw new Error(customer.error.message);

    // 2. Attach token to customer
    const sourceRes = await fetch(`https://api.stripe.com/v1/customers/${customer.id}/sources`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ source: token }).toString(),
    });
    const source = await sourceRes.json();
    if (source.error) throw new Error(source.error.message);

    const last4 = source.last4 ?? '****';

    // 3. Save to Supabase
    const sbRes = await fetch(`${supabaseUrl}/rest/v1/bookings?id=eq.${encodeURIComponent(bookingId)}&status=neq.cancelled`, {
      method: 'PATCH',
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({
        stripe_customer_id: customer.id,
        stripe_last4: last4,
        status: 'confirmed',
      }),
    });

    const sbBody = await sbRes.text();
    if (!sbRes.ok) {
      await alertFailure(env, { where: 'save-card', code: sbRes.status, detail: `The card saved but the booking was not confirmed: ${sbBody}` });
    }

    // Owner alert fires here, server-side, the moment the booking is
    // actually confirmed — this is the path most first-time/standard
    // bookings go through. Previously the owner email only went out from a
    // later client-side call, so if the customer closed the tab or lost
    // connection right after saving their card, the booking would save
    // fine but no notification would ever be sent.
    const brevoKey = env.BREVO_API_KEY;
    if (brevoKey && sbRes.ok) {
      try {
        const rows = JSON.parse(sbBody);
        const row = rows[0];
        if (row) {
          const mail = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: { 'api-key': brevoKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sender: { name: 'GID Garage Bookings', email: 'bookings@gidgarage.com' },
              to: [{ email: 'info@gidgarage.com', name: 'GID Garage' }],
              subject: `New Booking: ${escapeHtml(row.fname)} ${escapeHtml(row.lname)} — ${escapeHtml(row.service)} on ${row.date}`,
              htmlContent: `<div style="font-family:sans-serif;padding:24px;background:#0f0f0f;color:#fff;"><h2 style="color:#ef4444;">New Booking</h2><p><strong>${escapeHtml(row.fname)} ${escapeHtml(row.lname)}</strong><br>${escapeHtml(row.phone)}<br>${escapeHtml(row.email || '')}</p><p><strong>${escapeHtml(row.service)}</strong><br>${escapeHtml(row.date)} at ${escapeHtml(row.time)}<br>${escapeHtml(row.vehicle || '')}</p>${row.notes ? `<p>Notes: ${escapeHtml(row.notes)}</p>` : ''}</div>`,
            }),
          });
          if (!mail.ok) await alertFailure(env, { where: 'email', code: mail.status, detail: await mail.text() });
        }
      } catch (e) { console.error('Owner notification (save-card) failed:', e.message); }
    }

    return new Response(JSON.stringify({ 
      customerId: customer.id, 
      last4,
      supabaseStatus: sbRes.status,
      supabaseBody: sbBody,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });

  } catch (err) {
    const detail = {
      error: err.message ?? 'Unknown error',
      supabaseUrl: env.SUPABASE_URL ?? env.VITE_SUPABASE_URL ?? 'MISSING',
      hasStripeKey: !!env.STRIPE_SECRET_KEY,
      hasServiceKey: !!env.SUPABASE_SERVICE_KEY,
    };
    console.error('save-card error:', detail);
    return new Response(JSON.stringify(detail), {
      status: 500, headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
