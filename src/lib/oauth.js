'use strict';
/**
 * src/lib/oauth.js — helper OAuth2 Desktop (pure, tanpa Electron).
 * Flow loopback http://127.0.0.1:PORT — buka browser SISTEM, bukan minta
 * password di aplikasi. Server loopback + tukar code ada di main.js.
 */

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'https://www.googleapis.com/auth/yt-analytics-monetary.readonly',
  // v2.2: upload — scope baru; token lama TIDAK punya scope ini, user harus login ulang sekali.
  'https://www.googleapis.com/auth/youtube.upload',
  // v2.3: playlist — playlistItems.insert TIDAK bisa pakai youtube.upload
  // (dok resmi: butuh youtube / youtube.force-ssl / youtubepartner).
  // Token lama TIDAK punya scope ini, user harus login ulang sekali per channel.
  'https://www.googleapis.com/auth/youtube',
];

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

/**
 * Bangun URL authorize Google.
 * @param {{clientId:string, redirectUri:string, state:string}} opts
 */
function buildAuthUrl({ clientId, redirectUri, state }) {
  const qs = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent', // penting: supaya refresh_token selalu dikembalikan
    state,
  });
  return `${AUTH_URL}?${qs.toString()}`;
}

/**
 * Tukar authorization code -> {access_token, refresh_token, expires_in}.
 * @param {{clientId:string, clientSecret:string, code:string, redirectUri:string}} opts
 * @param {Function} [fetchFn]
 */
async function exchangeCode({ clientId, clientSecret, code, redirectUri }, fetchFn) {
  const doFetch = fetchFn || fetch;
  const res = await doFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`OAuth token: ${(body && body.error_description) || body.error || `HTTP ${res.status}`}`);
  }
  return body;
}

/**
 * Refresh access token dari refresh token.
 * @returns {Promise<{access_token:string, expires_in:number}>}
 */
async function refreshAccessToken({ clientId, clientSecret, refreshToken }, fetchFn) {
  const doFetch = fetchFn || fetch;
  const res = await doFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
    }).toString(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`OAuth refresh: ${(body && body.error_description) || body.error || `HTTP ${res.status}`}`);
    err.code = body && body.error;
    throw err;
  }
  return body;
}

module.exports = { SCOPES, AUTH_URL, TOKEN_URL, buildAuthUrl, exchangeCode, refreshAccessToken };
