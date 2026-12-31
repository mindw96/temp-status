'use strict';
const demoData = {nodes: structuredClone(nodes), jobs: structuredClone(jobs), partitions: structuredClone(partitionMeta)};
const demoRender = {nodes: renderNodes, node: showNode, job: showJob, dataInfo: showDataInfo};
const REFRESH_INTERVAL_MS = 15000, DELAYED_MS = 90000, FRESHNESS_MS = 180000, MANUAL_COOLDOWN_MS = 5000;
const REFRESH_INTERVAL_TEXT = `${REFRESH_INTERVAL_MS / 1000} seconds`;
const REQUEST_RETRIES_MS = [15000, 30000, 60000, 120000, 300000];
const QUOTA_RETRY_MIN_MS = 120000, QUOTA_RETRY_MAX_MS = 300000;
const JOBS_PER_PAGE = 10;
const liveState = {mode: 'live', snapshot: null, error: null, errorKind: null, retryAt: null, loading: false, page: 1, clockOffset: 0, lastRead: 0, lastAttemptAt: null, nextAttemptAt: 0, failureCount: 0};
let refreshTimer, refreshControlTimer, reportTimer, activeRequest;
let reportTransitionAt = Infinity;
const serverNow = () => Date.now() + liveState.clockOffset;
const recentReport = (at, now = serverNow()) => Number.isFinite(at) && at <= now && now - at < FRESHNESS_MS;
const fresh = at => !liveState.error && recentReport(at);
// Retained measurements are for display only. Availability and account
// matches must continue to require fresh() for each of their sources.
const lastKnown = at => liveState.mode === 'live' && !!liveState.error && recentReport(at);
const delayed = at => fresh(at) && serverNow() - at >= DELAYED_MS;
const initialLoad = () => liveState.mode === 'live' && !liveState.snapshot && !liveState.error;
const validNumber = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
function slurmResources(node) {
  const total = node?.cpus ?? node?.cpus_total, allocated = node?.alloc_cpus ?? node?.cpus_allocated, idle = node?.idle_cpus;
  // Slurm's Other CPUs are not idle. Do not count them as free capacity.
  const cpu = [total, allocated, idle].every(Number.isInteger) && total > 0 && allocated >= 0 && idle >= 0 && allocated + idle <= total
    ? {total, allocated, free: idle} : null;
  const memory = validNumber(node?.real_memory), reserved = validNumber(node?.mem_spec_limit ?? 0), used = validNumber(node?.alloc_memory);
  const ram = memory !== null && reserved !== null && used !== null && memory > 0 && reserved >= 0 && reserved < memory && used >= 0 && used <= memory - reserved
    ? {total: (memory - reserved) / 1024, allocated: used / 1024, free: (memory - reserved - used) / 1024} : null;
  return {cpu, ram};
}
const stateNames = {R: 'RUNNING', PD: 'PENDING', CG: 'COMPLETING', S: 'SUSPENDED', CF: 'CONFIGURING', CD: 'COMPLETED', F: 'FAILED', CA: 'CANCELLED', TO: 'TIMEOUT'};
const kstClock = new Intl.DateTimeFormat('en-GB', {month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Seoul'});
const kstTime = new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Seoul'});
const timeText = at => kstTime.format(at) + ' KST';
const clockText = at => Number.isFinite(at) ? kstClock.format(at) + ' KST' : 'Not received';
function ageText(at) {
  if (!Number.isFinite(at)) return 'Not received';
  const seconds = Math.max(0, Math.floor((serverNow() - at) / 1000));
  return seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3600)}h ago`;
}
function nodeStatus(n) {
  // On/Off describes collector reporting, not an independently measured power state.
  const received = Number.isFinite(n.receivedAt), age = received ? serverNow() - n.receivedAt : null;
  const connection = liveState.error || !received || age < 0 ? 'Unknown' : age < FRESHNESS_MS ? 'On' : 'Off';
  const connectionTitle = liveState.error ? 'Server reporting status is unknown because the dashboard could not refresh.'
    : !received || age < 0 ? 'Server reporting status is unknown. No valid node report has been received.'
    : `${connection === 'On' ? 'Reporting online: a node report arrived within the last 3 minutes.' : 'Reporting offline: no node report for at least 3 minutes.'} Last received: ${clockText(n.receivedAt)}. Hardware power is not independently verified.`;
  const rawState = typeof n.state === 'string' ? n.state.trim() : '';
  const labels = {DRAINED:'Drain',DRAIN:'Drain',DRAINING:'Draining',DRNG:'Draining',MIXED:'Mix',MIX:'Mix',ALLOCATED:'Alloc',ALLOC:'Alloc',IDLE:'Idle',DOWN:'Down',COMPLETING:'Completing',COMP:'Completing',UNKNOWN:'Unknown',UNK:'Unknown'};
  const slurm = n.isCloud ? 'N/A' : !n.slurmFresh || liveState.error || !rawState ? 'Unknown'
    : rawState.replace(/[A-Za-z_]+/g, value => labels[value.toUpperCase()] || value.charAt(0).toUpperCase() + value.slice(1).toLowerCase());
  const slurmTitle = n.isCloud ? 'This server does not use Slurm.'
    : !n.slurmFresh || liveState.error ? `Slurm status is unavailable or over 3 minutes old.${rawState ? ` Last reported: ${rawState}.` : ''}`
    : `Slurm node state: ${rawState || 'not reported'}. ${rawState.endsWith('-') ? 'Planned for a higher-priority job. ' : ''}Independent of the server reporting status.`;
  return {connection, connectionTitle, slurm, slurmTitle};
}
function nodeStatusMarkup(n) {
  const status = nodeStatus(n);
  const slurmAt = liveState.snapshot?.slurm?.receivedAt;
  const note = lastKnown(n.receivedAt) ? `Last known · ${timeText(n.receivedAt)}`
    : delayed(n.receivedAt) ? `Delayed · ${timeText(n.receivedAt)}`
    : !n.isCloud && lastKnown(slurmAt) ? `Last known Slurm · ${timeText(slurmAt)}` : '';
  return `<div class="node-status-line"><span class="node-connection is-${status.connection.toLowerCase()}" title="${esc(status.connectionTitle)}"><span class="node-status-dot" aria-hidden="true"></span><span class="sr-only">Server reporting: </span>${status.connection}</span><span class="node-slurm-state" title="${esc(status.slurmTitle)}">Slurm <span>${esc(status.slurm)}</span></span></div>${note ? `<span class="report-note">${note}</span>` : ''}`;
}
function normalizeSnapshot(snapshot) {
  jobs = (snapshot.slurm?.data.squeue || []).map(j => ({id: String(j.job_id), name: j.name || 'Unnamed job', user: j.user || 'Unknown', state: stateNames[j.job_state] || j.job_state || 'UNKNOWN', partition: j.partition || 'Unknown', gpus: j.req_gpus === 0 ? '0' : j.req_gpus || '—', elapsed: j.time || '—', target: j.node_list_or_reason || j.reason || '—', indices: [], raw: j}));
  partitionMeta = Object.fromEntries([...new Set(jobs.map(j => j.partition))].map(p => [p, {label: 'Slurm job partition', model: p}]));
  const reported = new Map(snapshot.nodes.map(n => [n.data.server_name, n]));
  const sinfo = snapshot.slurm?.data.sinfo || [];
  const slurmFresh = fresh(snapshot.slurm?.receivedAt);
  // A failed or missing poll is not proof that a pinned job left the queue.
  if (slurmFresh && pinnedJobs.size) {
    const current = new Set(jobs.map(jobKey));
    const count = pinnedJobs.size;
    for (const key of pinnedJobs) if (!current.has(key)) pinnedJobs.delete(key);
    if (pinnedJobs.size !== count) saveJobPrefs();
  }
  // Discard pending and stale queue entries once, before resolving every device.
  const gpuJobs = slurmFresh || lastKnown(snapshot.slurm?.receivedAt) ? jobs.filter(canHoldGpuAllocation) : [];
  const names = new Set([...sinfo.map(n => n.name || n.hostname), ...reported.keys()]);
  nodes = [...names].map(id => {
    const report = reported.get(id), raw = report?.data, isCloud = raw?.source_type === 'cloud', s = isCloud ? null : sinfo.find(n => (n.name || n.hostname) === id), stale = !fresh(report?.receivedAt);
    const showReading = !stale || lastKnown(report?.receivedAt);
    const deviceIds = (raw?.gpus || []).map(g => g.slurm_gres_index).filter(Number.isInteger);
    const mapped = new Set(deviceIds);
    const duplicateMapping = mapped.size !== deviceIds.length;
    const hasUnknownGpuAllocation = duplicateMapping || !isCloud && gpuJobs.some(job => {
      const allocations = job.raw.gpu_allocations;
      if (!Array.isArray(allocations)) {
        return (Number(job.raw.alloc_gpus) > 0 || Number(job.raw.req_gpus) > 0) && jobMatchesServer(job, id);
      }
      return allocations.some(a => !a || (a.node === id &&
        (!Array.isArray(a.gres_indices) || a.gres_indices.some(index => !mapped.has(index)))));
    });
    const gpus = (raw?.gpus || []).map(g => {
      const util = validNumber(g.gpu_utilization), memory = validNumber(g.vram_total_mb), memoryUsed = validNumber(g.vram_total_used_mb), processes = g.processes || [];
      const observedJobRecords = isCloud || !processes.length ? [] : resolveGpuJobs(processes, gpuJobs);
      const allocationRecords = isCloud || duplicateMapping || !showReading || !gpuJobs.length ? [] : resolveAllocatedGpuJobs(id, g.slurm_gres_index, gpuJobs);
      const jobRecords = allocationRecords.length ? allocationRecords : observedJobRecords;
      return {index: g.id, uuid: g.uuid, model: g.gpu_name || 'Unknown model', util: showReading && !g.collection_error && util !== null && util >= 0 && util <= 100 ? util : null, memory: memory !== null && memory > 0 ? memory / 1024 : null, memoryUsed: memoryUsed !== null && memoryUsed >= 0 && (memory === null || memoryUsed <= memory) ? memoryUsed / 1024 : null, temp: null, allocated: allocationRecords.length > 0, occupied: allocationRecords.length > 0 || processes.length > 0, gresIndex: g.slurm_gres_index, processes, error: g.collection_error, jobRecords, observedJobRecords, allocationRecords};
    });
    // Only the six-device GRES layout reserves the first pair for NDMI.
    const ndmiReserved = id === 'server4' && !isCloud && !stale && gpus.length === 8
      && !duplicateMapping && mapped.size === 6 && deviceIds.every(i => i >= 0 && i < 6)
      && ndmiGpuIndices.every(index => gpus.some(g => String(g.index) === index && g.gresIndex == null));
    return {id, isCloud, ndmiReserved, hasUnknownGpuAllocation, total: gpus.length, allocated: gpus.filter(g => g.allocated).length, state: isCloud ? 'CLOUD' : s?.state?.toUpperCase() || 'UNKNOWN', gpus, cpu: isCloud ? validNumber(raw.cpu_count) : s?.cpus ?? null, cpuAllocated: s?.alloc_cpus ?? null, slurmResources: slurmResources(s), receivedAt: report?.receivedAt, stale, raw, partitions: [], slurmFresh: isCloud ? null : slurmFresh};
  }).sort((a, b) => Number(a.isCloud) - Number(b.isCloud)
    || (a.isCloud ? b.total - a.total : nodeOrder(a.id) - nodeOrder(b.id)));
}
function loadingNodes() {
  // Reserve the normal four server cards. Placeholders are decorative only.
  const lines = '<span class="loading-line"></span>';
  const tile = `<div class="gpu-job-row gpu-block loading-gpu">${lines.repeat(4)}</div>`;
  return [8, 8, 4, 8].map(count => `
    <div class="node live-node panel ds-server-card loading-node" aria-hidden="true">
      <div class="node-summary">${lines.repeat(6)}</div>
      <div class="gpu-jobs-summary">${tile.repeat(count)}</div>
    </div>`).join('');
}
const connectionStatus = $('#connection-status');
function reportTimes(snapshot) {
  return [snapshot?.slurm?.receivedAt, ...(snapshot?.nodes || []).map(n => n.receivedAt)]
    .filter(at => Number.isFinite(at) && at <= serverNow());
}
function renderConnection() {
  const demo = liveState.mode === 'demo', snap = liveState.snapshot, hasData = !!(snap?.slurm || snap?.nodes?.length);
  const times = demo ? [] : reportTimes(snap);
  const last = times.length ? Math.max(...times) : null;
  let message = '';
  if (demo) message = 'Sample cluster. All values and names are fictional.';
  else if (liveState.error) {
    const status = lastKnown(last) ? 'Last known data' : 'Live data is unavailable';
    const retry = liveState.loading ? 'Retrying…' : `Next retry ${timeText(liveState.nextAttemptAt + liveState.clockOffset)}.`;
    message = `${liveState.error} ${status}${last === null ? '' : ' · Last received ' + clockText(last)}. ${retry}`;
  } else if (snap && !hasData) message = `Waiting for collectors. This dashboard checks for reports every ${REFRESH_INTERVAL_TEXT}.`;
  connectionStatus.textContent = message;
  connectionStatus.hidden = !message;
  connectionStatus.classList.toggle('refresh-failed', !!liveState.error);
  $('#retry-live').onclick = () => demo ? showDataInfo() : loadSnapshot({force: true});
  renderRefreshControl();
  $('#node-grid').classList.toggle('is-last-known', lastKnown(last));
  $('#node-grid').setAttribute('aria-busy', String(initialLoad()));
  $('#job-rows').classList.toggle('is-last-known', !!snap?.slurm && !demo && !fresh(snap.slurm.receivedAt));
  const timestamp = demo ? 'Sep 22, 10:40 KST · Sample' : initialLoad() ? 'Loading…' : last !== null ? clockText(last) : 'No reports received';
  $('.snapshot').innerHTML = `${icon('clock')}<span>${timestamp}</span>`;
}
function renderRefreshControl() {
  clearTimeout(refreshControlTimer);
  const button = $('#retry-live');
  if (!button) return;
  const label = $('#retry-live .refresh-label');
  if (liveState.mode === 'demo') {
    button.disabled = false;
    label.textContent = 'Data source';
    button.title = 'About the sample data.';
    return;
  }
  const remaining = liveState.lastAttemptAt === null ? 0 : Math.max(0, liveState.lastAttemptAt + MANUAL_COOLDOWN_MS - Date.now());
  button.disabled = liveState.loading || remaining > 0;
  label.textContent = liveState.loading ? 'Refreshing…' : 'Refresh Now';
  button.title = liveState.loading ? 'A refresh is in progress.' : remaining > 0 ? 'Please wait 5 seconds between refreshes.' : `Fetch the latest reports now. Automatically refreshes every ${REFRESH_INTERVAL_TEXT}.`;
  if (!document.hidden && !liveState.loading && remaining > 0) refreshControlTimer = setTimeout(renderRefreshControl, remaining);
}
// GPU indices from Slurm GRES do not necessarily match NVML device indices.
// Prefer verified device allocations; process IDs provide an explicit fallback.
const gpuJobPools = new Map([
  ['devbox:lg_s1_rag', {label:'R&R', title:'RAG&Reasoning allocation'}],
  ['devbox:lg_s1_merging', {label:'Merging', title:'Merging allocation'}],
  ['devbox:lg_s1_leesh', {label:'Leesh', title:'Leesh allocation'}],
  ['server2:lg_s2_editing', {label:'Editing', title:'Knowledge Editing allocation'}],
  ['server2:lg_s2_agent', {label:'A&D', title:'Agent&Diffusion allocation'}],
  ['server2:lg_s2_chunmei', {label:'Mei', title:'Chunmei allocation'}],
  ['server4:lg_s4_rag', {label:'R&R', title:'RAG&Reasoning allocation'}],
  ['server4:lg_s4_shared', {label:'Shared', title:'Shared allocation'}],
  ['server4:lg_s4_open', {label:'Shared', title:'Shared allocation'}],
  ['server4:lg_s4_zuchi', {label:'Zuchi', title:'Zuchi allocation'}],
  ['server4:lg_s4_leeki', {label:'LeeKI', title:'LeeKI allocation'}]
]);
const ndmiGpuIndices = ['0', '1'];
const hiddenRulePools = new Set(['lg_s1_leesh', 'lg_s2_chunmei', 'lg_s4_leeki', 'lg_s4_zuchi']);
// Only Slurm charges a QoS. A user's research group, requested count and
// observed GPU processes cannot identify the pool that was charged.
function ruleAllocations(node, activeJobs) {
  const counts = new Map();
  for (const job of activeJobs) {
    const {qos, gpu_allocations, alloc_gpus} = job.raw;
    let count;
    if (Array.isArray(gpu_allocations)) {
      const entry = gpu_allocations.find(entry => entry?.node === node);
      if (!entry) continue;
      count = Array.isArray(entry.gres_indices) ? entry.gres_indices.length : null;
    } else {
      if (!jobMatchesServer(job, node) && !jobIsUnassigned(job)) continue;
      // Without per-node GRES details a job total is exact only on one host.
      count = job.target === node && /^\d+$/.test(alloc_gpus) && Number.isSafeInteger(Number(alloc_gpus))
        ? Number(alloc_gpus) : null;
    }
    if (count === 0) continue;
    if (!qos) return null;
    if (counts.get(qos) !== null) counts.set(qos, count === null ? null : (counts.get(qos) || 0) + count);
  }
  return counts;
}
// Count only managed cards with verified ownership data and no observed activity.
function slurmCapacity(server) {
  if (!server || !fresh(server.receivedAt)) return null;
  const managed = server.gpus.filter(g => !isNdmiSlot(server, g));
  if (!managed.length || !managed.every(g => hasSlotReport(server, g))) return null;
  return {total: managed.length, unallocated: managed.filter(g => !g.occupied).length};
}
function ruleCapacity(server) {
  const capacity = slurmCapacity(server);
  return capacity ? `${capacity.unallocated} / ${capacity.total} unallocated` : '— unallocated';
}
function ndmiActivity(server) {
  const cards = ndmiGpuIndices.map(index => server?.gpus.find(g => String(g.index) === index));
  const known = fresh(server?.receivedAt) && cards.every(g => g && !g.error);
  const count = known ? cards.filter(g => g.processes.length).length : '—';
  return `<div class="gpu-rule-ndmi"><span>NDMI (GPU ${ndmiGpuIndices.join('–')})</span><span>${count} / ${cards.length} with processes</span></div>`;
}
const ruleServers = [['devbox', 'lg_s1_'], ['server2', 'lg_s2_'], ['ubuntu', 'lg_s3_'], ['server4', 'lg_s4_']];
function currentRules() {
  const slurm = liveState.snapshot?.slurm, rules = slurm?.data?.gpu_rules;
  const collectedAt = typeof rules?.collected_at === 'string' ? Date.parse(rules.collected_at) : NaN;
  const current = liveState.mode === 'live' && fresh(slurm?.receivedAt) && rules?.status === 'ok'
    && serverNow() - collectedAt < FRESHNESS_MS && collectedAt <= serverNow() + 60000 && Array.isArray(rules.pools);
  return current ? {slurm, rules, collectedAt} : null;
}
function poolUsage(node, pool, counts) {
  const label = gpuJobPools.get(`${node}:${pool.qos}`)?.label || (pool.qos === 'lg_s3_shared' ? 'Shared' : pool.qos);
  const used = counts && (counts.has(pool.qos) ? counts.get(pool.qos) : 0);
  const limit = Number.isInteger(pool.gpus) && pool.gpus >= 0 && pool.gpus <= 10000 ? pool.gpus : null;
  const left = used !== null && limit !== null ? Math.max(0, limit - used) : null;
  return {label, used, limit, left};
}
function pendingPool(qos) {
  if (!qos || hiddenRulePools.has(qos) || /_(open|cpu)$/.test(qos)) return null;
  const pool = currentRules()?.rules.pools.find(p => p?.qos === qos);
  const node = ruleServers.find(([, prefix]) => qos.startsWith(prefix))?.[0];
  if (!node || !pool) return null;
  const usage = poolUsage(node, pool, ruleAllocations(node, jobs.filter(canHoldGpuAllocation)));
  return usage.left === null ? null : {node, ...usage};
}
function pendingPoolUsage(qos, pool = pendingPool(qos)) {
  if (!pool) return '';
  const {node, label, used, limit, left} = pool;
  return `${displayNodeName(node)} · ${label} · ${used} / ${limit} allocated · ${left} quota left`;
}
function gpuRulesMarkup(target = '') {
  const heading = '<h2 id="dialog-title">GPU allocation rules</h2>';
  const snapshot = currentRules();
  if (!snapshot) {
    const slurm = liveState.snapshot?.slurm, source = slurm?.data?.gpu_rules;
    const message = liveState.error ? 'Refresh failed.' : !source ? 'No pool report received.'
      : source.status !== 'ok' ? 'Pool query failed.' : 'Pool or Slurm data is out of date.';
    const collected = Date.parse(source?.collected_at);
    return `${heading}<p class="dialog-subtitle" role="status">Current GPU rules unavailable. ${message}</p>
      <p class="dialog-copy">Pool report · ${esc(clockText(collected))}<br>Slurm report · ${esc(clockText(slurm?.receivedAt))}</p>`;
  }
  const {slurm, rules, collectedAt} = snapshot;
  const activeJobs = jobs.filter(canHoldGpuAllocation);
  const group = researchGroups.find(g => g.members.includes(myUser))?.name;
  const dates = collectedAt === slurm.receivedAt ? `Updated ${timeText(collectedAt)}`
    : `Limits ${timeText(collectedAt)} · Allocations ${timeText(slurm.receivedAt)}`;
  return `${heading}<p class="dialog-subtitle">${dates}</p>
    <p class="rules-note">Quota left shows the unused portion of each pool’s limit. Jobs also need available resources and sufficient priority.</p>
    <div class="research-groups gpu-rules">${ruleServers.map(([node, prefix]) => {
    const server = nodes.find(n => n.id === node), counts = ruleAllocations(node, activeJobs);
    const name = esc(displayNodeName(node));
    const pools = rules.pools.filter(pool => typeof pool?.qos === 'string' && pool.qos.startsWith(prefix)
      && !/_(open|cpu)$/.test(pool.qos) && !hiddenRulePools.has(pool.qos));
    const rows = pools.map(pool => {
      const {label, used, limit, left} = poolUsage(node, pool, counts);
      const name = gpuJobPools.get(`${node}:${pool.qos}`)?.title.replace(/ allocation$/, '');
      const highlight = !!group && name === group;
      return `<tr${highlight ? ' class="rule-my-group"' : ''}><th scope="row">${esc(label)}${highlight ? '<span class="sr-only"> (your group)</span>' : ''}</th><td>${used ?? '—'}</td><td>${limit ?? (pool.gpus === null ? 'Not specified' : '—')}</td><td>${left ?? '—'}</td></tr>`;
    });
    const table = rows.length ? `<table class="gpu-rule-table" aria-label="${name} GPU quotas">
      <thead><tr><th scope="col">Pool</th><th scope="col">Allocated</th><th scope="col">Limit</th><th scope="col">Quota left</th></tr></thead>
      <tbody translate="no">${rows.join('')}</tbody></table>` : '<p class="dialog-copy">No pool limit reported.</p>';
    return `<section class="research-group${target === node ? ' rule-target' : ''}" data-rule-server="${esc(node)}" tabindex="-1"><div class="research-group-heading"><h3 translate="no">${name}</h3>
      <span class="gpu-rule-capacity">Slurm · ${ruleCapacity(server)}</span></div>
      ${table}${server?.ndmiReserved ? ndmiActivity(server) : ''}</section>`;
  }).join('')}</div>
  <p class="rules-note rule-key">R&amp;R · RAG &amp; Reasoning &nbsp; / &nbsp; A&amp;D · Agent &amp; Diffusion</p>`;
}
function showRules(node = '') {
  const target = ruleServers.some(([id]) => id === node) ? node : '';
  openDialog(gpuRulesMarkup(target), 'GPU RULES', 'gpu-rules', target);
  if (target) {
    const section = $('#dialog-content').querySelector?.('.rule-target');
    section?.focus({preventScroll:true});
    section?.scrollIntoView({block:'nearest'});
  }
}
function renderLiveDialog() {
  const dialog = $('#detail-dialog');
  if (!dialog.open) return;
  if (dialog.dataset.view === 'storage') return renderStorageCards();
  const focus = window.dashboardMotion.captureFocus?.(dialog);
  const {view, detailId} = dialog.dataset;
  let html;
  if (view === 'gpu-rules') html = gpuRulesMarkup(detailId);
  else if (view === 'priority') html = priorityMarkup(detailId);
  else if (view === 'job') {
    renderPinControl(jobs.find(job => job.id === detailId));
    html = jobDetailMarkup(detailId);
  }
  else if (view === 'node') html = nodeDetailMarkup(detailId);
  else return;
  $('#dialog-content').innerHTML = html;
  window.dashboardMotion.restoreFocus?.(focus);
}
$('#show-rules')?.addEventListener('click', showRules);
function isNdmiSlot(n, g) {
  return n.ndmiReserved && ndmiGpuIndices.includes(String(g.index));
}
function hasSlotReport(n, g) {
  return !n.isCloud && !n.stale && n.slurmFresh && !n.hasUnknownGpuAllocation && !nodeUnavailable(n)
    && !g.error && !isNdmiSlot(n, g)
    && Number.isInteger(g.gresIndex) && g.gresIndex >= 0 && g.gresIndex <= 255;
}
function isUnallocated(n, g) {
  return !g.occupied && hasSlotReport(n, g);
}
function gpuJobsMarkup(n, g, compactCard = false) {
  const index = compactCard ? `<span class="gpu-job-index gpu-id">GPU ${esc(g.index)}</span>` : '';
  const empty = (message, idle = false) => compactCard
    ? `<div class="gpu-job-unlinked gpu-job-vacant" title="${esc(message)}"><span class="gpu-card-header">${idle ? '' : `<span class="gpu-job-status${message === 'Unallocated' || message === 'No processes' ? ' idle-note' : ''}">${message === 'Offline' ? icon('offline') : ''}${esc(message)}</span>`}${index}</span><span class="gpu-job-name gpu-job-placeholder" aria-hidden="true">&nbsp;</span>${idle ? `<span class="sr-only">${esc(message)}</span>` : ''}</div>`
    : `<span class="gpu-job-empty">${esc(message)}</span>`;
  if (nodeStatus(n).connection === 'Off') return empty(compactCard ? 'Offline' : 'Server Off · GPU unavailable');
  if (n.stale && !lastKnown(n.receivedAt)) return empty('GPU data stale');
  if (g.error && !g.allocationRecords?.length) return empty('GPU report unavailable');
  if (n.isCloud) {
    if (!g.processes.length) return empty(n.stale ? 'No process in last report' : 'No processes');
    const owners = cloudProcessesMarkup(g);
    return compactCard ? `<div class="gpu-job-unlinked"><div class="gpu-card-header">${index}</div><div class="gpu-owners">${owners}</div></div>` : owners;
  }
  const ndmiSlot = isNdmiSlot(n, g);
  if (!g.jobRecords.length) {
    if (lastKnown(n.receivedAt)) return empty('Last report', true);
    if (!n.slurmFresh) return empty('Slurm data stale');
    if (ndmiSlot) return empty('Allocation NDMI');
    return isUnallocated(n, g) ? empty('Unallocated') : empty('Allocation unavailable');
  }
  const freshJobData = !n.stale && n.slurmFresh && nodeStatus(n).connection === 'On';
  const entries = g.jobRecords.map((record, position) => {
    const user = record.users.map(displayUserName).join(', ') || 'User unavailable', source = (lastKnown(n.receivedAt) ? 'Last reported · ' : '') + (record.allocated ? 'Slurm allocated' : 'Observed process');
    const userLabel = record.allocated ? user : `Observed: ${user}`;
    // QoS identifies this job's pool. GPU indices and user membership do not.
    const qos = freshJobData ? record.job?.raw?.qos : null;
    let pool = gpuJobPools.get(`${n.id}:${qos}`);
    if (freshJobData && ndmiSlot) pool = position === 0 ? {label:'NDMI', title:'NDMI project GPU'} : null;
    const badge = compactCard && pool ? `<span class="gpu-pool-badge" data-pool="${esc(pool.label)}" translate="no" title="${esc(pool.title)}">${esc(pool.label)}</span>` : '';
    const side = badge ? `<span class="gpu-card-tags">${badge}${position === 0 ? index : ''}</span>` : position === 0 ? index : '';
    const identity = record.jobId ? `<span class="gpu-job-id">${esc(record.jobId)}</span><span class="gpu-job-separator" aria-hidden="true">-</span>` : '';
    const meta = `<span class="gpu-job-meta" translate="no">${identity}<span class="gpu-job-user" title="${source} · User: ${esc(user)}">${esc(userLabel)}</span></span>`;
    const name = record.name || (record.jobId ? 'Name unavailable' : 'No matching Slurm job');
    const content = `${compactCard ? `<span class="gpu-card-header">${meta}${side}</span>` : meta}<span class="gpu-job-name" translate="no">${esc(name)}</span>`;
    const link = compactCard && freshJobData && !ndmiSlot && record.allocated && record.users.length
      ? ` data-allocation="${esc(jobKey(record.job))}"` : '';
    return record.job ? `<button class="gpu-job-link" data-job="${esc(record.job.id)}" data-source="${lastKnown(n.receivedAt) ? 'last-' : ''}${record.allocated ? 'allocation' : 'process'}"${link} title="${source} · Job ${esc(record.jobId)} · ${esc(user)} · ${esc(record.name)}" aria-label="${source} · Job ${esc(record.jobId)}: ${esc(record.name)} by ${esc(user)}${badge ? `, ${esc(pool.title)}` : ''}, details">${content}</button>` : `<div class="gpu-job-unlinked"${record.jobId ? '' : ' data-unidentified'} title="${esc(record.name || 'No matching Slurm job information')}">${content}</div>`;
  }).join('');
  if (!compactCard || g.jobRecords.length < 2) return entries;
  return entries + `<button class="gpu-more" data-node="${esc(n.id)}" data-detail-gpu="${esc(g.index)}" aria-haspopup="dialog" aria-label="View all tasks on ${esc(displayNodeName(n.id))} GPU ${esc(g.index)}">+${g.jobRecords.length - 1} more</button>`;
}
function cloudProcessesMarkup(g) {
  const users = new Map();
  for (const process of g.processes) {
    const user = typeof process.username === 'string' && process.username.trim() ? process.username : null;
    let group = users.get(user);
    if (!group) {group = {count: 0, pids: new Set()}; users.set(user, group);}
    const pid = process.pid, knownPid = typeof pid === 'number' && Number.isInteger(pid) && pid >= 0 || typeof pid === 'string' && /^\d+$/.test(pid);
    if (!knownPid || !group.pids.has(String(pid))) {
      group.count++;
      if (knownPid) group.pids.add(String(pid));
    }
  }
  return [...users].map(([user, group]) => `<div class="gpu-process-user"><span class="gpu-process-name" title="${esc(user ? displayUserName(user) : 'User unavailable')}">${esc(user ? displayUserName(user) : 'User unavailable')}</span><span class="gpu-process-count">${group.count} ${group.count === 1 ? 'process' : 'processes'}</span></div>`).join('');
}
function gpuUsage(n) {
  return n.isCloud && n.gpus.some(g => g.error) ? '—' : n.gpus.filter(g => g.occupied).length;
}
function gpuJobsCaption(n) {
  if (nodeStatus(n).connection === 'Off') return 'Server Off · GPUs unavailable';
  if (lastKnown(n.receivedAt)) return 'Last reported · Live status unavailable';
  if (n.stale) return 'Last observed · GPU data stale';
  if (n.isCloud) return `Cloud · ${gpuUsage(n)} / ${n.total} GPUs with observed processes`;
  if (!n.slurmFresh) return 'Observed processes · Slurm data stale';
  return '';
}
function gpuJobsCaptionMarkup(n) {
  const caption = gpuJobsCaption(n);
  return caption ? `<p class="gpu-jobs-caption ${n.stale || (!n.isCloud && !n.slurmFresh) ? 'is-stale' : ''}">${esc(caption)}</p>` : '';
}
const compactGiB = value => value.toLocaleString('en-US', {maximumFractionDigits: 1, useGrouping: false});
function resourceMarkup(label, value) {
  const usable = validNumber(value) !== null && value >= 0 && value <= 100 ? value : null;
  return `<div class="resource-row"><div class="resource-line"><span class="metric-label">${esc(label)}</span><strong class="metric-value">${percent(usable)}</strong></div></div>`;
}
function nodeUnavailable(n) {
  return /DOWN|DRAIN|DRNG|FAIL|MAINT|UNKNOWN|\bUNK\b|NOT_RESPONDING|POWER|REBOOT|FUTURE|\*/.test(n.state);
}
function allocationStatus(n, resource) {
  if (!n.slurmFresh && !lastKnown(liveState.snapshot?.slurm?.receivedAt)) return 'Stale';
  if (nodeUnavailable(n)) return 'Unavailable';
  return resource ? '' : 'Not reported';
}
const allocationNumber = value => value.toLocaleString('en-US', {maximumFractionDigits: 1});
function allocationDescription(n, key) {
  const resource = n.slurmResources[key], status = allocationStatus(n, resource);
  if (status) return status;
  const {total, allocated, free} = resource, unit = key === 'ram' ? ' GiB' : '';
  const other = total - allocated - free;
  return `${allocationNumber(allocated)}${unit} allocated · ${allocationNumber(free)}${unit} free · ${allocationNumber(total)}${unit} total${other > 0 ? ` · ${allocationNumber(other)} unavailable` : ''} · Slurm`;
}
function allocationMarkup(n, key) {
  const resource = n.slurmResources[key], status = allocationStatus(n, resource), unit = key === 'ram' ? ' GiB' : '';
  const value = status || `${compactGiB(resource.free)} free<span class="allocation-total"> / ${compactGiB(resource.total)}${unit}</span>`;
  const usage = status ? null : resource.allocated * 100 / resource.total;
  const bar = usageMeterMarkup(`${key.toUpperCase()} allocated`, usage, 'classic-only allocation-meter');
  return `<div class="resource-row" title="${esc(allocationDescription(n, key))}"><div class="resource-line"><span class="metric-label">${key.toUpperCase()}</span><strong class="metric-value">${value}</strong></div>${bar}</div>`;
}
function usageMeterMarkup(label, value, className) {
  const usable = validNumber(value) !== null && value >= 0 && value <= 100 ? value : null;
  // Blend through the 30% and 70% boundaries instead of abruptly switching colors.
  const blend = (start, end) => Math.max(0, Math.min(1, (usable - start) / (end - start)));
  const hue = usable === null ? null : 140 - 108 * blend(25, 35) - 32 * blend(65, 75);
  return usable === null
    ? `<span class="${esc(className)} is-unavailable" aria-hidden="true"></span>`
    : `<span class="${esc(className)}" role="meter" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${usable}"><span style="width:100%;clip-path:inset(0 ${100 - usable}% 0 0 round 3px);--usage-meter-hue:${hue};--usage-pct:${usable}" aria-hidden="true"></span></span>`;
}
function gpuMetricMarkup(label, value) {
  const usable = validNumber(value) !== null && value >= 0 && value <= 100 ? value : null;
  const meter = usageMeterMarkup(label, usable, 'gpu-meter');
  return `<div class="gpu-metric"><span class="gpu-metric-label" translate="no">${esc(label)}</span>${meter}<span class="gpu-metric-value"><strong>${percent(usable)}</strong></span></div>`;
}
function gpuFocusAttributes(n, g) {
  return `data-gpu-index="${esc(g.index)}" data-gpu-server="${esc(n.id)}"${g.uuid ? ` data-gpu-uuid="${esc(g.uuid)}"` : ''}`;
}
function gpuBlockParts(n, g) {
  const offline = nodeStatus(n).connection === 'Off';
  const available = !offline && (!n.stale || lastKnown(n.receivedAt)) && !g.error;
  const occupied = !offline && !n.stale && ((!n.isCloud && n.slurmFresh && g.allocated) || (!g.error && g.processes.length > 0));
  const mine = myUser && !offline && n.slurmFresh && g.allocationRecords?.some(record => record.job?.raw?.user === myUser);
  const unallocated = isUnallocated(n, g);
  const util = available ? g.util : null;
  const memoryAvailable = available && validNumber(g.memoryUsed) !== null && validNumber(g.memory) !== null && g.memory > 0 && g.memoryUsed >= 0 && g.memoryUsed <= g.memory;
  const vramPercent = memoryAvailable ? g.memoryUsed / g.memory * 100 : null;
  const capacity = memoryAvailable ? `(${compactGiB(g.memoryUsed)} / ${compactGiB(g.memory)} GiB)` : '';
  return {
    className: `gpu-job-row gpu-block${offline ? ' is-offline' : ''}${occupied ? ' occupied' : ''}${unallocated ? ' unallocated' : ''}${mine ? ' my-gpu' : ''}`,
    attributes: gpuFocusAttributes(n, g) + (offline ? ' aria-disabled="true" title="Server Off · GPU unavailable"' : ''),
    jobs: gpuJobsMarkup(n, g, true),
    metrics: `${gpuMetricMarkup('UTIL', util)}${gpuMetricMarkup('VRAM', vramPercent)}<span class="gpu-memory">${esc(capacity)}</span>`
  };
}
function gpuBlockMarkup(n, g, parts = gpuBlockParts(n, g)) {
  return `<div class="${parts.className}" ${parts.attributes}><div class="gpu-job-items">${parts.jobs}</div><div class="gpu-metrics">${parts.metrics}</div></div>`;
}
function storageDisks(n) {
  const stale = n.stale && !lastKnown(n.receivedAt);
  const raw = n.raw || {};
  const disks = [
    {key: 'main', label: 'Main disk', warnGiB: 100, path: raw.disk_path, total: raw.total_disk_gb, free: raw.free_disk_gb, used: raw.used_disk_gb},
    {key: 'data', label: 'Data disk', warnGiB: 500, path: raw.subdisk_path, total: raw.total_subdisk_gb, free: raw.free_subdisk_gb, used: raw.used_subdisk_gb}
  ].filter(disk => disk.path || [disk.total, disk.free, disk.used].some(value => validNumber(value) !== null));
  return disks.map(disk => {
    const total = validNumber(disk.total) !== null && disk.total > 0 ? disk.total : null;
    const free = validNumber(disk.free) !== null && disk.free >= 0 && (total === null || disk.free <= total) ? disk.free : null;
    const used = validNumber(disk.used) !== null && disk.used >= 0 && total !== null && disk.used <= total ? disk.used : null;
    // Match the collector's df-style ratio. Reserved blocks cannot be used
    // by lab members. Allow one-decimal rounding in the three measurements.
    const capacity = used !== null && free !== null && used + free <= total + 0.2 ? used + free : null;
    const value = !stale && capacity > 0 ? used / capacity * 100 : null;
    // A high percentage alone is common on multi-terabyte data volumes.
    let risk = '';
    if (value !== null && fresh(n.receivedAt)) {
      if (free <= 20) risk = 'Critical';
      else if (value >= 95 && free <= disk.warnGiB) risk = 'Warning';
    }
    const usage = value === null ? '—' : (value > 99 && value < 100 ? (value > 99.9 ? '>99.9%' : value.toFixed(1) + '%') : percent(value));
    return {...disk, total, free, used, capacity, value, risk, usage};
  });
}
function storageMarkup(n, detailed = false) {
  const stale = n.stale && !lastKnown(n.receivedAt);
  const disks = storageDisks(n);
  return `<div class="node-storage ${stale ? 'is-stale' : ''}" aria-label="Storage usage and available space">${disks.length ? disks.map(disk => {
    const {total, free, used, value, risk, usage} = disk;
    const alert = risk ? `<span role="img" aria-label="${risk}: low disk space">${icon('warning')}</span>` : '';
    const space = v => v === null ? 'Not reported' : `${compactGiB(v)} GiB`;
    const description = stale ? 'Stale report · Awaiting fresh data' : `${usage} of usable space used · ${space(free)} free · ${space(total)} total`;
    const detail = detailed && !stale ? `<span class="storage-detail">${space(used)} used · ${space(total)} total capacity</span>` : '';
    const reading = stale ? '<span class="storage-stale">Stale report</span>'
      : `<strong>${usage} used</strong> · <span>${free === null ? '—' : space(free)} free</span>`;
    return `<div class="storage-disk"><div class="storage-row" title="${risk ? risk + ' · ' : ''}${esc(description)}"><span class="storage-label"><span>${disk.label}<span class="storage-colon">:</span></span> <span class="storage-path" translate="no" title="${esc(disk.path || 'Path not reported')}">${esc(disk.path || '—')}</span></span><span class="storage-values"${risk ? ` data-risk="${risk}"` : ''}>${alert}${reading}</span></div>${usageMeterMarkup(`${disk.label} usable space used`, value, 'storage-meter')}${detail}</div>`;
  }).join('') : `<p class="storage-empty">${stale ? 'Awaiting fresh data' : 'Not reported'}</p>`}</div>`;
}
// Keep the last rendered fragments, never the mutable report objects. A new
// reading can change a meter without detaching the job link beside it.
let renderedCards = [];
function updateNodeCard(article, n, before, card) {
  const button = article.querySelector('.node-summary');
  if (before.stale !== card.stale) article.classList.toggle('drain-node', card.stale);
  if (before.label !== card.label) button.setAttribute('aria-label', card.label);
  if (before.age !== card.age) button.querySelector('.node-age').textContent = card.age;
  if (before.usage !== card.usage) button.querySelector('.node-usage strong').textContent = card.usage;
  for (const [selector, html] of Object.entries(card.sections)) {
    if (before.sections[selector] === html) continue;
    const section = button.querySelector(selector);
    const id = section.id; // Mobile disclosure buttons point to these regions.
    section.outerHTML = html;
    if (id) button.querySelector(selector).id = id;
  }
  if (before.caption !== card.caption) {
    article.querySelector('.gpu-jobs-caption')?.remove();
    if (card.caption) article.querySelector('.gpu-jobs-summary').insertAdjacentHTML('afterbegin', card.caption);
  }
  const rows = article.querySelectorAll('.gpu-job-row');
  card.gpus.forEach((gpu, i) => {
    const row = rows[i], old = before.gpus[i];
    if (old.attributes !== gpu.attributes) {
      row.outerHTML = gpuBlockMarkup(n, n.gpus[i], gpu);
      return;
    }
    if (old.className !== gpu.className) row.className = gpu.className;
    if (old.jobs !== gpu.jobs) row.querySelector('.gpu-job-items').innerHTML = gpu.jobs;
    if (old.metrics !== gpu.metrics) row.querySelector('.gpu-metrics').innerHTML = gpu.metrics;
  });
}
const gpuHover = window.matchMedia?.('(any-hover: hover)');
function syncLinkedGpus(event) {
  // On a shared card only a specific job link identifies the allocation.
  const key = $('#node-grid [data-allocation]:focus-visible')?.dataset.allocation ||
    (event?.type !== 'pointerleave' && gpuHover?.matches &&
      $('#node-grid .gpu-job-row:hover [data-allocation]:is(:only-child,:hover)')?.dataset.allocation);
  if (!key && !$('#node-grid .linked-job')) return;
  const cards = new Set();
  if (key) {
    for (const link of document.querySelectorAll('#node-grid [data-allocation]')) {
      if (link.dataset.allocation === key) cards.add(link.closest('.gpu-job-row'));
    }
  }
  for (const row of document.querySelectorAll('#node-grid .gpu-job-row')) {
    row.classList.toggle('linked-job', cards.size > 1 && cards.has(row));
  }
}
for (const event of ['pointerover', 'pointerleave', 'focusin', 'focusout']) {
  $('#node-grid').addEventListener(event, syncLinkedGpus);
}
renderNodes = function() {
  const grid = $('#node-grid');
  const focusedFold = document.activeElement?.dataset?.foldNode;
  const focus = window.dashboardMotion.captureFocus?.(grid);
  const clouds = nodes.filter(n => n.isCloud).length;
  $('#classic-node-count').textContent = initialLoad() ? 'Loading…' : liveState.error ? 'Unknown'
    : `${nodes.length - clouds} local` + (clouds ? ` · ${clouds} cloud` : '');
  if (liveState.mode === 'demo') {
    renderedCards = [];
    demoRender.nodes();
    window.dashboardMotion.restoreFocus?.(focus);
    return;
  }
  const previousMeters = window.dashboardMotion.captureMeters?.(grid);
  const cards = nodes.map(n => {
    const modelLabel = nodeGpuModelLabel(n), status = nodeStatus(n);
    const capacity = slurmCapacity(n);
    const summary = capacity ? ` · ${capacity.unallocated} unallocated` : '';
    const usageKnown = status.connection === 'On' && (n.isCloud || n.slurmFresh) && !n.hasUnknownGpuAllocation;
    const inUse = usageKnown ? gpuUsage(n) : '—';
    return {
      id: n.id, isCloud: n.isCloud, stale: n.stale, age: ageText(n.receivedAt), usage: `${inUse} / ${n.total || '—'}`,
      label: `${displayNodeName(n.id)} details, reporting ${status.connection}, Slurm ${status.slurm}, ${modelLabel + summary}`,
      sections: {
        '.node-header': `<div class="node-header"><div class="node-heading"><div class="node-title"><span class="node-name" translate="no">${esc(displayNodeName(n.id))}</span></div>${nodeStatusMarkup(n)}</div><span class="node-model-badge" title="${esc(modelLabel + summary)}">${esc(modelLabel)}${summary ? `<span class="node-unallocated">${summary}</span>` : ''}</span></div>`,
        '.resource-metrics': `<div class="resource-metrics" aria-label="${n.isCloud ? 'Host utilization' : 'Slurm resources: free / total'}">${n.isCloud ? resourceMarkup('CPU', !n.stale ? n.raw?.cpu_percent : null) + resourceMarkup('RAM', !n.stale ? n.raw?.ram_percent : null) : allocationMarkup(n, 'cpu') + allocationMarkup(n, 'ram')}</div>`,
        '.node-storage': storageMarkup(n)
      },
      caption: n.gpus.length ? gpuJobsCaptionMarkup(n) : '',
      gpus: n.gpus.map(g => gpuBlockParts(n, g))
    };
  });
  const reuse = cards.length && grid.children?.length === cards.length && renderedCards.length === cards.length &&
    cards.every((card, i) => renderedCards[i].id === card.id && renderedCards[i].isCloud === card.isCloud && renderedCards[i].gpus.length === card.gpus.length);
  if (reuse) {
    cards.forEach((card, i) => updateNodeCard(grid.children[i], nodes[i], renderedCards[i], card));
  } else {
    grid.innerHTML = cards.length ? cards.map((card, i) => {
      const n = nodes[i];
      return `<article class="node live-node panel ds-server-card${card.isCloud ? ' cloud-node' : ''}${card.stale ? ' drain-node' : ''}" aria-label="${esc(displayNodeName(card.id))}">
        <button class="node-summary" data-node="${esc(card.id)}" aria-label="${esc(card.label)}">
          ${nodeAddressMarkup(card.id)}
          <span class="classic-only node-age">${esc(card.age)}</span>
          ${card.sections['.node-header']}
          ${card.gpus.length ? '' : '<p class="node-no-gpu">Waiting for the node collector</p>'}
          ${card.sections['.resource-metrics']}
          ${card.sections['.node-storage']}
          <span class="classic-only node-usage" title="${n.isCloud ? 'GPUs with observed processes' : 'GPUs with an allocation or observed process'} / reported GPUs">GPUS <strong>${esc(card.usage)}</strong></span>
        </button>
        ${card.gpus.length ? `<div class="gpu-jobs-summary">${card.caption}${card.gpus.map((gpu, j) => gpuBlockMarkup(n, n.gpus[j], gpu)).join('')}</div>` : ''}
      </article>`;
    }).join('') : initialLoad() ? loadingNodes() : `<div class="waiting-nodes"><span class="small-icon">${icon('server')}</span><h3>${liveState.error ? 'Cluster data is unavailable' : 'Waiting for node reports'}</h3><p>${liveState.error ? 'The last request failed. The dashboard will retry automatically.' : 'Received node reports will appear here automatically.'}</p><button id="waiting-help">Collector details</button></div>`;
    $('#waiting-help')?.addEventListener('click', showDataInfo);
  }
  renderedCards = cards;
  window.dashboardMobile?.syncNodes(focusedFold);
  window.dashboardMotion.animateMeters?.(grid, previousMeters);
  window.dashboardMotion.restoreFocus?.(focus);
  syncLinkedGpus();
};
const priorityLabels = {
  site: ['Site policy', 'Points assigned by the cluster’s local scheduling policy.'],
  age: ['Waiting time', 'Earned while eligible to run. Waiting on a dependency may pause this.'],
  fairshare: ['Fair share', 'Based on past resource usage and assigned shares.'],
  qos: ['QoS', 'Priority assigned to the job’s quality of service.'],
  partition: ['Partition', 'Priority assigned to this partition.'],
  association: ['Association', 'Priority assigned to the user and account combination.'],
  job_size: ['Job size', 'Based on the size of the requested allocation.'],
  tres: ['Resources', 'Weighted contributions from requested resources.'],
  nice: ['Nice adjustment', 'The net effect of Slurm’s scheduling preference adjustment.']
};
function showPriority(id) {
  openDialog(priorityMarkup(id), 'SLURM · PRIORITY', 'priority', id);
}
function priorityMarkup(id) {
  const job = jobs.find(j => j.id === id);
  const score = job && pendingPriorityScore(job);
  if (score == null) {
    const message = !fresh(liveState.snapshot?.slurm?.receivedAt) ? 'Waiting for a fresh Slurm report.'
      : !job || !jobIsPending(job) ? 'This job is no longer pending.' : 'Slurm did not report a score for this job.';
    return `<h2 id="dialog-title">Job priority</h2><p class="dialog-subtitle" translate="no">Job ${esc(id)}</p><p role="status">${message}</p>`;
  }
  const factors = job.raw.priority_factors;
  const keys = Object.keys(priorityLabels);
  const complete = score > 0 && factors && keys.every(key => Number.isSafeInteger(factors[key]));
  const labPolicy = liveState.snapshot.slurm.data.priority_policy === 'labgpu24_v1';
  const entries = complete ? keys.filter(key => factors[key] !== 0 || (labPolicy && key === 'age')) : [];
  const points = score.toLocaleString('en-US');
  const heading = `<h2 id="dialog-title">Priority breakdown</h2>
    <p class="dialog-subtitle" translate="no">Job ${esc(id)} · ${esc(job.partition)} · ${esc(displayUserName(job.user))}</p>
    <div class="priority-score"><span>Slurm priority</span><strong>${points}</strong></div>`;
  const reason = pendingReason(job);
  const queue = `<div class="priority-reason"><strong>${esc(reason.label)}</strong><p>${esc(reason.explanation)}</p></div>`;
  if (!entries.length) {
    const note = score === 0 ? 'Slurm reported zero priority. No weighted breakdown is available.'
      : 'Slurm reported the total score only. No matching breakdown was available at the last check.';
    return `${heading}<p class="priority-note">${note}</p>${queue}`;
  }
  const sum = entries.reduce((total, key) => total + factors[key], 0);
  const rows = entries.map(key => {
    let [name, description] = priorityLabels[key];
    if (labPolicy && key === 'site') {
      name = 'GPU allocation history';
      description = 'Only this user’s GPU allocation time on this server counts. Each hour’s weight halves every 24 hours. The lookback is 28 days.';
    }
    if (labPolicy && key === 'age') {
      description = 'Up to 1,000 points over 7 days of eligible waiting. Time blocked by dependencies may not count.';
    }
    const value = factors[key].toLocaleString('en-US', {signDisplay:'always'});
    const formula = labPolicy && key === 'site'
      ? '<span class="score-formula">10,000 ÷ (1 + weighted GPU-hours ÷ 24)</span><span>24 weighted GPU-hours give 5,000 points.</span>' : '';
    return `<div><dt>${name}<span>${description}</span>${formula}</dt><dd>${value}</dd></div>`;
  }).join('');
  const rounding = sum === score ? '' : score === 1 && sum < 1
    ? '<p class="priority-note">Slurm applies a minimum priority of 1 to this weighted score.</p>'
    : '<p class="priority-note">Slurm displays rounded contributions. Its reported total takes precedence.</p>';
  return `${heading}<dl class="priority-factors">${rows}</dl>${rounding}${queue}
    <p class="priority-note">Higher scores receive preference. Resource limits and dependencies can still delay a job.</p>`;
}
function priorityCell(job) {
  const score = pendingPriority(job);
  return score ? `<button type="button" class="job-priority-button" data-job="${esc(job.id)}" aria-haspopup="dialog" aria-label="Job ${esc(job.id)} priority ${score}, show breakdown" title="Show priority breakdown">${score}</button>` : '—';
}
function pendingPriority(job) {
  return pendingPriorityScore(job)?.toLocaleString('en-US') ?? '';
}
let previousJobMarkup;
renderJobs = function() {
  const focus = window.dashboardMotion.captureFocus?.($('#job-rows'));
  const previousRows = window.dashboardMotion.captureRows?.($('#job-rows'));
  renderJobFilters();
  renderJobSort();
  const all = jobsForFilterCounts(), rows = filteredJobs(all), pages = Math.max(1, Math.ceil(rows.length / JOBS_PER_PAGE)), hasSlurm = liveState.mode === 'demo' || !!liveState.snapshot?.slurm;
  const slurm = liveState.snapshot?.slurm, stale = liveState.mode === 'live' && !!slurm && !fresh(slurm.receivedAt);
  const warning = $('#jobs-freshness');
  const slowQueue = liveState.mode === 'live' && delayed(slurm?.receivedAt);
  warning.hidden = !stale && !slowQueue;
  warning.textContent = stale ? `Current queue unavailable · Last reported: ${clockText(slurm.receivedAt)}`
    : slowQueue ? `Delayed · Last Slurm report ${clockText(slurm.receivedAt)}` : '';
  liveState.page = Math.min(liveState.page, pages);
  const visible = rows.slice((liveState.page - 1) * JOBS_PER_PAGE, liveState.page * JOBS_PER_PAGE);
  $('#job-count').textContent = hasSlurm && !stale ? all.length : '—';
  $('#total-jobs').textContent = hasSlurm && !stale ? all.length : '—';
  $('#running-jobs').textContent = hasSlurm && !stale ? all.filter(j => j.state === 'RUNNING').length : '—';
  $('#pending-jobs').textContent = hasSlurm && !stale ? all.filter(j => j.state === 'PENDING').length : '—';
  const nextRows = visible.length ? visible.map(j => `<tr data-motion-row="${esc(j.id)}" data-job-state="${esc(j.state)}"><td class="mono" translate="no">${esc(j.id)}</td><td class="job-name-cell" translate="no"><button class="job-name" data-job="${esc(j.id)}" title="${esc(j.name)}">${pinnedJobs.size && pinnedJobs.has(jobKey(j)) ? '<span class="pinned-marker" role="img" aria-label="Pinned">★</span> ' : ''}${esc(j.name)}</button></td><td><span class="job-user" translate="no">${esc(displayUserName(j.user))}</span></td><td class="mono job-priority">${priorityCell(j)}</td><td class="mono">${esc(j.gpus)}</td><td class="job-target-cell ${j.state === 'PENDING' ? 'pending-reason' : 'mono'}">${jobTargetMarkup(j, timeLimitHint(j, slurm?.receivedAt))}</td><td><button class="table-arrow" data-job="${esc(j.id)}" aria-label="Job ${esc(j.id)} details">${icon('arrow')}</button></td></tr>`).join('') : `<tr><td colspan="7" class="empty-state">${initialLoad() ? 'Loading…' : liveState.mode === 'live' && !liveState.snapshot?.slurm ? liveState.error ? 'Slurm data is unavailable while the request is failing.' : 'Waiting for Slurm reports.' : jobs.length === 0 ? (stale ? 'No jobs in the last received report.' : 'No jobs in the latest report.') : 'No matching jobs. Try another search or filter.'}</td></tr>`;
  if (nextRows !== previousJobMarkup) {
    $('#job-rows').innerHTML = nextRows;
    previousJobMarkup = nextRows;
  }
  $('#result-count').textContent = hasSlurm ? `${rows.length} ${stale ? 'last reported jobs' : 'jobs'} · Showing ${visible.length ? ((liveState.page - 1) * JOBS_PER_PAGE + 1) + '–' + Math.min(liveState.page * JOBS_PER_PAGE, rows.length) : 0}` : initialLoad() ? 'Loading…' : liveState.error ? 'Slurm data unavailable' : 'Waiting for Slurm reports';
  $('#page-number').textContent = `${liveState.page} / ${pages}`;
  $('#prev-page').disabled = liveState.page === 1;
  $('#next-page').disabled = liveState.page === pages;
  document.querySelectorAll('.jobs-tabs [data-state]').forEach(b => {b.classList.toggle('active', b.dataset.state === state.jobState); b.setAttribute('aria-pressed', String(b.dataset.state === state.jobState));});
  window.dashboardMotion.animateRows?.($('#job-rows'), previousRows);
  window.dashboardMotion.restoreFocus?.(focus);
  return rows;
};
showNode = function(id, gpuIndex) {
  if (liveState.mode === 'demo') return demoRender.node(id);
  const n = nodes.find(n => n.id === id);
  openDialog(nodeDetailMarkup(id), n?.isCloud ? 'CLOUD NODE · LIVE REPORTS' : 'GPU NODE · LIVE REPORTS', 'node', id);
  if (gpuIndex !== undefined) {
    const row = $('#dialog-content').querySelector(`[data-gpu-index="${CSS.escape(gpuIndex)}"]`);
    row?.scrollIntoView({block: 'center'});
    row?.querySelector('button')?.focus({preventScroll: true});
  }
};
function nodeDetailMarkup(id) {
  const n = nodes.find(n => n.id === id);
  if (!n) return `<h2 id="dialog-title" translate="no">${esc(displayNodeName(id))}</h2><p class="dialog-subtitle" role="status">Node report unavailable.</p>`;
  const offline = nodeStatus(n).connection === 'Off';
  const memory = !n.stale || lastKnown(n.receivedAt) ? n.raw : null;
  const context = n.isCloud ? 'Standalone cloud node · no Slurm' : `${n.state.endsWith('-') ? n.state.slice(0, -1) + ' · Planned for a higher-priority job' : n.state}${n.slurmFresh ? '' : ' · Slurm data stale'}`;
  const cpuDetail = n.isCloud ? detailItem('CPU cores', n.cpu ?? 'Not reported') : detailItem('Slurm CPU allocation', allocationDescription(n, 'cpu')) + detailItem('Slurm RAM allocation', allocationDescription(n, 'ram'));
  return `<h2 id="dialog-title" translate="no">${esc(displayNodeName(n.id))}</h2><p class="dialog-subtitle">${esc(context)} · ${esc(ageText(n.receivedAt))}</p><dl class="detail-grid">${detailItem('GPU report', lastKnown(n.receivedAt) ? 'Last report · Refresh unavailable' : n.stale ? 'Missing or over 3 minutes old' : 'Fresh report')}${cpuDetail}${detailItem('Host RAM', memory?.ram_used_gb !== null && memory?.ram_used_gb !== undefined ? `${memory.ram_used_gb} / ${memory.ram_total_gb} GiB${n.stale ? ' (last known)' : ''}` : 'Not reported')}${detailItem('Report received at', clockText(n.receivedAt))}</dl>
    ${storageMarkup(n, true)}
    ${gpuJobsCaptionMarkup(n)}<div class="dialog-gpus with-jobs">${n.gpus.map(g => `<div ${gpuFocusAttributes(n, g)} class="dialog-gpu ${offline || g.util === null ? 'gpu-offline' : ''}"><strong>GPU ${esc(g.index)}</strong><span>Compute ${percent(offline ? null : g.util)}</span><span>${offline || g.memoryUsed === null || g.memory === null || (n.stale && !lastKnown(n.receivedAt)) || g.error ? 'VRAM —' : `VRAM ${g.memoryUsed.toFixed(1)} / ${g.memory.toFixed(1)} GiB`}</span><div class="dialog-gpu-jobs"><span class="gpu-jobs-label">${n.isCloud ? 'User / Processes' : 'Job ID · User / Job name'}</span>${gpuJobsMarkup(n, g)}</div></div>`).join('')}</div>
    `;
}
function requestedRam(job) {
  const match = String(job?.req_mem ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*([KMGTPE]?)([cn]?)$/i);
  if (!match) return 'Not reported';
  const suffixScope = {c: 'cpu', n: 'node'}[match[3].toLowerCase()];
  const scope = ['total', 'node', 'cpu'].includes(job.req_mem_scope) ? job.req_mem_scope : suffixScope;
  if (suffixScope && scope !== suffixScope) return 'Not reported';
  let value = Number(match[1]), unit = 'KMGTPE'.indexOf((match[2] || 'M').toUpperCase());
  if (!Number.isFinite(value)) return 'Not reported';
  if (value === 0) return scope === 'node' ? 'All node memory' : 'Not reported';
  while (value < 1 && unit > 0) {value *= 1024; unit--;}
  while (value >= 1024 && unit < 5) {value /= 1024; unit++;}
  const label = ['KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB'][unit];
  const scopeLabel = {total: /^\d+_\[/.test(job.job_id || '') ? ' per array task' : ' total', node: ' per node', cpu: ' per CPU'}[scope] || '';
  return `${value.toLocaleString('en-US', {maximumFractionDigits: 3})} ${label}${scopeLabel}`;
}
// A submitted limit always contains hours. squeue can shorten elapsed time
// to minutes and seconds. Treat malformed durations as unknown, never zero.
function durationSeconds(input, limit = false) {
  if (typeof input !== 'string') return null;
  const full = input.match(/^(?:(\d{1,7})-)?(\d{1,3}):([0-5]\d):([0-5]\d)$/);
  if (full) {
    const [, d, h, m, s] = full;
    if ((limit && h.length !== 2) || ((limit || d !== undefined) && +h > 23)) return null;
    return ((Number(d || 0) * 24 + +h) * 60 + +m) * 60 + +s;
  }
  const short = !limit && input.match(/^([0-5]?\d):([0-5]\d)$/);
  return short ? Number(short[1]) * 60 + +short[2] : null;
}
function durationText(seconds) {
  if (seconds === null) return 'Not reported';
  const units = [[86400, 'd'], [3600, 'h'], [60, 'm'], [1, 's']];
  const chunks = [];
  for (const [size, unit] of units) {
    const count = Math.floor(seconds / size);
    if (count) chunks.push(count + unit);
    seconds %= size;
  }
  return chunks.join(' ') || '0s';
}
function runtimeAtReport(job, report) {
  const limit = durationSeconds(job.raw?.time_limit, true);
  const elapsed = durationSeconds(job.elapsed);
  const left = job.state === 'RUNNING' && limit > 0 && elapsed !== null && fresh(report) ? limit - elapsed : null;
  return {limit, elapsed, left};
}
function timeLimitHint(job, report) {
  const {left} = runtimeAtReport(job, report);
  if (left === null || left > 15 * 60) return '';
  const label = left <= 0 ? 'Limit reached' : `${durationText(left)} left`;
  return `<span class="job-limit" title="Slurm time limit at last report">${icon('clock')}<span class="sr-only">Slurm time limit at last report: </span>${label}</span>`;
}
function runtimeDetails(job, report) {
  const {limit, elapsed, left} = runtimeAtReport(job, report);
  const requested = job.raw.time_limit === 'UNLIMITED' ? 'Unlimited' : durationText(limit);
  const rows = detailItem('Requested time limit', requested)
    + detailItem('Elapsed', jobIsPending(job) ? 'Not started' : durationText(elapsed));
  if (left === null) return rows;
  if (left <= 0) return rows + detailItem('Time remaining', 'Limit reached');
  const end = report + left * 1000;
  return rows + detailItem('Time remaining at report', durationText(left)) + detailItem('Time limit reached at (est.)', clockText(end));
}
showJob = function(id) {
  if (liveState.mode === 'demo') return demoRender.job(id);
  openDialog(jobDetailMarkup(id), 'SLURM JOB · LIVE REPORTS', 'job', id);
};
function jobDetailMarkup(id) {
  const j = jobs.find(j => j.id === id);
  const slurmFresh = fresh(liveState.snapshot?.slurm?.receivedAt);
  if (!j) return `<h2 id="dialog-title">${slurmFresh ? 'Job no longer reported' : 'Current job status unavailable'}</h2><p class="dialog-subtitle" role="status">Job ${esc(id)}</p>`;
  const priority = pendingPriority(j);
  const freshNodes = slurmFresh ? nodes.filter(n => !n.isCloud && !n.stale && fresh(n.receivedAt)) : [];
  const allocatedDevices = freshNodes.flatMap(n => n.gpus.filter(g => g.allocationRecords.some(record => record.job?.id === j.id)).map(g => `${displayNodeName(n.id)} / GPU ${g.index}`));
  const allocatedCount = Number(j.raw.alloc_gpus);
  const mappedDevices = allocatedDevices.length && allocatedDevices.length < allocatedCount
    ? `${allocatedDevices.join(', ')} (${allocatedDevices.length} of ${allocatedCount} mapped)`
    : allocatedDevices.join(', ');
  const observed = freshNodes.flatMap(n => n.gpus.filter(g => !g.error && g.observedJobRecords.some(record => record.job?.id === j.id)).map(g => `${displayNodeName(n.id)} / GPU ${g.index}`));
  return `<h2 id="dialog-title" translate="no">${esc(j.name)}</h2><p class="dialog-subtitle" translate="no">Job ${esc(j.id)} · ${esc(displayUserName(j.user))}${slurmFresh ? '' : ' · Slurm data stale'}</p><dl class="detail-grid">${pendingReasonDetail(j)}${detailItem('State', stateLabels[j.state] || j.state)}${detailItem('Partition', j.partition)}${detailItem('Requested GPUs', j.gpus)}${detailItem('Slurm allocated GPUs', j.state === 'PENDING' ? 'Not allocated yet' : j.raw.alloc_gpus || 'Not reported')}${runtimeDetails(j, liveState.snapshot?.slurm?.receivedAt)}${j.state === 'PENDING' ? '' : detailItem('Assigned nodes', displayNodeList(j.target))}${priority ? detailItem('Slurm priority', priority) : ''}${j.state === 'PENDING' ? detailItem('Requested nodes', displayNodeList(requestedNodeList(j)) || 'Not specified') : ''}${detailItem('Requested CPUs', j.raw.req_cpus || 'Not reported')}${detailItem('Requested RAM', requestedRam(j.raw))}${detailItem('Allocated GPU devices', slurmFresh ? mappedDevices || (j.state === 'PENDING' ? 'Not allocated yet' : 'Device mapping unavailable') : 'Unavailable while Slurm data is stale')}${detailItem('GPUs with observed processes', slurmFresh ? observed.length ? `${observed.length} ${observed.length === 1 ? 'GPU' : 'GPUs'} · ${observed.join(', ')}` : 'No current process match' : 'Unavailable while Slurm data is stale')}${detailItem('Slurm report received at', clockText(liveState.snapshot?.slurm?.receivedAt))}</dl>`;
}
showDataInfo = function() {
  openDialog(`<h2 id="dialog-title">Collector connection</h2><p class="dialog-subtitle">Live reports from your node and Slurm collectors.</p><div class="dialog-copy"><p>Node reports arrive at <code>POST /api/report/node</code> and Slurm reports at <code>POST /api/report/slurm</code>, authenticated with the collectors' reporting token.</p><p>The dashboard updates every ${REFRESH_INTERVAL_TEXT} while this tab is visible. Background tabs pause updates and refresh on return. Reports older than 3 minutes are marked stale. Failed refreshes retain the last received reports with stale status. Missing metrics are shown as unavailable rather than zero. During a daily database limit, automatic retries are spaced up to 5 minutes apart; Refresh Now checks immediately, with at least 5 seconds between requests.</p><p>GPU owners come from Slurm device allocations and each node's verified device mapping. Cards show the allocated user and job even without GPU processes; utilization and VRAM remain measured values. When allocation information is unavailable, process matches are explicitly labeled as observed.</p><p>Standalone cloud nodes show GPU users and process counts independently of the lab Slurm queue.</p></div>`, 'DATA SOURCE');
};
render = function() {renderConnection(); renderNodes(); renderJobs(); renderLiveDialog();};
function scheduleSnapshotRefresh(at = liveState.nextAttemptAt, resume = false) {
  clearTimeout(refreshTimer);
  if (document.hidden || liveState.mode !== 'live') return;
  refreshTimer = setTimeout(() => loadSnapshot({resume}), Math.max(0, at - Date.now()));
}
// Wake only when a report changes state, even if the next request is minutes
// away or the current one is still in flight. This never starts another fetch.
function scheduleReportUpdate() {
  clearTimeout(reportTimer);
  if (document.hidden || liveState.mode !== 'live' || !liveState.snapshot) return;
  const now = serverNow();
  const changes = reportTimes(liveState.snapshot).map(at =>
    !liveState.error && now < at + DELAYED_MS ? at + DELAYED_MS : at + FRESHNESS_MS);
  const rules = currentRules();
  if (rules) changes.push(rules.collectedAt + FRESHNESS_MS);
  reportTransitionAt = Math.min(...changes.filter(at => at > now));
  if (Number.isFinite(reportTransitionAt)) reportTimer = setTimeout(updateReportAges, reportTransitionAt - now);
}
function updateReportAges() {
  if (document.hidden || liveState.mode !== 'live') return;
  scheduleReportUpdate();
  if (liveState.snapshot) normalizeSnapshot(liveState.snapshot);
  render();
}
function checkReportAges() {
  // After the computer sleeps, a suspended timer may be late even if the
  // active tab never became hidden.
  if (serverNow() >= reportTransitionAt) updateReportAges();
}
function retryDelay() {
  if (liveState.errorKind === 'incomplete') return REFRESH_INTERVAL_MS;
  if (liveState.errorKind === 'quota') {
    return Math.min(QUOTA_RETRY_MAX_MS, Math.max(QUOTA_RETRY_MIN_MS, liveState.retryAt - serverNow()));
  }
  return REQUEST_RETRIES_MS[Math.min(liveState.failureCount - 1, REQUEST_RETRIES_MS.length - 1)];
}
function validSnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.nodes) || (snapshot.history !== undefined && !Array.isArray(snapshot.history))) return false;
  if (!snapshot.nodes.every(report => report?.data && typeof report.data.server_name === 'string'
    && Array.isArray(report.data.gpus) && report.data.gpus.every(gpu => gpu && typeof gpu === 'object'
      && (gpu.processes === undefined || Array.isArray(gpu.processes) && gpu.processes.every(process => process && typeof process === 'object'))))) return false;
  if (snapshot.slurm === null || snapshot.slurm === undefined) return true;
  const data = snapshot.slurm.data;
  return !!data && Array.isArray(data.squeue) && Array.isArray(data.sinfo)
    && data.squeue.every(job => job && (typeof job.job_id === 'string' || typeof job.job_id === 'number')
      && ['name', 'user', 'job_state', 'partition', 'node_list_or_reason', 'reason'].every(key => job[key] === undefined || job[key] === null || typeof job[key] === 'string'))
    && data.sinfo.every(node => node && (typeof node.name === 'string' || typeof node.hostname === 'string')
      && (node.state === undefined || node.state === null || typeof node.state === 'string'));
}
function missingRecentReports(snapshot) {
  const previous = liveState.snapshot;
  if (!previous) return false;
  const recent = report => recentReport(report?.receivedAt);
  const reportedNodes = new Set(snapshot.nodes.map(report => report.data.server_name));
  return recent(previous.slurm) && !snapshot.slurm
    || previous.nodes.some(report => report.data.source_type !== 'cloud' && recent(report) && !reportedNodes.has(report.data.server_name));
}
async function loadSnapshot({force = false, resume = false} = {}) {
  if (document.hidden || liveState.loading || liveState.mode !== 'live') return;
  checkReportAges();
  const cooldownUntil = liveState.lastAttemptAt === null ? 0 : liveState.lastAttemptAt + MANUAL_COOLDOWN_MS;
  const allowedAt = Math.max(force || resume ? cooldownUntil : 0, !force && (!resume || liveState.error) ? liveState.nextAttemptAt : 0);
  if (Date.now() < allowedAt) {
    if (force) renderRefreshControl();
    else scheduleSnapshotRefresh(allowedAt, resume);
    return;
  }
  clearTimeout(refreshTimer);
  liveState.loading = true;
  liveState.lastAttemptAt = Date.now();
  if (liveState.error) renderConnection();
  else renderRefreshControl();
  const request = {controller: new AbortController(), paused: false};
  activeRequest = request;
  const timer = setTimeout(() => request.controller.abort(), 10000);
  try {
    const response = await fetch('/api/snapshot', {cache: 'no-store', signal: request.controller.signal});
    const snapshot = await response.json().catch(error => {if (error?.name === 'AbortError') throw error; return null;});
    if (request.paused) return;
    if (!response.ok) {
      if (response.status === 503 && snapshot?.error === 'storage_quota_exceeded') {
        const now = serverNow(), nextUtcDay = Math.floor(now / 86400000) * 86400000 + 86400000;
        const retryAt = Number.isFinite(snapshot.retry_at) && snapshot.retry_at > now && snapshot.retry_at <= now + 2 * 86400000 ? snapshot.retry_at : nextUtcDay;
        throw Object.assign(new Error(), {publicMessage: `Daily database limit reached. Resets ${clockText(retryAt)}.`, kind: 'quota', retryAt});
      }
      throw Object.assign(new Error(), {publicMessage: response.status === 401 ? 'Authentication required.' : `Unable to refresh. Server returned ${response.status}.`});
    }
    if (!validSnapshot(snapshot)) throw Object.assign(new Error(), {publicMessage: 'Unable to refresh. Unexpected server response.'});
    if (Number.isFinite(snapshot.serverTime)) liveState.clockOffset = snapshot.serverTime - Date.now();
    // A restarted receiver may briefly have only some collector reports. Keep
    // the previous view marked stale until they arrive, bounded by freshness.
    if (missingRecentReports(snapshot)) throw Object.assign(new Error(), {publicMessage: 'Waiting for fresh collector reports.', kind: 'incomplete'});
    if (liveState.mode !== 'live') return;
    liveState.error = null;
    liveState.errorKind = null;
    liveState.retryAt = null;
    normalizeSnapshot(snapshot);
    liveState.snapshot = snapshot;
    liveState.lastRead = Date.now();
    liveState.failureCount = 0;
    liveState.nextAttemptAt = Date.now() + REFRESH_INTERVAL_MS;
  } catch (error) {
    if (liveState.mode === 'live' && !request.paused) {
      liveState.error = error?.name === 'AbortError' ? 'No response within 10 seconds.' : error?.publicMessage || 'Unable to refresh. Please check your connection and try again.';
      liveState.errorKind = ['quota', 'incomplete'].includes(error?.kind) ? error.kind : 'request';
      liveState.retryAt = error?.kind === 'quota' ? error.retryAt : null;
      liveState.failureCount = liveState.errorKind === 'request' ? liveState.failureCount + 1 : 0;
      liveState.nextAttemptAt = Date.now() + retryDelay();
      // Re-evaluate each source using its own report time, never the poll time.
      if (liveState.snapshot) normalizeSnapshot(liveState.snapshot);
      else {nodes = []; jobs = []; partitionMeta = {};}
    }
  } finally {
    clearTimeout(timer);
    if (activeRequest === request) activeRequest = null;
    liveState.loading = false;
    if (liveState.mode === 'live') {
      if (!document.hidden) {
        scheduleReportUpdate();
        render();
      }
      if (request.paused && !document.hidden) loadSnapshot({resume: true});
      else scheduleSnapshotRefresh();
    }
  }
}
$('#prev-page').onclick = () => {liveState.page = Math.max(1, liveState.page - 1); renderJobs();};
$('#next-page').onclick = () => {liveState.page++; renderJobs();};
nodes = []; jobs = []; partitionMeta = {};
render(); loadSnapshot();
window.addEventListener('pageshow', checkReportAges);
window.addEventListener('focus', checkReportAges);
document.addEventListener('visibilitychange', () => {
  clearTimeout(reportTimer);
  clearTimeout(refreshTimer);
  clearTimeout(refreshControlTimer);
  if (document.hidden) {
    if (activeRequest) {activeRequest.paused = true; activeRequest.controller.abort();}
    return;
  }
  updateReportAges();
  loadSnapshot({resume: true});
});
