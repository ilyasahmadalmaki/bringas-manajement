'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { estimateMonetization, monetFromRevenue } = require('../src/lib/monet');

const licensed = (n, total) => Array.from({ length: total }, (_, i) => ({ licensedContent: i < n }));

test('kemungkinan-monet: >=50% licensed + >=500 subs', () => {
  const r = estimateMonetization(licensed(12, 20), 1000);
  assert.equal(r.status, 'kemungkinan-monet');
  assert.equal(r.licensedCount, 12);
  assert.equal(r.total, 20);
});

test('belum-ada-sinyal: licensed <50%', () => {
  assert.equal(estimateMonetization(licensed(4, 20), 5000).status, 'belum-ada-sinyal');
});

test('belum-ada-sinyal: licensed cukup tapi subs <500', () => {
  assert.equal(estimateMonetization(licensed(15, 20), 499).status, 'belum-ada-sinyal');
});

test('tidak-cukup-data: <5 video', () => {
  const r = estimateMonetization(licensed(4, 4), 10000);
  assert.equal(r.status, 'tidak-cukup-data');
  assert.equal(r.total, 4);
});

test('confidence naik dengan ukuran sampel', () => {
  assert.equal(estimateMonetization(licensed(3, 5), 600).confidenceLabel, 'rendah');
  assert.equal(estimateMonetization(licensed(6, 10), 600).confidenceLabel, 'sedang');
  assert.equal(estimateMonetization(licensed(12, 20), 600).confidenceLabel, 'tinggi');
});

test('monetFromRevenue: >0 -> kemungkinan-monet, 0/null -> belum-ada-sinyal', () => {
  assert.equal(monetFromRevenue(0.01), 'kemungkinan-monet');
  assert.equal(monetFromRevenue(0), 'belum-ada-sinyal');
  assert.equal(monetFromRevenue(null), 'belum-ada-sinyal');
  assert.equal(monetFromRevenue(undefined), 'belum-ada-sinyal');
});
