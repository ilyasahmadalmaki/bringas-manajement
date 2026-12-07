'use strict';
/**
 * main.js — BRINGAS MANAJEMENT Reader Desktop v1 (read-only).
 * Electron main process: window, menu, IPC, OAuth loopback, refresh.
 * TANPA upload / live / translate / AdSense. 1 project saja.
 */

const { app, BrowserWindow, Menu, ipcMain, shell, dialog } = require('electron');
const http = require('http');
const crypto = require('crypto');
const path = require('path');

const { ChannelStore } = require('./src/lib/store');
const { TokenStore } = require('./src/lib/tokenStore');
const { QuotaLedger, COST } = require('./src/lib/quota');
const { getChannel, getLatestPublicVideo, getRecentVideos, getDraftCount, getVideoDetails } = require('./src/lib/youtube');
const { queryWatchTime28, queryWatchTime365, queryRevenue } = require('./src/lib/analytics');
const { estimateMonetization, monetFromRevenue } = require('./src/lib/monet');
const { buildAuthUrl, exchangeCode, refreshAccessToken } = require('./src/lib/oauth');

const MAX_CHANNELS = 10;
const DRAFT_MAX_PAGES = 20; // <=1000 video saat hitung draft

let mainWindow = null;
let store = null;      // ChannelStore
let tokenStore = null; // TokenStore (terenkripsi)
let quota = null;      // QuotaLedger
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
}

function saveQuota() {
  if (store && quota) store.saveQuotaState(quota.toJSON());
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
  // draft (pages + batches) — pakai angka aman 8 unit untuk gate awal.
  const ESTIMATED_PER_CHANNEL = 8;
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

  // 4) Video terbaru (20) untuk sinyal licensedContent — cost 1 + 1
  const recent = await getRecentVideos(info.uploadsPlaylistId, accessToken, 20);
  spend(COST['playlistItems.list']);
  const details = await getVideoDetails(recent.map((v) => v.videoId), accessToken);
  spend(COST['videos.list']);

  // 5) Analytics — cost 0 (kuota terpisah). Gagal -> 0 jam, jangan gagalkan refresh.
  let watch28 = { minutes: 0, hours: 0, startDate: '', endDate: '' };
  let watch365 = { minutes: 0, hours: 0, startDate: '', endDate: '' };
  let analyticsError = '';
  try {
    [watch28, watch365] = await Promise.all([
      queryWatchTime28(channelId, accessToken),
      queryWatchTime365(channelId, accessToken),
    ]);
  } catch (e) {
    analyticsError = e.message || String(e);
  }

  // 6) Revenue (opsional) — gagal -> null, bukan error.
  const revenue28 = await queryRevenue(channelId, accessToken, 28);

  // 7) Perkiraan monetisasi (sinyal, BUKAN status resmi).
  const monet = estimateMonetization(details, info.subscriberCount);
  let monetStatus = monet.status;
  if (revenue28 !== null && monetFromRevenue(revenue28) === 'kemungkinan-monet') {
    monetStatus = 'kemungkinan-monet';
  }
  // Override manual user menang atas perkiraan otomatis.
  const manual = ch.manualMonet;
  const monetDisplay = manual === 'monet' ? 'kemungkinan-monet'
    : manual === 'belum' ? 'belum-ada-sinyal'
    : monetStatus;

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
    watch28,
    watch365,
    analyticsEndDate: watch28.endDate || watch365.endDate || '',
    analyticsError,
    revenue28,
    monet: {
      ...monet,
      status: monetDisplay,
      autoStatus: monet.status,
      manual: manual || null,
      revenueSignal: revenue28 !== null ? monetFromRevenue(revenue28) : null,
    },
    quotaSpentThisRefresh: spent,
    fetchedAt: new Date().toISOString(),
    isCache: false,
  };

  store.updateChannel(channelId, { title: info.title, thumbnail: info.thumbnail });
  store.setCache(channelId, snapshot);
  saveQuota();
  return snapshot;
}

/** Refresh semua channel, satu per satu (hemat kuota, error per channel). */
async function refreshAllChannels() {
  const channels = store.getChannels();
  if (channels.length === 0) return { results: [], errors: [], quota: quota.toJSON() };
  const estimated = channels.length * 8;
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
          title: 'BRINGAS MANAJEMENT v1.0.0',
          message: 'BRINGAS MANAJEMENT — Reader Desktop v1 (read-only).\n\nBaca banyak channel YouTube sekaligus. Tanpa upload, tanpa live.\nMonet di aplikasi ini hanya PERKIRAAN; status resmi ada di YouTube Studio > Earn.',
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
  ipcMain.handle('bringas:getState', () => ({
    channels: store.getChannels(),
    cache: store.getAllCache(),
    settings: { ...store.getSettings(), clientSecret: store.getSettings().clientSecret ? '••••••••' : '' },
    quota: quota.toJSON(),
    quotaResetLabel: quota.resetLabel,
    lastRefreshAt,
  }));

  ipcMain.handle('bringas:addChannel', async () => {
    if (store.getChannels().length >= MAX_CHANNELS) {
      throw new Error(`Maksimal ${MAX_CHANNELS} channel.`);
    }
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

  ipcMain.handle('bringas:setManualMonet', async (_e, channelId, value) => {
    const ok = store.setManualMonet(channelId, value);
    const cached = store.getCache(channelId);
    if (ok && cached) {
      const manual = value;
      const auto = cached.data.monet ? cached.data.monet.autoStatus : cached.data.monet.status;
      const status = manual === 'monet' ? 'kemungkinan-monet' : manual === 'belum' ? 'belum-ada-sinyal' : auto;
      cached.data.monet = { ...cached.data.monet, status, manual: manual || null };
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
        d ? d.monet.status : '',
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
