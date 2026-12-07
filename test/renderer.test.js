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
  return {
    textContent: '', innerHTML: '', value: '',
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, removeEventListener() {},
    dataset: {}, style: {},
  };
}

function runRendererWithState(fixture) {
  const elements = {};
  const documentStub = {
    getElementById: (id) => (elements[id] ||= makeEl()),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const context = {
    document: documentStub,
    window: {
      bringas: {
        getState: async () => fixture,
        on() {},
      },
    },
    console,
  };
  vm.createContext(context);
  vm.runInContext(rendererSrc, context);
  // loadState() di akhir file bersifat async — tunggu sampai render selesai.
  return new Promise((resolve) => setImmediate(() => setImmediate(() => resolve(elements))));
}

function snapshotFixture(overrides = {}) {
  return {
    videoCount: 5,
    viewCount: 12345,
    latestPublic: { videoId: 'vPub1', title: 'Judul Video Panjang Sekali Yang Tidak Boleh Muncul', publishedAt: '2026-11-28T11:47:00Z' },
    drafts: { draft: 10, private: 3, unlisted: 7, scheduled: 2, lastScheduled: '2026-12-20T10:00:00Z', pagesUsed: 1, totalChecked: 12, truncated: false },
    subscriberCount: 1090,
    watch28: { hours: 12.5 },
    watch365: { hours: 300 },
    analyticsError: '',
    analyticsEndDate: '2026-12-06',
    monet: { status: 'kemungkinan-monet', manual: null, licensedCount: 18, total: 20, confidenceLabel: 'tinggi' },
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
  assert.ok(html.includes('3 private · 7 unlisted'), 'rincian draft harus tampil');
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
