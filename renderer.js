'use strict';
/* renderer.js — UI BRINGAS MANAJEMENT v1. Tanpa akses Node langsung;
   semua data lewat window.bringas (preload contextBridge). */

const $ = (id) => document.getElementById(id);

let state = { channels: [], cache: {}, settings: {}, quota: null, quotaResetLabel: '', lastRefreshAt: null };
let sortKey = 'title';
let sortDir = 1; // 1 naik, -1 turun
let selectedChannelId = null;
let pendingRemoveId = null;

const MONET_LABEL = {
  'kemungkinan-monet': 'Kemungkinan monet',
  'belum-ada-sinyal': 'Belum ada sinyal',
  'tidak-cukup-data': 'Tidak cukup data',
};

function fmtNum(n) {
  if (n === null || n === undefined || n === '') return '—';
  return Number(n).toLocaleString('id-ID');
}

function fmtHours(h) {
  if (h === null || h === undefined || h === '') return '—';
  return `${Number(h).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jam`;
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

function snapshotOf(channelId) {
  const c = state.cache[channelId];
  return c ? c.data : null;
}

function sortValue(ch, key) {
  const d = snapshotOf(ch.channelId);
  switch (key) {
    case 'title': return (ch.title || '').toLowerCase();
    case 'videoCount': return d ? d.videoCount : -1;
    case 'latestPublic': return d && d.latestPublic ? d.latestPublic.publishedAt : '';
    case 'draft': return d ? d.drafts.draft : -1;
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
  $('lastRefresh').textContent = state.lastRefreshAt ? fmtWIB(state.lastRefreshAt) : '—';
  $('channelCount').textContent = `${state.channels.length} / 10 channel`;
  $('autoInterval').textContent = `${state.settings.refreshIntervalMinutes || 10} mnt`;
}

function renderTable() {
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

  const body = $('channelBody');
  if (rows.length === 0) {
    body.innerHTML = state.channels.length === 0
      ? '<tr><td colspan="10" class="empty">Belum ada channel. Klik <strong>+ Tambah Channel</strong> untuk menghubungkan channel YouTube (login Google, read-only).</td></tr>'
      : '<tr><td colspan="10" class="empty">Tidak ada channel yang cocok dengan pencarian.</td></tr>';
    return;
  }

  body.innerHTML = rows.map((ch) => {
    const d = snapshotOf(ch.channelId);
    const cacheEntry = state.cache[ch.channelId];
    const monet = d ? d.monet : null;
    const monetCls = !monet ? 'badge-nodata'
      : monet.status === 'kemungkinan-monet' ? 'badge-monet'
      : monet.status === 'belum-ada-sinyal' ? 'badge-belum' : 'badge-nodata';
    const statusBadge = !d ? '<span class="badge badge-nodata">Belum di-refresh</span>'
      : cacheEntry && cacheEntry.isCache && d.isCache !== false
        ? '<span class="badge badge-cache">Cache</span>'
        : '<span class="badge badge-fresh">Live</span>';
    const latest = d && d.latestPublic ? fmtWIB(d.latestPublic.publishedAt) : '—';
    const manualBtn = monet
      ? `<button class="btn btn-small monet-toggle" data-monet="${escapeHtml(ch.channelId)}" title="Override manual: klik untuk ganti Otomatis → Monet → Belum">${monet.manual ? 'Manual: ' + (monet.manual === 'monet' ? 'Monet' : 'Belum') : 'Otomatis'}</button>`
      : '';
    return `<tr data-channel="${escapeHtml(ch.channelId)}" class="${selectedChannelId === ch.channelId ? 'selected' : ''}">
      <td><div class="channel-cell">${avatarHtml(ch, d)}<div class="channel-text"><strong>${escapeHtml(ch.title)}</strong><span class="channel-id">${escapeHtml(ch.channelId)}</span></div></div></td>
      <td class="num">${d ? fmtNum(d.videoCount) : '—'}</td>
      <td>${latest}${d && d.latestPublic ? `<br><span style="color:var(--muted);font-size:11px">${escapeHtml(d.latestPublic.title)}</span>` : ''}</td>
      <td class="num">${d ? fmtNum(d.drafts.draft) : '—'}${d ? `<br><span style="color:var(--muted);font-size:11px">${d.drafts.private} private · ${d.drafts.unlisted} unlisted</span>` : ''}</td>
      <td class="num">${d ? fmtNum(d.subscriberCount) : '—'}</td>
      <td class="num">${d ? fmtHours(d.watch28.hours) : '—'}</td>
      <td class="num">${d ? fmtHours(d.watch365.hours) : '—'}</td>
      <td>${monet ? `<span class="badge ${monetCls}">${MONET_LABEL[monet.status] || monet.status}</span>${manualBtn}` : '—'}</td>
      <td>${statusBadge}</td>
      <td>
        <button class="btn btn-small" data-refresh="${escapeHtml(ch.channelId)}">⟳</button>
        <button class="btn btn-small" data-remove="${escapeHtml(ch.channelId)}">🗑</button>
      </td>
    </tr>`;
  }).join('');

  // Tandai header sort aktif.
  document.querySelectorAll('#channelTable th[data-sort]').forEach((th) => {
    th.classList.remove('sorted-asc', 'sorted-desc');
    if (th.dataset.sort === sortKey) th.classList.add(sortDir === 1 ? 'sorted-asc' : 'sorted-desc');
  });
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
  const monet = d.monet;
  $('detailBody').innerHTML = `
    <div class="detail-card">
      <h3>Video Terakhir (Publik)</h3>
      ${d.latestPublic ? `<p><strong>${escapeHtml(d.latestPublic.title)}</strong></p><p>${fmtWIB(d.latestPublic.publishedAt)}</p><p class="muted">ID: ${escapeHtml(d.latestPublic.videoId)}</p>` : '<p class="muted">Belum ada video publik.</p>'}
      <p class="muted">Total upload: ${fmtNum(d.videoCount)} · Views: ${fmtNum(d.viewCount)}</p>
    </div>
    <div class="detail-card">
      <h3>Draft (5 Terbaru)</h3>
      <p>Draft: <strong>${fmtNum(d.drafts.draft)}</strong> (${d.drafts.private} private · ${d.drafts.unlisted} unlisted)</p>
      <p class="muted">Dihitung dari uploads playlist (max ${d.drafts.pagesUsed} halaman${d.drafts.truncated ? ' — terpotong, channel besar' : ''}).</p>
      <ul>${recentList}</ul>
    </div>
    <div class="detail-card">
      <h3>Jam Tayang &amp; Analytics</h3>
      <p>28 hari: <strong>${fmtHours(d.watch28.hours)}</strong></p>
      <p>12 bulan: <strong>${fmtHours(d.watch365.hours)}</strong></p>
      <p class="muted">Tanggal data Analytics terakhir: ${fmtDateShort(d.analyticsEndDate)}</p>
      ${d.analyticsError ? `<p class="muted">Analytics gagal: ${escapeHtml(d.analyticsError)}</p>` : ''}
      ${d.revenue28 !== null && d.revenue28 !== undefined ? `<p class="muted">Revenue 28h (estimasi): $${d.revenue28}</p>` : ''}
    </div>
    <div class="detail-card">
      <h3>Monet (Perkiraan)</h3>
      <p><strong>${MONET_LABEL[monet.status] || monet.status}</strong> ${monet.manual ? '(override manual)' : '(otomatis)'}</p>
      <p class="muted">licensedContent: ${monet.licensedCount}/${monet.total} video terbaru · confidence: ${monet.confidenceLabel || monet.confidence}</p>
      <p class="muted">⚠ Ini PERKIRAAN, bukan status resmi. Cek YouTube Studio &gt; Earn untuk status resmi.</p>
      <p class="muted">Di-refresh: ${fmtWIB(d.fetchedAt)} · Kuota dipakai refresh ini: ${d.quotaSpentThisRefresh} unit</p>
    </div>`;
}

function renderAll() {
  renderHeader();
  renderTable();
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
    setStatus(next === null ? 'Monet kembali ke perkiraan otomatis.' : `Monet manual: ${next === 'monet' ? 'Monet' : 'Belum'}.`);
  }).catch((e) => setStatus(`Gagal ubah monet manual: ${e.message || e}`));
}

// ---- Events (delegation untuk tombol di dalam tabel) ----
$('channelBody').addEventListener('click', (e) => {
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
  const row = e.target.closest('tr[data-channel]');
  if (row) {
    selectedChannelId = selectedChannelId === row.dataset.channel ? null : row.dataset.channel;
    renderTable();
    renderDetail();
  }
});

document.querySelectorAll('#channelTable th[data-sort]').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.sort;
    if (sortKey === key) sortDir *= -1;
    else { sortKey = key; sortDir = 1; }
    renderTable();
  });
});

$('searchBox').addEventListener('input', renderTable);
$('btnRefreshAll').addEventListener('click', doRefreshAll);
$('btnAddChannel').addEventListener('click', doAddChannel);
$('btnExport').addEventListener('click', async () => {
  try {
    const out = await window.bringas.exportCsv();
    setStatus(out && out.ok ? `CSV tersimpan: ${out.filePath}` : 'Export dibatalkan.');
  } catch (e) { setStatus(`Export gagal: ${e.message || e}`); }
});
$('btnSettings').addEventListener('click', openSettings);
$('btnSaveSettings').addEventListener('click', saveSettings);
$('btnCancelSettings').addEventListener('click', () => $('settingsModal').classList.add('hidden'));
$('btnCloseDetail').addEventListener('click', () => { selectedChannelId = null; renderTable(); renderDetail(); });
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
$('btnCancelRemove').addEventListener('click', () => { $('confirmModal').classList.add('hidden'); pendingRemoveId = null; });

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
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'F5') { e.preventDefault(); doRefreshAll(); }
});

loadState();
