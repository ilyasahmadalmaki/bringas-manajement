'use strict';
/**
 * src/lib/ypp.js — pure, tanpa Electron.
 * Pelacak syarat monetisasi YouTube Partner Program (YPP) + rotasi harian +
 * alarm stok video + tren pertumbuhan (histori ringan).
 *
 * YPP (syarat angka saja — keputusan akhir tetap di YouTube Studio > Earn):
 *   - Subscriber: 1.000
 *   - Jam tayang 12 bulan: 4.000
 * Aturan TERPENUHI (permintaan user): jam 12bln >= 4.000 -> TERPENUHI untuk jam;
 * subs >= 1.000 -> TERPENUHI untuk subs; keduanya -> SYARAT TERPENUHI.
 */

const YPP_SUBS_TARGET = 1000;
const YPP_HOURS_TARGET = 4000;
const STALE_DAYS = 7; // channel diam > 7 hari tanpa video publik -> peringatan
const STOCK_LOW = 12; // stok < 12 video (~2 hari upload @5-6/hari) -> peringatan
const TREND_DAYS = 7;
const HISTORY_MAX_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Status YPP dari subs + jam tayang 12 bulan.
 * @param {number} subscriberCount
 * @param {number} watch365Hours
 * @returns {{subs:{value:number,target:number,met:boolean},hours:{value:number,target:number,met:boolean},ready:boolean}}
 */
function yppProgress(subscriberCount, watch365Hours) {
  const subs = Number(subscriberCount) || 0;
  const hours = Number(watch365Hours) || 0;
  const subsMet = subs >= YPP_SUBS_TARGET;
  const hoursMet = hours >= YPP_HOURS_TARGET;
  return {
    subs: { value: subs, target: YPP_SUBS_TARGET, met: subsMet },
    hours: { value: hours, target: YPP_HOURS_TARGET, met: hoursMet },
    ready: subsMet && hoursMet,
  };
}

/**
 * Hari sejak publikasi terakhir (pembulatan ke bawah). null kalau tidak ada tanggal.
 * @param {string} publishedAtISO
 * @param {Date} [now=new Date()]
 * @returns {number|null}
 */
function idleDays(publishedAtISO, now = new Date()) {
  if (!publishedAtISO) return null;
  const pubMs = Date.parse(publishedAtISO);
  if (!Number.isFinite(pubMs)) return null;
  const diff = Math.floor((now.getTime() - pubMs) / DAY_MS);
  return diff < 0 ? 0 : diff;
}

/**
 * Stok video = video TERJADWAL saja (koreksi user 2026-12-07: draft TIDAK
 * masuk hitungan stok — draft itu stok belum publish, bukan stok terjadwal).
 * @param {number} scheduled — jumlah video terjadwal
 * @returns {{stock:number, low:boolean}}
 */
function stockStatus(scheduled) {
  const stock = Number(scheduled) || 0;
  return { stock, low: stock < STOCK_LOW };
}

/**
 * Tentukan giliran rotasi hari ini + channel yang sudah diam > 7 hari.
 * Giliran = channel dengan idleDays terbesar (paling lama tidak upload publik).
 * Urutan kartu di v2.2 = paling lama idle dulu.
 * @param {Array<{channelId:string, latestPublicISO:(string|null)}>} channels
 * @param {Date} [now=new Date()]
 * @returns {{dueChannelId:(string|null), flags:Object<string,{idleDays:(number|null),stale:boolean,isDue:boolean}>}}
 */
function rotationFlags(channels, now = new Date()) {
  const flags = {};
  let dueChannelId = null;
  let maxIdle = -1;
  for (const ch of channels || []) {
    const idle = idleDays(ch.latestPublicISO, now);
    const stale = idle !== null && idle > STALE_DAYS;
    const isDue = false;
    flags[ch.channelId] = { idleDays: idle, stale, isDue };
    if (idle !== null && idle > maxIdle) {
      maxIdle = idle;
      dueChannelId = ch.channelId;
    }
  }
  if (dueChannelId) flags[dueChannelId].isDue = true;
  return { dueChannelId, flags };
}

/**
 * Tambah 1 titik histori. Murni (return array baru).
 * Aturan: 1 titik per hari kalender (UTC) — titik baru di hari yang sama MENGGANTI
 * titik lama hari itu (auto-refresh tiap 10 menit tidak boleh membanjiri histori).
 * Prune: buang titik berumur > 90 hari.
 * @param {Array<{date:string,subs:number,watch28:number,watch365:number}>} history
 * @param {{date:string,subs:number,watch28:number,watch365:number}} point
 * @param {Date} [now=new Date()]
 * @returns {Array}
 */
function appendHistoryPoint(history, point, now = new Date()) {
  const list = Array.isArray(history) ? history.slice() : [];
  if (!point || !point.date) return list;
  const dayKey = String(point.date).slice(0, 10);
  const last = list[list.length - 1];
  if (last && String(last.date).slice(0, 10) === dayKey) {
    list[list.length - 1] = point; // ganti titik hari yang sama
  } else {
    list.push(point);
  }
  const cutoff = now.getTime() - HISTORY_MAX_DAYS * DAY_MS;
  const pruned = list.filter((p) => {
    const ms = Date.parse(p.date);
    return Number.isFinite(ms) && ms >= cutoff;
  });
  return pruned.slice(-HISTORY_MAX_DAYS);
}

/**
 * Delta tren vs ~7 hari lalu.
 * Baseline = titik terbaru yang berumur >= 7 hari. Kalau tidak ada -> hasBaseline false.
 * Delta jam memakai watch28 (jendela 28 hari vs 28 hari, sebanding).
 * @param {Array<{date:string,subs:number,watch28:number,watch365:number,viewCount?:number}>} history
 * @param {Date} [now=new Date()]
 * @returns {{hasBaseline:boolean, daysSpan:number, subsDelta:number, hoursDelta:number}}
 */
function trendDelta(history, now = new Date()) {
  const list = (Array.isArray(history) ? history : []).filter((p) => p && p.date && Number.isFinite(Date.parse(p.date)));
  if (list.length < 2) return { hasBaseline: false, daysSpan: 0, subsDelta: 0, hoursDelta: 0 };
  const latest = list[list.length - 1];
  const nowMs = now.getTime();
  let baseline = null;
  for (let i = list.length - 2; i >= 0; i--) {
    const age = nowMs - Date.parse(list[i].date);
    if (age >= TREND_DAYS * DAY_MS) { baseline = list[i]; break; }
  }
  if (!baseline) return { hasBaseline: false, daysSpan: 0, subsDelta: 0, hoursDelta: 0 };
  const daysSpan = Math.max(1, Math.round((Date.parse(latest.date) - Date.parse(baseline.date)) / DAY_MS));
  return {
    hasBaseline: true,
    daysSpan,
    subsDelta: (Number(latest.subs) || 0) - (Number(baseline.subs) || 0),
    hoursDelta: Math.round(((Number(latest.watch28) || 0) - (Number(baseline.watch28) || 0)) * 10) / 10,
  };
}

/**
 * Delta views total channel vs titik refresh SEBELUMNYA (titik mana pun,
 * berapa pun umurnya — bukan baseline 7 hari seperti trendDelta).
 * Dipakai baris "Views" di kartu: "+37 views sejak 6 Des".
 * Titik lama (sebelum v2.3) tidak punya viewCount -> hasBaseline false.
 * @param {Array<{date:string,viewCount?:number}>} history
 * @param {Date} [now=new Date()]
 * @returns {{hasBaseline:boolean, daysSpan:number, viewsDelta:number, baselineDate:(string|null)}}
 */
function viewsDelta(history, now = new Date()) {
  const list = (Array.isArray(history) ? history : []).filter((p) => p && p.date && Number.isFinite(Date.parse(p.date)));
  if (list.length < 2) return { hasBaseline: false, daysSpan: 0, viewsDelta: 0, baselineDate: null };
  const latest = list[list.length - 1];
  const baseline = list[list.length - 2];
  const latestViews = Number(latest.viewCount);
  const baseViews = Number(baseline.viewCount);
  if (!Number.isFinite(latestViews) || !Number.isFinite(baseViews)) {
    return { hasBaseline: false, daysSpan: 0, viewsDelta: 0, baselineDate: null };
  }
  void now;
  const daysSpan = Math.max(1, Math.round((Date.parse(latest.date) - Date.parse(baseline.date)) / DAY_MS));
  return {
    hasBaseline: true,
    daysSpan,
    viewsDelta: latestViews - baseViews,
    baselineDate: baseline.date,
  };
}

const YPP_DISPLAY_LABEL = Object.freeze({
  siap: 'SYARAT TERPENUHI',
  proses: 'Proses',
  'manual-monet': 'Monet (manual)',
  'manual-belum': 'Belum (manual)',
});

/** Label badge untuk status tampil monet (otomatis / override manual). */
function yppDisplayLabel(display) {
  return YPP_DISPLAY_LABEL[display] || display || '—';
}

module.exports = {
  YPP_SUBS_TARGET,
  YPP_HOURS_TARGET,
  STALE_DAYS,
  STOCK_LOW,
  TREND_DAYS,
  HISTORY_MAX_DAYS,
  yppProgress,
  yppDisplayLabel,
  idleDays,
  stockStatus,
  rotationFlags,
  appendHistoryPoint,
  trendDelta,
  viewsDelta,
};
