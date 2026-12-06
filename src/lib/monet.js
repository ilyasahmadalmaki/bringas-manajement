'use strict';
/**
 * src/lib/monet.js — pure, tanpa Electron.
 *
 * PERKIRAAN monetisasi — BUKAN status resmi YouTube.
 * Yang authoritative: YouTube Studio > Earn.
 * Disclaimer ini WAJIB tampil di UI di samping kolom Monet.
 *
 * Sinyal yang dipakai (read-only, tanpa AdSense API):
 *  - licensedContent pada video-video terbaru (YouTube menandai konten
 *    berlisensi; korelasi kasar dengan konten yang bisa dimonetisasi).
 *  - jumlah subscriber (syarat YPP: 500 subs untuk level awal).
 *  - estimatedRevenue > 0 dari YouTube Analytics (kalau scope monetary
 *    diizinkan) — revenue nyata = sinyal paling kuat.
 */

const MIN_SAMPLE = 5; // di bawah ini: tidak cukup data
const IDEAL_SAMPLE = 20;
const LICENSED_THRESHOLD = 0.5; // >=50% video terbaru berlisensi
const MIN_SUBSCRIBERS = 500; // syarat YPP level awal

/**
 * Perkirakan status monetisasi dari video-video terbaru.
 * @param {Array<{licensedContent?:boolean}>} videos video terbaru, terbaru dulu.
 * @param {number} [subscribers=0]
 * @returns {{status:'kemungkinan-monet'|'belum-ada-sinyal'|'tidak-cukup-data',
 *   licensedCount:number, total:number, confidence:number, confidenceLabel:string}}
 */
function estimateMonetization(videos, subscribers = 0) {
  const list = Array.isArray(videos) ? videos : [];
  const total = list.length;
  const licensedCount = list.filter((v) => v && v.licensedContent === true).length;
  if (total < MIN_SAMPLE) {
    return {
      status: 'tidak-cukup-data',
      licensedCount,
      total,
      confidence: 0,
      confidenceLabel: 'rendah',
    };
  }
  const ratio = licensedCount / total;
  // Confidence naik dengan ukuran sampel (5 -> rendah, 10 -> sedang, 20+ -> tinggi).
  const confidence = total >= IDEAL_SAMPLE ? 0.9 : total >= 10 ? 0.7 : 0.5;
  const confidenceLabel = total >= IDEAL_SAMPLE ? 'tinggi' : total >= 10 ? 'sedang' : 'rendah';
  const subs = Number(subscribers) || 0;
  if (ratio >= LICENSED_THRESHOLD && subs >= MIN_SUBSCRIBERS) {
    return { status: 'kemungkinan-monet', licensedCount, total, confidence, confidenceLabel };
  }
  return { status: 'belum-ada-sinyal', licensedCount, total, confidence, confidenceLabel };
}

/**
 * Sinyal monetisasi dari revenue Analytics.
 * @param {number|null|undefined} estimatedRevenue
 * @returns {'kemungkinan-monet'|'belum-ada-sinyal'}
 */
function monetFromRevenue(estimatedRevenue) {
  const rev = Number(estimatedRevenue);
  if (Number.isFinite(rev) && rev > 0) return 'kemungkinan-monet';
  return 'belum-ada-sinyal';
}

module.exports = {
  estimateMonetization,
  monetFromRevenue,
  MIN_SAMPLE,
  IDEAL_SAMPLE,
  LICENSED_THRESHOLD,
  MIN_SUBSCRIBERS,
};
