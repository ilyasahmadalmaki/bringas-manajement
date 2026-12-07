'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { QuotaLedger, UploadBucket, COST, DAILY_LIMIT, UPLOAD_DAILY_LIMIT, SEARCH_DAILY_LIMIT, pacificDate } = require('../src/lib/quota');

test('limit default 10000, cost map benar (model 3 bucket 2026)', () => {
  assert.equal(DAILY_LIMIT, 10000);
  assert.equal(COST['channels.list'], 1);
  assert.equal(COST['playlistItems.list'], 1);
  assert.equal(COST['videos.list'], 1);
  assert.equal(COST.analytics, 0);
  // videos.insert & search.list: 1 unit dari bucket MASING-MASING (100/hari),
  // bukan dari pool 10.000 (aturan Google 1 Jun 2026).
  assert.equal(COST['videos.insert'], 1);
  assert.equal(COST['thumbnails.set'], 50);
  assert.equal(COST['playlists.list'], 1);
  assert.equal(COST['playlistItems.insert'], 50);
  assert.equal(COST['search.list'], 1);
  assert.equal(UPLOAD_DAILY_LIMIT, 100);
  assert.equal(SEARCH_DAILY_LIMIT, 100);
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

// ---- UploadBucket (v2.3: bucket Video Uploads 100/hari, terpisah dari pool) ----
test('UploadBucket: record naik +1, guard di 100, reset ganti hari Pacific', () => {
  const today = pacificDate(new Date());
  const b = new UploadBucket(100, { date: today, count: 99, limit: 100 });
  assert.equal(b.used, 99);
  assert.equal(b.remaining, 1);
  assert.ok(b.canUpload());
  assert.ok(b.recordUpload());
  assert.equal(b.used, 100);
  assert.equal(b.remaining, 0);
  assert.ok(!b.canUpload(), 'bucket penuh -> tidak boleh upload');
  assert.ok(!b.recordUpload(), 'record ke-101 harus gagal tanpa mencatat');
  assert.equal(b.used, 100);
  // Hari beda -> reset.
  const old = new UploadBucket(100, { date: '2000-01-01', count: 100, limit: 100 });
  assert.equal(old.used, 0, 'hari beda -> slot upload reset');
  assert.ok(old.canUpload());
});

test('UploadBucket: toJSON/fromJSON round-trip + resetLabel WIB', () => {
  const today = pacificDate(new Date());
  const b = new UploadBucket(100, { date: today, count: 5, limit: 100 });
  const restored = UploadBucket.fromJSON(b.toJSON());
  assert.equal(restored.used, 5);
  assert.equal(restored.limit, 100);
  assert.match(b.resetLabel, /WIB/);
  assert.match(b.resetLabel, /Pacific/);
});
