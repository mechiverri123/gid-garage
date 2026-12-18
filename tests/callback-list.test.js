import test from 'node:test';
import assert from 'node:assert/strict';
import { callbackList, callbackText } from '../shared/callback-list.js';
import { leadFollowUpReason } from '../shared/business-rules.js';

test('callback list: open leads + Josh calls with no lead; booked, contacted, spam and repeats left out', () => {
  const items = callbackList({
    leads: [
      { fname: 'Dana', lname: 'Ortiz', phone: '(928) 555-0101', source: 'phone', vehicle: '2015 Civic', requested_service: 'Grinding front brakes, wants Saturday', status: 'new' },
      { fname: 'Booked', phone: '9285550102', source: 'website_booking', status: 'booked', booking_id: 'GID-1' },
      { fname: 'Talked', phone: '9285550103', source: 'website_form', status: 'contacted', last_contacted_at: '2026-12-18T20:00:00Z' },
      { fname: 'Mo', phone: '', source: 'meta_ads', status: 'new' },
    ],
    calls: [
      { phone: '9285550104', outcome: 'other', lead_id: null, notes: 'AI receptionist: Asked about a starter on a 2010 Tacoma, hung up before the address.' },
      { phone: '9285550101', outcome: 'quote_requested', lead_id: null, notes: 'AI receptionist: same person as Dana' },
      { phone: '9285550102', outcome: 'other', lead_id: null, notes: 'AI receptionist: the booked customer called again' },
      { phone: '9285550105', outcome: 'spam', lead_id: null, notes: 'AI receptionist: robocall' },
      { phone: '9285550106', outcome: 'quote_requested', lead_id: 'L1', notes: 'AI receptionist: already a lead' },
    ],
  });
  assert.deepEqual(items.map(i => [i.name, i.phone, i.source]), [
    ['Dana Ortiz', '928-555-0101', 'Josh call'], ['Mo', '', 'Facebook ad'], ['Caller', '928-555-0104', 'Josh call'],
  ]);
  assert.equal(items[0].about, '2015 Civic · Grinding front brakes, wants Saturday');
  assert.equal(items[1].about, 'No details given');
  assert.equal(items[2].about, 'Asked about a starter on a 2010 Tacoma, hung up before the address.');
  const text = callbackText(items);
  assert.match(text, /^Callback list \(3\)\n• Dana Ortiz · 928-555-0101 · Josh call\n  2015 Civic/);
  assert.equal(callbackText([]), null); // nothing to call back: no message
  assert.ok(callbackList({ leads: [{ fname: 'Long', phone: '9285550107', requested_service: 'x'.repeat(400) }] })[0].about.length <= 160);
});

test('silent leads: a week with no contact and they stop counting as follow-ups (owner, 2026-12-18)', () => {
  const NOW = new Date('2026-12-18T19:00:00Z');
  const daysAgo = n => new Date(NOW.getTime() - n * 86400000).toISOString();
  assert.equal(leadFollowUpReason({ status: 'new', created_at: daysAgo(2) }, NOW), 'uncontacted_over_24h');
  assert.equal(leadFollowUpReason({ status: 'new', created_at: daysAgo(8) }, NOW), null);
  assert.equal(leadFollowUpReason({ status: 'contacted', created_at: daysAgo(20), follow_up_at: daysAgo(3) }, NOW), 'follow_up_due');
  assert.equal(leadFollowUpReason({ status: 'contacted', created_at: daysAgo(20), follow_up_at: daysAgo(8) }, NOW), null);
});
