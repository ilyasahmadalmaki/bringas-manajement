'use strict';
/**
 * test/renderer.test.js — logika murni renderer + guard sumber v2.1.
 * renderer.js jalan di browser (pakai document), jadi fungsi murni diekstrak
 * dari source-nya lalu diuji di Node — pola yang sama dipakai untuk avatar di v2.
 * Guard sumber memastikan aturan UI v2.1 tidak hilang diam-diam:
 * ID channel tidak dirender, judul tidak di tabel, tanpa patokan /10,
 * banner monet hilang, tabel fixed tanpa scroll horizontal.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const rendererSrc = fs.readFileSync(path.join(root, 'renderer.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const stylesSrc = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const mainSrc = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const storeSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'store.js'), 'utf8');

// Ekstrak maskName dari renderer.js (fungsi murni, tanpa kurung kurawal bersarang).
const m = /function maskName\(title\) \{[\s\S]*?\n\}/.exec(rendererSrc);
assert.ok(m, 'maskName harus ada di renderer.js');
const maskName = new Function(`${m[0]}; return maskName;`)();

test('maskName: 2 awal + ***** + 4 akhir (contoh user)', () => {
  assert.equal(maskName('amNGDrivi'), 'am*****rivi');
  assert.equal(maskName('Pemburu Squishy'), 'Pe*****ishy');
  assert.equal(maskName('ChannelPanjangSekali'), 'Ch*****kali');
});

test('maskName: nama pendek', () => {
  assert.equal(maskName('Abcdef'), 'A*****f'); // 6 karakter: 1 + ***** + 1
  assert.equal(maskName('Abc'), 'A*****c'); // 3 karakter
  assert.equal(maskName('Ab'), '*****'); // <= 2 karakter: sensor penuh
  assert.equal(maskName('A'), '*****');
  assert.equal(maskName(''), '*****');
  assert.equal(maskName(null), '*****');
  assert.equal(maskName('  amNGDrivi  '), 'am*****rivi'); // spasi dipangkas dulu
});

test('v2.1 guard: ID channel tidak dirender di tabel', () => {
  assert.ok(!rendererSrc.includes('channel-id'), 'span channel-id harus hilang dari renderer');
  assert.ok(!rendererSrc.includes('ch.channelId}</span>'), 'ID channel tidak boleh tampil sebagai teks');
  // ID tetap dipakai internal (data-attribute baris, tombol refresh/hapus, search) — itu bukan tampilan.
  assert.ok(rendererSrc.includes('data-channel='), 'data-channel internal harus tetap ada');
});

test('v2.1 guard: judul video tidak ada di baris tabel, tetap ada di detail', () => {
  // Cuplikan lama di baris tabel (judul di bawah tanggal) harus hilang.
  assert.ok(!rendererSrc.includes('escapeHtml(d.latestPublic.title)</span>'), 'judul video tidak boleh dirender di baris tabel');
  // Judul tetap tampil di detail view (klik baris) — satu-satunya tempatnya.
  assert.ok(rendererSrc.includes('<strong>${escapeHtml(d.latestPublic.title)}</strong>'), 'judul harus tetap ada di detail view');
});

test('v2.1 guard: tanpa patokan /10 channel', () => {
  assert.ok(!rendererSrc.includes('/ 10 channel'), 'header tidak boleh menampilkan "/ 10 channel"');
  assert.ok(rendererSrc.includes('`${state.channels.length} channel`'), 'header hanya jumlah channel');
  assert.ok(!mainSrc.includes('MAX_CHANNELS'), 'konstanta MAX_CHANNELS harus dicabut dari main.js');
  assert.ok(!storeSrc.includes('maxChannels'), 'maxChannels harus dicabut dari store.js');
  assert.ok(!storeSrc.includes('maksimal 10 channel'), 'pesan batas 10 harus hilang dari store.js');
});

test('v2.1 guard: banner monet dihapus, grid kartu ada', () => {
  assert.ok(!indexSrc.includes('disclaimer'), 'banner disclaimer harus hilang dari index.html');
  assert.ok(!indexSrc.includes('hanya PERKIRAAN'), 'teks banner monet harus hilang');
  assert.ok(indexSrc.includes('id="channelGrid"'), 'container grid kartu harus ada');
  assert.ok(!indexSrc.includes('<table'), 'tabel harus hilang total dari index.html');
  assert.ok(!indexSrc.includes('(nama / ID)'), 'placeholder search tidak boleh menyebut ID');
});

test('v2.1 guard: kartu responsif, tanpa scroll horizontal', () => {
  assert.ok(stylesSrc.includes('.card-grid'), 'class .card-grid harus ada');
  assert.ok(stylesSrc.includes('repeat(auto-fill, minmax(340px, 1fr))'), 'grid harus auto-fill responsif');
  assert.ok(stylesSrc.includes('.channel-card'), 'class .channel-card harus ada');
  assert.ok(!stylesSrc.includes('overflow-x: auto'), 'tidak boleh ada overflow-x auto');
  assert.ok(!stylesSrc.includes('#channelTable'), 'CSS tabel harus hilang total');
  assert.ok(!stylesSrc.includes('table-layout: fixed'), 'table-layout fixed (bekas tabel) harus hilang');
  assert.ok(!stylesSrc.includes('.disclaimer'), 'CSS disclaimer yang tak terpakai harus dihapus');
  assert.ok(stylesSrc.includes('.warn'), 'class .warn untuk penanda Analytics harus ada');
  assert.ok(rendererSrc.includes('channelGrid'), 'renderer harus render ke channelGrid');
  assert.ok(rendererSrc.includes('channel-card'), 'renderer harus membuat kartu channel-card');
  assert.ok(rendererSrc.includes('Terjadwal'), 'label Terjadwal harus ada di kartu');
  assert.ok(!rendererSrc.includes('renderTable'), 'renderTable bekas tabel harus hilang');
});

test('v2.1 guard: jam tayang menampilkan penanda saat Analytics gagal', () => {
  assert.ok(rendererSrc.includes('Analytics gagal:'), 'tooltip error Analytics harus ada');
  assert.ok(rendererSrc.includes('— ⚠️'), 'penanda — ⚠️ harus dipakai saat Analytics gagal');
  assert.ok(rendererSrc.includes('d.analyticsError'), 'renderer harus membaca analyticsError snapshot');
});

// ---- Uji markup kartu beneran: jalankan renderer.js di VM dengan DOM stub ----
const vm = require('node:vm');

function makeEl() {
  const classSet = new Set();
  const el = {
    textContent: '', innerHTML: '', value: '',
    classList: {
      add(c) { classSet.add(c); },
      remove(c) { classSet.delete(c); },
      toggle(c, force) {
        if (force === undefined) { if (classSet.has(c)) classSet.delete(c); else classSet.add(c); }
        else if (force) classSet.add(c); else classSet.delete(c);
      },
      contains(c) { return classSet.has(c); },
    },
    _handlers: {},
    addEventListener(type, fn) { (el._handlers[type] ||= []).push(fn); },
    removeEventListener() {},
    dataset: {}, style: {},
  };
  return el;
}

function runRendererWithState(fixture) {
  const elements = {};
  const docHandlers = {};
  const calls = { refreshAll: 0 };
  // Modal mulai tersembunyi seperti di index.html (class "modal hidden").
  for (const id of ['uploadModal', 'settingsModal', 'confirmModal']) {
    elements[id] = makeEl();
    elements[id].id = id; // backdrop handler memakai m.id
    elements[id].classList.add('hidden');
  }
  const modalCloseBtns = ['uploadModal', 'settingsModal', 'confirmModal'].map((id) => {
    const b = makeEl();
    b.dataset.close = id;
    return b;
  });
  const documentStub = {
    getElementById: (id) => (elements[id] ||= makeEl()),
    querySelectorAll: (sel) => {
      if (sel === '.modal') return ['uploadModal', 'settingsModal', 'confirmModal'].map((id) => elements[id]);
      if (sel === '.modal-close') return modalCloseBtns;
      return [];
    },
    addEventListener(type, fn) { (docHandlers[type] ||= []).push(fn); },
  };
  const context = {
    document: documentStub,
    window: {
      bringas: {
        getState: async () => fixture,
        refreshAll: async () => { calls.refreshAll++; return { results: [], errors: [] }; },
        uploadVideo: async (p) => {
          calls.uploadPayload = p;
          return {
            videoId: 'VID1',
            url: 'https://www.youtube.com/watch?v=VID1',
            thumbnailOk: true,
            // PL2 sengaja gagal -> untuk tes sukses parsial playlist.
            playlistOk: p.playlistId ? p.playlistId !== 'PL2' : null,
            playlistError: p.playlistId === 'PL2' ? 'playlist tidak ditemukan' : null,
          };
        },
        getPlaylists: async (channelId) => {
          calls.playlistsFor = channelId;
          return {
            playlists: [
              { playlistId: 'PL1', title: 'Musik Malam' },
              { playlistId: 'PL2', title: 'Drive Santai' },
            ],
            quota: { limit: 10000, used: 97 },
          };
        },
        on() {},
      },
    },
    console,
  };
  vm.createContext(context);
  vm.runInContext(rendererSrc, context);
  // loadState() di akhir file bersifat async — tunggu sampai render selesai.
  return new Promise((resolve) => setImmediate(() => setImmediate(() => {
    elements.__docHandlers = docHandlers;
    elements.__modalCloseBtns = modalCloseBtns;
    elements.__calls = calls;
    resolve(elements);
  })));
}

function snapshotFixture(overrides = {}) {
  return {
    videoCount: 5,
    viewCount: 12345,
    latestPublic: { videoId: 'vPub1', title: 'Judul Video Panjang Sekali Yang Tidak Boleh Muncul', publishedAt: '2026-11-28T11:47:00Z' },
    drafts: { draft: 10, private: 3, unlisted: 7, scheduled: 2, lastScheduled: '2026-12-20T10:00:00Z', pagesUsed: 1, totalChecked: 12, truncated: false },
    subscriberCount: 1090,
    watch28: { hours: 12.5 },
    watch365: { hours: 5011.5 },
    analyticsError: '',
    analyticsEndDate: '2026-12-06',
    monet: { subs: { value: 1090, target: 1000, met: true }, hours: { value: 5011.5, target: 4000, met: true }, ready: true, status: 'siap', display: 'siap', manual: null, autoStatus: 'siap' },
    recent: [],
    fetchedAt: '2026-12-07T05:00:00Z',
    quotaSpentThisRefresh: 42,
    thumbnail: 'https://x/t.jpg',
    ...overrides,
  };
}

test('kartu: nama disensor, tanpa ID channel, tanpa judul video, ada Terjadwal', async () => {
  const fixture = {
    channels: [
      { channelId: 'UCDLz-GEAR8DOpKFm5pDyz3w', title: 'amNGDrivi', thumbnail: 'https://x/a.jpg' },
      { channelId: 'UCFieMnAF_Ff-IZ2_jnl643Q', title: 'Pemburu Squishy', thumbnail: '' },
    ],
    cache: {
      'UCDLz-GEAR8DOpKFm5pDyz3w': { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
      'UCFieMnAF_Ff-IZ2_jnl643Q': { data: snapshotFixture({ drafts: { draft: 7, private: 0, unlisted: 7, pagesUsed: 1, totalChecked: 7, truncated: false } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
    },
    settings: { refreshIntervalMinutes: 10 },
    quota: { limit: 10000, used: 96 },
    quotaResetLabel: 'Reset 15:00 WIB',
    lastRefreshAt: '2026-12-07T06:00:00Z',
  };
  const el = await runRendererWithState(fixture);
  const html = el.channelGrid.innerHTML;
  assert.ok(html.includes('channel-card'), 'harus ada kartu channel');
  assert.ok(html.includes('am*****rivi'), 'nama harus disensor jadi am*****rivi');
  assert.ok(html.includes('Pe*****ishy'), 'nama harus disensor jadi Pe*****ishy');
  // ID channel boleh ada di data-attribute internal (data-channel, tombol aksi) — yang
  // dilarang adalah tampil sebagai teks. Kupas nilai atribut, lalu cek teks sisanya.
  const visibleText = html.replace(/="[^"]*"/g, '');
  assert.ok(!visibleText.includes('UCDLz-GEAR8DOpKFm5pDyz3w'), 'ID channel tidak boleh muncul sebagai teks');
  assert.ok(!visibleText.includes('UCFieMnAF_Ff-IZ2_jnl643Q'), 'ID channel tidak boleh muncul sebagai teks');
  assert.ok(!html.includes('Judul Video Panjang'), 'judul video tidak boleh muncul di kartu');
  assert.ok(html.includes('Terjadwal'), 'label Terjadwal harus ada');
  assert.ok(html.includes('terakhir'), 'tanggal terjadwal terakhir harus ada');
  assert.ok(html.includes('12,5 jam'), 'jam tayang 28h harus tampil');
  // v2.2.1: Pribadi & Tidak publik jadi baris sendiri (bukan teks kecil).
  assert.ok(/Draft<\/span><span class="card-value">10<\/span>/.test(html), 'baris Draft harus tampil total 10');
  assert.ok(/Pribadi<\/span><span class="card-value">3<\/span>/.test(html), 'baris Pribadi harus tampil 3');
  assert.ok(/Tidak publik<\/span><span class="card-value">7<\/span>/.test(html), 'baris Tidak publik harus tampil 7');
  assert.ok(!html.includes('private ·'), 'rincian kecil "X private · Y unlisted" harus hilang dari kartu');
  // Channel lama tanpa field scheduled di snapshot -> fallback 0, tetap tampil normal.
  assert.ok(html.includes('0'), 'snapshot lama tanpa scheduled harus fallback 0');
});

test('kartu: Analytics gagal -> penanda — ⚠️, bukan "0 jam" polos', async () => {
  const fixture = {
    channels: [{ channelId: 'UCERR1', title: 'Kanal Error', thumbnail: '' }],
    cache: {
      UCERR1: { data: snapshotFixture({ watch28: { hours: 0 }, watch365: { hours: 0 }, analyticsError: 'YouTube Analytics: API not enabled' }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
    },
    settings: {},
    quota: null,
    quotaResetLabel: '',
    lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  const html = el.channelGrid.innerHTML;
  assert.ok(html.includes('— ⚠️'), 'harus ada penanda — ⚠️ saat Analytics gagal');
  assert.ok(html.includes('Analytics gagal: YouTube Analytics: API not enabled'), 'tooltip harus berisi pesan error');
  assert.ok(!html.includes('0 jam'), 'tidak boleh tampil "0 jam" polos saat Analytics gagal');
});

// ---- v2.2: YPP + rotasi + stok + tren + upload ----
const preloadSrc = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
const oauthSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'oauth.js'), 'utf8');
const uploadSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'upload.js'), 'utf8');

test('v2.2 guard: estimasi licensedContent hilang, YPP yang tampil', () => {
  assert.ok(!rendererSrc.includes('MONET_LABEL'), 'MONET_LABEL lama harus hilang dari renderer');
  assert.ok(!rendererSrc.includes('kemungkinan-monet'), 'label lama kemungkinan-monet harus hilang');
  assert.ok(!rendererSrc.includes('Belum ada sinyal'), 'label lama Belum ada sinyal harus hilang');
  assert.ok(!rendererSrc.includes('licensedContent'), 'sinyal licensedContent harus hilang dari renderer');
  assert.ok(!fs.existsSync(path.join(root, 'src', 'lib', 'monet.js')), 'src/lib/monet.js harus dihapus');
  assert.ok(rendererSrc.includes('Monetisasi (YPP)'), 'label Monetisasi (YPP) harus ada di kartu');
  assert.ok(rendererSrc.includes('SYARAT TERPENUHI'), 'label SYARAT TERPENUHI harus ada');
  assert.ok(rendererSrc.includes('ypp-bar'), 'bar progress YPP harus ada');
  assert.ok(rendererSrc.includes('GILIRAN HARI INI'), 'badge giliran harus ada');
  assert.ok(rendererSrc.includes('Stok Terjadwal'), 'baris Stok Terjadwal harus ada');
  assert.ok(rendererSrc.includes('Stok menipis'), 'peringatan stok menipis harus ada');
  assert.ok(rendererSrc.includes('Tren 7 Hari'), 'baris Tren 7 Hari harus ada');
  assert.ok(rendererSrc.includes('mulai tercatat'), 'tren tanpa histori harus tampil "mulai tercatat"');
});

test('v2.2 guard: upload — scope, tombol, modal, IPC', () => {
  assert.ok(oauthSrc.includes('youtube.upload'), 'scope youtube.upload harus ada di oauth.js');
  assert.ok(indexSrc.includes('id="btnUpload"'), 'tombol Upload Video harus ada di index.html');
  assert.ok(indexSrc.includes('id="uploadModal"'), 'modal upload harus ada di index.html');
  assert.ok(indexSrc.includes('id="upChannel"'), 'pilih channel upload harus ada');
  assert.ok(indexSrc.includes('id="upFile"'), 'pilih file video harus ada');
  assert.ok(indexSrc.includes('id="upPrivacy"'), 'pilih privasi harus ada');
  assert.ok(indexSrc.includes('id="upPublishAt"'), 'input tanggal terjadwal harus ada');
  assert.ok(indexSrc.includes('btnConfirmUpload'), 'tombol konfirmasi eksplisit harus ada');
  assert.ok(indexSrc.includes('btnReauthUpload'), 'tombol login ulang harus ada di modal');
  assert.ok(rendererSrc.includes('bringas.uploadVideo'), 'renderer harus memanggil bringas.uploadVideo');
  assert.ok(rendererSrc.includes('bringas.reauthChannel'), 'renderer harus memanggil bringas.reauthChannel');
  assert.ok(rendererSrc.includes('bringas:upload-progress'), 'renderer harus mendengarkan progress upload');
  assert.ok(preloadSrc.includes('uploadVideo'), 'preload harus expose uploadVideo');
  assert.ok(preloadSrc.includes('reauthChannel'), 'preload harus expose reauthChannel');
  assert.ok(preloadSrc.includes('bringas:upload-progress'), 'preload harus mengizinkan channel progress upload');
  assert.ok(mainSrc.includes("bringas:uploadVideo"), 'main harus punya handler uploadVideo');
  assert.ok(mainSrc.includes("bringas:reauthChannel"), 'main harus punya handler reauthChannel');
  assert.ok(mainSrc.includes('NEED_REAUTH'), 'main harus menandai error scope dengan NEED_REAUTH');
  assert.ok(mainSrc.includes('uploadReady'), 'main harus menandai channel yang tokennya sudah punya scope upload');
  assert.ok(uploadSrc.includes('uploadPoolCost'), 'lib upload harus mengekspor uploadPoolCost (v2.3: videos.insert 0 pool)');
  assert.ok(stylesSrc.includes('.badge-due'), 'CSS badge giliran harus ada');
  assert.ok(stylesSrc.includes('.ypp-bar'), 'CSS bar YPP harus ada');
  assert.ok(stylesSrc.includes('.up-progress'), 'CSS progress upload harus ada');
});

test('kartu v2.2: YPP TERPENUHI + giliran + stok menipis + tren', async () => {
  const fixture = {
    channels: [
      { channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' },
      { channelId: 'UCBBB', title: 'Kanal Sepi', thumbnail: '' },
    ],
    cache: {
      UCAAA: { data: snapshotFixture({ drafts: { draft: 10, private: 3, unlisted: 7, scheduled: 15, lastScheduled: '2026-12-20T10:00:00Z', pagesUsed: 1, totalChecked: 25, truncated: false } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
      UCBBB: { data: snapshotFixture({ subscriberCount: 214, watch28: { hours: 0 }, watch365: { hours: 37.6 }, drafts: { draft: 3, private: 0, unlisted: 3, scheduled: 0, lastScheduled: null, pagesUsed: 1, totalChecked: 3, truncated: false }, monet: { subs: { value: 214, target: 1000, met: false }, hours: { value: 37.6, target: 4000, met: false }, ready: false, status: 'proses', display: 'proses', manual: null, autoStatus: 'proses' } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
    },
    rotation: { dueChannelId: 'UCBBB', flags: {
      UCAAA: { idleDays: 9, stale: true, isDue: false },
      UCBBB: { idleDays: 43, stale: true, isDue: true },
    } },
    trends: {
      UCAAA: { hasBaseline: true, daysSpan: 8, subsDelta: 15, hoursDelta: 779.3 },
      UCBBB: { hasBaseline: false, daysSpan: 0, subsDelta: 0, hoursDelta: 0 },
    },
    settings: { refreshIntervalMinutes: 10 },
    quota: { limit: 10000, used: 96 },
    quotaResetLabel: 'Reset 15:00 WIB',
    lastRefreshAt: '2026-12-07T06:00:00Z',
  };
  const el = await runRendererWithState(fixture);
  const html = el.channelGrid.innerHTML;
  // YPP: channel pertama siap (subs 1090 + jam 5011,5), channel kedua proses.
  assert.ok(html.includes('SYARAT TERPENUHI'), 'badge SYARAT TERPENUHI harus tampil untuk channel yang lolos');
  assert.ok(html.includes('✓ TERPENUHI'), 'tanda ✓ TERPENUHI per syarat harus tampil');
  assert.ok(html.includes('1.090 / 1.000'), 'progress subs harus tampil "1.090 / 1.000"');
  assert.ok(html.includes('5.011,5 / 4.000'), 'progress jam harus tampil "5.011,5 / 4.000"');
  assert.ok(html.includes('Proses'), 'channel belum lolos harus tampil "Proses"');
  // Rotasi: UCBBB paling lama idle -> giliran; UCAAA diam 9 hari -> peringatan.
  assert.ok(html.includes('GILIRAN HARI INI'), 'badge giliran harus tampil di channel paling lama idle');
  assert.ok(html.includes('Diam 9 hari'), 'peringatan diam >7 hari harus tampil');
  assert.ok(html.includes('Diam 43 hari'), 'idle 43 hari (stale) harus tampil sebagai "Diam 43 hari"');
  // Stok v2.2.1 = TERJADWAL saja (draft TIDAK masuk): UCAAA terjadwal 15 -> aman;
  // UCBBB terjadwal 0 -> menipis (walau punya 3 draft).
  assert.ok(html.includes('Stok Terjadwal'), 'label harus "Stok Terjadwal"');
  assert.ok(html.includes('15 video'), 'stok 15 video (terjadwal) harus tampil');
  assert.ok(html.includes('Stok menipis'), 'stok terjadwal <12 harus ada peringatan');
  assert.equal(html.split('Stok menipis').length - 1, 1, 'hanya UCBBB yang boleh kena peringatan stok');
  assert.ok(!html.includes('Stok Video'), 'label lama "Stok Video" harus hilang');
  assert.ok(!html.includes('draft ·'), 'sub-teks draft + terjadwal lama harus hilang dari stok');
  // Tren: UCAAA ada delta, UCBBB belum ada histori.
  assert.ok(html.includes('+15 subs'), 'delta subs harus tampil');
  assert.ok(html.includes('+779,3 jam'), 'delta jam harus tampil');
  assert.ok(html.includes('mulai tercatat'), 'channel tanpa histori harus tampil "mulai tercatat"');
  // Urutan kartu: paling lama idle dulu (UCBBB sebelum UCAAA).
  assert.ok(html.indexOf('Ka*****Sepi') < html.indexOf('am*****rivi'), 'kartu paling lama idle harus tampil dulu');
});

test('kartu v2.2: cache lama (monet bentuk lama) tetap tampil YPP dari angka mentah', async () => {
  const fixture = {
    channels: [{ channelId: 'UCOLD', title: 'Kanal Lama', thumbnail: '' }],
    cache: {
      UCOLD: { data: snapshotFixture({
        monet: { status: 'kemungkinan-monet', manual: null, licensedCount: 18, total: 20, confidenceLabel: 'tinggi' },
      }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
    },
    settings: {},
    quota: null,
    quotaResetLabel: '',
    lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  const html = el.channelGrid.innerHTML;
  assert.ok(html.includes('SYARAT TERPENUHI'), 'cache lama harus tetap dihitung YPP-nya dari subs + jam mentah');
  assert.ok(!html.includes('kemungkinan-monet'), 'label lama tidak boleh muncul di kartu');
  assert.ok(!html.includes('licensedContent'), 'sinyal lama tidak boleh muncul di kartu');
});

// ---- v2.2.1: modal bisa ditutup + stok terjadwal saja + pisah draft ----
test('v2.2.1 guard: modal scrollable, footer sticky, tombol × + Esc + backdrop', () => {
  assert.ok(/\.modal-card\s*\{[^}]*max-height\s*:\s*min\(92vh,\s*640px\)/.test(stylesSrc), '.modal-card harus punya max-height min(92vh, 640px)');
  assert.ok(/\.modal-card\s*\{[^}]*overflow-y\s*:\s*auto/.test(stylesSrc), '.modal-card harus punya overflow-y: auto');
  assert.ok(/\.modal-actions\s*\{[^}]*position\s*:\s*sticky/.test(stylesSrc), '.modal-actions harus sticky');
  assert.ok(/\.modal-actions\s*\{[^}]*bottom\s*:\s*0/.test(stylesSrc), '.modal-actions harus menempel di bottom: 0');
  assert.ok(stylesSrc.includes('.modal-close'), 'CSS tombol × harus ada');
  assert.ok(stylesSrc.includes('.modal-card-head'), 'CSS header modal harus ada');
  assert.ok(/\.modal-card-head\s*\{[^}]*position\s*:\s*sticky/.test(stylesSrc), 'header modal harus sticky supaya × selalu kelihatan');
  assert.ok(indexSrc.includes('class="modal-close"'), 'tombol × harus ada di markup');
  assert.ok(indexSrc.includes('data-close="uploadModal"'), '× upload harus menutup uploadModal');
  assert.ok(indexSrc.includes('data-close="settingsModal"'), '× settings harus menutup settingsModal');
  assert.ok(indexSrc.includes('data-close="confirmModal"'), '× confirm harus menutup confirmModal');
  assert.ok(indexSrc.includes('rows="2"'), 'textarea deskripsi dipadatkan ke rows=2');
  assert.ok(rendererSrc.includes("e.key === 'Escape'"), 'handler Escape harus ada');
  assert.ok(rendererSrc.includes('closeOpenModal'), 'fungsi closeOpenModal harus ada');
  assert.ok(rendererSrc.includes('e.target === m'), 'klik backdrop harus menutup modal');
  assert.ok(rendererSrc.includes('function closeModal'), 'fungsi closeModal harus ada');
});

test('kartu v2.2.1: Pribadi & Tidak publik jadi baris sendiri', async () => {
  const fixture = {
    channels: [
      { channelId: 'UCAAA', title: 'Kanal Campur', thumbnail: '' },
      { channelId: 'UCBBB', title: 'Kanal Kosong', thumbnail: '' },
      { channelId: 'UCCCC', title: 'Kanal Privat', thumbnail: '' },
    ],
    cache: {
      UCAAA: { data: snapshotFixture({ drafts: { draft: 10, private: 3, unlisted: 7, scheduled: 0, lastScheduled: null, pagesUsed: 1, totalChecked: 10, truncated: false } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
      UCBBB: { data: snapshotFixture({ drafts: { draft: 0, private: 0, unlisted: 0, scheduled: 0, lastScheduled: null, pagesUsed: 1, totalChecked: 0, truncated: false } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
      UCCCC: { data: snapshotFixture({ drafts: { draft: 5, private: 5, unlisted: 0, scheduled: 0, lastScheduled: null, pagesUsed: 1, totalChecked: 5, truncated: false } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
    },
    settings: {}, quota: null, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  const html = el.channelGrid.innerHTML;
  assert.ok(/Draft<\/span><span class="card-value">10<\/span>/.test(html), 'Draft total 10');
  assert.ok(/Pribadi<\/span><span class="card-value">3<\/span>/.test(html), 'Pribadi 3');
  assert.ok(/Tidak publik<\/span><span class="card-value">7<\/span>/.test(html), 'Tidak publik 7');
  assert.ok(/Pribadi<\/span><span class="card-value">0<\/span>/.test(html), 'kasus 0/0: Pribadi 0');
  assert.ok(/Tidak publik<\/span><span class="card-value">0<\/span>/.test(html), 'kasus 0/0: Tidak publik 0');
  assert.ok(/Pribadi<\/span><span class="card-value">5<\/span>/.test(html), 'hanya-private: Pribadi 5');
  assert.ok(!html.includes('private ·'), 'rincian kecil "X private · Y unlisted" harus hilang');
});

test('kartu v2.2.1: stok = terjadwal saja (draft tidak masuk hitungan)', async () => {
  const fixture = {
    channels: [
      { channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' }, // kasus nyata: draft 226, terjadwal 0
      { channelId: 'UCBBB', title: 'Kanal Aman', thumbnail: '' }, // draft 0, terjadwal 15
      { channelId: 'UCCCC', title: 'Kanal Hampir', thumbnail: '' }, // terjadwal 11
    ],
    cache: {
      UCAAA: { data: snapshotFixture({ drafts: { draft: 226, private: 1, unlisted: 225, scheduled: 0, lastScheduled: null, pagesUsed: 1, totalChecked: 226, truncated: false } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
      UCBBB: { data: snapshotFixture({ drafts: { draft: 0, private: 0, unlisted: 0, scheduled: 15, lastScheduled: '2026-12-20T10:00:00Z', pagesUsed: 1, totalChecked: 15, truncated: false } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
      UCCCC: { data: snapshotFixture({ drafts: { draft: 4, private: 2, unlisted: 2, scheduled: 11, lastScheduled: '2026-12-18T10:00:00Z', pagesUsed: 1, totalChecked: 15, truncated: false } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
    },
    settings: {}, quota: null, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  const html = el.channelGrid.innerHTML;
  assert.ok(html.includes('Stok Terjadwal'), 'label harus "Stok Terjadwal"');
  assert.ok(html.includes('0 video'), 'draft 226 + terjadwal 0 -> stok 0 video');
  assert.ok(html.includes('15 video'), 'draft 0 + terjadwal 15 -> stok 15 video');
  assert.ok(html.includes('11 video'), 'terjadwal 11 -> stok 11 video');
  assert.ok(!html.includes('226 video'), 'draft 226 tidak boleh jadi angka stok');
  assert.equal(html.split('Stok menipis').length - 1, 2, 'peringatan hanya untuk stok 0 dan 11 (bukan 15)');
});

test('detail v2.2.1: Pribadi & Tidak publik terpisah + catatan kejujuran API', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' }],
    cache: {
      UCAAA: { data: snapshotFixture({ drafts: { draft: 10, private: 3, unlisted: 7, scheduled: 2, lastScheduled: '2026-12-20T10:00:00Z', pagesUsed: 1, totalChecked: 12, truncated: false } }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
    },
    settings: {}, quota: null, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  // Klik kartu -> buka detail.
  const fakeTarget = {
    closest: (sel) => (sel === '[data-channel]' ? { dataset: { channel: 'UCAAA' } } : null),
  };
  el.channelGrid._handlers.click[0]({ target: fakeTarget });
  const detail = el.detailBody.innerHTML;
  assert.ok(detail.includes('Pribadi: <strong>3</strong>'), 'detail harus pisah Pribadi 3');
  assert.ok(detail.includes('Tidak publik: <strong>7</strong>'), 'detail harus pisah Tidak publik 7');
  assert.ok(detail.includes('Draft: <strong>10</strong>'), 'detail harus tampil total Draft 10');
  assert.ok(!detail.includes('3 private · 7 unlisted'), 'rincian lama harus hilang dari detail');
  assert.ok(detail.includes('tidak punya status "draft" terpisah'), 'catatan kejujuran API harus ada');
});

test('modal v2.2.1: Tutup / × / Esc / backdrop menutup modal upload, F5 tetap refresh', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  const keydown = el.__docHandlers.keydown[0];
  const openUpload = () => el.btnUpload._handlers.click[0]();
  const isHidden = (id) => el[id].classList.contains('hidden');

  // Tutup (tombol di footer).
  openUpload();
  assert.equal(isHidden('uploadModal'), false, 'modal harus terbuka setelah klik Upload');
  el.btnCancelUpload._handlers.click[0]();
  assert.equal(isHidden('uploadModal'), true, 'Tutup harus menutup modal');

  // Tombol ×.
  openUpload();
  el.__modalCloseBtns[0]._handlers.click[0]();
  assert.equal(isHidden('uploadModal'), true, '× harus menutup modal');

  // Esc.
  openUpload();
  keydown({ key: 'Escape' });
  assert.equal(isHidden('uploadModal'), true, 'Esc harus menutup modal');

  // Esc saat tidak ada modal terbuka: tidak boleh error / mengubah apa pun.
  keydown({ key: 'Escape' });
  assert.equal(isHidden('uploadModal'), true, 'Esc tanpa modal terbuka harus aman');

  // Backdrop: klik tepat di backdrop menutup; klik anak (isi modal) tidak.
  openUpload();
  el.uploadModal._handlers.click[0]({ target: el.uploadModal });
  assert.equal(isHidden('uploadModal'), true, 'klik backdrop harus menutup modal');
  openUpload();
  el.uploadModal._handlers.click[0]({ target: el.upTitle });
  assert.equal(isHidden('uploadModal'), false, 'klik isi modal tidak boleh menutup');

  // F5 tetap refresh (jangan rusak).
  keydown({ key: 'F5', preventDefault() {} });
  await new Promise((r) => setImmediate(() => setImmediate(r)));
  assert.equal(el.__calls.refreshAll, 1, 'F5 harus tetap memanggil refreshAll');
});

// ---- v2.2.2: form upload lengkap ----
const { YOUTUBE_CATEGORIES } = require('../src/lib/upload');
const { parseTags: libParseTags, validateThumbnailDims: libThumbDims } = require('../src/lib/upload');

function extractRendererFn(name, ...argNames) {
  const re = new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`);
  const m = re.exec(rendererSrc);
  assert.ok(m, `${name} harus ada di renderer.js`);
  return new Function(...argNames, `${m[0]}; return ${name};`)(...argNames.map(() => 500));
}

test('v2.2.2 guard: semua field baru ada di markup + renderer + main + CSS', () => {
  for (const id of ['upThumb', 'upThumbInfo', 'upThumbWarn', 'upTags', 'upTagsNote', 'upCategory', 'upLang', 'upAudioLang', 'upAI', 'upKids', 'upKidsNote', 'upLicense', 'upEmbed', 'upStats']) {
    assert.ok(indexSrc.includes(`id="${id}"`), `field ${id} harus ada di index.html`);
  }
  assert.ok(indexSrc.includes('<option value="10" selected>Music</option>'), 'kategori default harus Music (10)');
  assert.ok(indexSrc.includes('value="false" selected>Bukan untuk anak-anak'), 'default anak-anak harus "Bukan untuk anak-anak"');
  assert.ok(indexSrc.includes('accept="image/jpeg,image/png,.jpg,.jpeg,.png"'), 'input thumbnail harus membatasi JPG/PNG');
  assert.ok(stylesSrc.includes('.up-section'), 'CSS .up-section harus ada');
  assert.ok(stylesSrc.includes('.up-row'), 'CSS .up-row harus ada');
  assert.ok(stylesSrc.includes('.up-check'), 'CSS .up-check harus ada');
  assert.ok(stylesSrc.includes('.up-warn'), 'CSS .up-warn harus ada');
  assert.ok(stylesSrc.includes('input[type="checkbox"]'), 'CSS checkbox harus ada');
  for (const fn of ['parseTags', 'thumbnailDimsWarnings', 'categoryLabel', 'uploadPoolCostUnits', 'onThumbnailPicked', 'updateTagsNote', 'setThumbWarn', 'clearThumbnail']) {
    assert.ok(rendererSrc.includes(`function ${fn}`), `fungsi ${fn} harus ada di renderer.js`);
  }
  assert.ok(rendererSrc.includes('THUMBNAIL_COST_UNITS'), 'konstanta biaya thumbnail harus ada di renderer');
  assert.ok(rendererSrc.includes('containsSyntheticMedia'), 'renderer harus mengirim containsSyntheticMedia');
  assert.ok(rendererSrc.includes('thumbnailPath'), 'renderer harus mengirim thumbnailPath');
  assert.ok(rendererSrc.includes('Thumbnail terpasang'), 'pesan sukses thumbnail harus ada');
  assert.ok(rendererSrc.includes('thumbnail gagal'), 'pesan sukses parsial thumbnail harus ada');
  assert.ok(rendererSrc.includes('containsSyntheticMedia'), 'pesan konfirmasi AI harus menyebut containsSyntheticMedia');
  assert.ok(mainSrc.includes('uploadThumbnail'), 'main harus memanggil uploadThumbnail');
  assert.ok(mainSrc.includes('thumbnailOk'), 'main harus mengembalikan thumbnailOk');
  assert.ok(mainSrc.includes('thumbnailError'), 'main harus mengembalikan thumbnailError');
  assert.ok(mainSrc.includes('THUMBNAIL_COST'), 'main harus memakai THUMBNAIL_COST');
  assert.ok(mainSrc.includes('validateThumbnailFile'), 'main harus memvalidasi thumbnail');
  assert.ok(mainSrc.includes('normalizeTags'), 'main harus menormalisasi tag');
  assert.ok(mainSrc.includes('uploadPoolCost'), 'main harus memakai uploadPoolCost (v2.3: videos.insert tidak makan pool)');
  // Modal v2.2.1 tidak boleh rusak: scroll + sticky footer tetap ada.
  assert.ok(/\.modal-card\s*\{[^}]*overflow-y\s*:\s*auto/.test(stylesSrc), '.modal-card tetap scrollable');
  assert.ok(/\.modal-actions\s*\{[^}]*position\s*:\s*sticky/.test(stylesSrc), '.modal-actions tetap sticky');
});

test('v2.2.2: daftar kategori renderer sama persis dengan lib', () => {
  const block = /const YOUTUBE_CATEGORIES = \[([\s\S]*?)\];/.exec(rendererSrc);
  assert.ok(block, 'YOUTUBE_CATEGORIES harus ada di renderer.js');
  const rendererCats = [...block[1].matchAll(/\{\s*id:\s*'(\d+)',\s*label:\s*'([^']+)'\s*\}/g)]
    .map((m) => ({ id: m[1], label: m[2] }));
  assert.equal(rendererCats.length, 15, 'harus ada 15 kategori');
  assert.deepEqual(rendererCats, [...YOUTUBE_CATEGORIES]);
});

test('v2.2.2: parseTags renderer identik dengan lib', () => {
  const rendererParseTags = extractRendererFn('parseTags', 'TAG_MAX_TOTAL_CHARS');
  const samples = ['', 'a, b, c', '  a ,, b  ,', `${'x'.repeat(300)}, ${'y'.repeat(300)}`, 'x'.repeat(501), 'satu,dua,tiga'];
  for (const s of samples) {
    assert.deepEqual(rendererParseTags(s), libParseTags(s), `parseTags(${JSON.stringify(s.slice(0, 20))}) harus sama`);
  }
});

test('v2.2.2: thumbnailDimsWarnings renderer identik dengan lib', () => {
  const rendererWarn = extractRendererFn('thumbnailDimsWarnings');
  const samples = [{ width: 3840, height: 2160 }, { width: 1280, height: 720 }, { width: 640, height: 360 }, { width: 639, height: 360 }, { width: 1000, height: 1000 }, { width: 0, height: 0 }, {}];
  for (const s of samples) {
    assert.deepEqual(rendererWarn(s.width, s.height), libThumbDims(s), `dims ${JSON.stringify(s)} harus sama`);
  }
});

test('modal v2.2.2: default field baru + catatan tag + catatan anak + thumbnail valid/invalid', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  const openUpload = () => el.btnUpload._handlers.click[0]();

  openUpload();
  // Default field baru.
  assert.equal(el.upCategory.value, '10', 'kategori default harus 10 (Music)');
  assert.equal(el.upLang.value, 'id', 'bahasa video default harus id');
  assert.equal(el.upAudioLang.value, 'id', 'bahasa audio default harus id');
  assert.equal(el.upKids.value, 'false', 'anak-anak default harus false');
  assert.equal(el.upAI.checked, false, 'AI default tidak dicentang');
  assert.equal(el.upLicense.value, 'youtube', 'lisensi default harus youtube');
  assert.equal(el.upEmbed.checked, true, 'embed default ON');
  assert.equal(el.upStats.checked, true, 'stats default ON');
  // v2.3: biaya = 1 slot dari 100/hari, BUKAN 1.600 unit pool.
  assert.ok(el.upCost.textContent.includes('1 dari 100 slot upload harian'), 'biaya tanpa thumbnail harus menyebut 1 dari 100 slot');
  assert.ok(!el.upCost.textContent.includes('1.600'), 'angka lama 1.600 tidak boleh muncul di teks biaya');
  assert.ok(!el.upCost.textContent.includes('50 unit pool'), 'tanpa thumbnail tidak boleh ada biaya pool');

  // Catatan tag: 2 tag -> hitungan; >500 -> dipotong.
  el.upTags.value = 'rain, sleep';
  el.upTags._handlers.input[0]();
  assert.ok(el.upTagsNote.textContent.includes('2 tag'), 'catatan harus menyebut 2 tag');
  assert.equal(el.upTagsNote.classList.contains('hidden'), false, 'catatan tag harus tampil');
  el.upTags.value = `${'x'.repeat(300)}, ${'y'.repeat(300)}`;
  el.upTags._handlers.input[0]();
  assert.ok(el.upTagsNote.textContent.includes('dipotong'), 'tag >500 harus ada pemberitahuan dipotong');

  // Catatan anak-anak muncul saat memilih "Dibuat untuk anak-anak".
  el.upKids.value = 'true';
  el.upKids._handlers.change[0]();
  assert.equal(el.upKidsNote.classList.contains('hidden'), false, 'catatan anak-anak harus tampil');
  el.upKids.value = 'false';
  el.upKids._handlers.change[0]();
  assert.equal(el.upKidsNote.classList.contains('hidden'), true, 'catatan anak-anak harus hilang lagi');

  // Thumbnail valid -> biaya jadi 1 slot + 50 unit pool + info tampil.
  el.upThumb.files = [{ name: 'cover.png', size: 5000, path: '/tmp/cover.png' }];
  el.upThumb._handlers.change[0]();
  assert.ok(el.upCost.textContent.includes('1 dari 100 slot upload harian'), 'biaya dengan thumbnail tetap 1 slot dari 100');
  assert.ok(el.upCost.textContent.includes('50 unit pool'), 'dengan thumbnail harus ada + 50 unit pool');
  assert.ok(el.upThumbInfo.textContent.includes('cover.png'), 'info thumbnail harus tampil');

  // Thumbnail gif -> ditolak, biaya kembali tanpa pool.
  el.upThumb.files = [{ name: 'cover.gif', size: 5000, path: '/tmp/cover.gif' }];
  el.upThumb._handlers.change[0]();
  assert.ok(el.upThumbWarn.textContent.includes('JPG atau PNG'), 'gif harus ditolak dengan pesan format');
  assert.ok(el.upCost.textContent.includes('1 dari 100 slot upload harian'), 'biaya harus kembali menyebut 1 slot setelah thumbnail ditolak');
  assert.ok(!el.upCost.textContent.includes('50 unit pool'), 'tidak boleh ada biaya pool setelah thumbnail ditolak');

  // Thumbnail >50MB -> ditolak.
  el.upThumb.files = [{ name: 'besar.png', size: 50 * 1024 * 1024 + 1, path: '/tmp/besar.png' }];
  el.upThumb._handlers.change[0]();
  assert.ok(el.upThumbWarn.textContent.includes('50 MB'), 'thumbnail >50MB harus ditolak');
});

test('modal v2.2.2: payload upload membawa semua field baru + pesan thumbnail terpasang', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  el.btnUpload._handlers.click[0]();
  el.upTitle.value = 'Judul Tes';
  el.upFile.files = [{ name: 'video.mp4', size: 1000, path: '/tmp/video.mp4' }];
  el.upFile._handlers.change[0]();
  el.upPrivacy.selectedOptions = [{ textContent: 'Unlisted (tidak publik, bisa dibuka lewat link)' }];
  el.upCategory.value = '20';
  el.upTags.value = 'rain, sleep';
  el.upAI.checked = true;
  el.upKids.value = 'false';
  el.upThumb.files = [{ name: 'cover.png', size: 5000, path: '/tmp/cover.png' }];
  el.upThumb._handlers.change[0]();

  // Langkah 1: konfirmasi menampilkan ringkasan metadata.
  el.btnDoUpload._handlers.click[0]();
  assert.equal(el.upConfirmBox.classList.contains('hidden'), false, 'kotak konfirmasi harus tampil');
  assert.ok(el.upConfirmText.innerHTML.includes('Gaming'), 'ringkasan harus menyebut kategori Gaming');
  assert.ok(el.upConfirmText.innerHTML.includes('2 tag'), 'ringkasan harus menyebut 2 tag');
  assert.ok(el.upConfirmText.innerHTML.includes('cover.png'), 'ringkasan harus menyebut thumbnail');
  assert.ok(el.upConfirmText.innerHTML.includes('Konten AI'), 'ringkasan harus menyebut Konten AI');
  assert.ok(el.upConfirmText.innerHTML.includes('1 dari 100 slot upload harian'), 'ringkasan harus menyebut 1 dari 100 slot');
  assert.ok(el.upConfirmText.innerHTML.includes('50 unit pool'), 'ringkasan harus menyebut + 50 unit pool (thumbnail)');
  assert.ok(!el.upConfirmText.innerHTML.includes('1.650'), 'angka lama 1.650 tidak boleh muncul di ringkasan');

  // Langkah 2: konfirmasi -> payload lengkap ke main.
  el.btnConfirmUpload._handlers.click[0]();
  await new Promise((r) => setImmediate(() => setImmediate(() => setImmediate(r))));
  const p = el.__calls.uploadPayload;
  assert.ok(p, 'uploadVideo harus dipanggil');
  assert.equal(p.title, 'Judul Tes');
  assert.deepEqual([...p.tags], ['rain', 'sleep']); // spread: array dari VM context beda realm/prototype
  assert.equal(p.categoryId, '20');
  assert.equal(p.madeForKids, false);
  assert.equal(p.containsSyntheticMedia, true);
  assert.equal(p.defaultLanguage, 'id');
  assert.equal(p.defaultAudioLanguage, 'id');
  assert.equal(p.license, 'youtube');
  assert.equal(p.embeddable, true);
  assert.equal(p.publicStatsViewable, true);
  assert.equal(p.thumbnailPath, '/tmp/cover.png');
  assert.ok(el.upResult.innerHTML.includes('Thumbnail terpasang'), 'hasil harus menyebut thumbnail terpasang');
  assert.ok(el.upResult.innerHTML.includes('containsSyntheticMedia'), 'hasil harus menyebut penanda AI terkirim');
});

// ---- v2.3: realtime (jujur) + kuota upload 2026 ----

test('v2.3 guard: angka 1.600/1600 HILANG dari teks biaya/guard (model 3 bucket)', () => {
  for (const [name, src] of [['renderer.js', rendererSrc], ['main.js', mainSrc], ['index.html', indexSrc]]) {
    assert.ok(!src.includes('1600'), `${name} tidak boleh mengandung "1600"`);
    assert.ok(!src.includes('1.600'), `${name} tidak boleh mengandung "1.600"`);
  }
  const uploadLibSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'upload.js'), 'utf8');
  const quotaLibSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'quota.js'), 'utf8');
  assert.ok(!uploadLibSrc.includes('1600'), 'src/lib/upload.js tidak boleh mengandung "1600"');
  assert.ok(!uploadLibSrc.includes('1.600'), 'src/lib/upload.js tidak boleh mengandung "1.600"');
  assert.ok(!quotaLibSrc.includes('1600'), 'src/lib/quota.js tidak boleh mengandung "1600"');
  assert.ok(!quotaLibSrc.includes('1.600'), 'src/lib/quota.js tidak boleh mengandung "1.600"');
  assert.ok(uploadLibSrc.includes('uploadPoolCost'), 'lib upload harus mengekspor uploadPoolCost');
  assert.ok(quotaLibSrc.includes('UploadBucket'), 'lib quota harus mengekspor UploadBucket');
  assert.ok(quotaLibSrc.includes('UPLOAD_DAILY_LIMIT'), 'lib quota harus punya UPLOAD_DAILY_LIMIT');
  // Label jujur: "Views sekarang" (bukan "realtime 48 jam").
  // Frasa "realtime 48 jam" BOLEH muncul hanya dalam penafian jujur
  // ("bukan realtime 48 jam — angka itu hanya ada di Studio"), tidak
  // pernah sebagai nama fitur / klaim.
  assert.ok(rendererSrc.includes('Views'), 'label Views harus ada di renderer');
  assert.ok(!rendererSrc.includes('>Realtime 48 Jam<'), 'tidak boleh ada label "Realtime 48 Jam"');
  assert.ok(rendererSrc.includes('bukan "realtime 48 jam"'), 'penafian jujur harus ada di detail view');
  assert.ok(rendererSrc.includes('Views 7 Hari'), 'kartu detail Views 7 Hari harus ada');
  assert.ok(rendererSrc.includes('belum final'), 'catatan "belum final" harus ada di detail Views 7 Hari');
  assert.ok(rendererSrc.includes('Views &amp; Top Video') || rendererSrc.includes('Views & Top Video'), 'kartu detail Views & Top Video harus ada');
  assert.ok(indexSrc.includes('Upload Hari Ini'), 'label Upload Hari Ini harus ada di header index.html');
  assert.ok(indexSrc.includes('id="uploadsTodayValue"'), 'elemen uploadsTodayValue harus ada di index.html');
  assert.ok(indexSrc.includes('id="uploadsTodayLabel"'), 'elemen uploadsTodayLabel harus ada di index.html');
  // Main memakai API baru.
  assert.ok(mainSrc.includes('UploadBucket'), 'main harus memakai UploadBucket');
  assert.ok(mainSrc.includes('getVideoStatistics'), 'main harus memakai getVideoStatistics untuk Top Video');
  assert.ok(mainSrc.includes('queryViewsByDay'), 'main harus memakai queryViewsByDay');
  assert.ok(mainSrc.includes('viewsDelta'), 'main harus memakai viewsDelta');
  assert.ok(mainSrc.includes('uploadsToday'), 'main harus mengembalikan uploadsToday di getState');
  assert.ok(mainSrc.includes('topVideos'), 'snapshot harus menyimpan topVideos');
  assert.ok(mainSrc.includes('views7d'), 'snapshot harus menyimpan views7d');
  assert.ok(mainSrc.includes('analyticsCallsThisRefresh'), 'snapshot harus mencatat jumlah panggilan Analytics');
  assert.ok(mainSrc.includes('recordUpload'), 'main harus mencatat upload sukses ke UploadBucket');
  assert.ok(rendererSrc.includes('1 dari 100 slot upload harian'), 'teks biaya baru harus ada di renderer');
});

test('header v2.3: Upload Hari Ini X/100 tampil', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, uploadsToday: { used: 3, limit: 100, remaining: 97, date: '2026-12-07' }, quotaResetLabel: 'Reset 15:00 WIB', lastRefreshAt: '2026-12-07T06:00:00Z',
  };
  const el = await runRendererWithState(fixture);
  assert.equal(el.uploadsTodayValue.textContent, '3 / 100', 'header harus tampil "3 / 100"');
  assert.equal(el.uploadsTodayLabel.textContent, 'slot upload/hari', 'label header slot upload harus ada');
  assert.equal(el.quotaValue.textContent, '9.904 / 10.000', 'pool tetap tampil normal (upload tidak makan pool)');
});

test('kartu v2.3: Views sekarang + delta sejak refresh terakhir', async () => {
  const fixture = {
    channels: [
      { channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' },
      { channelId: 'UCBBB', title: 'Kanal Baru', thumbnail: '' },
    ],
    cache: {
      UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
      UCBBB: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
    },
    trends: {
      UCAAA: { hasBaseline: true, daysSpan: 8, subsDelta: 15, hoursDelta: 779.3, views: { hasBaseline: true, daysSpan: 3, viewsDelta: 300, baselineDate: '2026-12-04T08:00:00Z' } },
      UCBBB: { hasBaseline: false, daysSpan: 0, subsDelta: 0, hoursDelta: 0, views: { hasBaseline: false } },
    },
    settings: {}, quota: { limit: 10000, used: 96 }, quotaResetLabel: 'Reset 15:00 WIB', lastRefreshAt: '2026-12-07T06:00:00Z',
  };
  const el = await runRendererWithState(fixture);
  const html = el.channelGrid.innerHTML;
  assert.ok(/Views<\/span><span class="card-value">12\.345/.test(html), 'baris Views harus tampil 12.345');
  assert.ok(html.includes('+300 views sejak 4 Des 2026'), 'delta views +300 sejak 4 Des 2026 harus tampil');
  assert.ok(html.includes('mulai tercatat'), 'channel tanpa histori views harus tampil "mulai tercatat"');
  assert.ok(!html.includes('realtime 48 jam'), 'kartu tidak boleh menulis "realtime 48 jam"');
});

test('detail v2.3: Top 5 video + views 7 hari (belum final) + panggilan Analytics', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' }],
    cache: {
      UCAAA: { data: snapshotFixture({
        topVideos: [
          { videoId: 'v1', title: 'Video Paling Laris', publishedAt: '2026-11-28T10:00:00Z', viewCount: 5000, viewsDelta: 120 },
          { videoId: 'v2', title: 'Video Kedua', publishedAt: '2026-11-20T10:00:00Z', viewCount: 3000, viewsDelta: -50 },
        ],
        views7d: { days: [{ date: '2026-12-04', views: 120 }, { date: '2026-12-05', views: 0 }, { date: '2026-12-06', views: 45 }], startDate: '2026-12-01', endDate: '2026-12-06' },
        analyticsCallsThisRefresh: 4,
      }), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' },
    },
    trends: { UCAAA: { hasBaseline: true, daysSpan: 8, subsDelta: 15, hoursDelta: 779.3, views: { hasBaseline: true, daysSpan: 3, viewsDelta: 300, baselineDate: '2026-12-04T08:00:00Z' } } },
    settings: {}, quota: null, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  const fakeTarget = {
    closest: (sel) => (sel === '[data-channel]' ? { dataset: { channel: 'UCAAA' } } : null),
  };
  el.channelGrid._handlers.click[0]({ target: fakeTarget });
  const detail = el.detailBody.innerHTML;
  // Views & Top Video.
  assert.ok(detail.includes('Views &amp; Top Video') || detail.includes('Views & Top Video'), 'kartu Views & Top Video harus ada');
  assert.ok(detail.includes('Views total: <strong>12.345</strong>'), 'views total harus tampil');
  assert.ok(detail.includes('Video Paling Laris'), 'Top Video harus tampil di detail (bukan di kartu)');
  assert.ok(detail.includes('5.000 views'), 'views Top Video harus tampil');
  assert.ok(detail.includes('+120 sejak refresh lalu'), 'delta Top Video naik harus tampil');
  assert.ok(detail.includes('-50 sejak refresh lalu'), 'delta Top Video turun harus tampil');
  // Urutan Top Video: paling banyak views dulu.
  assert.ok(detail.indexOf('Video Paling Laris') < detail.indexOf('Video Kedua'), 'Top Video harus terurut views terbanyak dulu');
  // Views 7 hari.
  assert.ok(detail.includes('Views 7 Hari'), 'kartu Views 7 Hari harus ada');
  assert.ok(detail.includes('4 Des 2026: <strong>120 views</strong>'), 'daftar hari harus tampil');
  assert.ok(detail.includes('6 Des 2026: <strong>45 views</strong>'), 'hari terakhir harus tampil');
  assert.ok(detail.includes('belum final'), 'catatan "data 2–3 hari terakhir belum final" harus ada');
  // Panggilan Analytics tercatat (kuota terpisah, jangan disembunyikan).
  assert.ok(detail.includes('Analytics: 4 panggilan (kuota terpisah)'), 'jumlah panggilan Analytics harus tampil');
  // Judul Top Video tetap TIDAK boleh bocor ke kartu.
  const cardHtml = el.channelGrid.innerHTML;
  assert.ok(!cardHtml.includes('Video Paling Laris'), 'judul Top Video tidak boleh muncul di kartu');
});

test('modal v2.3: slot upload habis (100/100) -> ditolak sebelum konfirmasi', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, uploadsToday: { used: 100, limit: 100, remaining: 0, date: '2026-12-07' }, quotaResetLabel: 'Reset 15:00 WIB', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  el.btnUpload._handlers.click[0]();
  el.upTitle.value = 'Judul Tes';
  el.upFile.files = [{ name: 'video.mp4', size: 1000, path: '/tmp/video.mp4' }];
  el.upFile._handlers.change[0]();
  el.btnDoUpload._handlers.click[0]();
  assert.ok(el.upResult.innerHTML.includes('Slot upload hari ini habis (100/100)'), 'guard 100/100 harus menolak dengan pesan jelas');
  assert.ok(el.upResult.innerHTML.includes('Reset 15:00 WIB'), 'pesan guard harus menyebut jam reset');
  assert.equal(el.upConfirmBox.classList.contains('hidden'), true, 'kotak konfirmasi tidak boleh tampil saat slot habis');
  assert.equal(el.__calls.uploadPayload, undefined, 'uploadVideo tidak boleh dipanggil saat slot habis');
});

test('modal v2.3: slot masih ada (99/100) -> konfirmasi tampil, tidak ada guard', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '' }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, uploadsToday: { used: 99, limit: 100, remaining: 1, date: '2026-12-07' }, quotaResetLabel: 'Reset 15:00 WIB', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  el.btnUpload._handlers.click[0]();
  el.upTitle.value = 'Judul Tes';
  el.upFile.files = [{ name: 'video.mp4', size: 1000, path: '/tmp/video.mp4' }];
  el.upFile._handlers.change[0]();
  el.upPrivacy.selectedOptions = [{ textContent: 'Unlisted (tidak publik, bisa dibuka lewat link)' }];
  el.btnDoUpload._handlers.click[0]();
  assert.equal(el.upConfirmBox.classList.contains('hidden'), false, 'kotak konfirmasi harus tampil saat slot masih ada');
  assert.ok(el.upConfirmText.innerHTML.includes('hari ini: 99/100'), 'ringkasan harus menyebut pemakaian slot hari ini');
});

// ---- v2.3: playlist di form upload ----

test('v2.3 playlist guard: dropdown + scope youtube + handler main + preload', () => {
  assert.ok(indexSrc.includes('id="upPlaylist"'), 'dropdown upPlaylist harus ada di index.html');
  assert.ok(indexSrc.includes('Tanpa playlist'), 'opsi default "Tanpa playlist" harus ada');
  assert.ok(indexSrc.includes('id="upPlaylistNote"'), 'catatan playlist harus ada di index.html');
  assert.ok(rendererSrc.includes('refreshUploadPlaylists'), 'fungsi refreshUploadPlaylists harus ada');
  assert.ok(rendererSrc.includes('updatePlaylistReadyHint'), 'fungsi updatePlaylistReadyHint harus ada');
  assert.ok(rendererSrc.includes('bringas.getPlaylists'), 'renderer harus memanggil bringas.getPlaylists');
  assert.ok(rendererSrc.includes('PLAYLIST_COST_UNITS'), 'konstanta biaya playlist harus ada di renderer');
  assert.ok(rendererSrc.includes('gagal masuk playlist'), 'pesan sukses parsial playlist harus ada');
  assert.ok(rendererSrc.includes('masuk playlist'), 'pesan sukses playlist harus ada');
  assert.ok(rendererSrc.includes('playlistId'), 'renderer harus mengirim playlistId di payload');
  assert.ok(oauthSrc.includes('https://www.googleapis.com/auth/youtube'), 'SCOPES harus berisi scope youtube (playlistItems.insert butuh ini, bukan youtube.upload)');
  assert.ok(mainSrc.includes('bringas:getPlaylists'), 'main harus punya handler getPlaylists');
  assert.ok(mainSrc.includes('addVideoToPlaylist'), 'main harus memanggil addVideoToPlaylist');
  assert.ok(mainSrc.includes('playlistReady'), 'main harus menandai playlistReady per channel');
  assert.ok(mainSrc.includes('playlistOk'), 'main harus mengembalikan playlistOk');
  assert.ok(mainSrc.includes('playlistError'), 'main harus mengembalikan playlistError');
  assert.ok(mainSrc.includes('Login ulang diperlukan untuk mengaktifkan playlist'), 'pesan 403 playlist harus jelas minta login ulang');
  assert.ok(preloadSrc.includes('getPlaylists'), 'preload harus expose getPlaylists');
});

const tick = (n = 3) => new Promise((r) => {
  let i = 0;
  const step = () => { i += 1; if (i >= n) r(); else setImmediate(step); };
  setImmediate(step);
});

test('modal v2.3 playlist: dropdown terisi dari playlists.list tiap buka modal', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '', playlistReady: true }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  el.btnUpload._handlers.click[0]();
  await tick(5);
  assert.equal(el.__calls.playlistsFor, 'UCAAA', 'getPlaylists harus dipanggil dengan channel tujuan');
  assert.ok(el.upPlaylist.innerHTML.includes('Tanpa playlist'), 'opsi default harus ada');
  assert.ok(el.upPlaylist.innerHTML.includes('Musik Malam'), 'playlist PL1 harus tampil');
  assert.ok(el.upPlaylist.innerHTML.includes('Drive Santai'), 'playlist PL2 harus tampil');
  assert.equal(el.upPlaylist.disabled, false, 'dropdown harus aktif kalau playlistReady true');
  assert.equal(el.upPlaylistNote.classList.contains('hidden'), true, 'tidak boleh ada catatan scope kalau playlistReady true');
});

test('modal v2.3 playlist: pilih playlist -> biaya +50, konfirmasi + payload + sukses', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '', playlistReady: true }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  el.btnUpload._handlers.click[0]();
  await tick(5);
  // Pilih PL1 -> biaya bertambah 50 unit pool untuk playlist.
  el.upPlaylist.value = 'PL1';
  el.upPlaylist._handlers.change[0]();
  assert.ok(el.upCost.textContent.includes('50 unit pool untuk playlist'), 'biaya harus +50 unit pool untuk playlist');
  assert.ok(el.upCost.textContent.includes('1 dari 100 slot upload harian'), 'biaya slot tetap 1 dari 100');

  el.upTitle.value = 'Judul Tes';
  el.upFile.files = [{ name: 'video.mp4', size: 1000, path: '/tmp/video.mp4' }];
  el.upFile._handlers.change[0]();
  el.upPrivacy.selectedOptions = [{ textContent: 'Unlisted (tidak publik, bisa dibuka lewat link)' }];
  el.btnDoUpload._handlers.click[0]();
  assert.ok(el.upConfirmText.innerHTML.includes('Playlist: Musik Malam'), 'ringkasan harus menyebut playlist yang dipilih');
  assert.ok(el.upConfirmText.innerHTML.includes('50 unit pool (playlist)'), 'ringkasan harus menyebut +50 unit pool (playlist)');

  el.btnConfirmUpload._handlers.click[0]();
  await tick(5);
  const p = el.__calls.uploadPayload;
  assert.ok(p, 'uploadVideo harus dipanggil');
  assert.equal(p.playlistId, 'PL1', 'payload harus membawa playlistId PL1');
  assert.ok(el.upResult.innerHTML.includes('Upload berhasil!'), 'upload harus dilaporkan berhasil');
  assert.ok(el.upResult.innerHTML.includes('masuk playlist'), 'hasil harus menyebut video masuk playlist');
  assert.ok(el.upResult.innerHTML.includes('Musik Malam'), 'hasil harus menyebut nama playlist');
});

test('modal v2.3 playlist: insert gagal (PL2) -> sukses parsial, upload tetap berhasil', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '', playlistReady: true }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  el.btnUpload._handlers.click[0]();
  await tick(5);
  el.upPlaylist.value = 'PL2';
  el.upPlaylist._handlers.change[0]();
  el.upTitle.value = 'Judul Tes';
  el.upFile.files = [{ name: 'video.mp4', size: 1000, path: '/tmp/video.mp4' }];
  el.upFile._handlers.change[0]();
  el.upPrivacy.selectedOptions = [{ textContent: 'Unlisted (tidak publik, bisa dibuka lewat link)' }];
  el.btnDoUpload._handlers.click[0]();
  el.btnConfirmUpload._handlers.click[0]();
  await tick(5);
  assert.equal(el.__calls.uploadPayload.playlistId, 'PL2', 'payload harus membawa playlistId PL2');
  assert.ok(el.upResult.innerHTML.includes('Upload berhasil!'), 'upload tetap dilaporkan berhasil walau playlist gagal');
  assert.ok(el.upResult.innerHTML.includes('gagal masuk playlist: playlist tidak ditemukan'), 'pesan gagal playlist harus jelas dengan alasannya');
  assert.ok(el.upResult.innerHTML.includes('tambah manual di YouTube Studio'), 'pesan harus mengarahkan tambah manual');
});

test('modal v2.3 playlist: tanpa playlist -> payload tanpa playlistId, tidak ada pesan playlist', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '', playlistReady: true }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  el.btnUpload._handlers.click[0]();
  await tick(5);
  assert.equal(el.upPlaylist.value, '', 'default harus Tanpa playlist');
  assert.ok(!el.upCost.textContent.includes('50 unit pool untuk playlist'), 'tanpa playlist tidak boleh ada biaya playlist');
  el.upTitle.value = 'Judul Tes';
  el.upFile.files = [{ name: 'video.mp4', size: 1000, path: '/tmp/video.mp4' }];
  el.upFile._handlers.change[0]();
  el.upPrivacy.selectedOptions = [{ textContent: 'Unlisted (tidak publik, bisa dibuka lewat link)' }];
  el.btnDoUpload._handlers.click[0]();
  assert.ok(!el.upConfirmText.innerHTML.includes('Playlist:'), 'ringkasan tidak boleh menyebut playlist');
  el.btnConfirmUpload._handlers.click[0]();
  await tick(5);
  assert.equal(el.__calls.uploadPayload.playlistId, undefined, 'tanpa playlist, payload tidak boleh membawa playlistId');
  assert.ok(!el.upResult.innerHTML.includes('playlist'), 'hasil tidak boleh menyebut playlist sama sekali');
});

test('modal v2.3 playlist: scope belum ada (playlistReady false) -> dropdown mati + catatan login ulang', async () => {
  const fixture = {
    channels: [{ channelId: 'UCAAA', title: 'amNGDrivi', thumbnail: '', playlistReady: false }],
    cache: { UCAAA: { data: snapshotFixture(), isCache: true, fetchedAt: '2026-12-07T05:00:00Z' } },
    settings: {}, quota: { limit: 10000, used: 96 }, quotaResetLabel: '', lastRefreshAt: null,
  };
  const el = await runRendererWithState(fixture);
  el.btnUpload._handlers.click[0]();
  await tick(5);
  assert.equal(el.upPlaylist.disabled, true, 'dropdown harus dimatikan kalau token belum punya scope youtube');
  assert.equal(el.upPlaylistNote.classList.contains('hidden'), false, 'catatan scope harus tampil');
  assert.ok(el.upPlaylistNote.textContent.includes('Login Ulang'), 'catatan harus mengarahkan ke Login Ulang');
  assert.ok(el.upPlaylistNote.textContent.includes('scope youtube'), 'catatan harus menyebut scope youtube');
});
