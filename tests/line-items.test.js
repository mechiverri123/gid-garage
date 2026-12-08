// Line quantities: amount stays the line total, old lines count as 1, labor qty = hours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineQty, lineRate, withLine, lineText, jobLaborHours } from '../shared/line-items.js';

test('old lines (no qty) are 1 × their amount; edits keep amount = rate × qty', () => {
  const old = { id: 'a', label: 'Brake pads', amount: 89.5, type: 'parts' };
  assert.deepEqual([lineQty(old), lineRate(old)], [1, 89.5]);
  const two = withLine(old, { qty: 2 });
  assert.deepEqual([two.qty, two.rate, two.amount], [2, 89.5, 179]);
  // Labor is quoted flat: $ is the total, hours never change the price.
  const labor = withLine({ id: 'l', label: 'Labor', amount: 0, type: 'labor' }, { rate: 400 });
  const four = withLine(labor, { qty: 4 });
  assert.deepEqual([four.amount, four.qty, four.rate], [400, 4, 100]);
  assert.equal(withLine(four, { rate: 450 }).amount, 450);
  assert.equal(withLine({ label: 'x', amount: 0, type: 'parts' }, { qty: 3, rate: 19.99 }).amount, 59.97); // no float drift
});

test('customer text shows a part count when qty is not 1; labor hours stay private', () => {
  assert.equal(lineText({ label: 'Brake pads', amount: 45, type: 'parts' }), 'Brake pads');
  assert.equal(lineText(withLine({ label: 'Labor', amount: 135, type: 'labor' }, { qty: 2.5 })), 'Labor'); // customer sees one labor price
  assert.equal(lineText(withLine({ label: 'Rotor', amount: 60, type: 'parts' }, { qty: 2 })), 'Rotor (×2 @ $60.00)');
});

test('job hours = qty of labor lines that have one; flat labor and parts carry none', () => {
  const items = [
    { label: 'Labor', amount: 270, type: 'labor', qty: 2, rate: 135 },
    { label: 'Diag labor', amount: 67.5, type: 'labor', qty: 0.5, rate: 135 },
    { label: 'Old flat labor', amount: 200, type: 'labor' },
    { label: 'Pads', amount: 90, type: 'parts', qty: 2, rate: 45 },
  ];
  assert.equal(jobLaborHours(items), 2.5);
  assert.equal(jobLaborHours(null), 0);
});

test('taxable lines from cost: price = cost × 1.25, taxable total uses the marked-up price', async () => {
  const { withCost, withType, isCostLine, lineCost, PARTS_MARKUP } = await import('../shared/line-items.js');
  assert.equal(PARTS_MARKUP, 1.25);
  const pad = withCost({ id: 'p', label: 'Brake pads', amount: 0, type: 'parts' }, 40);
  assert.deepEqual([pad.cost, pad.rate, pad.amount, pad.type], [40, 50, 50, 'parts']);
  assert.ok(isCostLine(pad));
  const two = withLine(pad, { qty: 2 }); // qty keeps the marked-up unit price
  assert.deepEqual([two.cost, two.rate, two.amount], [40, 50, 100]);
  assert.equal(lineText(two), 'Brake pads (×2 @ $50.00)'); // customer never sees the cost
  assert.equal(withCost(pad, 33.33).amount, 41.66); // 41.6625 → cents
  assert.equal(withCost(two, 19.99).amount, 49.98); // rate 24.99 × 2
  const exempt = withType(two, 'labor'); // leaving parts drops the cost
  assert.ok(!('cost' in exempt) && !isCostLine(exempt));
  assert.equal(exempt.amount, 100);
  // Old taxable lines (no cost saved) keep their price; the box shows price ÷ 1.25.
  const old = { label: 'Old part', amount: 45, type: 'parts' };
  assert.ok(isCostLine(old) && isCostLine({ type: 'other' }) && isCostLine({ type: 'fixed' }));
  assert.equal(lineCost(old), 36);
  assert.equal(withLine(old, { qty: 2 }).amount, 90); // qty alone never re-prices
  for (const t of ['labor', 'mobile', 'discount']) assert.ok(!isCostLine({ type: t }));
  // Ticking Tax on a labor line: price unchanged until a cost is typed.
  const ticked = withType({ label: 'x', amount: 80, type: 'labor' }, 'parts');
  assert.equal(ticked.amount, 80);
  assert.equal(withCost(ticked, 80).amount, 100);
});

test('customer pages never get the part cost; price and tax are untouched', async () => {
  const { publicJob } = await import('../functions/api-customer.js');
  const { withCost } = await import('../shared/line-items.js');
  const items = [withCost({ id: 'p', label: 'Pads', amount: 0, type: 'parts' }, 40), { id: 'l', label: 'Labor', amount: 135, type: 'labor' }];
  const job = publicJob({ id: 'GID-1', parts_cost: 40, line_items: JSON.stringify(items) });
  assert.equal(job.parts_cost, undefined);
  const out = JSON.parse(job.line_items);
  assert.ok(out.every(i => !('cost' in i)));
  assert.deepEqual(out.map(i => i.amount), [50, 135]);
});
