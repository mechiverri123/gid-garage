// Money ledger: Bluevine + Zoho Books reconciled so every expense counts once,
// owner's equity kept out of expenses, customer money kept out of revenue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, detectKind, parseBluevine, parseZoho, mergeRows, buildLedger, summarize, classifyBank } from '../shared/money.js';
import { handleMoney, MONEY_KEYS } from '../functions/jarvis/money.js';

const BV = `Date,Description,Debit/Credit,Balance,Name,Additional information,IMAD/trace ID,Bill due date,Bill number,Bill notes
2026-09-28,"O'REILLY 2654, FLAGSTAFF, AZUS",-147.66,500.00,,,,,,
2026-09-27,"GIDGARAGE, TRANSFER",788.06,,,,,,,
2026-09-26,"VENMO *KASSIDY ALTOMAR, 8558124430, NY",-550.0,,,,,,,
2026-09-26,"WM SUPERCENTER #4252, FLAGSTAFF, AZ",-64.3,,,,,,,
2026-09-25,"RVA AZ DEPT OF REVENUE, PHOENIX, AZ",-112.25,,,,,,,
2026-09-24,"FACEBK *A1, MENLO PARK, CA",-19.0,,,,,,,
2026-09-22,"FACEBK *A2, MENLO PARK, CA",-30.0,,,,,,,
2026-09-20,"AUTOZONE 2782, FLAGSTAFF, AZ",24.06,,,,,,,
2026-09-19,"Harbor Freight Tools U, Flagstaff, AZUS",-89.63,,,,,,,
2026-09-18,Interest earned in August 2026,0.78,,,,,,,
2026-09-17,miko echiverri - Deposit Account,100.00,,,,,,,
2026-09-16,"HARBOR FREIGHT TOOLS U, Flagstaff, AZUS",-10.00,,,,,,,
2026-09-16,"HARBOR FREIGHT TOOLS U, Flagstaff, AZUS",-10.00,,,,,,,
`;
const ZB = `status,date,transaction_number,vendor_name,account_name,customer_name,amount,amount_with_tax,transaction_type,transaction_id,vendor_id,customer_id,receipt_name
nonbillable,2026-09-01,,,Insurance Business Payment,,80.80,80.80,expense,1,,,a.jpg
nonbillable,2026-09-27,,,Parts,,147.66,147.66,expense,2,,,b.jpg
nonbillable,2026-09-18,,,Tools and Equipment,,89.63,89.63,expense,3,,,c.pdf
nonbillable,2026-09-18,,,Tools and Equipment,,89.63,89.63,expense,4,,,c.jpg
nonbillable,2026-09-24,,,Advertising And Marketing,,49.00,49.00,expense,5,,,meta.jpg
nonbillable,2026-09-20,,,Parts,,40.00,40.00,expense,6,,,cash.jpg
`;

test('CSV parsing and file detection', () => {
  assert.deepEqual(parseCsv('a,b\n"x, y",2\r\n"say ""hi""",3'), [{ a: 'x, y', b: '2' }, { a: 'say "hi"', b: '3' }]);
  assert.equal(detectKind(BV), 'bluevine');
  assert.equal(detectKind(ZB), 'zoho');
  assert.equal(detectKind('foo,bar\n1,2'), null);
});

test('Zoho Expenses-list export reads like Expense Details, with the same ids', () => {
  const EL = 'Expense Date,Expense Description,Expense Account,Paid Through,Vendor,Expense Amount,Total,Is Billable,Customer Name,Expense Reference ID\n08 Aug 2026,,Business Insurance Payment,Bluevine Business Checking,,80.800000,80.800,false,,8889503000000149009\n';
  assert.equal(detectKind(EL), 'zoho');
  assert.deepEqual(parseZoho(EL), [{ id: 'zb:8889503000000149009', date: '2026-08-08', amount: 80.8, account: 'Business Insurance Payment', vendor: '', customer: '', receipt: '', status: 'nonbillable' }]);
});

test('Bluevine ids are stable and identical same-day charges stay separate', () => {
  const a = parseBluevine(BV); const b = parseBluevine(BV);
  assert.deepEqual(a.map(r => r.id), b.map(r => r.id));
  const hf = a.filter(r => r.amount === -10);
  assert.equal(hf.length, 2);
  assert.notEqual(hf[0].id, hf[1].id);
  const merged = mergeRows(a, b);
  assert.equal(merged.rows.length, a.length);
  assert.equal(merged.added, 0);
});

test('bank classification: customer money, owner equity, tax, refunds, ambiguous stores', () => {
  const c = desc => classifyBank({ desc, amount: -1 });
  assert.equal(classifyBank({ desc: 'GIDGARAGE, TRANSFER', amount: 100 }).kind, 'deposit');
  assert.equal(c('VENMO *KASSIDY').kind, 'owner_out');
  assert.equal(c('Transfer to SoFi (6948)').kind, 'owner_out');
  for (const d of ['Oxendale Kia, FLAGSTAFF, AZ', 'BABBITT FORD, FLAGSTAFF, AZ', 'FLAGSTAFF NISSAN SUB, FLAGSTAFF, AZ', 'MERCEDES BENZ NORTHERN, FLAGSTAFF, AZ']) assert.deepEqual(c(d), { kind: 'expense', category: 'Parts' }, d);
  assert.equal(c('TOYOTA TIS').category, 'Repair Info');
  assert.equal(c('BTS*QUILL, FRAMINGHAM, MA').category, 'Shop Supplies');
  assert.ok(c('STANFORD BOOKS').review, 'brand names only match as whole words');
  assert.equal(classifyBank({ desc: 'miko echiverri - Deposit Account', amount: 50 }).kind, 'owner_in');
  assert.equal(c('RVA AZ DEPT OF REVENUE').kind, 'tax_paid');
  assert.equal(c('mucarus, UK, GBR').category, 'Tools and Equipment');
  assert.deepEqual(classifyBank({ desc: 'AUTOZONE 2782', amount: 24 }), { kind: 'expense', category: 'Parts', refund: true });
  assert.ok(c('WM SUPERCENTER #4252').review);
});

test('ledger: every bank row and Zoho expense lands exactly once; totals', () => {
  const bank = parseBluevine(BV); const zoho = parseZoho(ZB);
  const equity = [{ entry_date: '2026-09-26', entry_type: 'draw', amount: 550 }, { entry_date: '2026-09-02', entry_type: 'contribution', amount: 300 }];
  const { entries } = buildLedger({ bank, zoho, equity });
  const bankIds = entries.flatMap(e => [e.bankId, ...(e.bankIds || [])].filter(Boolean));
  assert.equal(new Set(bankIds).size, bankIds.length, 'no bank row twice');
  assert.equal(bankIds.length, bank.length, 'every bank row');
  assert.equal(entries.filter(e => e.zohoId).length, zoho.length, 'every Zoho expense');
  const by = id => entries.find(e => e.id === id);
  assert.equal(by('zb:2').source, 'both');                          // receipt + bank charge = one entry
  assert.equal(by('zb:3').source, 'both');
  assert.equal(by('zb:4').kind, 'excluded');                        // same receipt twice in Zoho
  assert.match(by('zb:4').review, /same receipt twice/);
  assert.equal(by('zb:5').bankIds.length, 2);                       // Meta summary = 2 FACEBK charges
  assert.equal(by('zb:1').funding, 'personal');                     // before the bank export: own money
  assert.equal(by('zb:6').funding, 'outside');                      // cash or personal card?
  assert.ok(by('zb:6').review);

  const s = summarize(entries, '2026-09-01', '2026-09-30', { collected: 1000, salesTax: 80 }, equity);
  // expenses: insurance 80.80 + parts 147.66 + tools 89.63 + meta 49 + cash parts 40 + walmart 64.30 + tools 20 − autozone refund 24.06
  assert.equal(s.expenses, 467.33);
  assert.equal(s.salesTaxPaid, 112.25);
  // Owner's equity totals are the admin ledger's; bank transfers only get matched against it.
  assert.equal(s.ownerPaidBack, 550);
  assert.equal(s.ownerPutIn, 300);
  assert.equal(entries.find(e => /VENMO/.test(e.desc)).inLedger, true);
  assert.equal(s.bankDrawsNotInLedger, 0);
  assert.equal(s.bankContributionsNotInLedger, 100);              // the $100 owner deposit isn't in the ledger
  assert.equal(s.interest, 0.78);
  assert.equal(s.revenue, 1000);                                    // from the jobs, not bank deposits
  assert.equal(s.deposits, 788.06);
  assert.equal(s.net, Math.round((1000 - 80 - 467.33 + 0.78) * 100) / 100);
});

test("the owner's decisions win: personal purchase, include a flagged twin, paid by personal card", () => {
  const bank = parseBluevine(BV); const zoho = parseZoho(ZB);
  const wm = bank.find(r => /WM SUPER/.test(r.desc)).id;
  const { entries } = buildLedger({ bank, zoho, overrides: { [wm]: { kind: 'owner_out' }, 'zb:4': { kind: 'expense' }, 'zb:6': { funding: 'personal' } } });
  const s = summarize(entries, '2026-09-01', '2026-09-30');
  assert.equal(s.bankDrawsNotInLedger, 614.3);                     // no ledger given: Venmo + the Walmart marked Personal
  assert.equal(entries.find(e => e.id === 'zb:6').funding, 'personal');
  assert.equal(s.expenses, Math.round((467.33 - 64.3 + 89.63) * 100) / 100);
  assert.equal(entries.find(e => e.id === wm).category, 'Personal purchase (owner equity)');
});

test('/jarvis/money: Access verified, uploads merge by id, revenue from jobs, decisions validated', async () => {
  const m = new Map();
  const bucket = { get: async k => (m.has(k) ? { json: async () => JSON.parse(m.get(k)) } : null), put: async (k, v) => { m.set(k, v); } };
  const env = { GID_PHOTOS: bucket, SUPABASE_URL: 'https://sb', SUPABASE_SERVICE_KEY: 'k' };
  const ok = async () => ({ ok: true });
  const req = (method, body, qs = '') => new Request(`https://gidgarage.com/jarvis/money${qs}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) });
  const denied = await handleMoney({ request: req('GET'), env, verify: async () => ({ ok: false, status: 401, error: 'no' }) });
  assert.equal(denied.status, 401);
  let r = await (await handleMoney({ request: req('POST', { action: 'upload', text: BV, name: 'bv.csv' }), env, verify: ok })).json();
  assert.equal(r.kind, 'bluevine'); assert.equal(r.added, 13);
  r = await (await handleMoney({ request: req('POST', { action: 'upload', text: BV }), env, verify: ok })).json();
  assert.equal(r.added, 0, 're-upload adds nothing');
  await handleMoney({ request: req('POST', { action: 'upload', text: ZB }), env, verify: ok });
  assert.equal((await (await handleMoney({ request: req('POST', { action: 'upload', text: 'x,y\n1,2' }), env, verify: ok })).status), 400);
  assert.equal((await handleMoney({ request: req('POST', { action: 'decide', id: 'zb:6', category: 'Nope' }), env, verify: ok })).status, 400);
  await handleMoney({ request: req('POST', { action: 'decide', id: 'zb:6', funding: 'personal' }), env, verify: ok });
  assert.equal(JSON.parse(m.get(MONEY_KEYS.decisions))['zb:6'].funding, 'personal');
  const jobs = [{ id: 'j1', job_status: 'PAID', paid_at: '2026-09-10T18:00:00Z', amount_paid: 108, invoice_amount: 100, tax_amount: 8, payments: [{ amount: 108, at: '2026-09-10T18:00:00Z', method: 'Cash' }] }];
  const fetchImpl = async url => new Response(JSON.stringify(String(url).includes('equity_entries') ? [{ entry_type: 'draw', amount: 550, entry_date: '2026-09-26' }] : jobs));
  const g = await (await handleMoney({ request: req('GET', null, '?from=2026-09-01&to=2026-09-30'), env, verify: ok, fetchImpl })).json();
  assert.equal(g.summary.revenue, 108);
  assert.equal(g.summary.salesTaxCollected, 8);
  assert.equal(g.sources.bluevine.balance, 500);
  assert.equal(g.summary.ownerPaidBack, 550);
  assert.ok(g.entries.every(e => e.date >= '2026-09-01' && e.date <= '2026-09-30'));
});

test('Stripe fees: real fees per Arizona day become one expense each, counted once; payouts ignored', async () => {
  const { stripeFeeEntries } = await import('../shared/money.js');
  const { phoenixYmd } = await import('../shared/business-metrics.js');
  const dayOf = iso => phoenixYmd(new Date(iso));
  const txns = [
    { id: 'a', created: Date.parse('2026-10-01T02:30:00Z') / 1000, fee: 291, type: 'charge' }, // Sep 30, 7:30 PM Arizona
    { id: 'b', created: Date.parse('2026-09-30T18:00:00Z') / 1000, fee: 1172, type: 'payment' },
    { id: 'c', created: Date.parse('2026-10-02T18:00:00Z') / 1000, fee: 0, type: 'refund' },
    { id: 'd', created: Date.parse('2026-10-02T18:00:00Z') / 1000, fee: 25, type: 'payout' },
  ];
  const fees = stripeFeeEntries(txns, dayOf);
  assert.deepEqual(fees.map(f => [f.date, f.amount, f.category]), [['2026-09-30', 14.63, 'Card Processing Fees']]);
  const { entries } = buildLedger({ bank: [], zoho: [], stripeFees: fees });
  const s = summarize(entries, '2026-09-01', '2026-09-30', { collected: 500, salesTax: 0 });
  assert.equal(s.expenses, 14.63);
  assert.equal(s.byCategory['Card Processing Fees'], 14.63);
  assert.equal(s.net, 485.37);
});

test('Stripe fees load read-only from the API, cache for 6 hours, and fail soft', async () => {
  const { loadStripeFees, MONEY_KEYS } = await import('../functions/jarvis/money.js');
  const store = new Map();
  const bucket = { get: async k => (store.has(k) ? { json: async () => JSON.parse(store.get(k)) } : null), put: async (k, v) => { store.set(k, v); } };
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    assert.match(url, /^https:\/\/api\.stripe\.com\/v1\/balance_transactions/);
    assert.equal(init.method, undefined, 'GET only');
    return new Response(JSON.stringify(calls === 1 ? { data: [{ id: 't1', created: 1, fee: 100, type: 'charge' }], has_more: true } : { data: [{ id: 't2', created: 2, fee: 50, type: 'charge' }], has_more: false }));
  };
  const now = Date.parse('2026-10-06T12:00:00Z');
  const r = await loadStripeFees({ STRIPE_SECRET_KEY: 'sk_test' }, bucket, fetchImpl, now);
  assert.equal(r.txns.length, 2); assert.equal(calls, 2);
  await loadStripeFees({ STRIPE_SECRET_KEY: 'sk_test' }, bucket, fetchImpl, now + 3600 * 1000);
  assert.equal(calls, 2, 'served from the 6-hour cache');
  assert.ok(store.has(MONEY_KEYS.stripe));
  const down = await loadStripeFees({ STRIPE_SECRET_KEY: 'sk_test' }, bucket, async () => { throw new Error('down'); }, now + 7 * 3600 * 1000);
  assert.equal(down.stale, true); assert.equal(down.txns.length, 2);
  assert.equal((await loadStripeFees({}, bucket, fetchImpl, now)).ok, false);
});

test('split a bank charge: business part matches its Zoho receipt, the rest is a personal purchase, nothing double counts', () => {
  const bank = [{ id: 'bv:or', date: '2026-08-04', amount: -129.02, desc: "O'REILLY 2654, FLAGSTAFF, AZUS" }];
  const zoho = [{ id: 'zb:42', date: '2026-08-03', amount: 42.82, account: 'Parts', vendor: '' }];
  const before = buildLedger({ bank, zoho });
  const s0 = summarize(before.entries, '2026-08-01', '2026-08-31');
  assert.equal(s0.expenses, 171.84, 'without the split the $42.82 is counted twice (charge + unmatched Zoho receipt)');
  const { entries } = buildLedger({ bank, zoho, overrides: { 'bv:or': { split: 42.82 } } });
  const biz = entries.find(e => e.zohoId === 'zb:42');
  assert.equal(biz.source, 'both'); assert.equal(biz.bankId, 'bv:or#business');
  const personal = entries.find(e => e.id === 'bv:or#personal');
  assert.deepEqual([personal.kind, personal.amount, personal.splitOf], ['owner_out', 86.2, 'bv:or']);
  const s = summarize(entries, '2026-08-01', '2026-08-31');
  assert.equal(s.expenses, 42.82);
  assert.equal(s.bankDrawsNotInLedger, 86.2);
  assert.equal(entries.length, 2, 'every dollar of the charge lands exactly once');
  // a split amount that isn't smaller than the charge is ignored
  assert.equal(buildLedger({ bank, overrides: { 'bv:or': { split: 500 } } }).entries.length, 1);
});

test('tax export: categories to Schedule C lines, fuel and equity kept out of the deductible total', async () => {
  const { taxExportRows } = await import('../shared/money.js');
  const entries = [
    { id: '1', date: '2026-03-02', amount: 100, kind: 'expense', category: 'Parts', desc: "O'Reilly", funding: 'bank' },
    { id: '2', date: '2026-03-03', amount: 40, kind: 'expense', category: 'Fuel', desc: 'Chevron', funding: 'bank' },
    { id: '3', date: '2026-03-04', amount: 25, kind: 'expense', category: 'Advertising and Marketing', desc: 'FACEBK', funding: 'bank' },
    { id: '4', date: '2026-03-05', amount: 500, kind: 'owner_out', category: 'Owner equity', desc: 'VENMO', funding: 'bank' },
    { id: '5', date: '2026-04-01', amount: 999, kind: 'expense', category: 'Parts', desc: 'outside period', funding: 'bank' },
  ];
  const rows = taxExportRows({ entries, summary: { revenue: 1080, salesTaxCollected: 80, helperPay: 50, interest: 0 }, mileage: [{ date: '2026-03-10', miles: 10, rate_cents_per_mile: 70 }, { date: '2026-05-01', miles: 99, rate_cents_per_mile: 70 }], from: '2026-03-01', to: '2026-03-31' });
  const find = label => rows.find(r => r[0] === label);
  assert.equal(find('Gross receipts')[2], 1000);
  assert.equal(find('Parts')[2], 100);
  assert.match(find('Parts')[1], /Cost of goods/);
  assert.equal(find('Business mileage')[2], 7);
  assert.equal(find('Total deductible')[2], 182); // 100 + 25 + 50 helper + 7 mileage; no fuel, no equity
  assert.equal(find('Fuel')[2], 40);
  assert.ok(rows.some(r => r[3] === 'No' && r[1] === 'VENMO'));
  assert.ok(!rows.some(r => r[1] === 'outside period'));
});

test('bank labels: Josh/website tech, Google Ads and Cloud label themselves; mixed stores still ask', () => {
  const cat = desc => { const c = classifyBank({ desc, amount: -20 }); return c.review ? 'REVIEW' : c.category; };
  assert.equal(cat('GOOGLE *ADS5792317688, MOUNTAIN VIEW, CA'), 'Advertising and Marketing');
  assert.equal(cat('GOOGLE *CLOUD 5xW79S, MOUNTAIN VIEW, CA'), 'Technology');
  assert.equal(cat('GOOGLE*CLOUD W92PMX, MOUNTAIN VIEW, CA'), 'Technology');
  assert.equal(cat('TWILIO INC, SAN FRANCISCO, CA'), 'Technology');
  assert.equal(cat('GROK XAI, PALO ALTO, CA'), 'Technology');
  assert.equal(cat('DIGITALOCEAN.COM, NEW YORK, NY'), 'Technology');
  assert.equal(cat('ANTHROPIC* CLAUDE SUB, SAN FRANCISCO, CA'), 'Technology');
  assert.equal(cat('ZOHO* ZOHO-ZOHO CORP, PLEASANTON, CA'), 'Software and Subscriptions');
  assert.equal(cat('Homco Lumber and Hardw, Flagstaff, AZUS'), 'Tools and Equipment');
  assert.equal(cat('Allstar Promotions B, Gilbert, AZ'), 'Advertising and Marketing');
  assert.equal(cat('AMAZON MKTPLACE PMTS, SEATTLE, WA'), 'REVIEW');
  assert.equal(cat('WAL-MART #1175, FLAGSTAFF, AZ'), 'REVIEW');
  assert.equal(cat("O'REILLY 2654, FLAGSTAFF, AZUS"), 'Parts');
});
