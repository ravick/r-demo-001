'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createStore } = require('../store');

const NOON = new Date('2026-12-03T12:00:00Z');
function fresh() {
  const s = createStore({ file: null, now: () => NOON });
  const admin = s.runSetup({ email: 'a@x.test', name: 'A', password: 'long-enough-1' }, 0).user;
  const t1 = s.createInvite(admin.id, { email: 'b@x.test', role: 'member' });
  const b = s.acceptInvite(t1, { name: 'B', password: 'long-enough-2' }).user;
  const d1 = s.addDesk('Desk 1'), d2 = s.addDesk('Desk 2');
  return { s, admin, b, d1, d2 };
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('same desk and date cannot be booked twice', () => {
  const { s, admin, b, d1 } = fresh();
  s.book(admin.id, d1.id, '2026-12-04');
  assert.strictEqual(code(() => s.book(b.id, d1.id, '2026-12-04')), 'taken');
});
test('one booking per person per date', () => {
  const { s, admin, d1, d2 } = fresh();
  s.book(admin.id, d1.id, '2026-12-04');
  assert.strictEqual(code(() => s.book(admin.id, d2.id, '2026-12-04')), 'person');
});
test('window: today..today+14 inclusive; past and later rejected', () => {
  const { s, admin, d1 } = fresh();
  assert.strictEqual(code(() => s.book(admin.id, d1.id, '2026-12-02')), 'past');
  assert.strictEqual(code(() => s.book(admin.id, d1.id, '2026-12-17')), null);
  assert.strictEqual(code(() => s.book(admin.id, d1.id, '2026-12-18')), 'far');
  assert.strictEqual(code(() => s.book(admin.id, d1.id, 'nonsense')), 'date');
});
test('only the owner can cancel', () => {
  const { s, admin, b, d1 } = fresh();
  const bk = s.book(admin.id, d1.id, '2026-12-04');
  assert.strictEqual(code(() => s.cancel(b.id, bk.id)), 'notyours');
  s.cancel(admin.id, bk.id);
  assert.strictEqual(s.bookingsOn('2026-12-04').length, 0);
});
test('removed desk keeps bookings but takes no new ones, then is dropped', () => {
  const { s, admin, b, d1 } = fresh();
  const bk = s.book(admin.id, d1.id, '2026-12-04');
  s.removeDesk(d1.id);
  assert.strictEqual(s.upcomingFor(admin.id).length, 1);
  assert.strictEqual(code(() => s.book(b.id, d1.id, '2026-12-05')), 'desk');
  s.cancel(admin.id, bk.id);
  assert.ok(!s.desks().some((d) => d.id === d1.id));
});
test('setup closes after use and reopens only with a higher generation', () => {
  const { s } = fresh();
  assert.strictEqual(s.setupOpen(0), false);
  assert.strictEqual(s.setupOpen(1), true);
  assert.strictEqual(code(() => s.runSetup({ email: 'b@x.test', name: 'B', password: 'long-enough-3' }, 1)), 'email');
  s.runSetup({ email: 'c@x.test', name: 'C', password: 'long-enough-3' }, 1);
  assert.strictEqual(s.setupOpen(1), false);
});
test('invites work once', () => {
  const { s, admin } = fresh();
  const t = s.createInvite(admin.id, { email: 'c@x.test', role: 'member' });
  s.acceptInvite(t, { name: 'C', password: 'long-enough-3' });
  assert.strictEqual(code(() => s.acceptInvite(t, { name: 'C', password: 'long-enough-3' })), 'invite');
});
