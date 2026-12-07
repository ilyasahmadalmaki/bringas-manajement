'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ChannelStore } = require('../src/lib/store');
const { TokenStore } = require('../src/lib/tokenStore');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bringas-test-'));
}

test('ChannelStore: tambah / duplikat / TANPA batas jumlah / hapus / cache / settings', () => {
  const dir = tmpDir();
  const store = new ChannelStore(path.join(dir, 'data.json'));
  assert.equal(store.getChannels().length, 0);
  assert.ok(store.addChannel({ channelId: 'UC1', title: 'Satu' }).ok);
  assert.ok(!store.addChannel({ channelId: 'UC1', title: 'Satu' }).ok);
  // v2.1: jumlah channel TIDAK dibatasi — 11 channel (dulu mentok 10) harus bisa.
  for (let i = 2; i <= 11; i++) assert.ok(store.addChannel({ channelId: `UC${i}`, title: `C${i}` }).ok);
  assert.equal(store.getChannels().length, 11);
  // Persist: load ulang dari file yang sama.
  const store2 = new ChannelStore(path.join(dir, 'data.json'));
  assert.equal(store2.getChannels().length, 11);
  // Cache snapshot.
  store2.setCache('UC1', { videoCount: 5 });
  const c = store2.getCache('UC1');
  assert.equal(c.isCache, true);
  assert.equal(c.data.videoCount, 5);
  // Hapus channel ikut hapus cache.
  assert.ok(store2.removeChannel('UC1'));
  assert.equal(store2.getCache('UC1'), null);
  // Settings + sanitasi interval.
  store2.saveSettings({ refreshIntervalMinutes: 999 });
  assert.equal(store2.getSettings().refreshIntervalMinutes, 120);
  store2.saveSettings({ refreshIntervalMinutes: 0 });
  assert.equal(store2.getSettings().refreshIntervalMinutes, 1);
  // Manual monet toggle.
  assert.ok(store2.setManualMonet('UC2', 'monet'));
  assert.equal(store2.getChannel('UC2').manualMonet, 'monet');
  assert.ok(!store2.setManualMonet('UC2', 'ngawur'));
});

test('ChannelStore: file rusak -> mulai kosong, tidak crash', () => {
  const dir = tmpDir();
  const p = path.join(dir, 'data.json');
  fs.writeFileSync(p, '{rusak', 'utf8');
  const store = new ChannelStore(p);
  assert.equal(store.getChannels().length, 0);
});

test('TokenStore fallback AES: simpan/ambil/hapus, file tidak berisi plaintext', () => {
  const dir = tmpDir();
  const ts = new TokenStore(dir, null); // tanpa safeStorage -> AES-GCM
  assert.ok(ts.save('UC1', 'refresh-token-rahasia-123'));
  assert.equal(ts.get('UC1'), 'refresh-token-rahasia-123');
  const raw = fs.readFileSync(path.join(dir, 'tokens.enc.json'), 'utf8');
  assert.ok(!raw.includes('refresh-token-rahasia-123'), 'token tidak boleh plaintext di file');
  // Load ulang dari disk.
  const ts2 = new TokenStore(dir, null);
  assert.equal(ts2.get('UC1'), 'refresh-token-rahasia-123');
  ts2.remove('UC1');
  assert.equal(ts2.get('UC1'), null);
});

test('TokenStore: safeStorage override (mock) dipakai kalau ada', () => {
  const dir = tmpDir();
  const fake = {
    encryptString: (s) => Buffer.from(`ENC:${s}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').replace(/^ENC:/, ''),
  };
  const ts = new TokenStore(dir, fake);
  ts.save('UC9', 'tok-xyz');
  assert.equal(ts.get('UC9'), 'tok-xyz');
});

test('ChannelStore: histori tren — 1 titik/hari, hapus ikut channel', () => {
  const dir = tmpDir();
  const store = new ChannelStore(path.join(dir, 'data.json'));
  store.addChannel({ channelId: 'UC1', title: 'Satu' });
  assert.deepEqual(store.getHistory('UC1'), []);
  assert.ok(store.recordHistory('UC1', { date: '2026-12-01T08:00:00Z', subs: 100, watch28: 10, watch365: 100 }));
  assert.ok(store.recordHistory('UC1', { date: '2026-12-01T20:00:00Z', subs: 105, watch28: 12, watch365: 110 }));
  assert.equal(store.getHistory('UC1').length, 1); // hari sama diganti
  assert.equal(store.getHistory('UC1')[0].subs, 105);
  assert.ok(store.recordHistory('UC1', { date: '2026-12-02T08:00:00Z', subs: 106, watch28: 13, watch365: 115 }));
  assert.equal(store.getHistory('UC1').length, 2);
  // Persist + hapus channel ikut hapus histori.
  const store2 = new ChannelStore(path.join(dir, 'data.json'));
  assert.equal(store2.getHistory('UC1').length, 2);
  assert.ok(store2.removeChannel('UC1'));
  assert.deepEqual(store2.getHistory('UC1'), []);
});

test('ChannelStore: addChannel/updateChannel menyimpan thumbnail (avatar)', () => {
  const dir = tmpDir();
  const store = new ChannelStore(path.join(dir, 'data.json'));
  assert.ok(store.addChannel({ channelId: 'UC1', title: 'Satu', thumbnail: 'https://x/t.jpg' }).ok);
  assert.equal(store.getChannel('UC1').thumbnail, 'https://x/t.jpg');
  assert.ok(store.updateChannel('UC1', { thumbnail: 'https://x/t2.jpg' }));
  assert.equal(store.getChannel('UC1').thumbnail, 'https://x/t2.jpg');
  // Channel lama tanpa thumbnail tetap valid (fallback inisial di renderer).
  assert.ok(store.addChannel({ channelId: 'UC2', title: 'Dua' }).ok);
  assert.equal(store.getChannel('UC2').thumbnail, undefined);
});

// ---- v2.3: viewCount ikut di histori + state bucket upload ----

test('ChannelStore: histori titik menyimpan viewCount (untuk delta views)', () => {
  const dir = tmpDir();
  const store = new ChannelStore(path.join(dir, 'data.json'));
  store.addChannel({ channelId: 'UC1', title: 'Satu' });
  assert.ok(store.recordHistory('UC1', { date: '2026-12-01T08:00:00Z', subs: 100, watch28: 10, watch365: 100, viewCount: 9000 }));
  assert.equal(store.getHistory('UC1')[0].viewCount, 9000);
  // Titik lama tanpa viewCount tetap valid (hasBaseline false di viewsDelta).
  assert.ok(store.recordHistory('UC1', { date: '2026-12-02T08:00:00Z', subs: 101, watch28: 11, watch365: 101 }));
  assert.equal(store.getHistory('UC1')[1].viewCount, undefined);
  // Persist ke disk.
  const store2 = new ChannelStore(path.join(dir, 'data.json'));
  assert.equal(store2.getHistory('UC1')[0].viewCount, 9000);
});

test('ChannelStore: state bucket upload tersimpan + kembali (getUploadState/saveUploadState)', () => {
  const dir = tmpDir();
  const store = new ChannelStore(path.join(dir, 'data.json'));
  assert.equal(store.getUploadState(), null);
  store.saveUploadState({ date: '2026-12-07', count: 3, limit: 100 });
  assert.deepEqual(store.getUploadState(), { date: '2026-12-07', count: 3, limit: 100 });
  const store2 = new ChannelStore(path.join(dir, 'data.json'));
  assert.deepEqual(store2.getUploadState(), { date: '2026-12-07', count: 3, limit: 100 });
});
