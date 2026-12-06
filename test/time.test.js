'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { formatPublishedAtWIB, formatDateShortID } = require('../src/lib/time');

test('formatPublishedAtWIB: UTC -> WIB (+7)', () => {
  // 2026-12-01 12:05 UTC = 19:05 WIB, hari Selasa (cek: date -d 2026-12-01 = Tuesday).
  assert.equal(formatPublishedAtWIB('2026-12-01T12:05:00Z'), 'Selasa, 1 Des 2026, 19:05 WIB');
});

test('formatPublishedAtWIB: ganti hari saat konversi', () => {
  // 2026-12-01 20:00 UTC = 2026-12-02 03:00 WIB (Rabu).
  assert.equal(formatPublishedAtWIB('2026-12-01T20:00:00Z'), 'Rabu, 2 Des 2026, 03:00 WIB');
});

test('formatPublishedAtWIB: invalid -> "—"', () => {
  assert.equal(formatPublishedAtWIB(''), '—');
  assert.equal(formatPublishedAtWIB(null), '—');
  assert.equal(formatPublishedAtWIB(undefined), '—');
  assert.equal(formatPublishedAtWIB('bukan-tanggal'), '—');
  assert.equal(formatPublishedAtWIB(12345), '—');
});

test('formatDateShortID', () => {
  assert.equal(formatDateShortID('2026-12-05'), '5 Des 2026');
  assert.equal(formatDateShortID(''), '—');
  assert.equal(formatDateShortID('xx'), '—');
});
