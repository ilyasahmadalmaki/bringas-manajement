'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { QuotaLedger, COST, DAILY_LIMIT, pacificDate } = require('../src/lib/quota');

test('limit default 10000, cost map benar', () => {
  assert.equal(DAILY_LIMIT, 10000);
  assert.equal(COST['channels.list'], 1);
  assert.equal(COST['playlistItems.list'], 1);
  assert.equal(COST['videos.list'], 1);
  assert.equal(COST.analytics, 0);
  assert.equal(COST['search.list'], 100);
});

test('canSpend/record/remaining: blokir kalau would-exceed', () => {
  const q = new QuotaLedger(10);
  assert.equal(q.remaining, 10);
  assert.ok(q.canSpend(10));
  assert.ok(!q.canSpend(11));
  assert.ok(q.record(6));
  assert.equal(q.remaining, 4);
  assert.ok(!q.record(5), 'record 5 saat sisa 4 harus gagal tanpa mencatat');
  assert.equal(q.remaining, 4);
  assert.ok(q.record(4));
  assert.equal(q.remaining, 0);
});

test('pacificDate: format YYYY-MM-DD, reset ikut Pacific', () => {
  // 2026-12-06 07:00 UTC = 2026-12-05 23:00 PST -> tanggal Pacific 05 Des.
  const d = pacificDate(new Date('2026-12-06T07:00:00Z'));
  assert.equal(d, '2026-12-05');
  // 2026-12-06 16:00 UTC = 2026-12-06 08:00 PST -> 06 Des.
  assert.equal(pacificDate(new Date('2026-12-06T16:00:00Z')), '2026-12-06');
  assert.match(pacificDate(new Date()), /^\d{4}-\d{2}-\d{2}$/);
});

test('resetLabel menyebut WIB + Pacific', () => {
  const q = new QuotaLedger();
  assert.match(q.resetLabel, /WIB/);
  assert.match(q.resetLabel, /Pacific/);
});

test('fromJSON/toJSON: restore state hari yang sama, reset kalau beda hari', () => {
  const today = pacificDate(new Date());
  const q = QuotaLedger.fromJSON({ date: today, used: 42, limit: 10000 });
  assert.equal(q.spent, 42);
  const old = QuotaLedger.fromJSON({ date: '2000-01-01', used: 9999, limit: 10000 });
  assert.equal(old.spent, 0, 'hari beda -> kuota reset');
});
