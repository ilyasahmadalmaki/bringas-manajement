'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getChannel, getUploadsPlaylistId, getLatestPublicVideo, getDraftCount, getVideoDetails } = require('../src/lib/youtube');

// Mock fetch: route berdasarkan URL.
function mockFetch(routes) {
  return async (url) => {
    for (const [match, body] of routes) {
      if (url.includes(match)) {
        return { ok: true, status: 200, json: async () => body };
      }
    }
    return { ok: false, status: 404, json: async () => ({ error: { message: 'not mocked: ' + url } }) };
  };
}

test('getChannel: parse snippet/statistics/contentDetails, cost 1', async () => {
  const fetchFn = mockFetch([['/channels', {
    items: [{
      id: 'UC123',
      snippet: { title: 'Kanal Tes', description: 'd', thumbnails: { default: { url: 'https://x/t.jpg' } } },
      statistics: { subscriberCount: '1234', videoCount: '56', viewCount: '789' },
      contentDetails: { relatedPlaylists: { uploads: 'UU123' } },
    }],
  }]]);
  const ch = await getChannel('UC123', 'tok', fetchFn);
  assert.equal(ch.title, 'Kanal Tes');
  assert.equal(ch.thumbnail, 'https://x/t.jpg');
  assert.equal(ch.subscriberCount, 1234);
  assert.equal(ch.videoCount, 56);
  assert.equal(ch.uploadsPlaylistId, 'UU123');
});

test('getChannel: tidak ada item -> null', async () => {
  const fetchFn = mockFetch([['/channels', { items: [] }]]);
  assert.equal(await getChannel('UC999', 'tok', fetchFn), null);
});

test('getUploadsPlaylistId: aman kalau contentDetails kosong', () => {
  assert.equal(getUploadsPlaylistId(null), '');
  assert.equal(getUploadsPlaylistId({}), '');
  assert.equal(getUploadsPlaylistId({ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }), 'UU1');
});

test('getLatestPublicVideo: lewati draft teratas, ambil public pertama', async () => {
  const fetchFn = mockFetch([['/playlistItems', {
    items: [
      { status: { privacyStatus: 'private' }, snippet: { title: 'Draft', publishedAt: '2026-12-06T10:00:00Z', resourceId: { videoId: 'vDraft' } } },
      { status: { privacyStatus: 'public' }, snippet: { title: 'Publik Terbaru', publishedAt: '2026-12-05T10:00:00Z', resourceId: { videoId: 'vPub' } } },
    ],
  }]]);
  const v = await getLatestPublicVideo('UU123', 'tok', fetchFn);
  assert.equal(v.videoId, 'vPub');
  assert.equal(v.title, 'Publik Terbaru');
});

test('getLatestPublicVideo: semua private -> null', async () => {
  const fetchFn = mockFetch([['/playlistItems', {
    items: [{ status: { privacyStatus: 'private' }, snippet: { title: 'D', publishedAt: '2026-12-06T10:00:00Z', resourceId: { videoId: 'v1' } } }],
  }]]);
  assert.equal(await getLatestPublicVideo('UU123', 'tok', fetchFn), null);
});

test('getDraftCount: paginasi + batch videos.list 50, tanpa search.list', async () => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    if (url.includes('/playlistItems')) {
      return { ok: true, status: 200, json: async () => ({
        items: [1, 2, 3].map((n) => ({ snippet: { resourceId: { videoId: `v${n}` } } })),
      }) };
    }
    if (url.includes('/videos')) {
      return { ok: true, status: 200, json: async () => ({
        items: [
          { id: 'v1', status: { privacyStatus: 'public' } },
          { id: 'v2', status: { privacyStatus: 'private' } },
          { id: 'v3', status: { privacyStatus: 'unlisted' } },
        ],
      }) };
    }
    throw new Error('unexpected ' + url);
  };
  const r = await getDraftCount('UU123', 'tok', fetchFn);
  assert.equal(r.draft, 2);
  assert.equal(r.private, 1);
  assert.equal(r.unlisted, 1);
  assert.equal(r.scheduled, 0);
  assert.equal(r.lastScheduled, null);
  assert.equal(r.pagesUsed, 1);
  assert.equal(r.totalChecked, 3);
  assert.ok(!calls.some((u) => u.includes('/search')), 'search.list tidak boleh dipakai');
});

test('getDraftCount: terjadwal = publishAt masa depan, lastScheduled = paling jauh', async () => {
  const fetchFn = async (url) => {
    if (url.includes('/playlistItems')) {
      return { ok: true, status: 200, json: async () => ({
        items: [1, 2, 3, 4].map((n) => ({ snippet: { resourceId: { videoId: `v${n}` } } })),
      }) };
    }
    if (url.includes('/videos')) {
      return { ok: true, status: 200, json: async () => ({
        items: [
          { id: 'v1', status: { privacyStatus: 'private', publishAt: '2999-01-10T10:00:00Z' } },
          { id: 'v2', status: { privacyStatus: 'private', publishAt: '2999-03-20T10:00:00Z' } },
          { id: 'v3', status: { privacyStatus: 'private', publishAt: '2000-01-01T10:00:00Z' } },
          { id: 'v4', status: { privacyStatus: 'unlisted' } },
        ],
      }) };
    }
    throw new Error('unexpected ' + url);
  };
  const r = await getDraftCount('UU123', 'tok', fetchFn);
  assert.equal(r.scheduled, 2);
  assert.equal(r.lastScheduled, '2999-03-20T10:00:00Z');
  assert.equal(r.private, 3);
  assert.equal(r.unlisted, 1);
  assert.equal(r.draft, 4);
});

test('getDraftCount: tanpa publishAt masa depan -> scheduled 0, lastScheduled null', async () => {
  const fetchFn = async (url) => {
    if (url.includes('/playlistItems')) {
      return { ok: true, status: 200, json: async () => ({
        items: [{ snippet: { resourceId: { videoId: 'v1' } } }],
      }) };
    }
    if (url.includes('/videos')) {
      return { ok: true, status: 200, json: async () => ({
        items: [{ id: 'v1', status: { privacyStatus: 'private', publishAt: '2020-05-05T10:00:00Z' } }],
      }) };
    }
    throw new Error('unexpected ' + url);
  };
  const r = await getDraftCount('UU123', 'tok', fetchFn);
  assert.equal(r.scheduled, 0);
  assert.equal(r.lastScheduled, null);
});

test('getDraftCount: playlist kosong -> scheduled 0, lastScheduled null', async () => {
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) });
  const r = await getDraftCount('', 'tok', fetchFn);
  assert.equal(r.scheduled, 0);
  assert.equal(r.lastScheduled, null);
});

test('getVideoDetails: licensedContent terbaca', async () => {
  const fetchFn = mockFetch([['/videos', {
    items: [
      { id: 'a', contentDetails: { licensedContent: true }, status: { privacyStatus: 'public' } },
      { id: 'b', contentDetails: { licensedContent: false }, status: { privacyStatus: 'public' } },
    ],
  }]]);
  const out = await getVideoDetails(['a', 'b'], 'tok', fetchFn);
  assert.equal(out[0].licensedContent, true);
  assert.equal(out[1].licensedContent, false);
});

test('getChannel: error API dilempar dengan status', async () => {
  const fetchFn = async () => ({ ok: false, status: 403, json: async () => ({ error: { message: 'quotaExceeded' } }) });
  await assert.rejects(() => getChannel('UC123', 'tok', fetchFn), /quotaExceeded/);
});
