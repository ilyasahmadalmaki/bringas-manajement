'use strict';
/**
 * src/lib/store.js — penyimpanan lokal JSON (fs murni, tanpa native module).
 * better-sqlite3 DIHINDARI: native module rawan gagal build di VM/Windows.
 * File: <userData>/bringas-manajement.json
 *   { settings, channels: [{...channel, refreshTokenRef}], cache: {channelId: snapshot} }
 * Token ASLI tidak disimpan di sini — lihat src/lib/tokenStore.js.
 */

const fs = require('fs');
const path = require('path');
const { appendHistoryPoint } = require('./ypp');

const DEFAULT_SETTINGS = Object.freeze({
  clientId: '',
  clientSecret: '',
  refreshIntervalMinutes: 10,
});

function defaultData() {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    channels: [],
    cache: {},
    history: {}, // {channelId: [{date, subs, watch28, watch365, viewCount}]} — 1 titik/hari, maks 90 hari
    quota: null,
    uploads: null, // state UploadBucket {date, count, limit} — bucket upload 100/hari
  };
}

class ChannelStore {
  /**
   * @param {string} filePath path file JSON. Kalau kosong, wajib diisi via setFilePath.
   */
  constructor(filePath) {
    this.filePath = filePath || '';
    this.data = defaultData();
    if (this.filePath) this.load();
  }

  setFilePath(filePath) {
    this.filePath = filePath;
    this.load();
  }

  load() {
    if (!this.filePath) return this.data;
    try {
      if (!fs.existsSync(this.filePath)) {
        this.data = defaultData();
        return this.data;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.data = {
        ...defaultData(),
        ...parsed,
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
        channels: Array.isArray(parsed.channels) ? parsed.channels : [],
        cache: parsed.cache && typeof parsed.cache === 'object' ? parsed.cache : {},
        history: parsed.history && typeof parsed.history === 'object' ? parsed.history : {},
      };
    } catch {
      // File rusak -> mulai dari kosong, jangan crash aplikasi.
      this.data = defaultData();
    }
    return this.data;
  }

  save() {
    if (!this.filePath) return false;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
      return true;
    } catch {
      return false;
    }
  }

  // ---- Settings ----
  getSettings() {
    return { ...this.data.settings };
  }

  saveSettings(patch) {
    this.data.settings = { ...this.data.settings, ...(patch || {}) };
    // Sanitasi interval: 1..120 menit.
    const iv = Number(this.data.settings.refreshIntervalMinutes);
    this.data.settings.refreshIntervalMinutes = Number.isFinite(iv)
      ? Math.min(120, Math.max(1, Math.round(iv)))
      : 10;
    this.save();
    return this.getSettings();
  }

  // ---- Channels ----
  getChannels() {
    return this.data.channels.map((c) => ({ ...c }));
  }

  getChannel(channelId) {
    return this.data.channels.find((c) => c.channelId === channelId) || null;
  }

  /**
   * @param {{channelId:string, title:string}} ch
   * @returns {{ok:boolean, reason?:string}}
   */
  addChannel(ch) {
    if (!ch || !ch.channelId) return { ok: false, reason: 'channelId kosong' };
    if (this.data.channels.some((c) => c.channelId === ch.channelId)) {
      return { ok: false, reason: 'channel sudah ditambahkan' };
    }
    // Jumlah channel TIDAK dibatasi (v2.1: patokan 10 dihapus atas permintaan user).
    this.data.channels.push({
      channelId: ch.channelId,
      title: ch.title || ch.channelId,
      addedAt: new Date().toISOString(),
      manualMonet: null, // null = otomatis, 'monet' | 'belum' = override manual
      ...ch,
    });
    this.save();
    return { ok: true };
  }

  updateChannel(channelId, patch) {
    const ch = this.data.channels.find((c) => c.channelId === channelId);
    if (!ch) return false;
    Object.assign(ch, patch);
    this.save();
    return true;
  }

  removeChannel(channelId) {
    const before = this.data.channels.length;
    this.data.channels = this.data.channels.filter((c) => c.channelId !== channelId);
    delete this.data.cache[channelId];
    delete this.data.history[channelId];
    this.save();
    return this.data.channels.length < before;
  }

  setManualMonet(channelId, value) {
    // value: null (otomatis) | 'monet' | 'belum'
    if (value !== null && value !== 'monet' && value !== 'belum') return false;
    return this.updateChannel(channelId, { manualMonet: value });
  }

  // ---- Cache snapshot ----
  /** @param {string} channelId @param {object} snapshot data hasil refresh */
  setCache(channelId, snapshot) {
    this.data.cache[channelId] = {
      channelId,
      data: snapshot,
      fetchedAt: new Date().toISOString(),
      isCache: true,
    };
    this.save();
  }

  getCache(channelId) {
    return this.data.cache[channelId] || null;
  }

  getAllCache() {
    return { ...this.data.cache };
  }

  // ---- Histori tren (1 titik/hari, maks 90 hari) ----
  /** @param {string} channelId @param {{date:string,subs:number,watch28:number,watch365:number,viewCount?:number}} point */
  recordHistory(channelId, point) {
    if (!channelId || !point) return false;
    const current = Array.isArray(this.data.history[channelId]) ? this.data.history[channelId] : [];
    this.data.history[channelId] = appendHistoryPoint(current, point);
    this.save();
    return true;
  }

  getHistory(channelId) {
    const h = this.data.history[channelId];
    return Array.isArray(h) ? h.map((p) => ({ ...p })) : [];
  }

  getAllHistory() {
    const out = {};
    for (const [k, v] of Object.entries(this.data.history || {})) {
      out[k] = Array.isArray(v) ? v.map((p) => ({ ...p })) : [];
    }
    return out;
  }

  // ---- Kuota (state QuotaLedger) ----
  getQuotaState() {
    return this.data.quota || null;
  }

  saveQuotaState(state) {
    this.data.quota = state;
    this.save();
  }

  // ---- Bucket upload (state UploadBucket, 100/hari, reset ikut Pacific) ----
  getUploadState() {
    return this.data.uploads || null;
  }

  saveUploadState(state) {
    this.data.uploads = state;
    this.save();
  }
}

module.exports = { ChannelStore, DEFAULT_SETTINGS, defaultData };
