'use strict';
/**
 * src/lib/quota.js — pure, tanpa Electron.
 * Model kuota YouTube Data API v3 (aturan Google 2026 — TERVERIFIKASI):
 * TIGA bucket terpisah, semua reset 00:00 Pacific (America/Los_Angeles):
 *   1. Video Uploads: 100 videos.insert/hari (1 panggilan per upload).
 *   2. Search Queries: 100 search.list/hari.
 *   3. Pool umum: 10.000 unit/hari untuk semua endpoint lain (list, update,
 *      thumbnails.set 50 unit, playlist, komentar, dll).
 * Aturan lama (upload makan pool) sudah kedaluwarsa sejak Des 2025 / Jun 2026.
 * Reset harian 00:00 Pacific (America/Los_Angeles).
 *   PST (UTC-8) -> 15:00 WIB | PDT (UTC-7) -> 14:00 WIB.
 * YouTube Analytics punya kuota terpisah -> cost 0 di ledger ini.
 */

const DAILY_LIMIT = 10000;
/** Jatah harian bucket Video Uploads (videos.insert) dan Search Queries. */
const UPLOAD_DAILY_LIMIT = 100;
const SEARCH_DAILY_LIMIT = 100;

/**
 * Biaya per panggilan (unit). Analytics = 0 (kuota terpisah).
 * videos.insert & search.list: 1 unit dari bucket MASING-MASING (bukan pool).
 */
const COST = Object.freeze({
  'channels.list': 1,
  'playlistItems.list': 1,
  'videos.list': 1,
  'videos.insert': 1, // bucket Video Uploads sendiri (100/hari) — BUKAN pool 10.000.
  'thumbnails.set': 50, // tetap dari pool umum.
  'playlists.list': 1, // dropdown playlist di form upload (1 panggilan per ganti channel).
  'playlistItems.insert': 50, // masukkan video ke playlist — dari pool umum.
  'search.list': 1, // bucket Search sendiri (100/hari). DILARANG dipakai — hanya dicatat agar tidak ada yang iseng pakai.
  analytics: 0,
});

/**
 * Tanggal Pacific (YYYY-MM-DD) untuk sebuah Date.
 * Dipakai sebagai kunci hari kuota — reset ikut tengah malam Pacific.
 */
function pacificDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(d); // en-CA -> YYYY-MM-DD
}

/** Jam berapa reset terjadi dalam WIB (14:00 saat PDT, 15:00 saat PST). */
function resetHourWIB(date = new Date()) {
  // Cek offset Pacific: Januari = PST (-8), Juli = PDT (-7).
  const jan = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const jul = new Date(Date.UTC(date.getUTCFullYear(), 6, 1));
  const offsetOf = (dt) => {
    const s = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', timeZoneName: 'shortOffset',
    }).formatToParts(dt).find((p) => p.type === 'timeZoneName');
    const m = /GMT([+-])(\d{1,2})/.exec(s ? s.value : '');
    return m ? (m[1] === '-' ? -Number(m[2]) : Number(m[2])) : -8;
  };
  const off = offsetOf(date);
  // WIB = UTC+7. Reset 00:00 Pacific -> WIB = 7 - offset Pacific.
  // PST (-8) -> 15:00 WIB, PDT (-7) -> 14:00 WIB.
  void jan; void jul;
  return 7 - off;
}

class QuotaLedger {
  /**
   * @param {number} [limit=10000]
   * @param {{date:string, used:number}|null} [state] state tersimpan (untuk restore).
   */
  constructor(limit = DAILY_LIMIT, state = null) {
    this.limit = limit;
    const today = pacificDate(new Date());
    if (state && state.date === today && Number.isFinite(state.used)) {
      this.date = state.date;
      this.used = state.used;
    } else {
      this.date = today;
      this.used = 0;
    }
  }

  /** Roll-over kalau hari Pacific sudah berganti. */
  _rolloverIfNeeded(now = new Date()) {
    const today = pacificDate(now);
    if (today && today !== this.date) {
      this.date = today;
      this.used = 0;
    }
  }

  /** Sisa kuota hari ini. */
  get remaining() {
    this._rolloverIfNeeded();
    return Math.max(0, this.limit - this.used);
  }

  /** Kuota terpakai hari ini. */
  get spent() {
    this._rolloverIfNeeded();
    return this.used;
  }

  /** @param {number} units */
  canSpend(units) {
    this._rolloverIfNeeded();
    return Number.isFinite(units) && units >= 0 && this.used + units <= this.limit;
  }

  /**
   * Catat pemakaian. Return false (tanpa mencatat) kalau akan melebihi limit.
   * @param {number} units
   * @returns {boolean}
   */
  record(units) {
    this._rolloverIfNeeded();
    if (!this.canSpend(units)) return false;
    this.used += units;
    return true;
  }

  /** Label untuk UI, mis. "Reset 15:00 WIB (00:00 Pacific)". */
  get resetLabel() {
    return `Reset ${String(resetHourWIB()).padStart(2, '0')}:00 WIB (00:00 Pacific)`;
  }

  /** State untuk disimpan ke disk (JSON). */
  toJSON() {
    this._rolloverIfNeeded();
    return { date: this.date, used: this.used, limit: this.limit };
  }

  static fromJSON(state) {
    return new QuotaLedger(state && state.limit ? state.limit : DAILY_LIMIT, state);
  }
}

/**
 * Bucket Video Uploads: 100 videos.insert/hari (1 panggilan per upload),
 * TERPISAH dari pool 10.000 unit. Kunci hari = tanggal Pacific (sama seperti
 * QuotaLedger — reset ikut tengah malam Pacific).
 * State tersimpan: { date, count } — count naik +1 tiap videos.insert sukses
 * (termasuk sukses parsial thumbnail-gagal, karena videonya tetap ter-upload).
 */
class UploadBucket {
  /**
   * @param {number} [limit=100]
   * @param {{date:string, count:number}|null} [state] state tersimpan (untuk restore).
   */
  constructor(limit = UPLOAD_DAILY_LIMIT, state = null) {
    this.limit = limit;
    const today = pacificDate(new Date());
    if (state && state.date === today && Number.isFinite(state.count)) {
      this.date = state.date;
      this.count = state.count;
    } else {
      this.date = today;
      this.count = 0;
    }
  }

  /** Roll-over kalau hari Pacific sudah berganti. */
  _rolloverIfNeeded(now = new Date()) {
    const today = pacificDate(now);
    if (today && today !== this.date) {
      this.date = today;
      this.count = 0;
    }
  }

  /** Slot upload terpakai hari ini. */
  get used() {
    this._rolloverIfNeeded();
    return this.count;
  }

  /** Sisa slot upload hari ini. */
  get remaining() {
    this._rolloverIfNeeded();
    return Math.max(0, this.limit - this.count);
  }

  /** Masih boleh upload hari ini? */
  canUpload() {
    this._rolloverIfNeeded();
    return this.count < this.limit;
  }

  /**
   * Catat 1 upload sukses. Return false (tanpa mencatat) kalau bucket penuh.
   * @returns {boolean}
   */
  recordUpload() {
    this._rolloverIfNeeded();
    if (!this.canUpload()) return false;
    this.count += 1;
    return true;
  }

  /** Label untuk UI, mis. "Reset 15:00 WIB (00:00 Pacific)". */
  get resetLabel() {
    return `Reset ${String(resetHourWIB()).padStart(2, '0')}:00 WIB (00:00 Pacific)`;
  }

  /** State untuk disimpan ke disk (JSON). */
  toJSON() {
    this._rolloverIfNeeded();
    return { date: this.date, count: this.count, limit: this.limit };
  }

  static fromJSON(state) {
    return new UploadBucket(state && state.limit ? state.limit : UPLOAD_DAILY_LIMIT, state);
  }
}

module.exports = { QuotaLedger, UploadBucket, COST, DAILY_LIMIT, UPLOAD_DAILY_LIMIT, SEARCH_DAILY_LIMIT, pacificDate, resetHourWIB };
