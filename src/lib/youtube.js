'use strict';
/**
 * src/lib/youtube.js — pure, tanpa Electron (bisa di-unit-test).
 * Semua fungsi menerima `fetchFn` (default: global fetch) agar bisa di-mock.
 *
 * ATURAN KUOTA — JANGAN pakai search.list (biaya 100 unit/panggilan).
 * Draft dihitung dari uploads playlist + videos.list per batch 50 id
 * (1 unit per panggilan), bukan dari search.
 */

const DATA_API = 'https://www.googleapis.com/youtube/v3';

function defaultFetch() {
  if (typeof fetch === 'function') return fetch;
  throw new Error('fetch tidak tersedia — sediakan fetchFn (Node >= 18 punya fetch global).');
}

async function apiGet(url, accessToken, fetchFn) {
  const doFetch = fetchFn || defaultFetch();
  const res = await doFetch(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (body && body.error && body.error.message) || `HTTP ${res.status}`;
    const err = new Error(`YouTube API: ${msg}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

function buildUrl(path, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  return `${DATA_API}${path}?${qs.toString()}`;
}

/** POST JSON ke Data API (dipakai playlistItems.insert). Error = Error + status + body. */
async function apiPost(url, accessToken, jsonBody, fetchFn) {
  const doFetch = fetchFn || defaultFetch();
  const res = await doFetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(jsonBody),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (body && body.error && body.error.message) || `HTTP ${res.status}`;
    const err = new Error(`YouTube API: ${msg}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

/**
 * channels.list part=snippet,statistics,contentDetails — cost 1.
 * @param {string} channelId 'UC...' atau 'mine' (butuh token channel itu).
 * @param {string} accessToken
 * @param {Function} [fetchFn]
 * @returns {Promise<{id,title,description,subscriberCount,videoCount,viewCount,uploadsPlaylistId,thumbnail}|null>}
 */
async function getChannel(channelId, accessToken, fetchFn) {
  const url = buildUrl('/channels', {
    part: 'snippet,statistics,contentDetails',
    id: channelId === 'mine' ? undefined : channelId,
    mine: channelId === 'mine' ? 'true' : undefined,
  });
  const body = await apiGet(url, accessToken, fetchFn);
  const item = body && body.items && body.items[0];
  if (!item) return null;
  return {
    id: item.id,
    title: item.snippet ? item.snippet.title : '',
    description: item.snippet ? item.snippet.description || '' : '',
    thumbnail: item.snippet && item.snippet.thumbnails ? (item.snippet.thumbnails.default || {}).url || '' : '',
    subscriberCount: Number(item.statistics ? item.statistics.subscriberCount : 0) || 0,
    videoCount: Number(item.statistics ? item.statistics.videoCount : 0) || 0,
    viewCount: Number(item.statistics ? item.statistics.viewCount : 0) || 0,
    uploadsPlaylistId: getUploadsPlaylistId(item),
  };
}

/** Ambil uploads playlist id dari contentDetails.relatedPlaylists.uploads. */
function getUploadsPlaylistId(channelItem) {
  if (!channelItem) return '';
  const rel = channelItem.contentDetails && channelItem.contentDetails.relatedPlaylists;
  return (rel && rel.uploads) || '';
}

/**
 * Video publik terbaru dari uploads playlist.
 * Uploads playlist terurut terbaru-dulu; item teratas bisa berupa draft
 * (private/unlisted), jadi diambil maxResults=5 lalu dipilih yang pertama
 * berstatus public — tetap cost 1 unit. Kalau tidak ada yang public -> null.
 * @returns {Promise<{videoId,title,publishedAt,privacyStatus}|null>}
 */
async function getLatestPublicVideo(playlistId, accessToken, fetchFn) {
  if (!playlistId) return null;
  const url = buildUrl('/playlistItems', {
    part: 'snippet,status',
    playlistId,
    maxResults: 5,
  });
  const body = await apiGet(url, accessToken, fetchFn);
  const items = (body && body.items) || [];
  for (const it of items) {
    const privacy = it.status ? it.status.privacyStatus : 'public';
    if (privacy === 'public') {
      return {
        videoId: it.snippet ? it.snippet.resourceId.videoId : '',
        title: it.snippet ? it.snippet.title : '',
        publishedAt: it.snippet ? it.snippet.publishedAt : '',
        privacyStatus: privacy,
      };
    }
  }
  return null;
}

/**
 * Daftar video terbaru dari uploads playlist (id + judul), untuk sinyal monet.
 * @param {string} playlistId
 * @param {string} accessToken
 * @param {number} [max=20]
 * @param {Function} [fetchFn]
 * @returns {Promise<Array<{videoId,title,publishedAt}>>}
 */
async function getRecentVideos(playlistId, accessToken, max = 20, fetchFn) {
  if (!playlistId) return [];
  const url = buildUrl('/playlistItems', {
    part: 'snippet',
    playlistId,
    maxResults: Math.min(50, Math.max(1, max)),
  });
  const body = await apiGet(url, accessToken, fetchFn);
  return ((body && body.items) || []).map((it) => ({
    videoId: it.snippet ? it.snippet.resourceId.videoId : '',
    title: it.snippet ? it.snippet.title : '',
    publishedAt: it.snippet ? it.snippet.publishedAt : '',
  })).filter((v) => v.videoId);
}

/**
 * Hitung draft (private + unlisted) milik channel.
 * JANGAN pakai search.list (100 unit) — pakai uploads playlist (1 unit/halaman)
 * + videos.list part=status per batch 50 id (1 unit/batch).
 * @param {string} playlistId uploads playlist id
 * @param {string} accessToken
 * @param {Function} [fetchFn]
 * @param {{maxPages?:number}} [opts] maxPages default 20 (<=1000 video, hemat kuota)
 * @returns {Promise<{draft:number, private:number, unlisted:number, scheduled:number, lastScheduled:(string|null), pagesUsed:number, totalChecked:number, truncated:boolean}>}
 * scheduled = video dengan status.publishAt di masa depan (terjadwal, belum tayang);
 * lastScheduled = publishAt paling jauh di antara video terjadwal (ISO string) atau null.
 * Dibaca dari loop videos.list part=status yang sama — TANPA panggilan API tambahan.
 */
async function getDraftCount(playlistId, accessToken, fetchFn, opts = {}) {
  const maxPages = opts.maxPages || 20;
  if (!playlistId) return { draft: 0, private: 0, unlisted: 0, scheduled: 0, lastScheduled: null, pagesUsed: 0, totalChecked: 0, truncated: false };
  const ids = [];
  let pageToken;
  let pagesUsed = 0;
  let truncated = false;
  do {
    const url = buildUrl('/playlistItems', {
      part: 'snippet',
      playlistId,
      maxResults: 50,
      pageToken,
    });
    const body = await apiGet(url, accessToken, fetchFn);
    pagesUsed += 1;
    for (const it of (body && body.items) || []) {
      const vid = it.snippet && it.snippet.resourceId ? it.snippet.resourceId.videoId : '';
      if (vid) ids.push(vid);
    }
    pageToken = body && body.nextPageToken;
    if (pageToken && pagesUsed >= maxPages) truncated = true;
  } while (pageToken && pagesUsed < maxPages);

  // videos.list part=status, batch 50 id — 1 unit per batch.
  // publishAt dibaca di loop yang sama: video dengan publishAt di masa depan = terjadwal.
  const now = Date.now();
  let priv = 0;
  let unl = 0;
  let scheduled = 0;
  let lastScheduled = null;
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const url = buildUrl('/videos', { part: 'status', id: batch.join(',') });
    const body = await apiGet(url, accessToken, fetchFn);
    for (const it of (body && body.items) || []) {
      const s = it.status ? it.status.privacyStatus : '';
      if (s === 'private') priv += 1;
      else if (s === 'unlisted') unl += 1;
      const pub = it.status ? it.status.publishAt : '';
      const pubMs = pub ? Date.parse(pub) : NaN;
      if (Number.isFinite(pubMs) && pubMs > now) {
        scheduled += 1;
        if (!lastScheduled || pubMs > Date.parse(lastScheduled)) lastScheduled = pub;
      }
    }
  }
  return { draft: priv + unl, private: priv, unlisted: unl, scheduled, lastScheduled, pagesUsed, totalChecked: ids.length, truncated };
}

/**
 * videos.list part=statistics untuk daftar id (batch 50, 1 unit per batch).
 * Dipakai Top Video di detail view (viewCount per video).
 * @param {string[]} videoIds
 * @returns {Promise<Array<{videoId:string, viewCount:number}>>}
 */
async function getVideoStatistics(videoIds, accessToken, fetchFn) {
  const ids = (videoIds || []).filter(Boolean);
  if (ids.length === 0) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const url = buildUrl('/videos', { part: 'statistics', id: batch.join(',') });
    const body = await apiGet(url, accessToken, fetchFn);
    for (const it of (body && body.items) || []) {
      out.push({
        videoId: it.id || '',
        viewCount: Number(it.statistics ? it.statistics.viewCount : 0) || 0,
      });
    }
  }
  return out;
}

/**
 * playlists.list part=snippet untuk channel — cost 1 (1 panggilan, max 50).
 * Dipakai dropdown playlist di form upload (di-refresh tiap ganti channel).
 * @returns {Promise<Array<{playlistId:string, title:string}>>}
 */
async function getPlaylists(channelId, accessToken, fetchFn) {
  if (!channelId) return [];
  const url = buildUrl('/playlists', { part: 'snippet', channelId, maxResults: 50 });
  const body = await apiGet(url, accessToken, fetchFn);
  return ((body && body.items) || []).map((it) => ({
    playlistId: it.id || '',
    title: (it.snippet && it.snippet.title) || '(tanpa judul)',
  })).filter((p) => p.playlistId);
}

/**
 * playlistItems.insert — masukkan video ke playlist (cost 50 unit pool).
 * SCOPE: butuh https://www.googleapis.com/auth/youtube (atau force-ssl);
 * youtube.upload TIDAK cukup -> 403 insufficientPermissions.
 * @returns {Promise<{playlistItemId:string}>}
 */
async function addVideoToPlaylist(playlistId, videoId, accessToken, fetchFn) {
  const url = buildUrl('/playlistItems', { part: 'snippet' });
  const body = await apiPost(url, accessToken, {
    snippet: {
      playlistId,
      resourceId: { kind: 'youtube#video', videoId },
    },
  }, fetchFn);
  return { playlistItemId: body && body.id ? body.id : '' };
}

/**
 * videos.list part=contentDetails,status untuk sinyal licensedContent.
 * @param {string[]} videoIds max 50 per panggilan
 * @returns {Promise<Array<{videoId, licensedContent:boolean, privacyStatus:string}>>}
 */
async function getVideoDetails(videoIds, accessToken, fetchFn) {
  const ids = (videoIds || []).filter(Boolean).slice(0, 50);
  if (ids.length === 0) return [];
  const url = buildUrl('/videos', { part: 'contentDetails,status', id: ids.join(',') });
  const body = await apiGet(url, accessToken, fetchFn);
  return ((body && body.items) || []).map((it) => ({
    videoId: it.id,
    licensedContent: Boolean(it.contentDetails && it.contentDetails.licensedContent),
    privacyStatus: it.status ? it.status.privacyStatus : '',
  }));
}

module.exports = {
  getChannel,
  getUploadsPlaylistId,
  getLatestPublicVideo,
  getRecentVideos,
  getDraftCount,
  getVideoDetails,
  getVideoStatistics,
  getPlaylists,
  addVideoToPlaylist,
  DATA_API,
};
