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

const THUMBNAIL_COST = 50; // unit kuota thumbnails.set (dari pool umum 10.000)
const PLAYLIST_COST = 50; // unit kuota playlistItems.insert (dari pool umum 10.000)
const UPLOAD_INIT_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const THUMBNAIL_SET_URL = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';
const THUMBNAIL_MAX_BYTES = 50 * 1024 * 1024; // 50 MB — aturan YouTube 2026 (desktop); aturan lama 2 MB sudah tidak berlaku.
const TAG_MAX_TOTAL_CHARS = 500; // total panjang semua tag (YouTube).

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

/** MIME thumbnail yang diterima YouTube (thumbnails.set). */
const THUMBNAIL_MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
};

/** Kategori standar YouTube (id -> label). Dipakai form upload + validasi. */
const YOUTUBE_CATEGORIES = Object.freeze([
  { id: '1', label: 'Film & Animation' },
  { id: '2', label: 'Autos & Vehicles' },
  { id: '10', label: 'Music' },
  { id: '15', label: 'Pets & Animals' },
  { id: '17', label: 'Sports' },
  { id: '19', label: 'Travel & Events' },
  { id: '20', label: 'Gaming' },
  { id: '22', label: 'People & Blogs' },
  { id: '23', label: 'Comedy' },
  { id: '24', label: 'Entertainment' },
  { id: '25', label: 'News & Politics' },
  { id: '26', label: 'Howto & Style' },
  { id: '27', label: 'Education' },
  { id: '28', label: 'Science & Technology' },
  { id: '29', label: 'Nonprofits & Activism' },
]);

const VALID_LICENSES = ['youtube', 'creativeCommon'];
const VALID_LANGUAGES = ['id', 'en'];

/**
 * Biaya POOL (10.000 unit) untuk satu upload: videos.insert sendiri TIDAK
 * makan pool — sejak 1 Jun 2026 ia punya bucket sendiri (100/hari, 1 slot
 * per upload). Yang makan pool hanya thumbnail (50 unit, kalau dilampirkan)
 * dan playlist (50 unit, kalau dipilih). Slot upload dihitung terpisah
 * oleh UploadBucket (src/lib/quota.js).
 * @param {boolean} hasThumbnail
 * @param {boolean} [hasPlaylist]
 * @returns {number} unit pool yang dipakai (0, 50, atau 100).
 */
function uploadPoolCost(hasThumbnail, hasPlaylist) {
  return (hasThumbnail ? THUMBNAIL_COST : 0) + (hasPlaylist ? PLAYLIST_COST : 0);
}

const VALID_PRIVACY = ['public', 'unlisted', 'private', 'scheduled'];

/** MIME type dari ekstensi file; default video/mp4. */
function mimeForFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_BY_EXT[ext] || 'video/mp4';
}

/** MIME thumbnail dari ekstensi file; '' kalau tidak dikenal. */
function thumbnailMimeForFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return THUMBNAIL_MIME_BY_EXT[ext] || '';
}

/**
 * Parse tag mentah (string dipisah koma) jadi array bersih.
 * Truncate: buang tag dari belakang sampai total <= 500 karakter.
 * @returns {{tags:string[], totalChars:number, truncated:boolean}}
 */
function parseTags(raw) {
  const list = String(raw || '').split(',').map((t) => t.trim()).filter(Boolean);
  return normalizeTags(list);
}

/**
 * Normalisasi array tag: buang yang kosong, truncate dari belakang
 * sampai total panjang <= 500 karakter.
 * @returns {{tags:string[], totalChars:number, truncated:boolean}}
 */
function normalizeTags(tags) {
  const list = (Array.isArray(tags) ? tags : []).map((t) => String(t).trim()).filter(Boolean);
  let total = list.reduce((s, t) => s + t.length, 0);
  let truncated = false;
  const kept = [...list];
  while (kept.length > 0 && total > TAG_MAX_TOTAL_CHARS) {
    total -= kept.pop().length;
    truncated = true;
  }
  return { tags: kept, totalChars: total, truncated };
}

/**
 * Validasi file thumbnail (format + ukuran). Dimensi/rasio dicek terpisah
 * di renderer (peringatan, bukan error) karena butuh Image.
 * @returns {{ok:boolean, errors:string[]}}
 */
function validateThumbnailFile({ fileName, fileSize } = {}) {
  const errors = [];
  if (typeof fileName !== 'string' || !thumbnailMimeForFile(fileName)) {
    errors.push('Thumbnail harus JPG atau PNG.');
  }
  if (typeof fileSize !== 'number' || !Number.isFinite(fileSize) || fileSize <= 0) {
    errors.push('Ukuran thumbnail harus lebih dari 0 byte.');
  } else if (fileSize > THUMBNAIL_MAX_BYTES) {
    errors.push('Thumbnail maksimal 50 MB.');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Peringatan dimensi thumbnail (BUKAN error — file tetap bisa di-upload).
 * Aturan YouTube 2026: rekomendasi 3840x2160 (4K) rasio 16:9, lebar min 640px.
 * @returns {string[]} peringatan (kosong kalau sudah ideal).
 */
function validateThumbnailDims({ width, height } = {}) {
  const warnings = [];
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    warnings.push('Dimensi thumbnail tidak bisa dibaca.');
    return warnings;
  }
  if (width < 640) {
    warnings.push(`Lebar thumbnail ${width}px — YouTube minta minimal 640px.`);
  }
  const ratio = width / height;
  if (Math.abs(ratio - 16 / 9) > 0.02) {
    warnings.push('Rasio thumbnail bukan 16:9 — rekomendasi YouTube 3840×2160 (4K).');
  }
  return warnings;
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
 * @param {{title:string, description?:string, privacyStatus:string, publishAt?:string, filePath:string, fileSize:number, tags?:string[], categoryId?:string, madeForKids?:boolean, containsSyntheticMedia?:boolean, defaultLanguage?:string, defaultAudioLanguage?:string, license?:string, embeddable?:boolean, publicStatsViewable?:boolean}} form
 * @returns {{ok:boolean, errors:string[]}} — errors Bahasa Indonesia.
 */
function validateUploadForm({ title, description, privacyStatus, publishAt, filePath, fileSize, tags, categoryId, madeForKids, containsSyntheticMedia, defaultLanguage, defaultAudioLanguage, license, embeddable, publicStatsViewable } = {}) {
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

  if (tags !== undefined) {
    if (!Array.isArray(tags)) {
      errors.push('Tag harus berupa daftar.');
    } else if (tags.reduce((s, t) => s + String(t).length, 0) > TAG_MAX_TOTAL_CHARS) {
      errors.push('Total tag maksimal 500 karakter.');
    }
  }

  if (categoryId !== undefined && categoryId !== null && categoryId !== '' && !YOUTUBE_CATEGORIES.some((c) => c.id === String(categoryId))) {
    errors.push('Kategori tidak dikenal.');
  }

  if (license !== undefined && license !== null && license !== '' && !VALID_LICENSES.includes(license)) {
    errors.push('Lisensi tidak dikenal.');
  }

  for (const lang of [defaultLanguage, defaultAudioLanguage]) {
    if (lang !== undefined && lang !== null && lang !== '' && !VALID_LANGUAGES.includes(lang)) {
      errors.push('Bahasa tidak dikenal (id/en).');
      break;
    }
  }

  for (const b of [madeForKids, containsSyntheticMedia, embeddable, publicStatsViewable]) {
    if (b !== undefined && typeof b !== 'boolean') {
      errors.push('Nilai ya/tidak tidak valid.');
      break;
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Bangun body metadata untuk videos.insert (part=snippet,status).
 * privacyStatus 'scheduled' dipetakan jadi { privacyStatus: 'private', publishAt }.
 * Field baru hanya ditambahkan kalau diisi (panggilan lama tanpa field baru
 * menghasilkan bentuk yang sama seperti sebelumnya).
 * @returns {{snippet:{title:string, description:string, tags?:string[], categoryId?:string, defaultLanguage?:string, defaultAudioLanguage?:string}, status:{privacyStatus:string, publishAt?:string, license?:string, embeddable?:boolean, publicStatsViewable?:boolean, madeForKids?:boolean, selfDeclaredMadeForKids?:boolean, containsSyntheticMedia?:boolean}}}
 */
function buildUploadMetadata({ title, description, privacyStatus, publishAt, tags, categoryId, madeForKids, containsSyntheticMedia, defaultLanguage, defaultAudioLanguage, license, embeddable, publicStatsViewable } = {}) {
  const status = privacyStatus === 'scheduled'
    ? { privacyStatus: 'private' }
    : { privacyStatus };
  if (privacyStatus === 'scheduled' && publishAt) {
    status.publishAt = publishAt;
  }
  if (license !== undefined && license !== null && license !== '') status.license = license;
  if (typeof embeddable === 'boolean') status.embeddable = embeddable;
  if (typeof publicStatsViewable === 'boolean') status.publicStatsViewable = publicStatsViewable;
  if (typeof madeForKids === 'boolean') {
    status.madeForKids = madeForKids;
    status.selfDeclaredMadeForKids = true;
  }
  // Pengungkapan konten AI/altered (A/S): DIDUKUNG videos.insert sejak 30 Okt 2024
  // (Revision History YouTube Data API v3) via status.containsSyntheticMedia.
  if (typeof containsSyntheticMedia === 'boolean') status.containsSyntheticMedia = containsSyntheticMedia;
  const snippet = { title, description: description || '' };
  if (Array.isArray(tags) && tags.length > 0) snippet.tags = tags;
  if (categoryId !== undefined && categoryId !== null && categoryId !== '') snippet.categoryId = String(categoryId);
  if (defaultLanguage) snippet.defaultLanguage = defaultLanguage;
  if (defaultAudioLanguage) snippet.defaultAudioLanguage = defaultAudioLanguage;
  return { snippet, status };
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

/**
 * Pasang thumbnail custom via thumbnails.set (SETELAH videos.insert sukses).
 * POST media upload ke /upload/youtube/v3/thumbnails/set?videoId=...
 * Retry 1x (jeda 2 detik) untuk 404 (video belum siap) atau 5xx.
 * Scope youtube.upload sudah cukup untuk thumbnails.set.
 * @returns {Promise<object>} body respons YouTube.
 */
async function uploadThumbnail({ accessToken, videoId, filePath, fileSize, fetchFn } = {}) {
  const doFetch = fetchFn || fetch;
  const mime = thumbnailMimeForFile(filePath);
  if (!mime) throw new Error('Thumbnail harus JPG atau PNG.');
  if (!videoId) throw new Error('videoId wajib diisi untuk pasang thumbnail.');
  const buf = await fs.promises.readFile(filePath);
  const size = typeof fileSize === 'number' ? fileSize : buf.length;
  const url = `${THUMBNAIL_SET_URL}?videoId=${encodeURIComponent(videoId)}`;
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    const res = await doFetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': mime,
        'Content-Length': String(size),
      },
      body: buf,
    });
    if (res.ok) return res.json().catch(() => ({}));
    if ((res.status === 404 || (res.status >= 500 && res.status < 600)) && attempt === 0) {
      await sleep(2000);
      continue;
    }
    const msg = await extractErrorMessage(res);
    const err = new Error(`Gagal pasang thumbnail: ${msg}`);
    err.status = res.status;
    throw err;
  }
  throw new Error('Gagal pasang thumbnail: percobaan ulang habis.');
}

module.exports = { THUMBNAIL_COST, PLAYLIST_COST, THUMBNAIL_MAX_BYTES, TAG_MAX_TOTAL_CHARS, UPLOAD_INIT_URL, THUMBNAIL_SET_URL, YOUTUBE_CATEGORIES, uploadPoolCost, parseTags, normalizeTags, thumbnailMimeForFile, validateThumbnailFile, validateThumbnailDims, validateUploadForm, buildUploadMetadata, isScopeError, uploadVideo, uploadThumbnail };
