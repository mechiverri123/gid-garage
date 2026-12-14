import test from 'node:test';
import assert from 'node:assert/strict';
import { addLine, endCall, isLive, MAX_LINES } from '../shared/live-call.js';

const at = '2026-12-13T20:00:00.000Z';

test('lines collect per call, and a new call replaces the old one', () => {
  let s = addLine(null, { room: 'a', phone: '+1928', role: 'josh', text: 'Hi', at });
  s = addLine(s, { room: 'a', role: 'caller', text: ' My name is Mike ', at });
  assert.deepEqual(s.lines.map(l => [l.role, l.text]), [['josh', 'Hi'], ['caller', 'My name is Mike']]);
  assert.equal(s.phone, '+1928');
  s = addLine(s, { room: 'b', role: 'josh', text: 'Hi again', at });
  assert.equal(s.room, 'b');
  assert.equal(s.lines.length, 1);
});

test('bad lines are ignored and the list is capped', () => {
  let s = addLine(null, { room: 'a', role: 'josh', text: 'Hi', at });
  assert.equal(addLine(s, { room: 'a', role: 'hacker', text: 'x', at }), s);
  assert.equal(addLine(s, { room: 'a', role: 'caller', text: '   ', at }), s);
  for (let i = 0; i < MAX_LINES + 5; i++) s = addLine(s, { room: 'a', role: 'caller', text: `l${i}`, at });
  assert.equal(s.lines.length, MAX_LINES);
});

test('a call is live until it ends, or until 20 minutes of silence', () => {
  const s = addLine(null, { room: 'a', role: 'josh', text: 'Hi', at });
  const t = new Date(at).getTime();
  assert.equal(isLive(s, t + 60000), true);
  assert.equal(isLive(s, t + 21 * 60000), false);
  assert.equal(isLive(endCall(s, { room: 'a', at }), t), false);
  assert.equal(endCall(s, { room: 'other', at }), s);
});

test('Jump in only marks the call that is live right now', async () => {
  const { requestJoin, endCall } = await import('../shared/live-call.js');
  const s = addLine(null, { room: 'a', role: 'josh', text: 'Hi', at });
  const t = new Date(at).getTime();
  assert.equal(requestJoin(s, { room: 'a', at }, t).join, at);
  assert.equal(requestJoin(s, { room: 'b', at }, t), s);
  const ended = endCall(s, { room: 'a', at });
  assert.equal(requestJoin(ended, { room: 'a', at }, t), ended);
});

test('Listen is its own request, and nothing else can be set', async () => {
  const { requestJoin } = await import('../shared/live-call.js');
  const s = addLine(null, { room: 'a', role: 'josh', text: 'Hi', at });
  const t = new Date(at).getTime();
  const l = requestJoin(s, { room: 'a', at, kind: 'listen' }, t);
  assert.equal(l.listen, at);
  assert.equal(l.join, undefined);
  assert.equal(requestJoin(s, { room: 'a', at, kind: 'lines' }, t), s);
});
