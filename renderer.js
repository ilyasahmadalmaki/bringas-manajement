'use strict';
/* renderer.js — UI BRINGAS MANAJEMENT v1. Tanpa akses Node langsung;
   semua data lewat window.bringas (preload contextBridge). */

const $ = (id) => document.getElementById(id);

let state = { channels: [], cache: {}, history: {}, rotation: null, trends: {}, settings: {}, quota: null, quotaResetLabel: '', lastRefreshAt: null };
let sortKey = 'idle'; // v2.2: urutan default = paling lama tidak upload publik dulu
let sortDir = -1; // -1 = idle terbesar dulu
let selectedChannelId = null;
let pendingRemoveId = null;

// Label badge YPP (v2.2 — ganti logika estimasi lama).
const YPP_LABEL = {
  siap: 'SYARAT TERPENUHI',
  proses: 'Proses',
  'manual-monet': 'Monet (manual)',
  'manual-belum': 'Belum (manual)',
};
const YPP_SUBS_TARGET = 1000;
const YPP_HOURS_TARGET = 4000;

function fmtNum(n) {
  if (n === null || n === undefined || n === '') return '—';
  return Number(n).toLocaleString('id-ID');
}

function fmtHours(h) {
  if (h === null || h === undefined || h === '') return '—';
  return `${Number(h).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jam`;
}

/** Angka 1 desimal tanpa satuan (untuk baris YPP "9.332,8 / 4.000"). */
function fmtNum1(n) {
  if (n === null || n === undefined || n === '') return '—';
  return Number(n).toLocaleString('id-ID', { maximumFractionDigits: 1 });
}

/**
 * Normalisasi data monet snapshot ke bentuk YPP (tahan cache lama v2.1:
 * cache lama tidak punya monet.subs/hours/display — hitung dari angka mentah).
 */
function yppView(d) {
  if (!d || !d.monet) return null;
  const m = d.monet;
  const subsVal = m.subs ? m.subs.value : d.subscriberCount;
  const hoursVal = m.hours ? m.hours.value : (d.watch365 ? d.watch365.hours : 0);
  const subsMet = (Number(subsVal) || 0) >= YPP_SUBS_TARGET;
  const hoursMet = (Number(hoursVal) || 0) >= YPP_HOURS_TARGET;
  const ready = subsMet && hoursMet;
  const auto = ready ? 'siap' : 'proses';
  const display = m.display
    || (m.manual === 'monet' ? 'manual-monet' : m.manual === 'belum' ? 'manual-belum' : auto);
  return {
    subs: { value: Number(subsVal) || 0, target: YPP_SUBS_TARGET, met: subsMet },
    hours: { value: Number(hoursVal) || 0, target: YPP_HOURS_TARGET, met: hoursMet },
    ready, display, manual: m.manual || null,
  };
}

/** Bar progress YPP (persen dibatasi 0-100). */
function yppBar(value, target, done) {
  const pct = Math.max(0, Math.min(100, Math.round((Number(value) || 0) / target * 100)));
  return `<span class="ypp-bar"><span class="ypp-fill${done ? ' ypp-done' : ''}" style="width:${pct}%"></span></span>`;
}

function fmtWIB(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta', weekday: 'short', day: 'numeric', month: 'numeric',
    year: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(d).reduce((acc, x) => { acc[x.type] = x.value; return acc; }, {});
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  const hh = String(Number(p.hour) === 24 ? 0 : Number(p.hour)).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  return `${days[wd]}, ${p.day} ${months[Number(p.month) - 1]} ${p.year}, ${hh}:${mm} WIB`;
}

function fmtDateShort(ymd) {
  if (!ymd) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return '—';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}

function setStatus(msg) {
  $('statusLine').textContent = msg;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Avatar bulat channel: thumbnail dari snapshot (di-refresh) / record channel, fallback inisial. */
function avatarHtml(ch, d) {
  const initial = escapeHtml(((ch.title || '?').trim().charAt(0) || '?').toUpperCase());
  const url = (d && d.thumbnail) || ch.thumbnail || '';
  if (!url) return `<span class="avatar"><span class="avatar-initial">${initial}</span></span>`;
  return `<span class="avatar"><img src="${escapeHtml(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"><span class="avatar-initial">${initial}</span></span>`;
}

/**
 * Sensor nama channel untuk tampilan tabel (v2.1).
 * Aturan: >= 7 karakter -> 2 huruf awal + '*****' + 4 huruf akhir
 * (amNGDrivi -> am*****rivi, Pemburu Squishy -> Pe*****ishy);
 * 3-6 karakter -> 1 huruf awal + '*****' + 1 huruf akhir;
 * <= 2 karakter / kosong -> '*****' penuh.
 * Nama lengkap hanya tampil di detail view.
 */
function maskName(title) {
  const chars = [...String(title == null ? '' : title).trim()];
  if (chars.length >= 7) return chars.slice(0, 2).join('') + '*****' + chars.slice(-4).join('');
  if (chars.length >= 3) return chars[0] + '*****' + chars[chars.length - 1];
  return '*****';
}

function snapshotOf(channelId) {
  const c = state.cache[channelId];
  return c ? c.data : null;
}

function sortValue(ch, key) {
  const d = snapshotOf(ch.channelId);
  switch (key) {
    case 'title': return (ch.title || '').toLowerCase();
    case 'idle': {
      const f = state.rotation && state.rotation.flags ? state.rotation.flags[ch.channelId] : null;
      return f && f.idleDays !== null && f.idleDays !== undefined ? f.idleDays : -1;
    }
    case 'videoCount': return d ? d.videoCount : -1;
    case 'latestPublic': return d && d.latestPublic ? d.latestPublic.publishedAt : '';
    case 'draft': return d ? d.drafts.draft : -1;
    case 'scheduled': return d && d.drafts && typeof d.drafts.scheduled === 'number' ? d.drafts.scheduled : -1;
    case 'subscriberCount': return d ? d.subscriberCount : -1;
    case 'watch28': return d ? d.watch28.hours : -1;
    case 'watch365': return d ? d.watch365.hours : -1;
    case 'monet': return d ? d.monet.status : '';
    default: return '';
  }
}

function renderHeader() {
  const q = state.quota;
  $('quotaValue').textContent = q ? `${fmtNum(q.limit - q.used)} / ${fmtNum(q.limit)}` : '—';
  $('quotaLabel').textContent = state.quotaResetLabel || '';
  // v2.3: slot upload harian (bucket sendiri 100/hari, bukan pool).
  const u = state.uploadsToday;
  $('uploadsTodayValue').textContent = u && typeof u.used === 'number' ? `${fmtNum(u.used)} / ${fmtNum(u.limit || 100)}` : '—';
  $('uploadsTodayLabel').textContent = 'slot upload/hari';
  $('lastRefresh').textContent = state.lastRefreshAt ? fmtWIB(state.lastRefreshAt) : '—';
  $('channelCount').textContent = `${state.channels.length} channel`;
  $('autoInterval').textContent = `${state.settings.refreshIntervalMinutes || 10} mnt`;
}

/** Kartu per channel (v2.1): ganti tabel. Urutan tampilan tetap nama A-Z. */
function renderCards() {
  const q = ($('searchBox').value || '').trim().toLowerCase();
  const rows = state.channels
    .filter((ch) => !q || (ch.title || '').toLowerCase().includes(q) || ch.channelId.toLowerCase().includes(q))
    .sort((a, b) => {
      const va = sortValue(a, sortKey);
      const vb = sortValue(b, sortKey);
      if (va < vb) return -1 * sortDir;
      if (va > vb) return 1 * sortDir;
      return 0;
    });

  const grid = $('channelGrid');
  if (rows.length === 0) {
    grid.innerHTML = state.channels.length === 0
      ? '<div class="empty">Belum ada channel. Klik <strong>+ Tambah Channel</strong> untuk menghubungkan channel YouTube (login Google, read-only).</div>'
      : '<div class="empty">Tidak ada channel yang cocok dengan pencarian.</div>';
    return;
  }

  grid.innerHTML = rows.map((ch) => {
    const d = snapshotOf(ch.channelId);
    const cacheEntry = state.cache[ch.channelId];
    // v2.2: rotasi — giliran hari ini + diam > 7 hari (dari state.rotation kiriman main).
    const rot = state.rotation && state.rotation.flags ? state.rotation.flags[ch.channelId] : null;
    const idle = rot ? rot.idleDays : null;
    const isDue = Boolean(rot && rot.isDue);
    const stale = Boolean(rot && rot.stale);
    const idleSub = idle === null ? ''
      : idle === 0 ? '<span class="card-sub">Hari ini</span>'
      : stale ? `<span class="card-sub warn">Diam ${idle} hari ⚠️</span>`
      : `<span class="card-sub">${idle} hari lalu</span>`;
    const dueBadge = isDue ? '<span class="badge badge-due">GILIRAN HARI INI</span>' : '';
    // v2.2.1 (koreksi user): stok = video TERJADWAL saja; draft TIDAK masuk hitungan.
    // v2.1: terjadwal — fallback 0 / '—' untuk snapshot lama tanpa field ini.
    const schedCount = d && d.drafts && typeof d.drafts.scheduled === 'number' ? d.drafts.scheduled : 0;
    const schedLast = d && d.drafts ? d.drafts.lastScheduled : null;
    const stock = d && d.drafts ? schedCount : null;
    const stockLow = stock !== null && stock < 12;
    const stockCell = stock === null ? '—'
      : `${fmtNum(stock)} video${stockLow ? ' <span class="warn" title="Stok terjadwal di bawah 12 video (~2 hari upload)">⚠️ Stok menipis</span>' : ''}`;
    // v2.2: tren 7 hari (dari state.trends kiriman main).
    const trend = state.trends ? state.trends[ch.channelId] : null;
    const trendCell = !trend || !trend.hasBaseline ? '<span class="muted">mulai tercatat</span>'
      : `${trend.subsDelta >= 0 ? '▲' : '▼'} ${trend.subsDelta >= 0 ? '+' : ''}${fmtNum(trend.subsDelta)} subs · ${trend.hoursDelta >= 0 ? '▲' : '▼'} ${trend.hoursDelta >= 0 ? '+' : ''}${fmtNum1(trend.hoursDelta)} jam / ${trend.daysSpan} hari`;
    // v2.3: Views sekarang + delta vs refresh sebelumnya (dari histori).
    // JUJUR: ini views total saat ini, BUKAN "realtime 48 jam" ala Studio
    // (angka itu hanya ada di Studio, tidak bisa ditarik lewat API).
    const viewsTrend = trend && trend.views ? trend.views : null;
    const viewsSub = !viewsTrend || !viewsTrend.hasBaseline ? '<span class="card-sub muted">mulai tercatat</span>'
      : `<span class="card-sub">${viewsTrend.viewsDelta >= 0 ? '+' : ''}${fmtNum(viewsTrend.viewsDelta)} views sejak ${fmtDateShort(String(viewsTrend.baselineDate || '').slice(0, 10))}</span>`;
    const viewsCell = d ? `${fmtNum(d.viewCount)}${viewsSub}` : '—';
    // v2.2: pelacak syarat YPP (ganti logika estimasi lama).
    const ypp = yppView(d);
    const yppBadgeCls = !ypp ? 'badge-nodata'
      : (ypp.display === 'siap' || ypp.display === 'manual-monet') ? 'badge-monet' : 'badge-belum';
    const manualBtn = ypp
      ? `<button class="btn btn-small monet-toggle" data-monet="${escapeHtml(ch.channelId)}" title="Override manual: klik untuk ganti Otomatis → Monet → Belum">${ypp.manual ? 'Manual: ' + (ypp.manual === 'monet' ? 'Monet' : 'Belum') : 'Otomatis'}</button>`
      : '';
    const yppBlock = !ypp ? '—' : `
      <span class="ypp-line">Subs ${fmtNum(ypp.subs.value)} / ${fmtNum(ypp.subs.target)}${ypp.subs.met ? ' <span class="ypp-done-text">✓ TERPENUHI</span>' : ''}${yppBar(ypp.subs.value, ypp.subs.target, ypp.subs.met)}</span>
      <span class="ypp-line">Jam ${fmtNum1(ypp.hours.value)} / ${fmtNum(ypp.hours.target)}${ypp.hours.met ? ' <span class="ypp-done-text">✓ TERPENUHI</span>' : ''}${yppBar(ypp.hours.value, ypp.hours.target, ypp.hours.met)}</span>
      <span class="badge ${yppBadgeCls}">${YPP_LABEL[ypp.display] || ypp.display}</span>${manualBtn}`;
    const statusBadge = !d ? '<span class="badge badge-nodata">Belum di-refresh</span>'
      : cacheEntry && cacheEntry.isCache && d.isCache !== false
        ? '<span class="badge badge-cache">Cache</span>'
        : '<span class="badge badge-fresh">Live</span>';
    // v2.1: judul video DIHAPUS dari tampilan ringkas — hanya tanggal + jam WIB.
    const latest = d && d.latestPublic ? fmtWIB(d.latestPublic.publishedAt) : '—';
    // v2.1: jam tayang — kalau Analytics gagal, JANGAN tampil "0 jam" polos.
    const watchErr = d && d.analyticsError ? escapeHtml(d.analyticsError) : '';
    const watchCell = (h) => h === null || h === undefined ? '—'
      : watchErr ? `<span class="warn" title="Analytics gagal: ${watchErr}">— ⚠️</span>` : fmtHours(h);
    return `<article data-channel="${escapeHtml(ch.channelId)}" class="channel-card${selectedChannelId === ch.channelId ? ' selected' : ''}">
      <div class="card-head">${avatarHtml(ch, d)}<strong>${escapeHtml(maskName(ch.title))}</strong>${dueBadge}${statusBadge}</div>
      <div class="card-row"><span class="card-label">Video Upload</span><span class="card-value">${d ? fmtNum(d.videoCount) : '—'}</span></div>
      <div class="card-row"><span class="card-label">Terakhir Publik</span><span class="card-value">${latest}${idleSub}</span></div>
      <div class="card-row"><span class="card-label">Draft</span><span class="card-value">${d ? fmtNum(d.drafts.draft) : '—'}</span></div>
      <div class="card-row"><span class="card-label">Pribadi</span><span class="card-value">${d ? fmtNum(d.drafts.private) : '—'}</span></div>
      <div class="card-row"><span class="card-label">Tidak publik</span><span class="card-value">${d ? fmtNum(d.drafts.unlisted) : '—'}</span></div>
      <div class="card-row"><span class="card-label">Terjadwal</span><span class="card-value">${d ? fmtNum(schedCount) : '—'}${d ? `<span class="card-sub">terakhir ${schedLast ? fmtWIB(schedLast) : '—'}</span>` : ''}</span></div>
      <div class="card-row"><span class="card-label">Stok Terjadwal</span><span class="card-value">${stockCell}</span></div>
      <div class="card-row"><span class="card-label">Subscriber</span><span class="card-value">${d ? fmtNum(d.subscriberCount) : '—'}</span></div>
      <div class="card-row"><span class="card-label">Views</span><span class="card-value">${viewsCell}</span></div>
      <div class="card-row"><span class="card-label">Jam Tayang 28h</span><span class="card-value">${watchCell(d ? d.watch28.hours : null)}</span></div>
      <div class="card-row"><span class="card-label">Jam Tayang 12bln</span><span class="card-value">${watchCell(d ? d.watch365.hours : null)}</span></div>
      <div class="card-row"><span class="card-label">Tren 7 Hari</span><span class="card-value">${trendCell}</span></div>
      <div class="card-row"><span class="card-label">Monetisasi (YPP)</span><span class="card-value">${yppBlock}</span></div>
      <div class="card-actions">
        <button class="btn btn-small" data-refresh="${escapeHtml(ch.channelId)}">⟳ Refresh</button>
        <button class="btn btn-small" data-remove="${escapeHtml(ch.channelId)}">🗑 Hapus</button>
      </div>
    </article>`;
  }).join('');
}

function renderDetail() {
  const panel = $('detailPanel');
  if (!selectedChannelId) { panel.classList.add('hidden'); return; }
  const ch = state.channels.find((c) => c.channelId === selectedChannelId);
  const d = snapshotOf(selectedChannelId);
  if (!ch || !d) { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');
  $('detailTitle').textContent = `Detail — ${ch.title}`;
  const recentList = (d.recent || []).map((v) => `<li>${escapeHtml(v.title)} <span class="muted">(${fmtWIB(v.publishedAt)})</span></li>`).join('') || '<li class="muted">Tidak ada data.</li>';
  const yppD = yppView(d);
  const trendD = state.trends ? state.trends[selectedChannelId] : null;
  const trendLine = !trendD || !trendD.hasBaseline ? 'mulai tercatat'
    : `${trendD.subsDelta >= 0 ? '+' : ''}${fmtNum(trendD.subsDelta)} subs · ${trendD.hoursDelta >= 0 ? '+' : ''}${fmtNum1(trendD.hoursDelta)} jam / ${trendD.daysSpan} hari`;
  // v2.3: delta views vs refresh sebelumnya + Top 5 video + views 7 hari.
  const viewsTrendD = trendD && trendD.views ? trendD.views : null;
  const viewsDeltaLine = !viewsTrendD || !viewsTrendD.hasBaseline ? ' <span class="muted">(mulai tercatat)</span>'
    : ` <span class="muted">(${viewsTrendD.viewsDelta >= 0 ? '+' : ''}${fmtNum(viewsTrendD.viewsDelta)} sejak ${fmtDateShort(String(viewsTrendD.baselineDate || '').slice(0, 10))})</span>`;
  const topList = !Array.isArray(d.topVideos) || d.topVideos.length === 0
    ? '<p class="muted">Belum ada data Top Video.</p>'
    : `<ul>${d.topVideos.map((v) => `<li>${escapeHtml(v.title)} — <strong>${fmtNum(v.viewCount)} views</strong>${v.viewsDelta === null || v.viewsDelta === undefined ? '' : ` <span class="muted">(${v.viewsDelta >= 0 ? '+' : ''}${fmtNum(v.viewsDelta)} sejak refresh lalu)</span>`}</li>`).join('')}</ul>`;
  const views7dList = !d.views7d || !Array.isArray(d.views7d.days) || d.views7d.days.length === 0
    ? '<p class="muted">Belum ada data views 7 hari.</p>'
    : `<ul>${d.views7d.days.map((day) => `<li>${fmtDateShort(day.date)}: <strong>${fmtNum(day.views)} views</strong></li>`).join('')}</ul>`;
  $('detailBody').innerHTML = `
    <div class="detail-card">
      <h3>Video Terakhir (Publik)</h3>
      ${d.latestPublic ? `<p><strong>${escapeHtml(d.latestPublic.title)}</strong></p><p>${fmtWIB(d.latestPublic.publishedAt)}</p><p class="muted">ID: ${escapeHtml(d.latestPublic.videoId)}</p>` : '<p class="muted">Belum ada video publik.</p>'}
      <p class="muted">Total upload: ${fmtNum(d.videoCount)} · Views: ${fmtNum(d.viewCount)}</p>
    </div>
    <div class="detail-card">
      <h3>Draft (5 Terbaru)</h3>
      <p>Draft: <strong>${fmtNum(d.drafts.draft)}</strong></p>
      <p>Pribadi: <strong>${fmtNum(d.drafts.private)}</strong></p>
      <p>Tidak publik: <strong>${fmtNum(d.drafts.unlisted)}</strong></p>
      <p>Terjadwal: <strong>${fmtNum(typeof d.drafts.scheduled === 'number' ? d.drafts.scheduled : 0)}</strong>${d.drafts.lastScheduled ? ` · terakhir ${fmtWIB(d.drafts.lastScheduled)}` : ''}</p>
      <p class="muted">Pribadi &amp; Tidak publik dibaca dari status privasi video — YouTube tidak punya status "draft" terpisah di API.</p>
      <p class="muted">Dihitung dari uploads playlist (max ${d.drafts.pagesUsed} halaman${d.drafts.truncated ? ' — terpotong, channel besar' : ''}).</p>
      <ul>${recentList}</ul>
    </div>
    <div class="detail-card">
      <h3>Jam Tayang &amp; Analytics</h3>
      <p>28 hari: <strong>${fmtHours(d.watch28.hours)}</strong></p>
      <p>12 bulan: <strong>${fmtHours(d.watch365.hours)}</strong></p>
      <p>Tren 7 hari: <strong>${trendLine}</strong></p>
      <p class="muted">Tanggal data Analytics terakhir: ${fmtDateShort(d.analyticsEndDate)}</p>
      ${d.analyticsError ? `<p class="muted">Analytics gagal: ${escapeHtml(d.analyticsError)}</p>` : ''}
      ${d.revenue28 !== null && d.revenue28 !== undefined ? `<p class="muted">Revenue 28h (estimasi): $${d.revenue28}</p>` : ''}
    </div>
    <div class="detail-card">
      <h3>Views &amp; Top Video</h3>
      <p>Views total: <strong>${fmtNum(d.viewCount)}</strong>${viewsDeltaLine}</p>
      <p class="muted">Views total saat ini (bukan "realtime 48 jam" — angka itu hanya ada di YouTube Studio).</p>
      ${topList}
    </div>
    <div class="detail-card">
      <h3>Views 7 Hari</h3>
      ${views7dList}
      <p class="muted">Data Analytics 2–3 hari terakhir belum final — angka bisa berubah.</p>
      ${d.views7dError ? `<p class="muted">Views 7 hari gagal: ${escapeHtml(d.views7dError)}</p>` : ''}
    </div>
    <div class="detail-card">
      <h3>Syarat Monetisasi (YPP)</h3>
      ${yppD ? `<p>Subs: <strong>${fmtNum(yppD.subs.value)} / ${fmtNum(yppD.subs.target)}</strong> ${yppD.subs.met ? '<span class="ypp-done-text">✓ TERPENUHI</span>' : ''}</p>
      <p>Jam tayang 12 bln: <strong>${fmtNum1(yppD.hours.value)} / ${fmtNum(yppD.hours.target)}</strong> ${yppD.hours.met ? '<span class="ypp-done-text">✓ TERPENUHI</span>' : ''}</p>
      <p><strong>${YPP_LABEL[yppD.display] || yppD.display}</strong> ${yppD.manual ? '(override manual)' : '(otomatis)'}</p>` : '<p class="muted">Belum ada data.</p>'}
      <p class="muted">Syarat angka saja (1.000 subs + 4.000 jam/12 bln). Keputusan akhir tetap di YouTube Studio &gt; Earn.</p>
      <p class="muted">Di-refresh: ${fmtWIB(d.fetchedAt)} · Kuota dipakai refresh ini: ${d.quotaSpentThisRefresh} unit${typeof d.analyticsCallsThisRefresh === 'number' ? ` · Analytics: ${d.analyticsCallsThisRefresh} panggilan (kuota terpisah)` : ''}</p>
    </div>`;
}

function renderAll() {
  renderHeader();
  renderCards();
  renderDetail();
}

async function loadState() {
  try {
    state = await window.bringas.getState();
    renderAll();
    setStatus(state.channels.length ? 'Siap. Klik baris untuk detail.' : 'Belum ada channel.');
  } catch (e) {
    setStatus(`Gagal memuat: ${e.message || e}`);
  }
}

async function doRefreshAll() {
  const btn = $('btnRefreshAll');
  btn.disabled = true;
  setStatus('Me-refresh semua channel…');
  try {
    const out = await window.bringas.refreshAll();
    state = await window.bringas.getState();
    renderAll();
    setStatus(out.errors.length
      ? `Selesai dengan ${out.errors.length} error: ${out.errors.map((x) => `${x.title}: ${x.error}`).join(' | ')}`
      : `Refresh selesai (${out.results.length} channel). Kuota terpakai hari ini: ${fmtNum(state.quota.used)}.`);
  } catch (e) {
    setStatus(`Refresh diblokir/gagal: ${e.message || e}`);
  } finally {
    btn.disabled = false;
  }
}

async function doRefreshOne(channelId) {
  setStatus('Me-refresh channel…');
  try {
    await window.bringas.refreshOne(channelId);
    state = await window.bringas.getState();
    renderAll();
    setStatus('Channel di-refresh.');
  } catch (e) {
    setStatus(`Gagal refresh: ${e.message || e}`);
  }
}

async function doAddChannel() {
  const btn = $('btnAddChannel');
  btn.disabled = true;
  setStatus('Membuka browser untuk login Google… (izinkan akses read-only, lalu kembali ke sini)');
  try {
    const out = await window.bringas.addChannel();
    state = await window.bringas.getState();
    renderAll();
    setStatus(out && out.alreadyAdded
      ? `Channel "${out.channel.title}" sudah ada — token diperbarui.`
      : `Channel "${out.channel.title}" ditambahkan.`);
  } catch (e) {
    setStatus(`Tambah channel gagal: ${e.message || e}`);
  } finally {
    btn.disabled = false;
  }
}

function openSettings() {
  $('setClientId').value = state.settings.clientId || '';
  $('setClientSecret').value = '';
  $('setClientSecret').placeholder = state.settings.clientSecret ? 'Terisi (kosong = tidak diubah)' : 'Kosong = tidak diubah';
  $('setInterval').value = state.settings.refreshIntervalMinutes || 10;
  $('settingsModal').classList.remove('hidden');
}

async function saveSettings() {
  const patch = {
    clientId: $('setClientId').value.trim(),
    refreshIntervalMinutes: Number($('setInterval').value),
  };
  const secret = $('setClientSecret').value.trim();
  if (secret) patch.clientSecret = secret;
  try {
    await window.bringas.saveSettings(patch);
    state = await window.bringas.getState();
    $('settingsModal').classList.add('hidden');
    renderAll();
    setStatus('Settings disimpan.');
  } catch (e) {
    setStatus(`Gagal simpan settings: ${e.message || e}`);
  }
}

function cycleManualMonet(channelId) {
  const ch = state.channels.find((c) => c.channelId === channelId);
  if (!ch) return;
  const current = ch.manualMonet || null;
  const next = current === null ? 'monet' : current === 'monet' ? 'belum' : null;
  window.bringas.setManualMonet(channelId, next).then(async () => {
    state = await window.bringas.getState();
    renderAll();
    setStatus(next === null ? 'Monet kembali ke pelacak otomatis.' : `Monet manual: ${next === 'monet' ? 'Monet' : 'Belum'}.`);
  }).catch((e) => setStatus(`Gagal ubah monet manual: ${e.message || e}`));
}

// ---- Upload video (v2.2) ----
// Kuota upload 2026 (3 bucket): videos.insert = 1 slot dari bucket 100/hari,
// BUKAN dari pool 10.000. Yang makan pool hanya thumbnail (50 unit).
const UPLOAD_DAILY_LIMIT = 100;
const THUMBNAIL_COST_UNITS = 50;
const PLAYLIST_COST_UNITS = 50;
const TAG_MAX_TOTAL_CHARS = 500;
/** Kategori standar YouTube (id -> label) — harus sama dengan src/lib/upload.js. */
const YOUTUBE_CATEGORIES = [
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
];
let uploadFile = { path: '', name: '', size: 0 };
let uploadThumb = null; // { path, name, size, width, height } atau null
let uploadPlaylists = []; // [{playlistId, title}] milik channel tujuan yang dipilih
let uploadBusy = false;

/** Label kategori dari id (fallback: id itu sendiri). */
function categoryLabel(id) {
  const found = YOUTUBE_CATEGORIES.find((c) => c.id === String(id));
  return found ? found.label : String(id);
}

/**
 * Parse tag mentah (string dipisah koma) jadi array bersih.
 * Truncate: buang tag dari belakang sampai total <= 500 karakter.
 * (Logika sama dengan parseTags di src/lib/upload.js — dijaga tes.)
 */
function parseTags(raw) {
  const list = String(raw || '').split(',').map((t) => t.trim()).filter(Boolean);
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
 * Peringatan dimensi thumbnail (BUKAN error — file tetap bisa di-upload).
 * Aturan YouTube 2026: rekomendasi 3840x2160 (4K) rasio 16:9, lebar min 640px.
 * (Logika sama dengan validateThumbnailDims di src/lib/upload.js.)
 */
function thumbnailDimsWarnings(width, height) {
  const warnings = [];
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    warnings.push('Dimensi thumbnail tidak bisa dibaca.');
    return warnings;
  }
  if (width < 640) {
    warnings.push('Lebar thumbnail ' + width + 'px — YouTube minta minimal 640px.');
  }
  const ratio = width / height;
  if (Math.abs(ratio - 16 / 9) > 0.02) {
    warnings.push('Rasio thumbnail bukan 16:9 — rekomendasi YouTube 3840×2160 (4K).');
  }
  return warnings;
}

function uploadQuotaRemaining() {
  const q = state.quota;
  return q ? Math.max(0, (q.limit || 10000) - (q.used || 0)) : 0;
}

function openUploadModal() {
  const sel = $('upChannel');
  sel.innerHTML = state.channels.map((ch) => {
    const d = snapshotOf(ch.channelId);
    const subs = d ? fmtNum(d.subscriberCount) : '—';
    return `<option value="${escapeHtml(ch.channelId)}">${escapeHtml(maskName(ch.title))} · ${subs} subs</option>`;
  }).join('');
  // Pilih eksplisit channel pertama (browser memang auto-select, tapi jangan
  // bergantung pada perilaku default — refreshUploadPlaylists butuh value ini).
  sel.value = state.channels.length ? state.channels[0].channelId : '';
  $('upFile').value = '';
  $('upFileInfo').textContent = 'Belum ada file dipilih.';
  $('upTitle').value = '';
  $('upDesc').value = '';
  $('upThumb').value = '';
  $('upThumbInfo').textContent = 'Belum ada thumbnail dipilih. Rekomendasi YouTube: 3840×2160 (4K), rasio 16:9, lebar min 640px.';
  setThumbWarn('', false);
  $('upTags').value = '';
  $('upTagsNote').textContent = '';
  $('upTagsNote').classList.add('hidden');
  $('upCategory').value = '10';
  $('upLang').value = 'id';
  $('upAudioLang').value = 'id';
  $('upAI').checked = false;
  $('upKids').value = 'false';
  $('upKidsNote').classList.add('hidden');
  $('upLicense').value = 'youtube';
  $('upEmbed').checked = true;
  $('upStats').checked = true;
  $('upPrivacy').value = 'unlisted';
  $('upPublishAtWrap').classList.add('hidden');
  $('upPublishAt').value = '';
  $('upConfirmBox').classList.add('hidden');
  $('upResult').innerHTML = '';
  $('upProgressWrap').classList.add('hidden');
  $('upProgressFill').style.width = '0%';
  $('upProgressText').textContent = '';
  $('btnReauthUpload').classList.add('hidden');
  uploadFile = { path: '', name: '', size: 0 };
  uploadThumb = null;
  uploadPlaylists = [];
  $('upPlaylist').innerHTML = '<option value="">Tanpa playlist</option>';
  $('upPlaylist').value = '';
  $('upPlaylist').disabled = false;
  $('upPlaylistNote').textContent = '';
  $('upPlaylistNote').classList.add('hidden');
  updateUploadCost();
  updateUploadReadyHint();
  refreshUploadPlaylists();
  $('uploadModal').classList.remove('hidden');
}

function uploadSlotsUsed() {
  const u = state.uploadsToday;
  return u && typeof u.used === 'number' ? u.used : null;
}

function updateUploadCost() {
  const used = uploadSlotsUsed();
  const usedText = used === null ? '?' : fmtNum(used);
  const thumb = uploadThumb ? ' + 50 unit pool untuk thumbnail' : '';
  const pl = selectedPlaylistId() ? ' + 50 unit pool untuk playlist' : '';
  $('upCost').textContent = `Upload ini memakai 1 dari 100 slot upload harian (hari ini: ${usedText}/100)${thumb}${pl} — sisa pool: ${fmtNum(uploadQuotaRemaining())} unit.`;
}

/** Tampilkan/sembunyikan pesan peringatan thumbnail (amber) atau error (merah). */
function setThumbWarn(msg, isError) {
  const warn = $('upThumbWarn');
  warn.textContent = msg || '';
  warn.classList.toggle('hidden', !msg);
  warn.classList.toggle('up-error', Boolean(msg && isError));
  warn.classList.toggle('up-warn', Boolean(msg && !isError));
}

/** Parse tag dari input + tampilkan catatan (jumlah tag / pemotongan 500 karakter). */
function updateTagsNote() {
  const parsed = parseTags($('upTags').value);
  const note = $('upTagsNote');
  if (parsed.truncated) {
    note.textContent = `Tag melebihi 500 karakter — dipotong jadi ${parsed.tags.length} tag (total ${parsed.totalChars} karakter). Tag yang dibuang tidak ikut ter-upload.`;
    note.classList.remove('hidden');
  } else if (parsed.tags.length > 0) {
    note.textContent = `${parsed.tags.length} tag, total ${parsed.totalChars}/500 karakter.`;
    note.classList.remove('hidden');
  } else {
    note.textContent = '';
    note.classList.add('hidden');
  }
  return parsed;
}

/** Bersihkan pilihan thumbnail (dipakai saat file tidak valid / modal dibuka). */
function clearThumbnail(msg) {
  uploadThumb = null;
  $('upThumb').value = '';
  $('upThumbInfo').textContent = 'Belum ada thumbnail dipilih. Rekomendasi YouTube: 3840×2160 (4K), rasio 16:9, lebar min 640px.';
  setThumbWarn(msg || '', Boolean(msg));
  updateUploadCost();
}

/** Handler pilih file thumbnail: validasi format/ukuran, baca dimensi (peringatan saja). */
function onThumbnailPicked() {
  const f = $('upThumb').files && $('upThumb').files[0];
  if (!f) { clearThumbnail(''); return; }
  if (!/\.(jpg|jpeg|png)$/i.test(f.name || '')) { clearThumbnail('Thumbnail harus JPG atau PNG.'); return; }
  if (!f.size || f.size <= 0) { clearThumbnail('Ukuran thumbnail harus lebih dari 0 byte.'); return; }
  if (f.size > 50 * 1024 * 1024) { clearThumbnail('Thumbnail maksimal 50 MB.'); return; }
  uploadThumb = { path: f.path || '', name: f.name || '', size: f.size || 0, width: 0, height: 0 };
  $('upThumbInfo').textContent = `${uploadThumb.name} — ${fmtNum(uploadThumb.size)} byte`;
  setThumbWarn('', false);
  updateUploadCost();
  // Baca dimensi (peringatan saja, bukan error) — hanya di browser asli.
  try {
    if (typeof Image === 'function' && typeof URL !== 'undefined' && URL.createObjectURL && typeof Blob !== 'undefined' && f instanceof Blob) {
      const img = new Image();
      img.onload = () => {
        if (!uploadThumb || uploadThumb.name !== f.name) return;
        uploadThumb.width = img.naturalWidth || img.width;
        uploadThumb.height = img.naturalHeight || img.height;
        const warns = thumbnailDimsWarnings(uploadThumb.width, uploadThumb.height);
        if (warns.length) setThumbWarn(warns.join(' '), false);
        $('upThumbInfo').textContent = `${uploadThumb.name} — ${fmtNum(uploadThumb.size)} byte — ${uploadThumb.width}×${uploadThumb.height}px`;
      };
      img.onerror = () => setThumbWarn('Dimensi thumbnail tidak bisa dibaca.', false);
      img.src = URL.createObjectURL(f);
    }
  } catch (_) {
    // Dimensi tidak terbaca — thumbnail tetap bisa dipakai (peringatan saja).
  }
}

function updateUploadReadyHint() {
  const ch = state.channels.find((c) => c.channelId === $('upChannel').value);
  const hint = $('upReadyHint');
  if (!ch || ch.uploadReady === true) { hint.textContent = ''; hint.classList.add('hidden'); return; }
  hint.innerHTML = 'Channel ini belum login ulang untuk upload (scope baru youtube.upload). Klik <strong>Login Ulang</strong> di bawah — login dengan akun Google pemilik channel ini — lalu coba upload lagi.';
  hint.classList.remove('hidden');
}

/** Playlist yang dipilih di dropdown ('' = Tanpa playlist). */
function selectedPlaylistId() {
  const v = $('upPlaylist').value;
  return v || '';
}

function selectedPlaylistTitle() {
  const id = selectedPlaylistId();
  if (!id) return '';
  const p = uploadPlaylists.find((x) => x.playlistId === id);
  return p ? p.title : '';
}

/**
 * Hint scope playlist: playlistItems.insert butuh scope youtube (bukan
 * youtube.upload). Token lama tidak punya scope ini -> dropdown dimatikan
 * sampai login ulang sekali. Channel baru (v2.3+) punya playlistReady true.
 */
function updatePlaylistReadyHint() {
  const ch = state.channels.find((c) => c.channelId === $('upChannel').value);
  const note = $('upPlaylistNote');
  const sel = $('upPlaylist');
  if (!ch || ch.playlistReady === true) {
    note.textContent = '';
    note.classList.add('hidden');
    sel.disabled = false;
    return;
  }
  note.textContent = 'Playlist belum aktif untuk channel ini — token belum punya scope youtube. Klik Login Ulang di bawah (login dengan akun pemilik channel ini), lalu pilih playlist lagi.';
  note.classList.remove('hidden');
  sel.value = '';
  sel.disabled = true;
  updateUploadCost();
}

/**
 * Muat playlist milik channel tujuan ke dropdown (playlists.list, 1 unit).
 * Dipanggil tiap buka modal + tiap ganti channel tujuan.
 */
async function refreshUploadPlaylists() {
  const sel = $('upPlaylist');
  const channelId = $('upChannel').value;
  uploadPlaylists = [];
  sel.innerHTML = '<option value="">Tanpa playlist</option>';
  sel.value = '';
  updatePlaylistReadyHint();
  if (!channelId) return;
  try {
    const out = await window.bringas.getPlaylists(channelId);
    uploadPlaylists = (out && out.playlists) || [];
    sel.innerHTML = '<option value="">Tanpa playlist</option>' + uploadPlaylists.map((p) =>
      `<option value="${escapeHtml(p.playlistId)}">${escapeHtml(p.title)}</option>`).join('');
    if (out && out.quota) state.quota = out.quota;
  } catch (e) {
    const note = $('upPlaylistNote');
    note.textContent = `Gagal memuat playlist: ${e.message || e} — video tetap bisa di-upload tanpa playlist.`;
    note.classList.remove('hidden');
  }
  updateUploadCost();
}

function uploadShowError(msg) {
  $('upResult').innerHTML = `<p class="up-error">${escapeHtml(msg)}</p>`;
}

function uploadShowOk(html) {
  $('upResult').innerHTML = html;
}

function validateUploadClient() {
  const errors = [];
  const title = $('upTitle').value.trim();
  if (!uploadFile.path) errors.push('Pilih file video dulu.');
  if (!title) errors.push('Judul wajib diisi.');
  else if (title.length > 100) errors.push('Judul maksimal 100 karakter.');
  if ($('upDesc').value.length > 5000) errors.push('Deskripsi maksimal 5000 karakter.');
  const parsedTags = parseTags($('upTags').value);
  if (parsedTags.totalChars > TAG_MAX_TOTAL_CHARS) errors.push('Total tag maksimal 500 karakter.');
  if (!YOUTUBE_CATEGORIES.some((c) => c.id === $('upCategory').value)) errors.push('Kategori tidak dikenal.');
  if (uploadThumb) {
    if (!/\.(jpg|jpeg|png)$/i.test(uploadThumb.name || '')) errors.push('Thumbnail harus JPG atau PNG.');
    if (!uploadThumb.size || uploadThumb.size > 50 * 1024 * 1024) errors.push('Thumbnail maksimal 50 MB.');
  }
  const privacy = $('upPrivacy').value;
  if (privacy === 'scheduled') {
    const v = $('upPublishAt').value;
    if (!v) errors.push('Tanggal + jam publish wajib diisi untuk video terjadwal.');
    else if (Number.isNaN(Date.parse(v)) || Date.parse(v) <= Date.now()) errors.push('Tanggal publish harus di masa depan.');
  }
  // Guard slot upload harian (bucket 100/hari, BUKAN pool): tolak kalau habis.
  const used = uploadSlotsUsed();
  if (used !== null && used >= UPLOAD_DAILY_LIMIT) errors.push(`Slot upload hari ini habis (${used}/${UPLOAD_DAILY_LIMIT}). Tunggu reset (${state.quotaResetLabel || '00:00 Pacific'}).`);
  const totalCost = uploadPoolCostUnits();
  if (uploadQuotaRemaining() < totalCost) errors.push(`Kuota pool tidak cukup untuk thumbnail (butuh ${totalCost} unit, sisa ${fmtNum(uploadQuotaRemaining())}).`);
  return errors;
}

/** Biaya pool untuk upload ini: thumbnail 50 + playlist 50, video sendiri 0 pool. */
function uploadPoolCostUnits() {
  return (uploadThumb ? THUMBNAIL_COST_UNITS : 0) + (selectedPlaylistId() ? PLAYLIST_COST_UNITS : 0);
}

function doUploadStart() {
  // Langkah 1: validasi -> tampilkan ringkasan + minta konfirmasi eksplisit.
  updateTagsNote();
  const errors = validateUploadClient();
  if (errors.length) { uploadShowError(errors.join(' ')); return; }
  const ch = state.channels.find((c) => c.channelId === $('upChannel').value);
  const privacy = $('upPrivacy').value;
  const pubText = privacy === 'scheduled' ? `Terjadwal: ${$('upPublishAt').value.replace('T', ' ')} WIB` : $('upPrivacy').selectedOptions[0].textContent;
  const parsedTags = parseTags($('upTags').value);
  const thumbText = uploadThumb ? ` + thumbnail “${escapeHtml(uploadThumb.name)}”` : '';
  const kidsText = $('upKids').value === 'true' ? ' · Dibuat untuk anak-anak' : '';
  const aiText = $('upAI').checked ? ' · Konten AI' : '';
  const used = uploadSlotsUsed();
  const slotText = used === null ? '1 dari 100 slot upload harian' : `1 dari 100 slot upload harian (hari ini: ${fmtNum(used)}/100)`;
  const poolText = uploadThumb ? ' + 50 unit pool (thumbnail)' : '';
  const playlistText = selectedPlaylistId() ? ` · Playlist: ${escapeHtml(selectedPlaylistTitle())}` : '';
  const poolPlText = selectedPlaylistId() ? ' + 50 unit pool (playlist)' : '';
  $('upConfirmText').innerHTML = `Upload <strong>${escapeHtml(uploadFile.name)}</strong> (${fmtNum(uploadFile.size)} byte) ke channel <strong>${escapeHtml(maskName(ch ? ch.title : ''))}</strong> — <strong>${escapeHtml($('upTitle').value.trim())}</strong> (${escapeHtml(pubText)}). Kategori: ${escapeHtml(categoryLabel($('upCategory').value))}${parsedTags.tags.length ? ` · ${parsedTags.tags.length} tag` : ''}${thumbText}${playlistText}${kidsText}${aiText}. Biaya: ${slotText}${poolText}${poolPlText}.`;
  $('upConfirmBox').classList.remove('hidden');
  $('upResult').innerHTML = '';
}

async function doUploadConfirm() {
  if (uploadBusy) return;
  const channelId = $('upChannel').value;
  const privacy = $('upPrivacy').value;
  const parsedTags = parseTags($('upTags').value);
  const payload = {
    channelId,
    filePath: uploadFile.path,
    fileName: uploadFile.name,
    title: $('upTitle').value.trim(),
    description: $('upDesc').value,
    privacyStatus: privacy,
    publishAt: privacy === 'scheduled' ? new Date($('upPublishAt').value).toISOString() : undefined,
    tags: parsedTags.tags,
    categoryId: $('upCategory').value,
    madeForKids: $('upKids').value === 'true',
    containsSyntheticMedia: Boolean($('upAI').checked),
    defaultLanguage: $('upLang').value,
    defaultAudioLanguage: $('upAudioLang').value,
    license: $('upLicense').value,
    embeddable: Boolean($('upEmbed').checked),
    publicStatsViewable: Boolean($('upStats').checked),
    thumbnailPath: uploadThumb ? uploadThumb.path : undefined,
    playlistId: selectedPlaylistId() || undefined,
  };
  uploadBusy = true;
  $('btnConfirmUpload').disabled = true;
  $('btnDoUpload').disabled = true;
  $('upConfirmBox').classList.add('hidden');
  $('upProgressWrap').classList.remove('hidden');
  $('upProgressFill').style.width = '0%';
  $('upProgressText').textContent = 'Mengunggah… 0%';
  $('upResult').innerHTML = '';
  try {
    const out = await window.bringas.uploadVideo(payload);
    $('upProgressFill').style.width = '100%';
    $('upProgressText').textContent = 'Selesai ✓';
    let extra = '<p class="muted">Data channel sudah di-refresh (draft/terjadwal ikut ke-update).</p>';
    if (uploadThumb) {
      if (out.thumbnailOk) extra = '<p class="up-ok">Thumbnail terpasang ✓</p>' + extra;
      else extra = `<p class="up-error">Video ter-upload, tapi thumbnail gagal: ${escapeHtml(out.thumbnailError || 'error tidak diketahui')} — pasang manual di YouTube Studio.</p>` + extra;
    }
    if (payload.playlistId) {
      if (out.playlistOk) extra = `<p class="up-ok">Video masuk playlist “${escapeHtml(selectedPlaylistTitle())}” ✓</p>` + extra;
      else {
        extra = `<p class="up-error">Video ter-upload, tapi gagal masuk playlist: ${escapeHtml(out.playlistError || 'error tidak diketahui')} — tambah manual di YouTube Studio.</p>` + extra;
        if (/Login ulang diperlukan/i.test(out.playlistError || '')) $('btnReauthUpload').classList.remove('hidden');
      }
    }
    if (payload.containsSyntheticMedia) {
      extra += '<p class="muted">Penanda konten AI/altered sudah dikirim ke YouTube (containsSyntheticMedia).</p>';
    }
    uploadShowOk(`<p class="up-ok">Upload berhasil! Video ID: <strong>${escapeHtml(out.videoId)}</strong></p><p><a href="${escapeHtml(out.url)}" target="_blank" rel="noreferrer">Buka di YouTube ↗</a></p>${extra}`);
    state = await window.bringas.getState();
    renderAll();
    setStatus(`Upload selesai: ${out.videoId}`);
  } catch (e) {
    const msg = e.message || String(e);
    uploadShowError(msg);
    if (/Login ulang diperlukan/i.test(msg)) {
      $('btnReauthUpload').classList.remove('hidden');
    }
    setStatus(`Upload gagal: ${msg}`);
  } finally {
    uploadBusy = false;
    $('btnConfirmUpload').disabled = false;
    $('btnDoUpload').disabled = false;
  }
}

async function doReauthUpload() {
  const channelId = $('upChannel').value;
  setStatus('Membuka browser untuk login ulang Google…');
  try {
    const out = await window.bringas.reauthChannel(channelId);
    state = await window.bringas.getState();
    renderAll();
    if (out && out.matched) {
      $('btnReauthUpload').classList.add('hidden');
      updateUploadReadyHint();
      updatePlaylistReadyHint();
      uploadShowOk('<p class="up-ok">Login ulang berhasil — scope upload + playlist sudah aktif. Silakan coba upload lagi.</p>');
      setStatus('Login ulang berhasil.');
    } else {
      uploadShowError('Kamu login dengan akun Google yang berbeda (channel lain yang terhubung). Login ulang dengan akun pemilik channel ini.');
    }
  } catch (e) {
    uploadShowError(`Login ulang gagal: ${e.message || e}`);
  }
}

// ---- Modal: tutup via tombol × / Esc / klik backdrop (v2.2.1) ----
function closeModal(id) {
  $(id).classList.add('hidden');
  if (id === 'confirmModal') pendingRemoveId = null; // sama seperti tombol Batal
}

function closeOpenModal() {
  // Tutup modal yang sedang terbuka (upload diutamakan, lalu settings, lalu confirm).
  for (const id of ['uploadModal', 'settingsModal', 'confirmModal']) {
    if (!$(id).classList.contains('hidden')) { closeModal(id); return; }
  }
}

document.querySelectorAll('.modal-close').forEach((b) => {
  b.addEventListener('click', () => closeModal(b.dataset.close));
});
document.querySelectorAll('.modal').forEach((m) => {
  m.addEventListener('click', (e) => { if (e.target === m) closeModal(m.id); });
});

// ---- Events (delegation untuk tombol di dalam kartu) ----
$('channelGrid').addEventListener('click', (e) => {
  const refreshBtn = e.target.closest('[data-refresh]');
  if (refreshBtn) { e.stopPropagation(); doRefreshOne(refreshBtn.dataset.refresh); return; }
  const removeBtn = e.target.closest('[data-remove]');
  if (removeBtn) {
    e.stopPropagation();
    pendingRemoveId = removeBtn.dataset.remove;
    const ch = state.channels.find((c) => c.channelId === pendingRemoveId);
    $('confirmText').textContent = `Hapus "${ch ? ch.title : pendingRemoveId}" dari daftar beserta token & cache-nya?`;
    $('confirmModal').classList.remove('hidden');
    return;
  }
  const monetBtn = e.target.closest('[data-monet]');
  if (monetBtn) { e.stopPropagation(); cycleManualMonet(monetBtn.dataset.monet); return; }
  const card = e.target.closest('[data-channel]');
  if (card) {
    selectedChannelId = selectedChannelId === card.dataset.channel ? null : card.dataset.channel;
    renderCards();
    renderDetail();
  }
});

$('searchBox').addEventListener('input', renderCards);
$('btnRefreshAll').addEventListener('click', doRefreshAll);
$('btnAddChannel').addEventListener('click', doAddChannel);
$('btnUpload').addEventListener('click', openUploadModal);
$('btnCancelUpload').addEventListener('click', () => closeModal('uploadModal'));
$('upChannel').addEventListener('change', () => { updateUploadCost(); updateUploadReadyHint(); refreshUploadPlaylists(); });
$('upPlaylist').addEventListener('change', () => { updateUploadCost(); });
$('upFile').addEventListener('change', () => {
  const f = $('upFile').files && $('upFile').files[0];
  if (!f) { uploadFile = { path: '', name: '', size: 0 }; $('upFileInfo').textContent = 'Belum ada file dipilih.'; return; }
  uploadFile = { path: f.path || '', name: f.name || '', size: f.size || 0 };
  $('upFileInfo').textContent = `${uploadFile.name} — ${fmtNum(uploadFile.size)} byte`;
  // Isi judul otomatis dari nama file (tanpa ekstensi) kalau judul masih kosong.
  if (!$('upTitle').value.trim() && uploadFile.name) {
    $('upTitle').value = uploadFile.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 100);
  }
});
$('upPrivacy').addEventListener('change', () => {
  $('upPublishAtWrap').classList.toggle('hidden', $('upPrivacy').value !== 'scheduled');
});
$('upThumb').addEventListener('change', onThumbnailPicked);
$('upTags').addEventListener('input', updateTagsNote);
$('upKids').addEventListener('change', () => {
  $('upKidsNote').classList.toggle('hidden', $('upKids').value !== 'true');
});
$('btnDoUpload').addEventListener('click', doUploadStart);
$('btnConfirmUpload').addEventListener('click', doUploadConfirm);
$('btnReauthUpload').addEventListener('click', doReauthUpload);
$('btnExport').addEventListener('click', async () => {
  try {
    const out = await window.bringas.exportCsv();
    setStatus(out && out.ok ? `CSV tersimpan: ${out.filePath}` : 'Export dibatalkan.');
  } catch (e) { setStatus(`Export gagal: ${e.message || e}`); }
});
$('btnSettings').addEventListener('click', openSettings);
$('btnSaveSettings').addEventListener('click', saveSettings);
$('btnCancelSettings').addEventListener('click', () => closeModal('settingsModal'));
$('btnCloseDetail').addEventListener('click', () => { selectedChannelId = null; renderCards(); renderDetail(); });
$('btnConfirmRemove').addEventListener('click', async () => {
  $('confirmModal').classList.add('hidden');
  if (!pendingRemoveId) return;
  try {
    await window.bringas.removeChannel(pendingRemoveId);
    if (selectedChannelId === pendingRemoveId) selectedChannelId = null;
    state = await window.bringas.getState();
    renderAll();
    setStatus('Channel dihapus.');
  } catch (e) { setStatus(`Gagal hapus: ${e.message || e}`); }
  pendingRemoveId = null;
});
$('btnCancelRemove').addEventListener('click', () => closeModal('confirmModal'));

// Menu & auto-refresh dari main process.
if (window.bringas && window.bringas.on) {
  window.bringas.on('bringas:refresh-all', doRefreshAll);
  window.bringas.on('bringas:add-channel', doAddChannel);
  window.bringas.on('bringas:open-settings', openSettings);
  window.bringas.on('bringas:export-csv', () => $('btnExport').click());
  window.bringas.on('bringas:auto-refreshed', async () => {
    state = await window.bringas.getState();
    renderAll();
    setStatus(`Auto-refresh selesai ${fmtWIB(state.lastRefreshAt)}.`);
  });
  window.bringas.on('bringas:auto-refresh-failed', (info) => {
    setStatus(`Auto-refresh gagal: ${info && info.error ? info.error : 'unknown'}`);
  });
  window.bringas.on('bringas:upload-progress', (info) => {
    if (!info || !info.total) return;
    const pct = Math.max(0, Math.min(100, Math.round(info.uploaded / info.total * 100)));
    $('upProgressFill').style.width = pct + '%';
    $('upProgressText').textContent = `Mengunggah… ${pct}% (${fmtNum(info.uploaded)} / ${fmtNum(info.total)} byte)`;
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'F5') { e.preventDefault(); doRefreshAll(); }
  else if (e.key === 'Escape') { closeOpenModal(); }
});

loadState();
