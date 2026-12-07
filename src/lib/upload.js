'use strict';
/**
 * src/lib/upload.js — upload video resumable ke YouTube (pure, tanpa Electron).
 * Semua fungsi menerima `fetchFn` (default: global fetch) agar bisa di-mock,
 * mengikuti pola src/lib/youtube.js dan src/lib/oauth.js.
 *
 * Alur resumable (videos.insert, uploadType=resumable):
 * 1. POST init -> header Location berisi session URI.
 * 2. PUT chunk 8 MB ke session URI sampai selesai (308 = lanjut, 200/201 = selesai).
 */

const fs = require('fs');
const path = require('path');

const UPLOAD_COST = 1600; // unit kuota videos.insert
const UPLOAD_INIT_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';

// Ukuran chunk 8 MB — kelipatan 256 KB, sesuai syarat resumable upload Google.
const CHUNK_SIZE = 8 * 1024 * 1024;
const RETRY_DELAY_MS = 1000;

const MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.m4v': 'video/x-m4v',
};

const VALID_PRIVACY = ['public', 'unlisted', 'private', 'scheduled'];

/** MIME type dari ekstensi file; default video/mp4. */
function mimeForFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_BY_EXT[ext] || 'video/mp4';
}

/** Ambil header dari res.headers, baik Headers (fetch asli) maupun objek polos (mock). */
function getHeader(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || headers.get(name.toLowerCase()) || '';
  return headers[name] || headers[name.toLowerCase()] || headers[name.toUpperCase()] || '';
}

/** Pesan error dari body JSON API ({ error: { message } }) atau fallback status HTTP. */
async function extractErrorMessage(res) {
  try {
    const body = await res.json();
    if (body && body.error && body.error.message) return body.error.message;
    if (body && body.message) return body.message;
  } catch (_) {
    // Body bukan JSON — pakai fallback status di bawah.
  }
  return `HTTP ${res.status}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Validasi form upload.
 * @param {{title:string, description?:string, privacyStatus:string, publishAt?:string, filePath:string, fileSize:number}} form
 * @returns {{ok:boolean, errors:string[]}} — errors Bahasa Indonesia.
 */
function validateUploadForm({ title, description, privacyStatus, publishAt, filePath, fileSize } = {}) {
  const errors = [];

  if (typeof title !== 'string' || title.trim().length === 0) {
    errors.push('Judul wajib diisi.');
  } else if (title.length > 100) {
    errors.push('Judul maksimal 100 karakter.');
  }

  if (description != null && typeof description === 'string' && description.length > 5000) {
    errors.push('Deskripsi maksimal 5000 karakter.');
  }

  if (!VALID_PRIVACY.includes(privacyStatus)) {
    errors.push('Status privasi tidak valid.');
  } else if (privacyStatus === 'scheduled') {
    if (!publishAt) {
      errors.push('Tanggal publikasi wajib diisi untuk video terjadwal.');
    } else {
      const ms = Date.parse(publishAt);
      if (!Number.isFinite(ms)) {
        errors.push('Tanggal publikasi tidak valid.');
      } else if (ms <= Date.now()) {
        errors.push('Tanggal publikasi harus di masa depan.');
      }
    }
  }

  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    errors.push('Path file wajib diisi.');
  }

  if (typeof fileSize !== 'number' || !Number.isFinite(fileSize) || fileSize <= 0) {
    errors.push('Ukuran file harus lebih dari 0 byte.');
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Bangun body metadata untuk videos.insert (part=snippet,status).
 * privacyStatus 'scheduled' dipetakan jadi { privacyStatus: 'private', publishAt }.
 * @returns {{snippet:{title:string, description:string}, status:{privacyStatus:string, publishAt?:string}}}
 */
function buildUploadMetadata({ title, description, privacyStatus, publishAt } = {}) {
  const status = privacyStatus === 'scheduled'
    ? { privacyStatus: 'private' }
    : { privacyStatus };
  if (privacyStatus === 'scheduled' && publishAt) {
    status.publishAt = publishAt;
  }
  return {
    snippet: { title, description: description || '' },
    status,
  };
}

/**
 * True kalau error ini adalah error scope (token tidak punya youtube.upload).
 * Dikenali dari status 403 + pesan mengandung 'insufficient' atau
 * 'does not have sufficient permission' (case-insensitive).
 */
function isScopeError(err) {
  if (!err || err.status !== 403) return false;
  const parts = [err.message];
  if (err.body && err.body.error && err.body.error.message) parts.push(err.body.error.message);
  const msg = parts.filter(Boolean).join(' ').toLowerCase();
  return msg.includes('insufficient') || msg.includes('does not have sufficient permission');
}

/**
 * Upload resumable video ke YouTube.
 * @param {{accessToken:string, filePath:string, fileSize:number, metadata:object, onProgress?:Function, fetchFn?:Function}} opts
 * @returns {Promise<{videoId:string, url:string}>}
 */
async function uploadVideo({ accessToken, filePath, fileSize, metadata, onProgress, fetchFn } = {}) {
  const doFetch = fetchFn || fetch;

  // 1. Init: POST metadata, minta session URI.
  const initRes = await doFetch(UPLOAD_INIT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Upload-Content-Length': String(fileSize),
      'X-Upload-Content-Type': mimeForFile(filePath),
    },
    body: JSON.stringify(metadata),
  });
  if (!initRes.ok) {
    const msg = await extractErrorMessage(initRes);
    const err = new Error(`Gagal memulai upload: ${msg}`);
    err.status = initRes.status;
    throw err;
  }
  const sessionUri = getHeader(initRes.headers, 'Location');
  if (!sessionUri) {
    throw new Error('Gagal memulai upload: YouTube tidak mengembalikan session URI (header Location).');
  }

  const report = (uploaded) => {
    if (typeof onProgress === 'function') onProgress({ uploaded, total: fileSize });
  };
  report(0);

  // PUT satu chunk ke session URI. Satu kali retry untuk 5xx (tunggu 1 detik).
  // Return { done:boolean, body?:object } — done true kalau 200/201 (selesai).
  async function putChunk(chunk, start) {
    const end = start + chunk.length - 1;
    for (let attempt = 0; attempt <= 1; attempt += 1) {
      const res = await doFetch(sessionUri, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        },
        body: chunk,
      });
      if (res.status === 308) {
        // Belum selesai — lanjut chunk berikut. Header Range (kalau ada)
        // dibaca sebagai konfirmasi posisi server; offset kita sudah
        // berurutan, jadi tidak perlu memutar ulang stream.
        return { done: false };
      }
      if (res.status === 200 || res.status === 201) {
        const body = await res.json().catch(() => ({}));
        return { done: true, body };
      }
      if (res.status >= 500 && res.status < 600 && attempt === 0) {
        await sleep(RETRY_DELAY_MS);
        continue;
      }
      const msg = await extractErrorMessage(res);
      const err = new Error(`Gagal mengunggah video: ${msg}`);
      err.status = res.status;
      throw err;
    }
    // Tidak tercapai (loop selalu return/throw), jaga-jaga saja.
    throw new Error('Gagal mengunggah video: percobaan ulang habis.');
  }

  // 2. Baca file pakai stream (jangan muat seluruh file ke memori) dan
  // kirim per chunk 8 MB. Buffer penampung dijaga <= 8 MB + sisa bacaan.
  let uploaded = 0;
  let finishedBody = null;
  let carry = Buffer.alloc(0);
  const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
  for await (const piece of stream) {
    carry = Buffer.concat([carry, piece]);
    while (carry.length >= CHUNK_SIZE && !finishedBody) {
      const chunk = Buffer.from(carry.subarray(0, CHUNK_SIZE));
      carry = carry.subarray(CHUNK_SIZE);
      const result = await putChunk(chunk, uploaded);
      uploaded += chunk.length;
      report(uploaded);
      if (result.done) finishedBody = result.body;
    }
    if (finishedBody) break;
  }
  if (!finishedBody && carry.length > 0) {
    const chunk = Buffer.from(carry);
    carry = Buffer.alloc(0);
    const result = await putChunk(chunk, uploaded);
    uploaded += chunk.length;
    report(uploaded);
    if (result.done) finishedBody = result.body;
  }
  if (!finishedBody) {
    throw new Error('Upload tidak selesai: YouTube tidak mengembalikan data video.');
  }
  if (!finishedBody.id) {
    throw new Error('Upload selesai tapi YouTube tidak mengembalikan id video.');
  }
  return {
    videoId: finishedBody.id,
    url: `https://www.youtube.com/watch?v=${finishedBody.id}`,
  };
}

module.exports = { UPLOAD_COST, UPLOAD_INIT_URL, validateUploadForm, buildUploadMetadata, isScopeError, uploadVideo };
