'use strict';
/**
 * src/lib/analytics.js — pure, tanpa Electron.
 * YouTube Analytics API: reports.query.
 * Kuota Analytics TERPISAH dari Data API (cost 0 di QuotaLedger).
 * Data Analytics tertinggal ~1-2 hari, jadi endDate = kemarin (UTC).
 */

const ANALYTICS_API = 'https://youtubeanalytics.googleapis.com/v2/reports';

function defaultFetch() {
  if (typeof fetch === 'function') return fetch;
  throw new Error('fetch tidak tersedia — sediakan fetchFn (Node >= 18 punya fetch global).');
}

function toYMD(date) {
  const d = date instanceof Date ? date : new Date(date);
  return d.toISOString().slice(0, 10);
}

function addDays(date, n) {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + n);
  return d;
}

/**
 * Rentang tanggal untuk query: endDate = kemarin, startDate = endDate - (days-1).
 * @param {number} days
 * @param {Date} [now=new Date()]
 * @returns {{startDate:string, endDate:string}}
 */
function dateRange(days, now = new Date()) {
  const end = addDays(now, -1);
  const start = addDays(end, -(days - 1));
  return { startDate: toYMD(start), endDate: toYMD(end) };
}

async function analyticsQuery({ channelId, accessToken, metrics, dimensions, startDate, endDate, fetchFn }) {
  const doFetch = fetchFn || defaultFetch();
  const qs = new URLSearchParams({
    ids: `channel==${channelId}`,
    startDate,
    endDate,
    metrics,
  });
  if (dimensions) qs.set('dimensions', dimensions);
  const res = await doFetch(`${ANALYTICS_API}?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (body && body.error && body.error.message) || `HTTP ${res.status}`;
    const err = new Error(`YouTube Analytics: ${msg}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

/**
 * Jam tayang (estimatedMinutesWatched / 60, 1 desimal) untuk N hari terakhir.
 * @returns {Promise<{minutes:number, hours:number, startDate:string, endDate:string}>}
 */
async function queryWatchTime(channelId, accessToken, days, fetchFn) {
  const { startDate, endDate } = dateRange(days);
  const body = await analyticsQuery({
    channelId, accessToken, metrics: 'estimatedMinutesWatched', startDate, endDate, fetchFn,
  });
  const rows = (body && body.rows) || [];
  const minutes = rows.length && rows[0].length ? Number(rows[0][0]) || 0 : 0;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return { minutes, hours, startDate, endDate };
}

/** Jam tayang 28 hari. */
async function queryWatchTime28(channelId, accessToken, fetchFn) {
  return queryWatchTime(channelId, accessToken, 28, fetchFn);
}

/** Jam tayang 365 hari (12 bulan). */
async function queryWatchTime365(channelId, accessToken, fetchFn) {
  return queryWatchTime(channelId, accessToken, 365, fetchFn);
}

/**
 * Views per hari untuk N hari terakhir (dimensions=day, metrics=views).
 * JUJUR: ini BUKAN realtime 48 jam ala Studio — data Analytics baru settle
 * 2–3 hari kemudian, jadi hari-hari terakhir bisa kosong / belum final.
 * Rentang mengikuti dateRange: endDate = kemarin.
 * @returns {Promise<{days:Array<{date:string,views:number}>, startDate:string, endDate:string}>}
 */
async function queryViewsByDay(channelId, accessToken, days = 7, fetchFn) {
  const { startDate, endDate } = dateRange(days);
  const body = await analyticsQuery({
    channelId, accessToken, metrics: 'views', dimensions: 'day', startDate, endDate, fetchFn,
  });
  const rows = (body && body.rows) || [];
  const daysOut = rows.map((r) => ({
    date: String(r[0] || ''),
    views: Number(r[1]) || 0,
  })).filter((d) => d.date);
  return { days: daysOut, startDate, endDate };
}

/**
 * Revenue estimasi (opsional, butuh scope yt-analytics-monetary.readonly).
 * Return null kalau API menolak (belum monet / scope tidak diizinkan).
 */
async function queryRevenue(channelId, accessToken, days, fetchFn) {
  const { startDate, endDate } = dateRange(days);
  try {
    const body = await analyticsQuery({
      channelId, accessToken, metrics: 'estimatedRevenue', startDate, endDate, fetchFn,
    });
    const rows = (body && body.rows) || [];
    return rows.length && rows[0].length ? Number(rows[0][0]) || 0 : 0;
  } catch {
    return null;
  }
}

module.exports = {
  queryWatchTime,
  queryWatchTime28,
  queryWatchTime365,
  queryViewsByDay,
  queryRevenue,
  dateRange,
  ANALYTICS_API,
};
