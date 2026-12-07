'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  THUMBNAIL_COST,
  PLAYLIST_COST,
  THUMBNAIL_MAX_BYTES,
  TAG_MAX_TOTAL_CHARS,
  UPLOAD_INIT_URL,
  YOUTUBE_CATEGORIES,
  uploadPoolCost,
  parseTags,
  normalizeTags,
  validateThumbnailFile,
  validateThumbnailDims,
  validateUploadForm,
  buildUploadMetadata,
  isScopeError,
  uploadVideo,
  uploadThumbnail,
} = require('../src/lib/upload');

const MB = 1024 * 1024;
const FUTURE = '2999-01-01T10:00:00Z';
const PAST = '2000-01-01T10:00:00Z';

function validForm(overrides = {}) {
  return {
    title: 'Judul Video',
    description: 'Deskripsi',
    privacyStatus: 'public',
    publishAt: undefined,
    filePath: '/tmp/video.mp4',
    fileSize: 12345,
    ...overrides,
  };
}

// File temp kecil asli; dihapus otomatis setelah test selesai.
function tempFile(t, name, size) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bringas-upload-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, Buffer.alloc(size, 0x61));
  return filePath;
}

// Mock fetch untuk upload: init mengembalikan session URI, PUT mengikuti skenario.
function mockUploadFetch({ putHandler, initLocation = 'https://session.example/upload/abc' } = {}) {
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url === UPLOAD_INIT_URL) {
      return {
        ok: true,
        status: 200,
        headers: { get: (n) => (n.toLowerCase() === 'location' ? initLocation : null) },
        json: async () => ({}),
      };
    }
    return putHandler(url, opts, calls);
  };
  return { fetchFn, calls };
}

function okPut(body) {
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
}

// --- validateUploadForm ---

test('validateUploadForm: judul kosong -> tidak ok', () => {
  const r = validateUploadForm(validForm({ title: '' }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.length > 0);
});

test('validateUploadForm: judul 101 karakter -> tidak ok', () => {
  const r = validateUploadForm(validForm({ title: 'a'.repeat(101) }));
  assert.equal(r.ok, false);
});

test('validateUploadForm: judul valid -> ok', () => {
  const r = validateUploadForm(validForm());
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
});

test('validateUploadForm: judul 100 karakter -> ok', () => {
  assert.equal(validateUploadForm(validForm({ title: 'a'.repeat(100) })).ok, true);
});

test('validateUploadForm: deskripsi >5000 karakter -> tidak ok', () => {
  const r = validateUploadForm(validForm({ description: 'x'.repeat(5001) }));
  assert.equal(r.ok, false);
});

test('validateUploadForm: privacyStatus tidak dikenal -> tidak ok', () => {
  const r = validateUploadForm(validForm({ privacyStatus: 'rahasia' }));
  assert.equal(r.ok, false);
});

test('validateUploadForm: scheduled tanpa publishAt -> tidak ok', () => {
  const r = validateUploadForm(validForm({ privacyStatus: 'scheduled', publishAt: undefined }));
  assert.equal(r.ok, false);
});

test('validateUploadForm: scheduled dengan publishAt masa lalu -> tidak ok', () => {
  const r = validateUploadForm(validForm({ privacyStatus: 'scheduled', publishAt: PAST }));
  assert.equal(r.ok, false);
});

test('validateUploadForm: scheduled dengan publishAt tidak valid -> tidak ok', () => {
  const r = validateUploadForm(validForm({ privacyStatus: 'scheduled', publishAt: 'bukan-tanggal' }));
  assert.equal(r.ok, false);
});

test('validateUploadForm: scheduled dengan publishAt masa depan -> ok', () => {
  const r = validateUploadForm(validForm({ privacyStatus: 'scheduled', publishAt: FUTURE }));
  assert.equal(r.ok, true);
});

test('validateUploadForm: filePath kosong -> tidak ok', () => {
  const r = validateUploadForm(validForm({ filePath: '' }));
  assert.equal(r.ok, false);
});

test('validateUploadForm: fileSize 0 -> tidak ok', () => {
  const r = validateUploadForm(validForm({ fileSize: 0 }));
  assert.equal(r.ok, false);
});

test('validateUploadForm: fileSize negatif -> tidak ok', () => {
  assert.equal(validateUploadForm(validForm({ fileSize: -5 })).ok, false);
});

// --- buildUploadMetadata ---

test('buildUploadMetadata: public dipetakan apa adanya tanpa publishAt', () => {
  const m = buildUploadMetadata({ title: 'T', description: 'D', privacyStatus: 'public' });
  assert.deepEqual(m, { snippet: { title: 'T', description: 'D' }, status: { privacyStatus: 'public' } });
});

test('buildUploadMetadata: unlisted dan private dipetakan apa adanya tanpa publishAt', () => {
  assert.equal(buildUploadMetadata({ title: 'T', privacyStatus: 'unlisted' }).status.privacyStatus, 'unlisted');
  assert.equal(buildUploadMetadata({ title: 'T', privacyStatus: 'private' }).status.privacyStatus, 'private');
  assert.ok(!('publishAt' in buildUploadMetadata({ title: 'T', privacyStatus: 'private' }).status));
});

test('buildUploadMetadata: scheduled -> private + publishAt dipertahankan', () => {
  const m = buildUploadMetadata({ title: 'T', description: 'D', privacyStatus: 'scheduled', publishAt: FUTURE });
  assert.equal(m.status.privacyStatus, 'private');
  assert.equal(m.status.publishAt, FUTURE);
  assert.equal(m.snippet.title, 'T');
});

// --- isScopeError ---

test('isScopeError: 403 insufficientPermissions -> true', () => {
  const err = new Error('The caller does not have permission: insufficientPermissions');
  err.status = 403;
  assert.equal(isScopeError(err), true);
});

test('isScopeError: 403 does not have sufficient permission -> true', () => {
  const err = new Error('The request does not have sufficient permission to upload.');
  err.status = 403;
  assert.equal(isScopeError(err), true);
});

test('isScopeError: 403 lain (quotaExceeded) -> false', () => {
  const err = new Error('quotaExceeded');
  err.status = 403;
  assert.equal(isScopeError(err), false);
});

test('isScopeError: 400 -> false', () => {
  const err = new Error('insufficientPermissions');
  err.status = 400;
  assert.equal(isScopeError(err), false);
});

test('isScopeError: Error tanpa status -> false', () => {
  assert.equal(isScopeError(new Error('insufficientPermissions')), false);
  assert.equal(isScopeError(null), false);
});

// --- konstanta ---

// --- konstanta (v2.3: videos.insert TIDAK lagi makan pool 10.000) ---

test('konstanta: uploadPoolCost 0 tanpa thumbnail, 50 dengan thumbnail', () => {
  // Upload sendiri = 1 slot dari bucket 100/hari, 0 unit pool.
  // Yang makan pool hanya thumbnail (50 unit) dan playlist (50 unit).
  assert.equal(uploadPoolCost(false), 0);
  assert.equal(uploadPoolCost(true), 50);
  assert.equal(uploadPoolCost(false, true), 50);
  assert.equal(uploadPoolCost(true, true), 100);
  assert.equal(THUMBNAIL_COST, 50);
  assert.equal(PLAYLIST_COST, 50);
  assert.ok(UPLOAD_INIT_URL.includes('uploadType=resumable'));
  assert.ok(UPLOAD_INIT_URL.includes('part=snippet,status'));
});

// --- uploadVideo ---

test('uploadVideo: file 100 byte -> 1 chunk, return videoId + url, onProgress akhir = total', async (t) => {
  const filePath = tempFile(t, 'kecil.mp4', 100);
  const progress = [];
  const { fetchFn, calls } = mockUploadFetch({
    putHandler: () => okPut({ id: 'VIDEO123' }),
  });
  const out = await uploadVideo({
    accessToken: 'tok',
    filePath,
    fileSize: 100,
    metadata: buildUploadMetadata({ title: 'T', privacyStatus: 'public' }),
    onProgress: (p) => progress.push(p),
    fetchFn,
  });
  assert.deepEqual(out, { videoId: 'VIDEO123', url: 'https://www.youtube.com/watch?v=VIDEO123' });

  // Init: POST dengan header + body metadata yang benar.
  const init = calls[0];
  assert.equal(init.url, UPLOAD_INIT_URL);
  assert.equal(init.opts.method, 'POST');
  assert.equal(init.opts.headers.Authorization, 'Bearer tok');
  assert.equal(init.opts.headers['Content-Type'], 'application/json');
  assert.equal(init.opts.headers['X-Upload-Content-Length'], '100');
  assert.equal(init.opts.headers['X-Upload-Content-Type'], 'video/mp4');
  assert.equal(JSON.parse(init.opts.body).snippet.title, 'T');

  // PUT: tepat 1 chunk, Content-Range penuh.
  const puts = calls.filter((c) => c.opts.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].opts.headers['Content-Range'], 'bytes 0-99/100');
  assert.equal(puts[0].opts.headers['Content-Length'], '100');

  // onProgress: diawali 0, diakhiri total.
  assert.equal(progress[0].uploaded, 0);
  assert.equal(progress[progress.length - 1].uploaded, 100);
  assert.equal(progress[progress.length - 1].total, 100);
});

test('uploadVideo: MIME dari ekstensi mov -> video/quicktime', async (t) => {
  const filePath = tempFile(t, 'klip.mov', 50);
  const { fetchFn, calls } = mockUploadFetch({ putHandler: () => okPut({ id: 'V1' }) });
  await uploadVideo({
    accessToken: 'tok', filePath, fileSize: 50,
    metadata: buildUploadMetadata({ title: 'T', privacyStatus: 'unlisted' }), fetchFn,
  });
  assert.equal(calls[0].opts.headers['X-Upload-Content-Type'], 'video/quicktime');
});

test('uploadVideo: file 9 MB -> 2 chunk, PUT pertama 308 lalu 200', async (t) => {
  const filePath = tempFile(t, 'besar.mp4', 9 * MB);
  const fileSize = 9 * MB;
  const progress = [];
  let putCount = 0;
  const { fetchFn, calls } = mockUploadFetch({
    putHandler: () => {
      putCount += 1;
      if (putCount === 1) {
        return {
          ok: false, status: 308,
          headers: { get: (n) => (n.toLowerCase() === 'range' ? 'bytes=0-8388607' : null) },
          json: async () => ({}),
        };
      }
      return okPut({ id: 'BIG123' });
    },
  });
  const out = await uploadVideo({
    accessToken: 'tok', filePath, fileSize,
    metadata: buildUploadMetadata({ title: 'T', privacyStatus: 'private' }),
    onProgress: (p) => progress.push(p),
    fetchFn,
  });
  assert.deepEqual(out, { videoId: 'BIG123', url: 'https://www.youtube.com/watch?v=BIG123' });

  const puts = calls.filter((c) => c.opts.method === 'PUT');
  assert.equal(puts.length, 2);
  assert.equal(puts[0].opts.headers['Content-Range'], `bytes 0-8388607/${fileSize}`);
  assert.equal(puts[0].opts.headers['Content-Length'], String(8 * MB));
  assert.equal(puts[1].opts.headers['Content-Range'], `bytes 8388608-${fileSize - 1}/${fileSize}`);
  assert.equal(puts[1].opts.headers['Content-Length'], String(1 * MB));
  assert.equal(progress[progress.length - 1].uploaded, fileSize);
});

test('uploadVideo: init tanpa header Location -> throw', async (t) => {
  const filePath = tempFile(t, 'kecil.mp4', 100);
  const { fetchFn } = mockUploadFetch({ initLocation: null });
  await assert.rejects(
    () => uploadVideo({
      accessToken: 'tok', filePath, fileSize: 100,
      metadata: buildUploadMetadata({ title: 'T', privacyStatus: 'public' }), fetchFn,
    }),
    /Location/,
  );
});

test('uploadVideo: PUT 403 insufficientPermissions -> throw, isScopeError true', async (t) => {
  const filePath = tempFile(t, 'kecil.mp4', 100);
  const { fetchFn } = mockUploadFetch({
    putHandler: () => ({
      ok: false, status: 403,
      headers: { get: () => null },
      json: async () => ({ error: { message: 'The request does not have sufficient permission' } }),
    }),
  });
  let caught = null;
  try {
    await uploadVideo({
      accessToken: 'tok', filePath, fileSize: 100,
      metadata: buildUploadMetadata({ title: 'T', privacyStatus: 'public' }), fetchFn,
    });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, 'harus throw');
  assert.equal(caught.status, 403);
  assert.equal(isScopeError(caught), true);
});

test('uploadVideo: PUT 5xx di-retry sekali lalu berhasil', async (t) => {
  const filePath = tempFile(t, 'kecil.mp4', 100);
  let putCount = 0;
  const { fetchFn, calls } = mockUploadFetch({
    putHandler: () => {
      putCount += 1;
      if (putCount === 1) {
        return { ok: false, status: 500, headers: { get: () => null }, json: async () => ({ error: { message: 'backendError' } }) };
      }
      return okPut({ id: 'RETRY123' });
    },
  });
  const out = await uploadVideo({
    accessToken: 'tok', filePath, fileSize: 100,
    metadata: buildUploadMetadata({ title: 'T', privacyStatus: 'public' }), fetchFn,
  });
  assert.equal(out.videoId, 'RETRY123');
  assert.equal(calls.filter((c) => c.opts.method === 'PUT').length, 2);
});

// --- v2.2.2: tag ---

test('parseTags: koma + spasi + kosong dibersihkan', () => {
  assert.deepEqual(parseTags('a, b, c'), { tags: ['a', 'b', 'c'], totalChars: 3, truncated: false });
  assert.deepEqual(parseTags('  a ,, b  ,'), { tags: ['a', 'b'], totalChars: 2, truncated: false });
  assert.deepEqual(parseTags(''), { tags: [], totalChars: 0, truncated: false });
  assert.deepEqual(parseTags(null), { tags: [], totalChars: 0, truncated: false });
});

test('parseTags: total >500 -> buang tag dari belakang + flag truncated', () => {
  const r = parseTags(`${'x'.repeat(300)}, ${'y'.repeat(300)}`);
  assert.deepEqual(r.tags, ['x'.repeat(300)]);
  assert.equal(r.totalChars, 300);
  assert.equal(r.truncated, true);
});

test('parseTags: total tepat 500 -> tidak truncated', () => {
  const r = parseTags(`${'x'.repeat(250)}, ${'y'.repeat(250)}`);
  assert.equal(r.truncated, false);
  assert.equal(r.totalChars, 500);
  assert.equal(r.tags.length, 2);
});

test('parseTags: satu tag >500 -> dibuang semua', () => {
  const r = parseTags('x'.repeat(501));
  assert.deepEqual(r.tags, []);
  assert.equal(r.truncated, true);
});

test('normalizeTags: array kosong / bukan array -> kosong', () => {
  assert.deepEqual(normalizeTags([]), { tags: [], totalChars: 0, truncated: false });
  assert.deepEqual(normalizeTags(null), { tags: [], totalChars: 0, truncated: false });
  assert.deepEqual(normalizeTags([' a ', '', 'b']), { tags: ['a', 'b'], totalChars: 2, truncated: false });
});

// --- v2.2.2: thumbnail ---

test('validateThumbnailFile: jpg/png valid, gif ditolak, >50MB ditolak', () => {
  assert.equal(validateThumbnailFile({ fileName: 'cover.jpg', fileSize: 1024 }).ok, true);
  assert.equal(validateThumbnailFile({ fileName: 'cover.PNG', fileSize: 50 * 1024 * 1024 }).ok, true);
  assert.equal(validateThumbnailFile({ fileName: 'cover.gif', fileSize: 1024 }).ok, false);
  assert.equal(validateThumbnailFile({ fileName: 'cover.png', fileSize: 50 * 1024 * 1024 + 1 }).ok, false);
  assert.equal(validateThumbnailFile({ fileName: 'cover.png', fileSize: 0 }).ok, false);
  assert.equal(validateThumbnailFile({ fileName: 'cover', fileSize: 1024 }).ok, false);
});

test('validateThumbnailDims: 4K ideal, 720p ideal, lebar <640 / rasio salah -> peringatan', () => {
  assert.deepEqual(validateThumbnailDims({ width: 3840, height: 2160 }), []);
  assert.deepEqual(validateThumbnailDims({ width: 1280, height: 720 }), []);
  assert.deepEqual(validateThumbnailDims({ width: 640, height: 360 }), []);
  assert.equal(validateThumbnailDims({ width: 639, height: 360 }).length, 1);
  assert.equal(validateThumbnailDims({ width: 1000, height: 1000 }).length, 1);
  assert.equal(validateThumbnailDims({ width: 0, height: 0 }).length, 1);
  assert.equal(validateThumbnailDims({}).length, 1);
});

// --- v2.2.2: metadata lengkap ---

test('buildUploadMetadata: semua field baru terkirim', () => {
  const m = buildUploadMetadata({
    title: 'T', description: 'D', privacyStatus: 'public',
    tags: ['rain', 'sleep'], categoryId: '10',
    madeForKids: false, containsSyntheticMedia: true,
    defaultLanguage: 'id', defaultAudioLanguage: 'en',
    license: 'creativeCommon', embeddable: false, publicStatsViewable: true,
  });
  assert.deepEqual(m.snippet.tags, ['rain', 'sleep']);
  assert.equal(m.snippet.categoryId, '10');
  assert.equal(m.snippet.defaultLanguage, 'id');
  assert.equal(m.snippet.defaultAudioLanguage, 'en');
  assert.equal(m.status.license, 'creativeCommon');
  assert.equal(m.status.embeddable, false);
  assert.equal(m.status.publicStatsViewable, true);
  assert.equal(m.status.madeForKids, false);
  assert.equal(m.status.selfDeclaredMadeForKids, true);
  assert.equal(m.status.containsSyntheticMedia, true);
});

test('buildUploadMetadata: madeForKids true + containsSyntheticMedia false eksplisit', () => {
  const m = buildUploadMetadata({ title: 'T', privacyStatus: 'unlisted', madeForKids: true, containsSyntheticMedia: false });
  assert.equal(m.status.madeForKids, true);
  assert.equal(m.status.selfDeclaredMadeForKids, true);
  assert.equal(m.status.containsSyntheticMedia, false);
});

test('buildUploadMetadata: tanpa field baru -> bentuk lama tidak berubah', () => {
  const m = buildUploadMetadata({ title: 'T', description: 'D', privacyStatus: 'public' });
  assert.deepEqual(m, { snippet: { title: 'T', description: 'D' }, status: { privacyStatus: 'public' } });
});

test('validateUploadForm: field baru tidak valid -> tidak ok', () => {
  assert.equal(validateUploadForm(validForm({ tags: ['x'.repeat(501)] })).ok, false);
  assert.equal(validateUploadForm(validForm({ categoryId: '99' })).ok, false);
  assert.equal(validateUploadForm(validForm({ license: 'bogus' })).ok, false);
  assert.equal(validateUploadForm(validForm({ defaultLanguage: 'fr' })).ok, false);
  assert.equal(validateUploadForm(validForm({ madeForKids: 'yes' })).ok, false);
  assert.equal(validateUploadForm(validForm({ containsSyntheticMedia: 1 })).ok, false);
});

test('validateUploadForm: field baru valid -> ok', () => {
  const r = validateUploadForm(validForm({
    tags: ['a', 'b'], categoryId: '10', madeForKids: false, containsSyntheticMedia: true,
    defaultLanguage: 'id', defaultAudioLanguage: 'en', license: 'youtube', embeddable: true, publicStatsViewable: false,
  }));
  assert.equal(r.ok, true);
});

// --- v2.2.2: konstanta + biaya ---

test('konstanta v2.2.2: THUMBNAIL_COST 50, maks 50MB, 15 kategori, total 1650', () => {
  assert.equal(THUMBNAIL_COST, 50);
  assert.equal(THUMBNAIL_MAX_BYTES, 50 * 1024 * 1024);
  assert.equal(TAG_MAX_TOTAL_CHARS, 500);
  assert.equal(YOUTUBE_CATEGORIES.length, 15);
  assert.equal(YOUTUBE_CATEGORIES.find((c) => c.id === '10').label, 'Music');
  assert.equal(uploadPoolCost(false), 0);
  assert.equal(uploadPoolCost(true), 50);
  assert.equal(uploadPoolCost(false, true), 50);
  assert.equal(uploadPoolCost(true, true), 100);
});

// --- v2.2.2: uploadThumbnail ---

function mockThumbFetch(handler) {
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, opts });
    return handler(url, opts, calls);
  };
  return { fetchFn, calls };
}

test('uploadThumbnail: sukses -> POST thumbnails/set + Content-Type png', async (t) => {
  const filePath = tempFile(t, 'cover.png', 100);
  const { fetchFn, calls } = mockThumbFetch(() => ({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => ({ items: [{ maxres: { url: 'https://x/t.jpg' } }] }),
  }));
  const out = await uploadThumbnail({ accessToken: 'tok', videoId: 'VID123', filePath, fileSize: 100, fetchFn });
  assert.ok(out.items);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=VID123'));
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer tok');
  assert.equal(calls[0].opts.headers['Content-Type'], 'image/png');
  assert.equal(calls[0].opts.headers['Content-Length'], '100');
  assert.ok(Buffer.isBuffer(calls[0].opts.body));
  assert.equal(calls[0].opts.body.length, 100);
});

test('uploadThumbnail: MIME jpg dari ekstensi .jpg', async (t) => {
  const filePath = tempFile(t, 'cover.jpg', 50);
  const { fetchFn, calls } = mockThumbFetch(() => ({
    ok: true, status: 200, headers: { get: () => null }, json: async () => ({}),
  }));
  await uploadThumbnail({ accessToken: 'tok', videoId: 'V1', filePath, fileSize: 50, fetchFn });
  assert.equal(calls[0].opts.headers['Content-Type'], 'image/jpeg');
});

test('uploadThumbnail: 500 lalu 200 -> retry sekali, sukses', async (t) => {
  const filePath = tempFile(t, 'cover.png', 10);
  let n = 0;
  const { fetchFn, calls } = mockThumbFetch(() => {
    n += 1;
    if (n === 1) return { ok: false, status: 500, headers: { get: () => null }, json: async () => ({ error: { message: 'backendError' } }) };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
  });
  await uploadThumbnail({ accessToken: 'tok', videoId: 'V1', filePath, fileSize: 10, fetchFn });
  assert.equal(calls.length, 2);
});

test('uploadThumbnail: 404 lalu 200 -> retry sekali (video belum siap), sukses', async (t) => {
  const filePath = tempFile(t, 'cover.png', 10);
  let n = 0;
  const { fetchFn, calls } = mockThumbFetch(() => {
    n += 1;
    if (n === 1) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({ error: { message: 'videoNotFound' } }) };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
  });
  await uploadThumbnail({ accessToken: 'tok', videoId: 'V1', filePath, fileSize: 10, fetchFn });
  assert.equal(calls.length, 2);
});

test('uploadThumbnail: 400 -> throw sekali, tanpa retry', async (t) => {
  const filePath = tempFile(t, 'cover.png', 10);
  const { fetchFn, calls } = mockThumbFetch(() => ({
    ok: false, status: 400, headers: { get: () => null },
    json: async () => ({ error: { message: 'invalidThumbnail' } }),
  }));
  await assert.rejects(
    () => uploadThumbnail({ accessToken: 'tok', videoId: 'V1', filePath, fileSize: 10, fetchFn }),
    /invalidThumbnail/,
  );
  assert.equal(calls.length, 1);
});

test('uploadThumbnail: 403 insufficientPermissions -> throw, isScopeError true', async (t) => {
  const filePath = tempFile(t, 'cover.png', 10);
  const { fetchFn } = mockThumbFetch(() => ({
    ok: false, status: 403, headers: { get: () => null },
    json: async () => ({ error: { message: 'The request does not have sufficient permission' } }),
  }));
  let caught = null;
  try {
    await uploadThumbnail({ accessToken: 'tok', videoId: 'V1', filePath, fileSize: 10, fetchFn });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught);
  assert.equal(caught.status, 403);
  assert.equal(isScopeError(caught), true);
});

test('uploadThumbnail: ekstensi gif -> throw sebelum fetch', async (t) => {
  const filePath = tempFile(t, 'cover.gif', 10);
  let called = 0;
  const fetchFn = async () => { called += 1; return { ok: true, status: 200, json: async () => ({}) }; };
  await assert.rejects(
    () => uploadThumbnail({ accessToken: 'tok', videoId: 'V1', filePath, fileSize: 10, fetchFn }),
    /JPG atau PNG/,
  );
  assert.equal(called, 0);
});
