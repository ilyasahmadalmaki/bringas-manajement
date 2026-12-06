'use strict';
/**
 * src/lib/tokenStore.js — simpan refresh token TERENKRIPSI.
 * Prioritas: Electron safeStorage (DPAPI di Windows / Keychain / libsecret).
 * Fallback: AES-256-GCM, kunci acak 32 byte disimpan di file terpisah
 * (0600) di userData — "kunci mesin" lokal. JANGAN simpan token plaintext.
 *
 * Dipakai dari main process saja. Di unit test, safeStorage tidak ada
 * sehingga jalur fallback AES yang teruji.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ALGO = 'aes-256-gcm';

function loadSafeStorage() {
  try {
    // eslint-disable-next-line global-require
    const { safeStorage } = require('electron');
    return safeStorage && safeStorage.isEncryptionAvailable() ? safeStorage : null;
  } catch {
    return null;
  }
}

class TokenStore {
  /**
   * @param {string} dir folder userData (token terenkripsi + kunci fallback di sini)
   * @param {object} [safeStorageOverride] untuk test (objek {encryptString, decryptString})
   */
  constructor(dir, safeStorageOverride) {
    this.dir = dir;
    this.tokenFile = path.join(dir, 'tokens.enc.json');
    this.keyFile = path.join(dir, '.token-key');
    this.safeStorage = safeStorageOverride !== undefined ? safeStorageOverride : loadSafeStorage();
    this._cache = null; // {channelId: refreshToken}
  }

  _ensureDir() {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  _fallbackKey() {
    this._ensureDir();
    if (fs.existsSync(this.keyFile)) {
      const raw = fs.readFileSync(this.keyFile);
      if (raw.length === 32) return raw;
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.keyFile, key, { mode: 0o600 });
    try { fs.chmodSync(this.keyFile, 0o600); } catch { /* Windows: abaikan */ }
    return key;
  }

  _encryptFallback(plaintext) {
    const key = this._fallbackKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGO, key, iv);
    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, enc]).toString('base64');
  }

  _decryptFallback(blob) {
    const key = this._fallbackKey();
    const buf = Buffer.from(blob, 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const enc = buf.subarray(28);
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  }

  _encrypt(plaintext) {
    if (this.safeStorage) {
      return { v: 1, backend: 'safeStorage', data: this.safeStorage.encryptString(plaintext).toString('base64') };
    }
    return { v: 1, backend: 'aes-gcm', data: this._encryptFallback(plaintext) };
  }

  _decrypt(entry) {
    if (!entry || typeof entry.data !== 'string') return null;
    if (entry.backend === 'safeStorage' && this.safeStorage) {
      return this.safeStorage.decryptString(Buffer.from(entry.data, 'base64'));
    }
    if (entry.backend === 'aes-gcm') return this._decryptFallback(entry.data);
    return null;
  }

  _loadAll() {
    if (this._cache) return this._cache;
    this._cache = {};
    try {
      if (fs.existsSync(this.tokenFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.tokenFile, 'utf8'));
        for (const [channelId, entry] of Object.entries(parsed || {})) {
          try {
            const plain = this._decrypt(entry);
            if (plain) this._cache[channelId] = plain;
          } catch { /* satu token rusak -> lewati, jangan crash */ }
        }
      }
    } catch { this._cache = {}; }
    return this._cache;
  }

  _persist() {
    this._ensureDir();
    const out = {};
    for (const [channelId, token] of Object.entries(this._cache || {})) {
      out[channelId] = this._encrypt(token);
    }
    const tmp = `${this.tokenFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8');
    fs.renameSync(tmp, this.tokenFile);
  }

  /** Simpan refresh token untuk satu channel. */
  save(channelId, refreshToken) {
    if (!channelId || !refreshToken) return false;
    this._loadAll();
    this._cache[channelId] = refreshToken;
    this._persist();
    return true;
  }

  /** Ambil refresh token (plaintext hanya di memori). */
  get(channelId) {
    this._loadAll();
    return this._cache[channelId] || null;
  }

  remove(channelId) {
    this._loadAll();
    delete this._cache[channelId];
    this._persist();
  }

  has(channelId) {
    return Boolean(this.get(channelId));
  }
}

module.exports = { TokenStore };
