'use strict';

// Folder sizes arrive with the node report. Opening the dialog never starts a scan.
const renderStorageCards = (() => {
  const marker = rank => `<i class="stmarker stkey${rank}" aria-hidden="true"></i>`;
  const size = gib => gib >= 1024 ? `${(gib / 1024).toFixed(2)} <small>TiB</small>`
    : `${gib > 0 && gib < 1 ? '&lt;1' : Math.round(gib)} <small>GiB</small>`;
  const legend = ['1st', '2nd', '3rd', 'Other used', 'Free'].map((label, i) =>
    `<span>${marker(i)}${label}</span>`).join('');
  let disk = 'data', previous = '';

  function card(id) {
    const node = nodes.find(n => n.id === id && !n.isCloud);
    const reading = node && storageDisks(node).find(d => d.key === disk);
    const {path, value, used, free, capacity, risk, usage} = reading || {};
    const measured = node?.raw?.storage_rankings?.[disk];
    const at = measured?.measured_at;
    const complete = Number.isSafeInteger(at) && at >= 1e12 && at <= serverNow() + 60000
      && Array.isArray(measured.rows) && measured.rows.length <= 128
      && measured.rows.every(r => typeof r?.user === 'string'
        && /^[a-z][a-z0-9_-]{0,31}$/.test(r.user) && Number.isSafeInteger(r.bytes) && r.bytes >= 0)
      && new Set(measured.rows.map(row => row.user)).size === measured.rows.length;
    const top = complete ? measured.rows.filter(r => r.user !== 'mindw')
      .sort((a,b) => b.bytes - a.bytes || (a.user < b.user ? -1 : a.user > b.user ? 1 : 0)).slice(0,3) : [];
    // Allow the next 12-hour run to finish within the service's two-hour limit.
    const stale = complete && (node.stale || serverNow() - at >= 14 * 3600000);
    const sizes = top.map(row => row.bytes / 1024 ** 3);
    const ranked = sizes.reduce((sum, v) => sum + v, 0);
    // A newer disk reading can reflect files removed since the last scan.
    const conflict = Number.isFinite(value) && ranked > used + 0.05;
    const showShares = Number.isFinite(value) && !stale && !conflict;
    const segments = showShares ? [sizes[0], sizes[1], sizes[2], Math.max(0, used - ranked), free]
      : [null, null, null, used, free];
    const meter = Number.isFinite(value) ? `
      <div class="stbar" aria-hidden="true">${segments.map((v,i) => v ? `<i class="stkey${i}" style="flex:${v}"></i>` : '').join('')}</div>
      <div class="sttotal"><span>${size(used)} of ${size(capacity)}</span><span>${size(free)} free</span></div>` : '';
    const status = !node?.raw ? 'No report' : node.stale ? 'Stale report' : 'Not reported';
    const tag = Number.isFinite(value) ? `${node.stale ? 'Last known · ' : ''}${usage} used` : status;
    const rows = top.map(({user}, i) => `<li>
      ${marker(i)}<span class="strank">${i + 1}</span><b translate="no">${esc(user)}</b>
      <span class="stamt">${size(sizes[i])}</span>
      <span class="stpct">${showShares ? (sizes[i] * 100 / capacity).toFixed(1) + '%' : ''}</span></li>`).join('');
    const empty = complete ? 'No eligible users' : 'Ranking unavailable';
    const note = stale ? 'Stale' : conflict ? 'Disk usage changed' : 'Measured';
    return `<section class="stcard" aria-label="${esc(displayNodeName(id))}">
      <div class="stname"><h3>${esc(displayNodeName(id))}</h3><span class="stpath" translate="no">${esc(path || '')}</span>
        <span class="st-used${risk ? ' is-warning' : ''}">${esc(tag)}</span></div>
      ${meter}
      ${rows ? `<ol>${rows}</ol>` : `<div class="stmissing">${empty}</div>`}
      ${complete ? `<p class="ststamp${stale || conflict ? ' is-warning' : ''}">${note} · ${clockText(at)}</p>` : ''}
    </section>`;
  }

  function refresh() {
    const html = nodeDisplayOrder.map(card).join('');
    if (html !== previous) {
      $('#stbody').innerHTML = html;
      previous = html;
    }
  }

  $('#storage-open').addEventListener('click', () => {
    disk = 'data';
    previous = '';
    openDialog(`<div class="stheader">
      <div><h2 id="dialog-title" tabindex="-1">Storage</h2><p>Top 3 users by folder size on each server</p></div>
      <div class="sttabs" role="group" aria-label="Disk">
        <button type="button" data-st="data" aria-pressed="true">Data disk</button>
        <button type="button" data-st="main" aria-pressed="false">Main disk</button>
      </div></div>
      <div id="stbody" class="stgrid" aria-live="polite"></div>
      <div class="stlegend">${legend}</div>
      <footer class="stfooter"><span>${icon('clock')} Scans at 00:00 and 12:00 KST</span><span>Local folders only · NAS excluded</span></footer>`,
    'DISK USAGE', 'storage');
    const buttons = document.querySelectorAll('#dialog-content [data-st]');
    for (const button of buttons) button.addEventListener('click', () => {
      disk = button.dataset.st;
      for (const tab of buttons) tab.setAttribute('aria-pressed', String(tab === button));
      refresh();
    });
    refresh();
    $('#dialog-title').focus({preventScroll:true});
  });

  return refresh;
})();
