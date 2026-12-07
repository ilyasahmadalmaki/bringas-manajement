'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  YPP_SUBS_TARGET, YPP_HOURS_TARGET,
  yppProgress, yppDisplayLabel, idleDays, stockStatus, rotationFlags,
  appendHistoryPoint, trendDelta, viewsDelta,
} = require('../src/lib/ypp');

// ---- YPP / TERPENUHI ----
test('YPP: jam >= 4000 -> TERPENUHI untuk jam, subs belum', () => {
  const r = yppProgress(615, 9332.8); // data nyata N*****S
  assert.equal(r.hours.met, true);
  assert.equal(r.hours.value, 9332.8);
  assert.equal(r.hours.target, 4000);
  assert.equal(r.subs.met, false);
  assert.equal(r.subs.value, 615);
  assert.equal(r.subs.target, 1000);
  assert.equal(r.ready, false);
});

test('YPP: subs >= 1000 -> TERPENUHI untuk subs, jam belum', () => {
  const r = yppProgress(1090, 2000); // data nyata amNGDrivi (jam di bawah target)
  assert.equal(r.subs.met, true);
  assert.equal(r.hours.met, false);
  assert.equal(r.ready, false);
});

test('YPP: keduanya terpenuhi -> SYARAT TERPENUHI (ready)', () => {
  const r = yppProgress(1500, 5000);
  assert.equal(r.subs.met, true);
  assert.equal(r.hours.met, true);
  assert.equal(r.ready, true);
});

test('YPP: batas persis 1000 subs / 4000 jam -> TERPENUHI', () => {
  assert.equal(yppProgress(1000, 4000).ready, true);
  assert.equal(yppProgress(999, 4000).ready, false);
  assert.equal(yppProgress(1000, 3999.9).ready, false);
});

test('YPP: di bawah target semua', () => {
  const r = yppProgress(214, 37.6); // data nyata Pe*****ishy
  assert.equal(r.subs.met, false);
  assert.equal(r.hours.met, false);
  assert.equal(r.ready, false);
  assert.equal(YPP_SUBS_TARGET, 1000);
  assert.equal(YPP_HOURS_TARGET, 4000);
});

test('yppDisplayLabel: siap/proses/manual', () => {
  assert.equal(yppDisplayLabel('siap'), 'SYARAT TERPENUHI');
  assert.equal(yppDisplayLabel('proses'), 'Proses');
  assert.equal(yppDisplayLabel('manual-monet'), 'Monet (manual)');
  assert.equal(yppDisplayLabel('manual-belum'), 'Belum (manual)');
});

// ---- Idle / rotasi ----
const NOW = new Date('2026-12-07T13:00:00+07:00');

test('idleDays: hari ini 0, 3 hari lalu 3, 8 hari lalu 8', () => {
  assert.equal(idleDays('2026-12-07T06:00:00+07:00', NOW), 0);
  assert.equal(idleDays('2026-12-04T06:00:00+07:00', NOW), 3);
  assert.equal(idleDays('2026-11-29T06:00:00+07:00', NOW), 8);
});

test('idleDays: tanpa tanggal / tanggal rusak -> null', () => {
  assert.equal(idleDays(null, NOW), null);
  assert.equal(idleDays('', NOW), null);
  assert.equal(idleDays('bukan-tanggal', NOW), null);
});

test('rotationFlags: paling lama idle = giliran hari ini, >7 hari = stale', () => {
  const r = rotationFlags([
    { channelId: 'UC-A', latestPublicISO: '2026-12-06T10:00:00+07:00' }, // 1 hari
    { channelId: 'UC-B', latestPublicISO: '2026-11-25T10:00:00+07:00' }, // 12 hari
    { channelId: 'UC-C', latestPublicISO: '2026-12-07T10:00:00+07:00' }, // 0 hari
  ], NOW);
  assert.equal(r.dueChannelId, 'UC-B');
  assert.equal(r.flags['UC-B'].isDue, true);
  assert.equal(r.flags['UC-B'].stale, true);
  assert.equal(r.flags['UC-B'].idleDays, 12);
  assert.equal(r.flags['UC-A'].isDue, false);
  assert.equal(r.flags['UC-A'].stale, false);
  assert.equal(r.flags['UC-C'].idleDays, 0);
});

test('rotationFlags: seri -> yang pertama menang; tanpa tanggal -> tidak ada giliran', () => {
  const tie = rotationFlags([
    { channelId: 'UC-A', latestPublicISO: '2026-12-05T10:00:00+07:00' },
    { channelId: 'UC-B', latestPublicISO: '2026-12-05T10:00:00+07:00' },
  ], NOW);
  assert.equal(tie.dueChannelId, 'UC-A');
  const none = rotationFlags([
    { channelId: 'UC-A', latestPublicISO: null },
    { channelId: 'UC-B', latestPublicISO: null },
  ], NOW);
  assert.equal(none.dueChannelId, null);
  assert.equal(none.flags['UC-A'].idleDays, null);
});

// ---- Stok ----
test('stockStatus: terjadwal SAJA, <12 -> low (koreksi user 2026-12-07)', () => {
  assert.deepEqual(stockStatus(1), { stock: 1, low: true });
  assert.deepEqual(stockStatus(0), { stock: 0, low: true }); // amNGDrivi: draft 226 tapi terjadwal 0 -> stok 0 + menipis
  assert.deepEqual(stockStatus(11), { stock: 11, low: true }); // 11 terjadwal -> menipis
  assert.deepEqual(stockStatus(12), { stock: 12, low: false }); // pas 12 tidak low
  assert.deepEqual(stockStatus(15), { stock: 15, low: false });
  assert.deepEqual(stockStatus(undefined), { stock: 0, low: true });
});

// ---- Histori + tren ----
function pt(date, subs, watch28, watch365) {
  return { date, subs, watch28, watch365 };
}

test('appendHistoryPoint: 1 titik per hari (hari sama diganti), prune >90 hari', () => {
  const now = new Date('2026-12-07T10:00:00Z');
  let h = [];
  h = appendHistoryPoint(h, pt('2026-12-01T08:00:00Z', 100, 10, 100), now);
  h = appendHistoryPoint(h, pt('2026-12-01T20:00:00Z', 105, 12, 110), now); // hari sama -> ganti
  assert.equal(h.length, 1);
  assert.equal(h[0].subs, 105);
  h = appendHistoryPoint(h, pt('2026-08-01T08:00:00Z', 50, 1, 10), now); // >90 hari -> dibuang
  assert.equal(h.length, 1);
  h = appendHistoryPoint(h, pt('2026-12-02T08:00:00Z', 106, 13, 115), now);
  assert.equal(h.length, 2);
});

test('trendDelta: delta vs ~7 hari lalu', () => {
  const now = new Date('2026-12-07T10:00:00Z');
  const h = [
    pt('2026-11-29T08:00:00Z', 600, 8000, 9000),
    pt('2026-12-03T08:00:00Z', 610, 8500, 9100),
    pt('2026-12-07T08:00:00Z', 615, 8779.3, 9332.8),
  ];
  const d = trendDelta(h, now);
  assert.equal(d.hasBaseline, true);
  assert.equal(d.daysSpan, 8); // 29 Nov -> 7 Des
  assert.equal(d.subsDelta, 15);
  assert.equal(d.hoursDelta, 779.3);
});

test('trendDelta: belum ada histori 7 hari -> hasBaseline false', () => {
  const now = new Date('2026-12-07T10:00:00Z');
  const h = [pt('2026-12-05T08:00:00Z', 100, 10, 100), pt('2026-12-07T08:00:00Z', 102, 11, 101)];
  assert.equal(trendDelta(h, now).hasBaseline, false);
  assert.equal(trendDelta([pt('2026-12-07T08:00:00Z', 100, 10, 100)], now).hasBaseline, false);
  assert.equal(trendDelta([], now).hasBaseline, false);
});

// ---- viewsDelta (v2.3: delta views vs refresh sebelumnya) ----

function vpt(date, viewCount) {
  return { date, subs: 10, watch28: 1, watch365: 2, viewCount };
}

test('viewsDelta: naik — baseline = titik persis sebelum terbaru (bukan 7 hari)', () => {
  const h = [
    vpt('2026-11-28T08:00:00Z', 1000),
    vpt('2026-12-04T08:00:00Z', 1500),
    vpt('2026-12-07T08:00:00Z', 1800),
  ];
  const r = viewsDelta(h);
  assert.equal(r.hasBaseline, true);
  assert.equal(r.viewsDelta, 300, 'baseline harus titik 4 Des (1500), bukan 28 Nov');
  assert.equal(r.daysSpan, 3);
});

test('viewsDelta: turun — delta negatif tetap dilaporkan', () => {
  const h = [vpt('2026-12-05T08:00:00Z', 5000), vpt('2026-12-07T08:00:00Z', 4900)];
  const r = viewsDelta(h);
  assert.equal(r.hasBaseline, true);
  assert.equal(r.viewsDelta, -100);
});

test('viewsDelta: tanpa histori / titik lama tanpa viewCount -> hasBaseline false', () => {
  assert.equal(viewsDelta([]).hasBaseline, false);
  const h = [
    { date: '2026-12-05T08:00:00Z', subs: 10, watch28: 1, watch365: 2 }, // titik lama tanpa viewCount
    vpt('2026-12-07T08:00:00Z', 100),
  ];
  assert.equal(viewsDelta(h).hasBaseline, false);
  assert.equal(viewsDelta([vpt('2026-12-07T08:00:00Z', 7)]).hasBaseline, false);
});

test('appendHistoryPoint: viewCount ikut tersimpan di titik baru', () => {
  let h = [vpt('2026-12-06T08:00:00Z', 900)];
  h = appendHistoryPoint(h, { date: '2026-12-07T08:00:00Z', subs: 11, watch28: 1, watch365: 2, viewCount: 950 }, new Date('2026-12-07T10:00:00Z'));
  assert.equal(h[h.length - 1].viewCount, 950);
});
