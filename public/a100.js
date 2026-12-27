(() => {
  'use strict';
  const POLL_MS = 30_000;
  const STALE_MS = 180_000;
  const STORAGE_STALE_MS = 600_000;
  const COOLDOWN_MS = 5_000;
  const MAX_BACKOFF_MS = 300_000;
  const errors = Object.freeze({
    jobs_unavailable:'The job list could not be updated.',
    pods_unavailable:'Pod status could not be updated.',
    gpu_metrics_unavailable:'Some GPU activity measurements are unavailable.',
    collection_timeout:'The collector did not finish in time.',
    collection_failed:'The collector could not complete this report.'
  });
  const reasons = new Map([
    ['ContainerCreating', 'A container is starting.'],
    ['PodInitializing', 'The pod is initializing.'],
    ['CrashLoopBackOff', 'A container keeps stopping. Kubernetes will retry.'],
    ['ErrImagePull', 'Kubernetes could not download a container image.'],
    ['ImagePullBackOff', 'Kubernetes will retry the image download.'],
    ['CreateContainerConfigError', 'A container could not start with its current configuration.'],
    ['OOMKilled', 'A container was stopped because it ran out of memory.']
  ]);
  const $ = selector => document.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const numberFormat = new Intl.NumberFormat('en-US', {maximumFractionDigits:1});
  const numericText = value => number(value) === null ? '—' : numberFormat.format(value);
  const ownerName = owner => displayUserName(owner) || 'User unavailable';
  const clockOptions = {timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false};
  const kstTime = new Intl.DateTimeFormat('en-GB', clockOptions);
  const kstClock = new Intl.DateTimeFormat('en-GB', {...clockOptions,day:'2-digit',month:'short'});
  const dateValue = value => typeof value === 'string' ? Date.parse(value) : typeof value === 'number' && Number.isFinite(value) ? value : NaN;
  const state = {snapshot:null, loading:false, error:'', failures:0, lastAttempt:0, offset:0, owner:'', search:'', dialogId:null};
  let pollTimer, cooldownTimer, freshnessTimer, previousFreshness = '', nextPollAt = 0;
  const now = () => Date.now() + state.offset;
  const report = () => state.snapshot?.report ?? null;
  // Keep old or overlapping deployments from restoring non-running jobs.
  const allJobs = () => Array.isArray(report()?.jobs) ? report().jobs.filter(job => job?.status === 'Running') : [];
  const fresh = (at, limit = STALE_MS) => {
    const age = now() - dateValue(at);
    return age > -60_000 && age <= limit;
  };
  const reportStale = () => !!report() && (state.snapshot.stale || !fresh(report().collected_at) || !fresh(state.snapshot.received_at));
  const jobsFresh = () => !!report() && !reportStale() && fresh(report().jobs_collected_at) && !report().errors?.some(code => ['jobs_unavailable','pods_unavailable'].includes(code));
  const unitCount = (value, singular, plural = `${singular}s`) => number(value) === null ? `${singular} request unavailable` : `${numericText(value)} ${value === 1 ? singular : plural}`;
  function timestamp(at, includeDate = true) {
    const value = dateValue(at);
    if (!Number.isFinite(value)) return 'Not reported';
    return (includeDate ? kstClock : kstTime).format(value) + ' KST';
  }
  function jobTime(job) {
    const start = dateValue(job.started_at);
    if (Number.isFinite(start)) {
      const end = jobsFresh() ? now() : dateValue(report()?.jobs_collected_at);
      if (Number.isFinite(end) && end >= start) return ['Runtime', duration(Math.floor((end - start) / 60_000))];
    }
    // Kweb rounds Pod age down to whole hours after one day. It is not Job runtime.
    const ages = (job.pods || []).map(pod => pod.age_minutes);
    if (ages.length && ages.every(age => Number.isInteger(age) && age >= 0)) {
      const minutes = Math.max(...ages);
      return [ages.length === 1 ? 'Pod age' : 'Oldest Pod age', minutes < 1440 ? duration(minutes)
        : `${Math.floor(minutes / 1440)}d ${Math.floor(minutes / 60) % 24}h`];
    }
    return ['Runtime', 'unavailable'];
  }
  function duration(minutes) {
    if (minutes < 1) return '< 1m';
    return `${minutes >= 1440 ? `${Math.floor(minutes / 1440)}d ` : ''}${minutes >= 60 ? `${Math.floor(minutes / 60) % 24}h ` : ''}${minutes % 60}m`;
  }
  function byteText(value) {
    if (number(value) === null) return '—';
    return value >= 1024 ** 4 ? `${numericText(value / 1024 ** 4)} TiB` : `${numericText(value / 1024 ** 3)} GiB`;
  }
  function percentage(value) {
    return number(value) !== null && value <= 100 ? `${Math.round(value)}%` : '—';
  }
  function meter(label, value, storage = false) {
    const valid = number(value) !== null && value <= 100;
    let fill = '';
    if (valid) {
      const blend = (start, end) => Math.max(0, Math.min(1, (value - start) / (end - start)));
      const hue = 140 - 108 * blend(25,35) - 32 * blend(65,75);
      fill = `<span style="width:${value}%;--a100-hue:${hue}"></span>`;
    }
    return `<span class="a100-meter${storage ? ' a100-storage-meter' : ''}"${valid ? ` role="meter" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}"` : ' aria-hidden="true"'}>${fill}</span>`;
  }
  function renderSummary() {
    const data = report();
    const summary = $('#a100-summary');
    summary.hidden = !data;
    if (!data) {
      summary.innerHTML = '';
      return;
    }
    const {quota,storage} = data;
    const quotaError = quota?.error || data.errors?.includes('quota_unavailable');
    const quotaStale = reportStale() || (quota?.collected_at && !fresh(quota.collected_at));
    const quotaValid = !quotaError && !quotaStale && quota?.collected_at && number(quota.gpu_used) !== null && number(quota.gpu_limit) !== null;
    const remaining = quotaValid ? Math.max(0, quota.gpu_limit - quota.gpu_used) : null;
    const quotaNote = quotaValid ? 'Free GPUs across the cluster may differ.'
      : quotaStale && !quotaError ? 'Lab quota data is stale.' : 'Lab quota is unavailable.';
    const storageError = storage?.error || data.errors?.includes('storage_unavailable');
    const storageValid = !!storage && !storageError && !reportStale() && fresh(storage.collected_at, STORAGE_STALE_MS) && number(storage.used_bytes) !== null && number(storage.limit_bytes) !== null && storage.limit_bytes > 0;
    const storagePercent = storageValid ? storage.used_bytes / storage.limit_bytes * 100 : null;
    const storageNote = storageValid ? `Lab-wide GPFS quota · measured ${timestamp(storage.collected_at, false)}` : storageError ? 'Storage usage is unavailable.' : 'Storage usage is stale or not reported.';
    summary.innerHTML = `<div class="a100-summary-card">
      <div class="a100-summary-title"><span>Lab GPU quota</span><span class="a100-summary-value">${numericText(remaining)} <span class="a100-denominator">remaining</span></span></div>
      <div class="a100-storage-line"><span>Requested / limit</span><span>${quotaValid ? `${numericText(quota.gpu_used)} / ${numericText(quota.gpu_limit)}` : '— / —'}</span></div>
      <p class="a100-summary-note">${esc(quotaNote)}</p>
    </div>
    <div class="a100-summary-card">
      <div class="a100-summary-title"><span>Shared storage</span><span class="a100-summary-value">${storageValid ? numericText(storagePercent) : '—'}<span class="a100-denominator">${storageValid ? '%' : ''}</span></span></div>
      <div class="a100-storage-line"><span>Used / quota</span><span>${storageValid ? `${byteText(storage.used_bytes)} / ${byteText(storage.limit_bytes)}` : '— / —'}</span></div>
      ${meter('Shared storage usage',storagePercent === null ? null : Math.min(100,storagePercent),true)}
      <p class="a100-summary-note">${esc(storageNote)}</p>
    </div>`;
  }
  function renderConnection() {
    const data = report();
    const messages = [];
    const status = $('#a100-connection');
    const stamp = $('#a100-timestamp');
    // The API also marks an empty snapshot stale. Only an actual report can age.
    const empty = !data && !state.error && !!state.snapshot;
    status.dataset.state = state.error ? 'error' : data ? 'report' : empty ? 'empty' : 'loading';
    if (state.error) messages.push(state.error + (data ? ' Showing the last received report.' : ' Live data is unavailable.'));
    if (!data && !state.error) messages.push(empty ? 'No current report · Available during rental periods' : 'Checking for an AIGS report…');
    if (reportStale()) messages.push('The AIGS report is stale. Current GPU activity is unavailable.');
    if (data && !jobsFresh() && !reportStale()) messages.push('Job status is stale or unavailable. Listed jobs may have changed.');
    for (const code of new Set(data?.errors || [])) {
      // Quota and storage errors already appear next to their unavailable values.
      if (code !== 'quota_unavailable' && code !== 'storage_unavailable') messages.push(errors[code] || 'Part of the report is unavailable.');
    }
    const message = [...new Set(messages)].join(' ');
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
    if (data) stamp.textContent = timestamp(data.collected_at);
    else if (empty) stamp.textContent = `Checked ${timestamp(state.snapshot.server_time ?? state.lastAttempt, false)}`;
    else stamp.textContent = state.error ? 'Check failed' : 'Checking…';
    stamp.title = data ? `Collected at ${timestamp(data.collected_at)} · received at ${timestamp(state.snapshot.received_at)}` : state.error || message;
  }
  let ownerOptions = '';
  function renderOwners() {
    const users = [...new Set(allJobs().map(job => job.owner).filter(Boolean))];
    if (state.owner && !users.includes(state.owner)) users.push(state.owner);
    users.sort((a,b) => ownerName(a).localeCompare(ownerName(b),'ko'));
    const select = $('#a100-owner');
    const html = '<option value="">All users</option>' + users.map(user => `<option translate="no" value="${esc(user)}">${esc(ownerName(user))}</option>`).join('');
    if (html !== ownerOptions) {
      select.innerHTML = html;
      ownerOptions = html;
    }
    if (select.value !== state.owner) select.value = state.owner;
  }
  function matches(job) {
    return (!state.owner || state.owner === job.owner) && (!state.search || [job.name,job.owner,ownerName(job.owner),job.status].some(value => String(value || '').toLocaleLowerCase().includes(state.search)));
  }
  function gpuMarkup(gpu, index, count, job) {
    const usable = jobsFresh() && fresh(gpu.collected_at);
    const util = usable && number(gpu.utilization_pct) !== null && gpu.utilization_pct <= 100 ? gpu.utilization_pct : null;
    const memoryValid = usable && number(gpu.memory_used_mib) !== null && number(gpu.memory_total_mib) !== null && gpu.memory_total_mib > 0 && gpu.memory_used_mib <= gpu.memory_total_mib;
    const memoryPercent = memoryValid ? gpu.memory_used_mib / gpu.memory_total_mib * 100 : null;
    const model = typeof gpu.name === 'string' ? gpu.name.replace(/\b(?:NVIDIA|NVL|Blackwell)\b/gi,'').trim() : '';
    const ordinal = count > 1 ? `GPU ${index + 1} of ${count}` : '';
    const label = [ordinal,model].filter(Boolean).join(' · ');
    const meterName = `${job.name} ${ordinal || 'GPU'}`;
    const unavailable = !usable ? 'GPU measurement is stale or unavailable.' : util === null || !memoryValid ? 'Some GPU measurements are unavailable.' : '';
    return `<div class="a100-gpu">${label ? `<p class="a100-gpu-label">${esc(label)}</p>` : ''}<div class="a100-gpu-metrics"><span translate="no">UTIL</span>${meter(`${meterName} utilization`,util)}<span class="a100-metric-value">${percentage(util)}</span><span translate="no">VRAM</span>${meter(`${meterName} memory usage`,memoryPercent)}<span class="a100-metric-value">${percentage(memoryPercent)}</span><span class="a100-memory">${memoryValid ? `(${numericText(gpu.memory_used_mib / 1024)} / ${numericText(gpu.memory_total_mib / 1024)} GiB)` : 'Memory unavailable'}</span></div>${unavailable ? `<p class="a100-metrics-note a100-warning">${esc(unavailable)}</p>` : ''}</div>`;
  }
  function jobMarkup(job) {
    const gpus = Array.isArray(job.gpus) ? job.gpus : [];
    const [label, time] = jobTime(job);
    const timeText = label === 'Runtime' && time !== 'unavailable' ? time : `${label} ${time}`;
    const gpuRequest = number(job.requested_gpus);
    const noMetrics = gpuRequest === 0 ? 'No GPUs requested.' : 'GPU activity is unavailable.';
    const restarts = (job.pods || []).reduce((sum,pod) => sum + (number(pod.restarts) ?? 0),0);
    const partial = gpuRequest !== null && gpuRequest > gpus.length && gpus.length > 0;
    const measurementTimes = job.metrics_error ? gpus.map(gpu => dateValue(gpu.collected_at)).filter(Number.isFinite) : [];
    const lastMeasurement = measurementTimes.length ? timestamp(Math.min(...measurementTimes),false) : 'unknown time';
    return `<article class="a100-job-card"><div class="a100-job-top"><span class="a100-job-owner" translate="no" title="${esc(ownerName(job.owner))}">${esc(ownerName(job.owner))}</span></div><button type="button" class="a100-job-name" translate="no" data-a100-job="${esc(job.id)}" aria-label="${esc(job.name)}, job details">${esc(job.name || 'Unnamed job')}</button><div class="a100-job-meta"><span>${gpuRequest === null ? 'GPU request unavailable' : `${esc(unitCount(gpuRequest,'GPU'))} requested`}</span><span>${esc(timeText)}</span></div>${job.reason ? `<p class="a100-job-reason a100-warning">${esc(reasons.get(job.reason) || job.reason)}</p>` : ''}<div class="a100-gpu-list">${gpus.length ? gpus.map((gpu,index) => gpuMarkup(gpu,index,gpus.length,job)).join('') : `<p class="a100-metrics-note">${esc(noMetrics)}</p>`}</div>${partial ? `<p class="a100-metrics-note a100-warning">Measurements received for ${gpus.length} of ${numericText(gpuRequest)} requested GPUs.</p>` : ''}${job.metrics_error && gpus.length ? `<p class="a100-metrics-note a100-warning">Last measurement: ${esc(lastMeasurement)}. The latest collection was incomplete.</p>` : ''}${restarts ? `<p class="a100-metrics-note">${restarts} container ${restarts === 1 ? 'restart' : 'restarts'}</p>` : ''}</article>`;
  }
  function renderJobs() {
    const section = $('.a100-jobs');
    section.hidden = !report();
    if (section.hidden) {
      $('#a100-active-count').textContent = '—';
      $('#a100-job-cards').innerHTML = '';
      return;
    }
    const focus = window.dashboardMotion?.captureFocus?.($('#a100-job-cards'));
    const jobs = allJobs();
    const visible = jobs.filter(matches).sort((a,b) => String(a.name).localeCompare(String(b.name)));
    const current = jobsFresh(), filtered = state.owner || state.search;
    $('#a100-active-count').textContent = !current ? '—' : filtered ? `${visible.length} / ${jobs.length}` : String(jobs.length);
    const empty = !current ? 'The current job list is unavailable.' : filtered ? 'No matching running jobs.' : 'No running jobs in the latest report.';
    $('#a100-job-cards').innerHTML = visible.length ? visible.map(jobMarkup).join('') : `<p class="a100-empty">${empty}</p>`;
    window.dashboardMotion?.restoreFocus?.(focus);
  }
  const detail = (label,value) => `<div><dt>${esc(label)}</dt><dd>${esc(value ?? 'Not reported')}</dd></div>`;
  function renderDialog() {
    const job = allJobs().find(item => item.id === state.dialogId);
    if (!job) {
      $('#a100-dialog-content').innerHTML = jobsFresh()
        ? '<h2 id="a100-dialog-title">Job no longer reported</h2><p class="dialog-subtitle">This job is no longer in the latest running-job report.</p>'
        : '<h2 id="a100-dialog-title">Job status unavailable</h2><p class="dialog-subtitle">The current job list is unavailable.</p>';
      return;
    }
    const pods = Array.isArray(job.pods) ? job.pods : [];
    $('#a100-dialog-content').innerHTML = `<h2 id="a100-dialog-title" translate="no">${esc(job.name || 'Unnamed job')}</h2><p class="dialog-subtitle"><span translate="no">${esc(ownerName(job.owner))}</span> · ${esc(job.status)}</p><dl class="detail-grid">${detail('Requested GPUs',numericText(job.requested_gpus))}${detail('Requested CPU',number(job.cpu_requested) === null ? 'Not reported' : `${numericText(job.cpu_requested)} cores`)}${detail('Requested RAM',number(job.ram_requested_bytes) === null ? 'Not reported' : byteText(job.ram_requested_bytes))}${detail(...jobTime(job))}${detail('Created',timestamp(job.created_at))}${detail('Started',timestamp(job.started_at))}${detail('Node',job.node || 'Not assigned')}${job.reason ? detail('Reason',job.reason) : ''}</dl>${!jobsFresh() ? '<p class="dialog-note">Job status is stale or unavailable. These are the last reported details.</p>' : ''}<div class="a100-dialog-pods">${pods.length ? pods.map(pod => `<div class="a100-dialog-pod" translate="no">${esc(pod.name)}<span translate="yes">${esc(pod.phase || 'Unknown')} · ${number(pod.restarts) === null ? 'Restarts not reported' : `${numericText(pod.restarts)} restarts`}</span></div>`).join('') : '<p>No Pods reported for this job yet.</p>'}</div>`;
  }
  function render() {
    renderConnection();
    renderSummary();
    renderOwners();
    renderJobs();
    if ($('#a100-dialog').open) renderDialog();
    previousFreshness = freshnessKey();
  }
  function freshnessKey() {
    const data = report();
    return data ? JSON.stringify([reportStale(),jobsFresh(),fresh(data.quota?.collected_at),fresh(data.storage?.collected_at,STORAGE_STALE_MS),...allJobs().flatMap(job => (job.gpus || []).map(gpu => fresh(gpu.collected_at)))]) : '';
  }
  function watchFreshness() {
    clearInterval(freshnessTimer);
    if (document.hidden) return;
    freshnessTimer = setInterval(() => {
      const key = freshnessKey();
      if (key === previousFreshness) return;
      previousFreshness = key;
      renderConnection();
      renderSummary();
      renderJobs();
      if ($('#a100-dialog').open) renderDialog();
    },15_000);
  }
  function renderRefresh() {
    clearTimeout(cooldownTimer);
    const remaining = Math.max(0,state.lastAttempt + COOLDOWN_MS - Date.now());
    $('#a100-refresh').disabled = state.loading || remaining > 0;
    $('#a100-refresh .refresh-label').textContent = state.loading ? 'Refreshing…' : 'Refresh Now';
    $('#a100-refresh').title = state.loading ? 'A refresh is in progress.' : remaining > 0
      ? 'Please wait 5 seconds between refreshes.' : 'Fetch the latest report. Automatically refreshes every 30 seconds.';
    if (!document.hidden && !state.loading && remaining > 0) cooldownTimer = setTimeout(renderRefresh,remaining);
  }
  function schedule() {
    clearTimeout(pollTimer);
    if (!document.hidden && !state.loading) pollTimer = setTimeout(loadSnapshot,Math.max(0,nextPollAt - Date.now()));
  }
  async function loadSnapshot() {
    if (state.loading || document.hidden || Date.now() - state.lastAttempt < COOLDOWN_MS) return;
    clearTimeout(pollTimer);
    state.loading = true;
    state.lastAttempt = Date.now();
    renderRefresh();
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(),15_000);
    try {
      const response = await fetch('/api/a100/snapshot',{signal:abort.signal,headers:{Accept:'application/json'},cache:'no-store'});
      if (!response.ok) throw new Error(`The report service returned HTTP ${response.status}.`);
      const snapshot = await response.json();
      if (!snapshot || typeof snapshot !== 'object' || !Object.hasOwn(snapshot,'report') ||
        (snapshot.report !== null && (snapshot.report.schema_version !== 1 || !Array.isArray(snapshot.report.jobs) ||
          !Array.isArray(snapshot.report.errors ?? [])))) throw new Error('The report service returned an invalid response.');
      state.snapshot = snapshot;
      const serverTime = dateValue(snapshot.server_time);
      state.offset = Number.isFinite(serverTime) ? serverTime - Date.now() : 0;
      state.error = '';
      state.failures = 0;
    } catch (error) {
      state.error = error.name === 'AbortError' ? 'The report service timed out.' : error instanceof TypeError ? 'Could not reach the report service.' : error.message || 'Could not load the report.';
      state.failures += 1;
    } finally {
      clearTimeout(timeout);
      state.loading = false;
      nextPollAt = Date.now() + Math.min(MAX_BACKOFF_MS,POLL_MS * 2 ** Math.min(state.failures,4));
      if (!document.hidden) {
        render();
        renderRefresh();
      }
      schedule();
    }
  }
  $('#a100-refresh').addEventListener('click',loadSnapshot);
  $('#a100-owner').addEventListener('change',event => {state.owner = event.target.value;renderJobs();});
  const search = $('#a100-search');
  let composing = false;
  function applySearch(event) {
    if (composing || event.isComposing) return;
    const value = event.target.value.trim().toLocaleLowerCase();
    if (state.search === value) return;
    state.search = value;
    renderJobs();
  }
  search.addEventListener('compositionstart', () => { composing = true; });
  search.addEventListener('compositionend', event => { composing = false; applySearch(event); });
  search.addEventListener('input',applySearch);
  $('#main').addEventListener('click',event => {
    const button = event.target.closest('[data-a100-job]');
    if (!button) return;
    state.dialogId = button.dataset.a100Job;
    renderDialog();
    window.dashboardMotion.openDialog($('#a100-dialog'));
  });
  document.addEventListener('visibilitychange',() => {
    clearTimeout(pollTimer);
    clearTimeout(cooldownTimer);
    watchFreshness();
    if (!document.hidden) {
      render();
      renderRefresh();
      schedule();
    }
  });
  render();
  watchFreshness();
  loadSnapshot();
})();
