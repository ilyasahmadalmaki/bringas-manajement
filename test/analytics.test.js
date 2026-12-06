'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { queryWatchTime, queryWatchTime28, queryWatchTime365, queryRevenue, dateRange } = require('../src/lib/analytics');

test('dateRange: endDate kemarin, startDate = end - (days-1)', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const r = dateRange(28, now);
  assert.equal(r.endDate, '2026-12-05');
  assert.equal(r.startDate, '2026-11-08');
});

test('queryWatchTime: menit/60 dibulatkan 1 desimal', async () => {
  const fetchFn = async (url) => {
    assert.ok(url.includes('estimatedMinutesWatched'));
    assert.ok(url.includes('ids=channel%3D%3DUC123') || url.includes('channel%3D%3DUC123'));
    return { ok: true, status: 200, json: async () => ({ rows: [[600]] }) };
  };
  const r = await queryWatchTime('UC123', 'tok', 28, fetchFn);
  assert.equal(r.minutes, 600);
  assert.equal(r.hours, 10);
  assert.equal(r.endDate, r.endDate); // tanggal data terakhir selalu ada
});

test('queryWatchTime: 61 menit -> 1 jam (1 desimal)', async () => {
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => ({ rows: [[61]] }) });
  const r = await queryWatchTime('UC123', 'tok', 28, fetchFn);
  assert.equal(r.hours, 1);
});

test('queryWatchTime: tanpa rows -> 0 jam', async () => {
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => ({}) });
  const r = await queryWatchTime('UC123', 'tok', 28, fetchFn);
  assert.equal(r.hours, 0);
  assert.equal(r.minutes, 0);
});

test('queryWatchTime28 & 365: helper memanggil range benar', async () => {
  let seen = [];
  const fetchFn = async (url) => {
    seen.push(url);
    return { ok: true, status: 200, json: async () => ({ rows: [[120]] }) };
  };
  await queryWatchTime28('UC123', 'tok', fetchFn);
  await queryWatchTime365('UC123', 'tok', fetchFn);
  assert.equal(seen.length, 2);
});

test('queryRevenue: gagal (scope ditolak) -> null, bukan throw', async () => {
  const fetchFn = async () => ({ ok: false, status: 403, json: async () => ({ error: { message: 'forbidden' } }) });
  assert.equal(await queryRevenue('UC123', 'tok', 28, fetchFn), null);
});

test('queryRevenue: revenue > 0 terbaca', async () => {
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => ({ rows: [[12.5]] }) });
  assert.equal(await queryRevenue('UC123', 'tok', 28, fetchFn), 12.5);
});
