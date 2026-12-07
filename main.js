'use strict';
/**
 * main.js — BRINGAS MANAJEMENT v1.2.0 — baca + upload / jadwal.
 * Electron main process: window, menu, IPC, OAuth loopback, refresh, upload.
 * Tanpa live / translate / AdSense. 1 project saja.
 */

const { app, BrowserWindow, Menu, ipcMain, shell, dialog } = require('electron');
const http = require('http');
const crypto = require('crypto');
const path = require('path');

const { ChannelStore } = require('./src/lib/store');
const { TokenStore } = require('./src/lib/tokenStore');
const { QuotaLedger, UploadBucket, UPLOAD_DAILY_LIMIT, COST } = require('./src/lib/quota');
const { getChannel, getLatestPublicVideo, getRecentVideos, getDraftCount, getVideoStatistics, getPlaylists, addVideoToPlaylist } = require('./src/lib/youtube');
const { queryWatchTime28, queryWatchTime365, queryViewsByDay, queryRevenue } = require('./src/lib/analytics');
const { yppProgress, yppDisplayLabel, rotationFlags, trendDelta, viewsDelta } = require('./src/lib/ypp');
const { validateUploadForm, buildUploadMetadata, isScopeError, uploadVideo, uploadThumbnail, validateThumbnailFile, normalizeTags, uploadPoolCost, THUMBNAIL_COST, PLAYLIST_COST } = require('./src/lib/upload');
const { buildAuthUrl, exchangeCode, refreshAccessToken } = require('./src/lib/oauth');

const DRAFT_MAX_PAGES = 20; // <=1000 video saat hitung draft

let mainWindow = null;
let store = null;      // ChannelStore
let tokenStore = null; // TokenStore (terenkripsi)
let quota = null;      // QuotaLedger (pool 10.000 unit)
let uploadBucket = null; // UploadBucket (100 videos.insert/hari, bucket sendiri)
let lastRefreshAt = null;
let refreshTimer = null;

function userDataDir() {
  return app.getPath('userData');
}

function initStores() {
  const dir = userDataDir();
  store = new ChannelStore(path.join(dir, 'bringas-manajement.json'));
  tokenStore = new TokenStore(dir);
  quota = QuotaLedger.fromJSON(store.getQuotaState());
  uploadBucket = UploadBucket.fromJSON(store.getUploadState());
}

function saveQuota() {
  if (store && quota) store.saveQuotaState(quota.toJSON());
}

function saveUploads() {
  if (store && uploadBucket) store.saveUploadState(uploadBucket.toJSON());
}

/** Ringkasan slot upload hari ini untuk UI (header + form upload). */
function uploadsTodaySummary() {
  return {
    used: uploadBucket.used,
    limit: UPLOAD_DAILY_LIMIT,
    remaining: uploadBucket.remaining,
    date: uploadBucket.date,
  };
}

/** Access token segar dari refresh token channel. */
async function getAccessToken(channelId) {
  const settings = store.getSettings();
  const refreshToken = tokenStore.get(channelId);
  if (!refreshToken) throw new Error('Refresh token tidak ditemukan — tambah ulang channel ini.');
  if (!settings.clientId || !settings.clientSecret) {
    throw new Error('Client ID / Secret belum diisi di Settings.');
  }
  const tok = await refreshAccessToken({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    refreshToken,
  });
  if (!tok.access_token) throw new Error('Gagal refresh access token.');
  return tok.access_token;
}

/**
 * Refresh SATU channel. Mengembalikan snapshot (disimpan ke cache).
 * Biaya Data API dicatat ke QuotaLedger; Analytics cost 0.
 */
async function refreshOneChannel(channelId) {
  const ch = store.getChannel(channelId);
  if (!ch) throw new Error('Channel tidak ditemukan.');
  const accessToken = await getAccessToken(channelId);

  // Estimasi biaya minimal per channel: channels 1 + latest 1 + recent 1 +
  // statistik video 1 + draft (pages + batches) — pakai angka aman 9 unit untuk gate awal.
  const ESTIMATED_PER_CHANNEL = 9;
  if (!quota.canSpend(ESTIMATED_PER_CHANNEL)) {
    throw new Error(`Kuota Data API habis (sisa ${quota.remaining}). ${quota.resetLabel}.`);
  }

  let spent = 0;
  const spend = (units) => {
    if (quota.record(units)) spent += units;
    else throw new Error(`Kuota Data API habis di tengah refresh (sisa ${quota.remaining}).`);
  };

  // 1) Channel info — cost 1
  const info = await getChannel(channelId, accessToken);
  spend(COST['channels.list']);
  if (!info) throw new Error('Channel tidak ditemukan di YouTube (mungkin dihapus).');

  // 2) Video publik terbaru — cost 1
  const latest = await getLatestPublicVideo(info.uploadsPlaylistId, accessToken);
  spend(COST['playlistItems.list']);

  // 3) Draft (private+unlisted) — 1 unit/halaman playlist + 1 unit/batch 50
  const drafts = await getDraftCount(info.uploadsPlaylistId, accessToken, undefined, { maxPages: DRAFT_MAX_PAGES });
  spend(drafts.pagesUsed * COST['playlistItems.list'] + Math.ceil(drafts.totalChecked / 50) * COST['videos.list']);

  // 4) Video terbaru (20) untuk detail view — cost 1
  const recent = await getRecentVideos(info.uploadsPlaylistId, accessToken, 20);
  spend(COST['playlistItems.list']);

  // 4b) Statistik views per video terbaru (Top Video di detail view) — cost 1
  // per batch 50 id (di sini <= 20 id = 1 panggilan). Gagal -> topVideos kosong,
  // jangan gagalkan refresh.
  let topVideos = [];
  try {
    const stats = await getVideoStatistics(recent.map((v) => v.videoId), accessToken);
    spend(COST['videos.list']);
    const byId = new Map(stats.map((s) => [s.videoId, s.viewCount]));
    const prevTop = (() => {
      const old = store.getCache(channelId);
      const arr = old && old.data && Array.isArray(old.data.topVideos) ? old.data.topVideos : [];
      return new Map(arr.map((t) => [t.videoId, t.viewCount]));
    })();
    topVideos = recent
      .map((v) => {
        const vc = byId.has(v.videoId) ? byId.get(v.videoId) : 0;
        const prev = prevTop.has(v.videoId) ? prevTop.get(v.videoId) : null;
        return {
          videoId: v.videoId,
          title: v.title,
          publishedAt: v.publishedAt,
          viewCount: vc,
          viewsDelta: prev === null ? null : vc - prev,
        };
      })
      .sort((a, b) => b.viewCount - a.viewCount)
      .slice(0, 5);
  } catch (e) {
    topVideos = [];
  }

  // 5) Analytics — cost 0 di ledger pool (kuota terpisah). Gagal -> 0 jam, jangan gagalkan refresh.
  // analyticsCallsThisRefresh menghitung panggilan Analytics yang benar-benar
  // dikirim (watch 2 + revenue 1 + views7d 1 = maks 4) — kuota terpisah, tapi
  // jangan disembunyikan biayanya.
  let analyticsCalls = 0;
  let watch28 = { minutes: 0, hours: 0, startDate: '', endDate: '' };
  let watch365 = { minutes: 0, hours: 0, startDate: '', endDate: '' };
  let analyticsError = '';
  try {
    analyticsCalls += 2;
    [watch28, watch365] = await Promise.all([
      queryWatchTime28(channelId, accessToken),
      queryWatchTime365(channelId, accessToken),
    ]);
  } catch (e) {
    analyticsError = e.message || String(e);
  }

  // 5b) Views per hari 7 hari terakhir — JUJUR: bukan realtime 48 jam Studio.
  // Data Analytics baru settle 2-3 hari kemudian; hari terakhir bisa kosong.
  // Gagal -> views7dError, jangan gagalkan refresh.
  let views7d = { days: [], startDate: '', endDate: '' };
  let views7dError = '';
  try {
    analyticsCalls += 1;
    views7d = await queryViewsByDay(channelId, accessToken, 7);
  } catch (e) {
    views7dError = e.message || String(e);
  }

  // 6) Revenue (opsional) — gagal -> null, bukan error.
  analyticsCalls += 1;
  const revenue28 = await queryRevenue(channelId, accessToken, 28);

  // 7) Pelacak syarat monetisasi YPP (ganti estimasi licensedContent v2.1).
  // Syarat angka saja (1.000 subs + 4.000 jam/12 bln); keputusan akhir di YouTube.
  const ypp = yppProgress(info.subscriberCount, watch365.hours);
  const autoStatus = ypp.ready ? 'siap' : 'proses';
  // Override manual user menang atas pelacak otomatis.
  const manual = ch.manualMonet;
  const monetDisplay = manual === 'monet' ? 'manual-monet'
    : manual === 'belum' ? 'manual-belum'
    : autoStatus;

  const snapshot = {
    channelId: info.id,
    title: info.title,
    thumbnail: info.thumbnail,
    subscriberCount: info.subscriberCount,
    videoCount: info.videoCount,
    viewCount: info.viewCount,
    uploadsPlaylistId: info.uploadsPlaylistId,
    latestPublic: latest,
    drafts,
    recent: recent.slice(0, 5),
    topVideos,
    views7d,
    views7dError,
    analyticsCallsThisRefresh: analyticsCalls,
    watch28,
    watch365,
    analyticsEndDate: watch28.endDate || watch365.endDate || '',
    analyticsError,
    revenue28,
    monet: {
      subs: ypp.subs,
      hours: ypp.hours,
      ready: ypp.ready,
      status: autoStatus,
      display: monetDisplay,
      manual: manual || null,
      autoStatus,
    },
    quotaSpentThisRefresh: spent,
    fetchedAt: new Date().toISOString(),
    isCache: false,
  };

  store.updateChannel(channelId, { title: info.title, thumbnail: info.thumbnail });
  store.setCache(channelId, snapshot);
  // Histori tren: hanya kalau Analytics berhasil (jam 0 saat gagal = data palsu).
  // viewCount ikut tercatat di titik yang sama (untuk delta views di kartu).
  if (!analyticsError) {
    store.recordHistory(channelId, {
      date: snapshot.fetchedAt,
      subs: info.subscriberCount,
      watch28: watch28.hours,
      watch365: watch365.hours,
      viewCount: info.viewCount,
    });
  }
  saveQuota();
  return snapshot;
}

/** Refresh semua channel, satu per satu (hemat kuota, error per channel). */
async function refreshAllChannels() {
  const channels = store.getChannels();
  if (channels.length === 0) return { results: [], errors: [], quota: quota.toJSON() };
  const estimated = channels.length * 9;
  if (!quota.canSpend(estimated)) {
    throw new Error(
      `Refresh massal diblokir: butuh ~${estimated} unit, sisa kuota ${quota.remaining}. ${quota.resetLabel}. ` +
      'Refresh satu channel saja, atau tunggu reset.',
    );
  }
  const results = [];
  const errors = [];
  for (const ch of channels) {
    try {
      results.push(await refreshOneChannel(ch.channelId));
    } catch (e) {
      errors.push({ channelId: ch.channelId, title: ch.title, error: e.message || String(e) });
      // Fallback: cache lama tetap tampil (isCache=true).
    }
  }
  lastRefreshAt = new Date().toISOString();
  return { results, errors, quota: quota.toJSON(), lastRefreshAt };
}

/** OAuth Desktop: server loopback 127.0.0.1:PORT, buka browser sistem. */
function startOAuthFlow() {
  return new Promise((resolve, reject) => {
    const settings = store.getSettings();
    if (!settings.clientId || !settings.clientSecret) {
      reject(new Error('Isi Client ID dan Client Secret di Settings dulu.'));
      return;
    }
    const state = crypto.randomBytes(16).toString('hex');
    let settled = false;
    const done = (err, value) => {
      if (settled) return;
      settled = true;
      try { server.close(); } catch { /* abaikan */ }
      if (err) reject(err);
      else resolve(value);
    };

    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname !== '/oauth/callback') {
          res.writeHead(404); res.end('Not found'); return;
        }
        const code = url.searchParams.get('code');
        const returnedState = url.searchParams.get('state');
        const oauthError = url.searchParams.get('error');
        if (oauthError || !code || returnedState !== state) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h1>Gagal</h1><p>Login dibatalkan atau tidak valid. Tutup tab ini.</p>');
          done(new Error(oauthError || 'Kode OAuth tidak diterima.'));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>Berhasil!</h1><p>Channel terhubung. Kembali ke aplikasi BRINGAS MANAJEMENT.</p>');

        const redirectUri = `http://127.0.0.1:${server.address().port}/oauth/callback`;
        const tokens = await exchangeCode({
          clientId: settings.clientId,
          clientSecret: settings.clientSecret,
          code,
          redirectUri,
        });
        if (!tokens.refresh_token) {
          done(new Error('Google tidak mengembalikan refresh token. Coba lagi (prompt consent sudah diaktifkan).'));
          return;
        }
        // Kenali channel dari token ini: channels.list mine=true.
        const info = await getChannel('mine', tokens.access_token);
        if (!info) {
          done(new Error('Tidak bisa membaca channel dari akun Google ini.'));
          return;
        }
        const added = store.addChannel({ channelId: info.id, title: info.title, thumbnail: info.thumbnail });
        if (!added.ok && added.reason !== 'channel sudah ditambahkan') {
          done(new Error(added.reason || 'Gagal menambah channel.'));
          return;
        }
        tokenStore.save(info.id, tokens.refresh_token);
        // Token baru membawa semua scope (termasuk youtube.upload v2.2 dan
        // youtube v2.3 untuk playlist).
        store.updateChannel(info.id, { uploadReady: true, playlistReady: true });
        // Refresh awal supaya tabel langsung terisi.
        let snapshot = null;
        try { snapshot = await refreshOneChannel(info.id); } catch (e) { snapshot = { error: e.message }; }
        done(null, { channel: { channelId: info.id, title: info.title }, snapshot, alreadyAdded: added.reason === 'channel sudah ditambahkan' });
      } catch (e) {
        try { res.writeHead(500); res.end('Error'); } catch { /* abaikan */ }
        done(e);
      }
    });

    server.on('error', (e) => done(e));
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const redirectUri = `http://127.0.0.1:${port}/oauth/callback`;
      const authUrl = buildAuthUrl({ clientId: settings.clientId, redirectUri, state });
      shell.openExternal(authUrl).catch((e) => done(e));
    });
    // Timeout 5 menit — user kelamaan di browser.
    setTimeout(() => done(new Error('Login timeout (5 menit). Coba lagi.')), 5 * 60 * 1000);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 600,
    title: 'BRINGAS MANAJEMENT',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Refresh Semua', accelerator: 'F5', click: () => mainWindow && mainWindow.webContents.send('bringas:refresh-all') },
        { label: 'Export CSV', click: () => mainWindow && mainWindow.webContents.send('bringas:export-csv') },
        { type: 'separator' },
        { role: 'quit', label: 'Keluar' },
      ],
    },
    {
      label: 'Channel',
      submenu: [
        { label: 'Tambah Channel…', click: () => mainWindow && mainWindow.webContents.send('bringas:add-channel') },
        { label: 'Settings…', click: () => mainWindow && mainWindow.webContents.send('bringas:open-settings') },
      ],
    },
    {
      label: 'Bantuan',
      submenu: [
        { label: 'Tentang BRINGAS MANAJEMENT', click: () => dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: 'BRINGAS MANAJEMENT v1.2.0',
          message: 'BRINGAS MANAJEMENT v1.2.0 — baca + upload / jadwal.\n\nBaca banyak channel YouTube sekaligus, upload & jadwalkan video dari aplikasi.\nMonet di aplikasi ini hanya pelacak syarat angka YPP; status resmi ada di YouTube Studio > Earn.',
        }) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function scheduleAutoRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
  const minutes = store.getSettings().refreshIntervalMinutes || 10;
  refreshTimer = setInterval(async () => {
    if (!mainWindow) return;
    try {
      const out = await refreshAllChannels();
      mainWindow.webContents.send('bringas:auto-refreshed', out);
    } catch (e) {
      mainWindow.webContents.send('bringas:auto-refresh-failed', { error: e.message || String(e) });
    }
  }, minutes * 60 * 1000);
  if (refreshTimer.unref) refreshTimer.unref();
}

function registerIpc() {
  ipcMain.handle('bringas:getState', () => {
    const channels = store.getChannels();
    const cache = store.getAllCache();
    const history = store.getAllHistory();
    // Rotasi + tren dihitung di main (satu implementasi di ypp.js) lalu dikirim ke renderer.
    const rotation = rotationFlags(channels.map((ch) => {
      const snap = cache[ch.channelId];
      const d = snap ? snap.data : null;
      return { channelId: ch.channelId, latestPublicISO: d && d.latestPublic ? d.latestPublic.publishedAt : null };
    }));
    const trends = {};
    for (const ch of channels) {
      const h = history[ch.channelId] || [];
      trends[ch.channelId] = { ...trendDelta(h), views: viewsDelta(h) };
    }
    return {
      channels,
      cache,
      history,
      rotation,
      trends,
      settings: { ...store.getSettings(), clientSecret: store.getSettings().clientSecret ? '••••••••' : '' },
      quota: quota.toJSON(),
      uploadsToday: uploadsTodaySummary(),
      quotaResetLabel: quota.resetLabel,
      lastRefreshAt,
    };
  });

  ipcMain.handle('bringas:addChannel', async () => {
    // Jumlah channel TIDAK dibatasi (v2.1).
    return startOAuthFlow();
  });

  ipcMain.handle('bringas:refreshAll', async () => refreshAllChannels());

  ipcMain.handle('bringas:refreshOne', async (_e, channelId) => {
    const snapshot = await refreshOneChannel(channelId);
    lastRefreshAt = new Date().toISOString();
    return { snapshot, quota: quota.toJSON(), lastRefreshAt };
  });

  ipcMain.handle('bringas:removeChannel', async (_e, channelId) => {
    tokenStore.remove(channelId);
    return { ok: store.removeChannel(channelId) };
  });

  // Login ulang OAuth untuk SATU channel (v2.2: token lama tidak punya scope upload).
  // Harus login dengan akun Google pemilik channel ini. Token baru menggantikan yang lama.
  ipcMain.handle('bringas:reauthChannel', async (_e, channelId) => {
    const out = await startOAuthFlow();
    const matched = Boolean(out && out.channel && out.channel.channelId === channelId);
    return { ...out, matched };
  });

  // Daftar playlist milik channel tujuan (dropdown form upload, v2.3).
  // playlists.list part=snippet, max 50 — cost 1 unit pool per panggilan.
  ipcMain.handle('bringas:getPlaylists', async (_e, channelId) => {
    const ch = store.getChannel(channelId);
    if (!ch) throw new Error('Channel tidak ditemukan.');
    const accessToken = await getAccessToken(channelId);
    const playlists = await getPlaylists(channelId, accessToken);
    quota.record(COST['playlists.list']);
    saveQuota();
    return { playlists, quota: quota.toJSON() };
  });

  // Upload video ke channel yang dipilih (v2.2 + v2.2.2: metadata lengkap + thumbnail).
  // Hanya jalan atas perintah eksplisit user.
  ipcMain.handle('bringas:uploadVideo', async (_e, payload) => {
    const { channelId, filePath, fileName, title, description, privacyStatus, publishAt,
      tags, categoryId, madeForKids, containsSyntheticMedia, defaultLanguage, defaultAudioLanguage,
      license, embeddable, publicStatsViewable, thumbnailPath, playlistId } = payload || {};
    const ch = store.getChannel(channelId);
    if (!ch) throw new Error('Channel tidak ditemukan.');
    const fs = require('fs');
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      throw new Error('File video tidak ditemukan. Pilih ulang file-nya.');
    }
    if (!stat.isFile() || stat.size <= 0) throw new Error('File video tidak valid (kosong / bukan file).');
    // Thumbnail (opsional): validasi file di main juga (defense in depth).
    let thumbStat = null;
    if (thumbnailPath) {
      try {
        thumbStat = fs.statSync(thumbnailPath);
      } catch {
        throw new Error('File thumbnail tidak ditemukan. Pilih ulang file-nya.');
      }
      if (!thumbStat.isFile() || thumbStat.size <= 0) throw new Error('File thumbnail tidak valid (kosong / bukan file).');
      const thumbCheck = validateThumbnailFile({ fileName: thumbnailPath, fileSize: thumbStat.size });
      if (!thumbCheck.ok) throw new Error(thumbCheck.errors.join(' '));
    }
    const tagsNorm = normalizeTags(tags);
    const check = validateUploadForm({
      title, description, privacyStatus, publishAt, filePath, fileSize: stat.size,
      tags: tagsNorm.tags, categoryId, madeForKids, containsSyntheticMedia,
      defaultLanguage, defaultAudioLanguage, license, embeddable, publicStatsViewable,
    });
    if (!check.ok) throw new Error(check.errors.join(' '));
    // Kuota upload 2026 (3 bucket): videos.insert = 1 slot dari bucket 100/hari,
    // BUKAN dari pool 10.000. Yang makan pool hanya thumbnail (50 unit) dan
    // playlist (50 unit, kalau dipilih).
    if (!uploadBucket.canUpload()) {
      throw new Error(`Slot upload hari ini habis (${uploadBucket.used}/${UPLOAD_DAILY_LIMIT}). ${uploadBucket.resetLabel}.`);
    }
    const poolCost = uploadPoolCost(Boolean(thumbnailPath), Boolean(playlistId));
    if (poolCost > 0 && !quota.canSpend(poolCost)) {
      throw new Error(`Kuota pool tidak cukup (butuh ${poolCost} unit untuk ${[
        thumbnailPath ? 'thumbnail (50)' : null,
        playlistId ? 'playlist (50)' : null,
      ].filter(Boolean).join(' + ')}, sisa ${quota.remaining}). ${quota.resetLabel}.`);
    }
    const accessToken = await getAccessToken(channelId);
    const metadata = buildUploadMetadata({
      title, description, privacyStatus, publishAt,
      tags: tagsNorm.tags, categoryId, madeForKids, containsSyntheticMedia,
      defaultLanguage, defaultAudioLanguage, license, embeddable, publicStatsViewable,
    });
    const win = mainWindow;
    const onProgress = ({ uploaded, total }) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('bringas:upload-progress', { channelId, uploaded, total });
      }
    };
    let result;
    try {
      result = await uploadVideo({ accessToken, filePath, fileSize: stat.size, metadata, onProgress });
    } catch (e) {
      if (isScopeError(e)) {
        store.updateChannel(channelId, { uploadReady: false });
        const err = new Error('Login ulang diperlukan untuk mengaktifkan upload (token channel ini belum punya scope youtube.upload). Klik "Login Ulang" lalu coba upload lagi.');
        err.code = 'NEED_REAUTH';
        throw err;
      }
      throw e;
    }
    // Sukses: catat 1 slot upload di bucket 100/hari (termasuk sukses parsial
    // thumbnail-gagal — videonya tetap ter-upload). Pool TIDAK berkurang.
    uploadBucket.recordUpload();
    saveUploads();
    // Thumbnail: SETELAH video sukses. Gagal thumbnail = sukses parsial,
    // video tetap ter-upload (jangan laporkan upload gagal).
    let thumbnailOk = null;
    let thumbnailError = null;
    if (thumbnailPath) {
      try {
        await uploadThumbnail({ accessToken, videoId: result.videoId, filePath: thumbnailPath, fileSize: thumbStat.size });
        quota.record(THUMBNAIL_COST);
        thumbnailOk = true;
      } catch (e) {
        thumbnailOk = false;
        thumbnailError = e.message || String(e);
      }
    }
    saveQuota();
    // Playlist: SETELAH video sukses. Gagal masuk playlist = sukses parsial,
    // video tetap ter-upload (jangan laporkan upload gagal) — sama seperti thumbnail.
    // SCOPE: playlistItems.insert butuh scope youtube (youtube.upload TIDAK cukup);
    // 403 scope -> tandai playlistReady false + pesan login ulang yang jelas.
    let playlistOk = null;
    let playlistError = null;
    if (playlistId) {
      if (ch.playlistReady === false) {
        playlistOk = false;
        playlistError = 'Login ulang diperlukan untuk mengaktifkan playlist (token channel ini belum punya scope youtube). Klik "Login Ulang" lalu coba upload lagi.';
      } else {
        try {
          await addVideoToPlaylist(playlistId, result.videoId, accessToken);
          quota.record(PLAYLIST_COST);
          playlistOk = true;
        } catch (e) {
          playlistOk = false;
          if (isScopeError(e)) {
            store.updateChannel(channelId, { playlistReady: false });
            playlistError = 'Login ulang diperlukan untuk mengaktifkan playlist (token channel ini belum punya scope youtube). Klik "Login Ulang" lalu coba upload lagi.';
          } else {
            playlistError = e.message || String(e);
          }
        }
      }
    }
    saveQuota();
    let snapshot = null;
    try { snapshot = await refreshOneChannel(channelId); } catch (e) { snapshot = { error: e.message }; }
    return { videoId: result.videoId, url: result.url, fileName: fileName || '', quota: quota.toJSON(), uploadsToday: uploadsTodaySummary(), snapshot, thumbnailOk, thumbnailError, playlistOk, playlistError };
  });

  ipcMain.handle('bringas:setManualMonet', async (_e, channelId, value) => {
    const ok = store.setManualMonet(channelId, value);
    const cached = store.getCache(channelId);
    if (ok && cached && cached.data.monet) {
      const manual = value;
      // Hitung ulang status otomatis dari angka mentah (tahan terhadap cache lama).
      const ypp = yppProgress(
        cached.data.subscriberCount || 0,
        cached.data.watch365 ? cached.data.watch365.hours : 0,
      );
      const auto = ypp.ready ? 'siap' : 'proses';
      const display = manual === 'monet' ? 'manual-monet' : manual === 'belum' ? 'manual-belum' : auto;
      cached.data.monet = {
        ...cached.data.monet,
        subs: ypp.subs,
        hours: ypp.hours,
        ready: ypp.ready,
        status: auto,
        display,
        manual: manual || null,
        autoStatus: auto,
      };
      store.setCache(channelId, cached.data);
    }
    return { ok };
  });

  ipcMain.handle('bringas:getSettings', () => {
    const s = store.getSettings();
    return { ...s, clientSecret: s.clientSecret ? '••••••••' : '' };
  });

  ipcMain.handle('bringas:saveSettings', async (_e, patch) => {
    // Jangan timpa secret dengan placeholder mask.
    const clean = { ...patch };
    if (clean.clientSecret === '••••••••') delete clean.clientSecret;
    const saved = store.saveSettings(clean);
    scheduleAutoRefresh();
    return { ...saved, clientSecret: saved.clientSecret ? '••••••••' : '' };
  });

  ipcMain.handle('bringas:exportCsv', async () => {
    const rows = [['Nama Channel', 'Channel ID', 'Video Upload', 'Terakhir Publik (WIB)', 'Draft (private+unlisted)', 'Subscriber', 'Jam Tayang 28h', 'Jam Tayang 12bln', 'Monet (perkiraan)', 'Data Analytics Terakhir']];
    const { formatPublishedAtWIB } = require('./src/lib/time');
    const { formatDateShortID } = require('./src/lib/time');
    for (const ch of store.getChannels()) {
      const snap = store.getCache(ch.channelId);
      const d = snap ? snap.data : null;
      rows.push([
        ch.title, ch.channelId,
        d ? d.videoCount : '',
        d && d.latestPublic ? formatPublishedAtWIB(d.latestPublic.publishedAt) : '',
        d ? d.drafts.draft : '',
        d ? d.subscriberCount : '',
        d ? d.watch28.hours : '',
        d ? d.watch365.hours : '',
        d && d.monet ? yppDisplayLabel(d.monet.display || d.monet.status) : '',
        d ? formatDateShortID(d.analyticsEndDate) : '',
      ]);
    }
    const csv = rows.map((r) => r.map((v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
      title: 'Export CSV',
      defaultPath: `bringas-manajement-${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    const fs = require('fs');
    fs.writeFileSync(filePath, `\uFEFF${csv}`, 'utf8');
    return { ok: true, filePath };
  });
}

app.whenReady().then(() => {
  initStores();
  registerIpc();
  buildMenu();
  createWindow();
  scheduleAutoRefresh();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
