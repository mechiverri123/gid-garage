// Google Ads conversion tracking. gtag.js is loaded by index.html on public
// pages only (never /admin or /jarvis); everywhere else window.gtag doesn't
// exist and trackLead does nothing.
// ADS_ID must match the id in index.html's Google Ads snippet.
export const ADS_ID = 'AW-18320947271';
export const CONVERSION = {
  booking: '', // the label after the slash in the Google Ads snippet's send_to; empty = not sent yet
  quickQuote: '', // owner: no Quick Quote label for now (2026-11-30)
};

// One conversion per saved lead: keyed by the saved booking id, so re-renders,
// strict mode or a double click can never send the same lead twice. The same
// id goes to Google as transaction_id, which Google also de-duplicates on.
const sent = new Set<string>();
export function trackLead(label: string, leadId: string) {
  const gtag = (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag;
  if (!label || !leadId || sent.has(leadId) || typeof gtag !== 'function') return;
  sent.add(leadId);
  gtag('event', 'conversion', { send_to: `${ADS_ID}/${label}`, transaction_id: leadId });
}
