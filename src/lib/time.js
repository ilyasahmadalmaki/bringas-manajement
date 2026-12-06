'use strict';
/**
 * src/lib/time.js — pure, tanpa Electron.
 * Format tanggal publikasi ke WIB, Bahasa Indonesia.
 */

/** Nama hari id-ID, index 0 = Minggu (sesuai Date#getDay di Asia/Jakarta). */
const WEEKDAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
/** Nama bulan singkat id-ID. */
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Ambil komponen tanggal di zona Asia/Jakarta lewat Intl (aman DST/leap).
 * @returns {{weekday:number, day:number, month:number, year:number, hour:number, minute:number}|null}
 */
function partsInJakarta(date) {
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      weekday: 'short',
      day: 'numeric',
      month: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    });
    const parts = {};
    for (const p of fmt.formatToParts(date)) {
      if (p.type !== 'literal') parts[p.type] = p.value;
    }
    const weekdayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return {
      weekday: weekdayEn.indexOf(parts.weekday),
      day: Number(parts.day),
      month: Number(parts.month),
      year: Number(parts.year),
      hour: Number(parts.hour) === 24 ? 0 : Number(parts.hour),
      minute: Number(parts.minute),
    };
  } catch {
    return null;
  }
}

/**
 * Format ISO string ke "Selasa, 1 Des 2026, 19:05 WIB".
 * Parse aman: input kosong / bukan tanggal valid -> "—".
 * @param {string} isoString
 * @returns {string}
 */
function formatPublishedAtWIB(isoString) {
  if (!isoString || typeof isoString !== 'string') return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';
  const p = partsInJakarta(date);
  if (!p || p.weekday < 0) return '—';
  return `${WEEKDAYS[p.weekday]}, ${p.day} ${MONTHS_SHORT[p.month - 1]} ${p.year}, ${pad2(p.hour)}:${pad2(p.minute)} WIB`;
}

/**
 * Format tanggal YYYY-MM-DD (untuk label tanggal data Analytics).
 * @param {string} ymd "2026-12-05" -> "5 Des 2026"
 */
function formatDateShortID(ymd) {
  if (!ymd || typeof ymd !== 'string') return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return '—';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return '—';
  return `${Number(m[3])} ${MONTHS_SHORT[Number(m[2]) - 1]} ${m[1]}`;
}

module.exports = { formatPublishedAtWIB, formatDateShortID, WEEKDAYS, MONTHS_SHORT };
