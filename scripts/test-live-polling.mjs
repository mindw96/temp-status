import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source = await Promise.all(['lab-users.js', 'app.js', 'gpu-jobs.js', 'live.js', 'storage.js'].map(name =>
  readFile(new URL(`../public/${name}`, import.meta.url), 'utf8')));
const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
assert.match(page, /href="\/polling\.css"/);
assert.doesNotMatch(page, /class="sample-note"|class="node-key"|id="sample-details"|Slurm snapshot/);
assert.equal([...page.matchAll(/id="retry-live"/g)].length, 1);
assert.doesNotMatch(page, /id="nodes-title"|id="node-count"|Cluster overview/);
assert.match(page, /id="page-title"><span class="modern-title">NLP Lab\. Server Status<\/span>/);
assert.match(page, /class="heading-controls"><span class="snapshot">[\s\S]*?id="retry-live"[^>]*><svg[^>]*class="refresh-icon"[\s\S]*?<span class="refresh-label">Refresh Now<\/span><\/button><button[^>]*id="theme-toggle"/);
const flush = async () => {for (let i = 0; i < 12; i++) await Promise.resolve();};

// Run the actual browser scripts against a small DOM and controllable browser
// clock. No network, wall-clock sleep, or external browser dependency is needed.
function browser({hidden = false, holdRequest = false} = {}) {
  let now = Date.parse('2026-09-22T10:00:00Z'), timerId = 0;
  const timers = new Map(), elements = new Map(), listeners = new Map(), requests = [], responses = [];
  const element = selector => {
    assert.ok(!['.sample-note', '.node-key', '#sample-details', '#node-count', '.table-footer>span:last-child'].includes(selector),
      `Removed status UI must not be accessed: ${selector}`);
    if (!elements.has(selector)) elements.set(selector, {
      innerHTML: '', textContent: '', disabled: false, hidden: false, dataset: {}, addEventListener() {}, showModal() {},
      classList: {
        names: new Set(),
        toggle(name, on) {if (on) this.names.add(name); else this.names.delete(name);},
        contains(name) {return this.names.has(name);}
      }, setAttribute() {}
    });
    return elements.get(selector);
  };
  class BrowserDate extends Date {static now() {return now;}}
  const snapshot = () => ({
    nodes: [{receivedAt: now, data: {server_name: 'devbox', gpus: [
      {id: 0, gpu_utilization: 40, vram_total_mb: 1024, vram_total_used_mb: 256,
        processes: [{pid: 1, slurm_job_id: '1', username: 'lab-user'}]}
    ]}}],
    slurm: {receivedAt: now, data: {sinfo: [{name: 'devbox', state: 'MIXED'}],
      squeue: [{job_id: '1', name: 'Training', user: 'lab-user', job_state: 'RUNNING'}]}}
  });
  const document = {
    hidden, querySelector: element, querySelectorAll: () => [],
    addEventListener(name, callback) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(callback);
    }
  };
  const context = vm.createContext({
    structuredClone, Date: BrowserDate, Intl, AbortController, document,
    window: Object.assign(new EventTarget(), {dashboardMotion: {openDialog(dialog) {dialog.showModal();}}}),
    setTimeout(callback, delay) {timers.set(++timerId, {at: now + delay, callback}); return timerId;},
    clearTimeout(id) {timers.delete(id);},
    fetch: async (url, options) => {
      const request = {at: now, signal: options.signal};
      requests.push(request);
      if (holdRequest) {
        holdRequest = false;
        return await new Promise((resolve, reject) => {
          request.resolve = resolve;
          options.signal.addEventListener('abort', () => reject(Object.assign(new Error(), {name: 'AbortError'})));
        });
      }
      const response = responses.length ? responses.shift() : {status: 200, body: snapshot()};
      if (response.networkError) throw new TypeError('Network unavailable');
      return {ok: response.status >= 200 && response.status < 300, status: response.status,
        json: async () => {if (response.invalidJSON) throw new SyntaxError('Malformed JSON'); return response.body;}};
    }
  });
  for (const script of source) vm.runInContext(script, context);
  return {
    requests, responses, element, snapshot, timers,
    state: () => vm.runInContext('({...liveState})', context),
    evaluate: code => vm.runInContext(code, context),
    wakeAfter(milliseconds) {
      now += milliseconds;
      context.window.dispatchEvent(new Event('focus'));
    },
    async visibility(value) {
      document.hidden = value;
      for (const listener of listeners.get('visibilitychange') || []) listener();
      await flush();
    },
    async advance(milliseconds) {
      const end = now + milliseconds;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, timer] = due;
        now = timer.at; timers.delete(id); timer.callback(); await flush();
      }
      now = end; await flush();
    }
  };
}

// A background-loaded page performs no request and runs no polling timers.
const hidden = browser({hidden: true});
await flush();
assert.equal(hidden.requests.length, 0);
assert.equal(hidden.timers.size, 0);
assert.equal(hidden.element('#connection-status').hidden, true);
assert.match(hidden.element('.snapshot').innerHTML, /Loading…/);
assert.match(hidden.element('#job-rows').innerHTML, /Loading…/);
const skeleton = hidden.element('#node-grid').innerHTML;
assert.doesNotMatch(skeleton, /<button|data-job=|data-node=|Waiting for/);
assert.deepEqual(skeleton.split('loading-node" aria-hidden="true"').slice(1).map(card => card.split('loading-gpu').length - 1), [8, 8, 4, 8]);
await hidden.advance(600000);
assert.equal(hidden.requests.length, 0);
await hidden.visibility(false);
assert.equal(hidden.requests.length, 1);
assert.equal(hidden.state().error, null);
assert.doesNotMatch(hidden.element('#node-grid').innerHTML, /loading-node/);

// Visible pages use the 15-second cadence. Hidden pages cancel both network and
// cooldown timers, and a healthy return refreshes without waiting for that cadence.
const healthy = browser();
await flush();
assert.equal(healthy.requests.length, 1);
assert.equal(healthy.element('#connection-status').hidden, true);
assert.equal(healthy.element('#connection-status').textContent, '');
assert.equal(healthy.element('#retry-live .refresh-label').textContent, 'Refresh Now');
assert.equal(healthy.element('#retry-live').disabled, true);
await healthy.advance(4000);
assert.equal(healthy.element('#retry-live .refresh-label').textContent, 'Refresh Now');
assert.equal(healthy.element('#retry-live').disabled, true);
await healthy.element('#retry-live').onclick();
assert.equal(healthy.requests.length, 1);
await healthy.advance(1000);
assert.equal(healthy.element('#retry-live .refresh-label').textContent, 'Refresh Now');
assert.equal(healthy.element('#retry-live').disabled, false);
assert.match(healthy.element('#retry-live').title, /every 15 seconds/);
await healthy.advance(9999);
assert.equal(healthy.requests.length, 1);
await healthy.advance(1);
assert.equal(healthy.requests.length, 2);
await healthy.visibility(true);
assert.equal(healthy.timers.size, 0);
await healthy.advance(60000);
assert.equal(healthy.requests.length, 2);
await healthy.visibility(false);
assert.equal(healthy.requests.length, 3);
await healthy.visibility(true);
await healthy.advance(1000);
await healthy.visibility(false);
assert.equal(healthy.requests.length, 3);
await healthy.advance(3999);
assert.equal(healthy.requests.length, 3);
await healthy.advance(1);
assert.equal(healthy.requests.length, 4);

// Manual refresh bypasses normal polling, but even repeated programmatic clicks
// cannot issue requests less than 5 seconds apart.
await healthy.element('#retry-live').onclick();
assert.equal(healthy.requests.length, 4);
await healthy.advance(5000);
await healthy.element('#retry-live').onclick(); await flush();
assert.equal(healthy.requests.length, 5);
assert.equal(healthy.requests.at(-1).at - healthy.requests.at(-2).at, 5000);

// Hiding during an in-flight read aborts it without converting a deliberate
// pause into a network error or retry penalty. Returning resumes safely.
const inFlight = browser({holdRequest: true});
await flush();
assert.equal(inFlight.state().loading, true);
assert.equal(inFlight.element('#retry-live .refresh-label').textContent, 'Refreshing…');
assert.equal(inFlight.element('#retry-live').disabled, true);
await inFlight.visibility(true);
assert.equal(inFlight.requests[0].signal.aborted, true);
assert.equal(inFlight.state().loading, false);
assert.equal(inFlight.state().error, null);
assert.equal(inFlight.state().failureCount, 0);
assert.equal(inFlight.timers.size, 0);
await inFlight.advance(5000);
await inFlight.visibility(false);
assert.equal(inFlight.requests.length, 2);
assert.equal(inFlight.state().snapshot.nodes.length, 1);

// A tab can become visible before the aborted fetch has settled. Its completion
// must still resume exactly once instead of losing the visibility event.
const rapidReturn = browser({holdRequest: true});
await flush(); await rapidReturn.advance(5000);
await Promise.all([rapidReturn.visibility(true), rapidReturn.visibility(false)]);
await flush();
assert.equal(rapidReturn.requests.length, 2);
assert.equal(rapidReturn.state().error, null);
assert.equal(rapidReturn.state().loading, false);

// Quota and request backoff survive visibility changes; explicit manual refresh
// can recover immediately once its 5-second cooldown has elapsed.
const failures = browser();
await flush(); await failures.advance(5000);
failures.responses.push({status: 503, body: {error: 'storage_quota_exceeded', retry_at: Date.parse('2026-09-23T00:00:00Z')}});
await failures.element('#retry-live').onclick(); await flush();
assert.equal(failures.state().errorKind, 'quota');
assert.match(failures.state().error, /09:00:00 KST/);
assert.equal(failures.element('#connection-status').hidden, false);
assert.match(failures.element('#connection-status').textContent, /Last known data · Last received .*19:00:00 KST.*Next retry 19:05:05 KST/);
assert.match(failures.element('#node-grid').innerHTML, /Last known · 19:00:00 KST/);
assert.equal(failures.element('#node-grid').classList.contains('is-last-known'), true);
assert.equal(failures.element('#job-rows').classList.contains('is-last-known'), true);
assert.equal(failures.evaluate('nodes[0].stale'), true);
assert.equal(failures.evaluate('lastKnown(nodes[0].receivedAt) && !fresh(nodes[0].receivedAt)'), true);
assert.equal(failures.state().snapshot.nodes.length, 1);
assert.equal(failures.state().nextAttemptAt - failures.requests.at(-1).at, 300000);
await failures.visibility(true); await failures.advance(60000); await failures.visibility(false);
assert.equal(failures.requests.length, 2);
await failures.element('#retry-live').onclick(); await flush();
assert.equal(failures.requests.length, 3);
assert.equal(failures.state().error, null);
assert.equal(failures.state().failureCount, 0);
assert.equal(failures.evaluate('nodes[0].stale'), false);
assert.equal(failures.element('#node-grid').classList.contains('is-last-known'), false);
assert.equal(failures.element('#job-rows').classList.contains('is-last-known'), false);
assert.equal(failures.element('#connection-status').hidden, true);
assert.equal(failures.element('#connection-status').textContent, '');
for (const [expectedDelay, response] of [
  [15000, {status: 503, body: {error: 'storage_unavailable'}}],
  [30000, {status: 200, invalidJSON: true}],
  [60000, {networkError: true}],
  [120000, {networkError: true}],
  [300000, {networkError: true}],
  [300000, {networkError: true}]
]) {
  await failures.advance(5000); failures.responses.push(response);
  await failures.element('#retry-live').onclick(); await flush();
  assert.equal(failures.state().nextAttemptAt - failures.requests.at(-1).at, expectedDelay);
  assert.equal(failures.state().snapshot.nodes.length, 1);
  assert.equal(failures.element('#connection-status').hidden, false);
  assert.match(failures.element('#connection-status').textContent, /Last known data.*Next retry/);
}

const allocationSnapshot = client => {
  const result = client.snapshot();
  result.nodes[0].data.gpus[0].slurm_gres_index = 0;
  result.slurm.data.squeue[0].gpu_allocations = [{node: 'devbox', gres_indices: [0]}];
  return result;
};

// A failed first read has no measurements to retain. A paused tab must honor
// the pending backoff and a successful retry restores the ordinary cadence.
const timedOut = browser({holdRequest: true});
await timedOut.advance(10000);
assert.match(timedOut.element('#connection-status').textContent, /10 seconds.*Live data is unavailable.*Next retry 19:00:25 KST/);
assert.doesNotMatch(timedOut.element('#node-grid').innerHTML, /loading-node|Last known/);
assert.match(timedOut.element('#node-grid').innerHTML, /Cluster data is unavailable/);
await timedOut.visibility(true);
await timedOut.advance(14000);
await timedOut.visibility(false);
await timedOut.advance(999);
assert.equal(timedOut.requests.length, 1);
await timedOut.advance(1);
assert.equal(timedOut.requests.length, 2);
assert.equal(timedOut.state().failureCount, 0);
assert.equal(timedOut.state().nextAttemptAt - timedOut.requests[1].at, 15000);

// The 90s and 180s transitions use the report timestamps. They do not
// depend on the next poll or generate requests of their own.
const aging = browser({hidden: true});
const slowReports = allocationSnapshot(aging);
slowReports.nodes[0].receivedAt -= 89999;
slowReports.slurm.receivedAt -= 80000;
aging.responses.push({status: 200, body: slowReports});
await aging.visibility(false);
assert.doesNotMatch(aging.element('#node-grid').innerHTML, /Delayed/);
await aging.advance(1);
assert.match(aging.element('#node-grid').innerHTML, /Delayed/);
assert.equal(aging.element('#jobs-freshness').hidden, true);
assert.equal(aging.element('#connection-status').hidden, true);
await aging.advance(9999);
assert.match(aging.element('#jobs-freshness').textContent, /Delayed/);
assert.equal(aging.requests.length, 1);
aging.responses.push({status: 503, body: {error:'storage_quota_exceeded'}});
await aging.element('#retry-live').onclick();
assert.equal(aging.evaluate('nodeStatus(nodes[0]).connection'), 'Unknown');
assert.equal(aging.evaluate('nodes[0].gpus[0].util'), 40);
assert.match(aging.element('#node-grid').innerHTML, /Last known/);
assert.equal(aging.element('#running-jobs').textContent, '—');
await aging.advance(80000);
assert.equal(aging.evaluate('nodes[0].gpus[0].util'), 40);
await aging.advance(1);
assert.equal(aging.evaluate('nodes[0].gpus[0].util'), null);
assert.equal(aging.evaluate('nodeStatus(nodes[0]).connection'), 'Unknown');
assert.equal(aging.evaluate('lastKnown(liveState.snapshot.slurm.receivedAt)'), true);
assert.match(aging.element('#node-grid').innerHTML, /Last known Slurm/);
assert.doesNotMatch(aging.element('#node-grid').innerHTML, /40%/);
await aging.advance(9999);
assert.equal(aging.element('#node-grid').classList.contains('is-last-known'), false);
assert.doesNotMatch(aging.element('#node-grid').innerHTML, /Last known/);
assert.match(aging.element('#connection-status').textContent, /Live data is unavailable.*Next retry/);
assert.equal(aging.requests.length, 2);

// Crossing the threshold while asleep also expires measurements before
// the first on-screen render, even when the retry is still in the future.
const sleeping = browser();
await flush(); await sleeping.advance(5000);
sleeping.responses.push({status:503, body:{error:'storage_quota_exceeded'}});
await sleeping.element('#retry-live').onclick();
await sleeping.visibility(true);
assert.equal(sleeping.timers.size, 0);
await sleeping.advance(175000);
await sleeping.visibility(false);
assert.equal(sleeping.requests.length, 2);
assert.equal(sleeping.evaluate('nodes[0].gpus[0].util'), null);
assert.doesNotMatch(sleeping.element('#node-grid').innerHTML, /40%/);

// The OS may freeze even a foreground tab without visibilitychange. Check
// expiry before an overdue timer fires or a network response comes back.
const foreground = browser();
await flush();
foreground.wakeAfter(180000);
assert.equal(foreground.requests.length, 1);
assert.match(foreground.element('#node-grid').innerHTML, /is-off/);
assert.doesNotMatch(foreground.element('#node-grid').innerHTML, /40%/);
assert.equal(foreground.element('#job-count').textContent, '—');

// A receiver restart can return a valid but incomplete snapshot before all
// collectors have reported again. Keep recent measurements and assignments
// together as history only, and retry on the ordinary 15s cadence.
for (const missing of ['all reports', 'Slurm report', 'node report', 'replaced node']) {
  const partial = browser({hidden: true});
  partial.responses.push({status: 200, body: allocationSnapshot(partial)});
  await partial.visibility(false);
  const previous = partial.state().snapshot;
  assert.equal(partial.evaluate('nodes[0].gpus[0].allocated'), true);
  await partial.advance(5000);
  const incomplete = partial.snapshot();
  incomplete.nodes[0].data.gpus[0].gpu_utilization = 88;
  incomplete.slurm.data.squeue[0].name = 'Partial replacement';
  if (missing === 'all reports') {incomplete.nodes = []; incomplete.slurm = null;}
  else if (missing === 'Slurm report') incomplete.slurm = null;
  else if (missing === 'node report') incomplete.nodes = [];
  else incomplete.nodes[0].data.server_name = 'server2';
  partial.responses.push({status: 200, body: incomplete});
  await partial.element('#retry-live').onclick(); await flush();
  assert.equal(partial.state().errorKind, 'incomplete', missing);
  assert.equal(partial.state().snapshot, previous, `${missing}: preserve the whole snapshot`);
  assert.equal(partial.evaluate('jobs[0].name'), 'Training');
  assert.equal(partial.evaluate('nodes[0].stale'), true);
  assert.equal(partial.evaluate('lastKnown(nodes[0].receivedAt) && !fresh(nodes[0].receivedAt)'), true);
  assert.equal(partial.evaluate('nodes[0].gpus[0].util'), 40);
  assert.equal(partial.evaluate('nodes[0].gpus[0].allocated'), true);
  assert.equal(partial.evaluate('isUnallocated(nodes[0], nodes[0].gpus[0])'), false);
  assert.doesNotMatch(partial.element('#node-grid').innerHTML, /my-gpu|Unallocated/);
  assert.equal(partial.evaluate('nodes[0].slurmFresh'), false);
  assert.equal(partial.element('#connection-status').hidden, false);
  assert.match(partial.element('#connection-status').textContent, /Waiting/i);
  assert.match(partial.element('#connection-status').textContent, /last known data/i);
  assert.equal(partial.state().nextAttemptAt - partial.requests.at(-1).at, 15000);

  // Repeated incompleteness must not discard retained data merely because the
  // previous read set an error, nor increase the delay to request-error backoff.
  await partial.advance(14999);
  assert.equal(partial.requests.length, 2);
  partial.responses.push({status: 200, body: incomplete});
  await partial.advance(1);
  assert.equal(partial.requests.length, 3);
  assert.equal(partial.state().errorKind, 'incomplete');
  assert.equal(partial.state().snapshot, previous);
  assert.equal(partial.state().nextAttemptAt - partial.requests.at(-1).at, 15000);

  await partial.advance(14999);
  const recovered = allocationSnapshot(partial);
  recovered.slurm.data.squeue[0].name = 'Recovered training';
  partial.responses.push({status: 200, body: recovered});
  await partial.advance(1);
  assert.equal(partial.requests.length, 4);
  assert.equal(partial.state().snapshot, recovered);
  assert.equal(partial.state().error, null);
  assert.equal(partial.state().errorKind, null);
  assert.equal(partial.state().failureCount, 0);
  assert.equal(partial.evaluate('jobs[0].name'), 'Recovered training');
  assert.equal(partial.evaluate('nodes[0].stale'), false);
  assert.equal(partial.evaluate('nodes[0].gpus[0].allocated'), true);
  assert.equal(partial.element('#connection-status').hidden, true);
}

// Reports cannot be preserved indefinitely: after their 3-minute freshness
// window, a smaller valid snapshot is accepted even after an incomplete read.
const expired = browser();
await flush(); await expired.advance(5000);
expired.responses.push({status: 200, body: {nodes: [], slurm: null}});
await expired.element('#retry-live').onclick(); await flush();
assert.equal(expired.state().errorKind, 'incomplete');
await expired.visibility(true); await expired.advance(175001);
const emptyAfterExpiry = {nodes: [], slurm: null};
expired.responses.push({status: 200, body: emptyAfterExpiry});
await expired.visibility(false);
assert.equal(expired.state().snapshot, emptyAfterExpiry);
assert.equal(expired.state().error, null);
assert.equal(expired.evaluate('nodes.length'), 0);
assert.equal(expired.evaluate('jobs.length'), 0);
assert.match(expired.element('#connection-status').textContent, /Waiting for collectors/);

// An explicit fresh Slurm report with an empty queue is real information. It
// clears completed jobs instead of being mistaken for a missing collector.
const completed = browser();
await flush(); await completed.advance(5000);
const noJobs = completed.snapshot();
noJobs.slurm.data.squeue = [];
completed.responses.push({status: 200, body: noJobs});
await completed.element('#retry-live').onclick(); await flush();
assert.equal(completed.state().snapshot, noJobs);
assert.equal(completed.state().error, null);
assert.equal(completed.evaluate('jobs.length'), 0);
assert.equal(completed.evaluate('nodes[0].stale'), false);
assert.match(completed.element('#job-rows').innerHTML, /No jobs in the latest report/);
assert.equal(completed.element('#connection-status').hidden, true);

// Server timestamps drive report age, while the local clock drives the refresh cadence.
for (const offset of [-300000, 300000]) {
  const client = browser({hidden: true});
  const shifted = allocationSnapshot(client);
  shifted.serverTime = shifted.nodes[0].receivedAt + offset;
  shifted.nodes[0].receivedAt = shifted.slurm.receivedAt = shifted.serverTime;
  shifted.slurm.data.gpu_rules = {status:'ok', collected_at:new Date(shifted.serverTime).toISOString(), pools:[]};
  client.responses.push({status:200, body:shifted});
  await client.visibility(false);
  assert.equal(client.evaluate('nodeStatus(nodes[0]).connection'), 'On');
  assert.equal(client.evaluate('nodes[0].slurmFresh && nodes[0].gpus[0].allocated'), true);
  assert.equal(client.evaluate('currentRules()?.collectedAt'), shifted.serverTime);
  assert.equal(client.element('#jobs-freshness').hidden, true);
  assert.equal(client.state().nextAttemptAt - client.requests[0].at, 15000);
  await client.advance(5000);
  client.responses.push({status:200, body:{serverTime:shifted.serverTime + 5000, nodes:[], slurm:null}});
  await client.element('#retry-live').onclick();
  assert.equal(client.state().errorKind, 'incomplete');
  assert.equal(client.evaluate('ageText(liveState.snapshot.slurm.receivedAt)'), '5s ago');
}

// The last known rows remain inspectable, but old or unreachable Slurm cannot provide current counts.
const lastQueue = browser({hidden:true});
const oldQueue = allocationSnapshot(lastQueue);
oldQueue.slurm.receivedAt -= 600000;
Object.assign(oldQueue.nodes[0].data.gpus[0].processes[0], {username: 'node-user', slurm_job_name: 'Node task'});
lastQueue.responses.push({status:200, body:oldQueue});
await lastQueue.visibility(false);
assert.equal(lastQueue.evaluate('nodeStatus(nodes[0]).connection'), 'On');
assert.equal(lastQueue.element('#jobs-freshness').hidden, false);
assert.ok(lastQueue.element('#jobs-freshness').textContent.includes(lastQueue.evaluate('clockText(liveState.snapshot.slurm.receivedAt)')));
assert.match(lastQueue.element('#job-rows').innerHTML, /Training/);
// A matching ID in an expired queue cannot override a fresh process identity.
lastQueue.evaluate("showNode('devbox')");
for (const selector of ['#node-grid', '#dialog-content']) {
  const html = lastQueue.element(selector).innerHTML;
  assert.match(html, /Observed: node-user/);
  assert.match(html, /Node task/);
  assert.doesNotMatch(html, /lab-user|Training|data-job=/);
}
for (const selector of ['#job-count','#running-jobs','#pending-jobs','#total-jobs']) {
  assert.equal(lastQueue.element(selector).textContent, '—');
}
assert.match(lastQueue.element('#result-count').textContent, /last reported/i);
oldQueue.slurm.data.squeue = [];
lastQueue.responses.push({status:200, body:oldQueue});
await lastQueue.advance(15000);
assert.match(lastQueue.element('#job-rows').innerHTML, /No jobs in the last received report/);
lastQueue.responses.push({status:200, body:lastQueue.snapshot()});
await lastQueue.advance(15000);
assert.equal(lastQueue.element('#jobs-freshness').hidden, true);
assert.equal(lastQueue.element('#running-jobs').textContent, 1);
assert.match(lastQueue.element('#node-grid').innerHTML, /data-job="1" data-source="process"/);

// Open dialogs track the same snapshot without reopening, scrolling to top, or reporting a missing job as completed after an error.
const details = browser({hidden:true});
details.responses.push({status:200, body:allocationSnapshot(details)});
await details.visibility(false);
const dialog = details.element('#detail-dialog'), content = details.element('#dialog-content');
let opens = 0;
dialog.showModal = () => {dialog.open = true; opens++;};
details.evaluate("showJob('1')");
dialog.scrollTop = 25;
assert.match(content.innerHTML, /Server 1 \/ GPU 0/);
const changed = allocationSnapshot(details);
changed.slurm.data.squeue[0].name = 'Renamed job';
details.responses.push({status:200, body:changed});
await details.advance(15000);
assert.match(content.innerHTML, /Renamed job/);
assert.equal(opens, 1);
assert.equal(dialog.scrollTop, 25);
details.responses.push({networkError:true});
await details.advance(15000);
assert.match(content.innerHTML, /Slurm data stale/);
assert.doesNotMatch(content.innerHTML, /Server 1 \/ GPU 0|Job no longer reported/);
assert.equal(details.element('#running-jobs').textContent,'—');
const finished = details.snapshot();
finished.slurm.data.squeue = [];
details.responses.push({status:200, body:finished});
await details.advance(5000);
await details.element('#retry-live').onclick();
assert.match(content.innerHTML, /Job no longer reported/);
assert.doesNotMatch(content.innerHTML, /Renamed job|Server 1 \/ GPU 0|<dd>Running/);
assert.equal(opens,1);
details.evaluate("showNode('devbox')");
dialog.scrollTop = 42;
assert.match(content.innerHTML, /Fresh report/);
const aged = details.snapshot();
aged.nodes[0].receivedAt -= 600000;
details.responses.push({status:200, body:aged});
await details.advance(15000);
assert.match(content.innerHTML, /Server Off/);
assert.match(content.innerHTML, /Compute —/);
assert.equal(dialog.scrollTop,42);
assert.equal(opens,2);
details.responses.push({status:200, body:{nodes:[], slurm:{receivedAt:aged.slurm.receivedAt,data:{sinfo:[],squeue:[]}}}});
await details.advance(15000);
assert.match(content.innerHTML, /Node report unavailable/);
assert.doesNotMatch(content.innerHTML, /Compute|Training/);

// A newly opened page has nothing to retain. Empty initial startup is still a
// normal waiting state, not a request failure or a sample-data fallback.
const emptyStartup = browser({hidden: true});
emptyStartup.responses.push({status: 200, body: {nodes: [], slurm: null}});
await emptyStartup.visibility(false);
assert.equal(emptyStartup.state().error, null);
assert.equal(emptyStartup.state().failureCount, 0);
assert.equal(emptyStartup.evaluate('nodes.length'), 0);
assert.equal(emptyStartup.evaluate('jobs.length'), 0);
assert.equal(emptyStartup.state().nextAttemptAt - emptyStartup.requests.at(-1).at, 15000);
assert.match(emptyStartup.element('#connection-status').textContent, /Waiting for collectors.*every 15 seconds/);
assert.match(emptyStartup.element('#node-grid').innerHTML, /Waiting for node reports/);
assert.doesNotMatch(emptyStartup.element('#node-grid').innerHTML, /loading-node/);
assert.match(emptyStartup.element('#job-rows').innerHTML, /Waiting for Slurm reports/);

// Removing the always-on banner must not conceal initial failures or make a
// sample view look live. The relocated control still opens sample information.
const connection = browser({hidden: true});
connection.evaluate('liveState.error = "Request failed"; renderConnection();');
assert.equal(connection.element('#connection-status').hidden, false);
assert.match(connection.element('#connection-status').textContent, /Request failed Live data is unavailable/);
connection.evaluate('liveState.mode = "demo"; renderConnection();');
assert.equal(connection.element('#connection-status').hidden, false);
assert.match(connection.element('#connection-status').textContent, /All values and names are fictional/);
assert.equal(connection.element('#retry-live .refresh-label').textContent, 'Data source');
assert.equal(connection.element('#retry-live').disabled, false);
await connection.element('#retry-live').onclick();
assert.match(connection.element('#dialog-content').innerHTML, /<h2 id="dialog-title">Collector connection<\/h2>/);
assert.equal(connection.requests.length, 0);

// The 3-minute boundary and help text agree, including reports that age while
// hidden. No extra network reads are needed just to evaluate freshness.
failures.evaluate('liveState.error=null;');
assert.equal(failures.evaluate('fresh(Date.now()-179000)'), true);
assert.equal(failures.evaluate('fresh(Date.now()-180000)'), false);
failures.evaluate('showDataInfo();');
assert.match(failures.element('#dialog-content').innerHTML, /every 15 seconds/);
assert.match(failures.element('#dialog-content').innerHTML, /older than 3 minutes/);
assert.match(failures.element('#dialog-content').innerHTML, /at least 5 seconds/);

// Server reporting and Slurm scheduling are independent. A drained or down
// scheduler node can still report normally; a failed browser read cannot prove
// that its reporter (or physical server) is off.
const statusClient = browser();
await flush();
const renderStatus = ({nodeAge = 0, slurmAge = 0, state = 'MIXED', missingNode = false, missingSlurm = false, error = null} = {}) => {
  statusClient.evaluate(`
    liveState.error = ${JSON.stringify(error)};
    liveState.snapshot.nodes = ${missingNode ? '[]' : `[{receivedAt: Date.now() - ${nodeAge}, data: {server_name: 'devbox', gpus: []}}]`};
    liveState.snapshot.slurm = ${missingSlurm ? 'null' : `{receivedAt: Date.now() - ${slurmAge}, data: {sinfo: [{name: 'devbox', state: ${JSON.stringify(state)}}], squeue: []}}`};
    normalizeSnapshot(liveState.snapshot); renderNodes();
  `);
  return JSON.parse(statusClient.evaluate('JSON.stringify(nodeStatus(nodes[0]))'));
};
const assertStatus = (fixture, connection, slurm) => {
  const actual = renderStatus(fixture);
  assert.equal(actual.connection, connection, JSON.stringify(fixture));
  assert.equal(actual.slurm, slurm, JSON.stringify(fixture));
  const text = statusClient.element('#node-grid').innerHTML.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, new RegExp(`\\b${connection}\\b`));
  assert.ok(text.includes(slurm), `Missing rendered Slurm state: ${slurm}`);
  return actual;
};
assertStatus({state: 'drained'}, 'On', 'Drain');
assertStatus({state: 'DOWN'}, 'On', 'Down');
assertStatus({nodeAge: 179999}, 'On', 'Mix');
const offlineStatus = assertStatus({nodeAge: 180000}, 'Off', 'Mix');
assert.match(offlineStatus.connectionTitle, /report/i);
assert.match(offlineStatus.connectionTitle, /power.*(?:not|unverified)|(?:not|unverified).*power/i);
assertStatus({error: 'Request failed'}, 'Unknown', 'Unknown');
assertStatus({missingNode: true}, 'Unknown', 'Mix');
assertStatus({nodeAge: -1000}, 'Unknown', 'Mix');
assertStatus({slurmAge: 180000}, 'On', 'Unknown');
assertStatus({missingSlurm: true}, 'On', 'Unknown');
assertStatus({state: ''}, 'On', 'Unknown');
for (const [state, label] of [
  ['MIXED+DRAIN', 'Mix+Drain'], ['IDLE*', 'Idle*'], ['drng', 'Draining'],
  ['allocated', 'Alloc'], ['comp', 'Completing'], ['unk', 'Unknown']
]) assertStatus({state}, 'On', label);
renderStatus();
const cloudStatus = JSON.parse(statusClient.evaluate('JSON.stringify(nodeStatus({...nodes[0], isCloud:true}))'));
assert.equal(cloudStatus.connection, 'On');
assert.equal(cloudStatus.slurm, 'N/A');

// Standalone rentals belong below the local nodes. Count devices with processes,
// even when several processes share one device, without implying a Slurm grant.
const rentals = browser({hidden: true});
const locals = rentals.snapshot();
const receivedAt = locals.slurm.receivedAt;
for (const server_name of ['server4', 'ubuntu', 'server2']) locals.nodes.push({receivedAt, data: {server_name, gpus: []}});
const clouds = [2, 4].map(count => ({receivedAt, data: {
  server_name: 'BARO' + count, source_type: 'cloud', cpu_percent: 12, ram_percent: 23,
  gpus: Array.from({length:count}, (_, id) => ({id, gpu_name: 'NVIDIA RTX PRO 6000 Blackwell Server Edition',
    gpu_utilization: 0, vram_total_mb: 97887, vram_total_used_mb: 2, processes: []}))
}}));
clouds[1].data.gpus[0].processes = [21, 22].map(pid => ({pid, username:'mindw', slurm_job_id:'1'}));
rentals.responses.push({status:200, body:{...locals, nodes:[...clouds, ...locals.nodes]}});
await rentals.visibility(false);
const rentalGrid = () => rentals.element('#node-grid').innerHTML;
assert.equal(rentals.element('#classic-node-count').textContent, '4 local · 2 cloud');
assert.deepEqual([...rentalGrid().matchAll(/data-node="([^"]+)"/g)].map(m => m[1]),
  ['devbox','server2','ubuntu','server4','BARO4','BARO2']);
const cloudCards = rentalGrid().slice(rentalGrid().indexOf('cloud-node'));
assert.equal((cloudCards.match(/data-gpu-server=/g) || []).length, 6);
assert.deepEqual([...cloudCards.matchAll(/class="node-name" translate="no">([^<]+)/g)].map(m => m[1]), ['BARO 4', 'BARO 2']);
assert.match(rentals.evaluate("nodeDetailMarkup('BARO4')"), /id="dialog-title" translate="no">BARO 4</);
assert.match(cloudCards, /RTX PRO 6000 × 4/);
assert.match(cloudCards, /1 \/ 4 GPUs with observed processes/);
assert.match(cloudCards, /0 \/ 2 GPUs with observed processes/);
assert.match(cloudCards, /민동욱\(mindw\).*2 processes/);
assert.match(cloudCards, /class="gpu-job-status idle-note">No processes/);
assert.doesNotMatch(cloudCards, /data-job=|data-allocation=|[Uu]nallocated|Allocation unavailable|gpu-pool-badge/);
assert.equal(rentals.evaluate("nodes.filter(n => n.isCloud).every(n => !n.allocated && !slurmCapacity(n))"), true);
assert.doesNotMatch(rentals.element('#job-server-filter').innerHTML, /BARO/);
assert.equal(rentals.evaluate("ruleServers.some(([node]) => node.startsWith('BARO'))"), false);
rentals.evaluate("liveState.snapshot.nodes[1].receivedAt -= FRESHNESS_MS; normalizeSnapshot(liveState.snapshot); renderNodes()");
assert.equal(rentalGrid().match(/is-offline/g)?.length, 4);
assert.doesNotMatch(rentalGrid(), /민동욱|1 \/ 4 GPUs with observed processes/);

// A rental absent after restart must not hold back fresh reports from the lab.
rentals.responses.push({status:200, body:locals});
await rentals.advance(15000);
assert.equal(rentals.state().error, null);
assert.equal(rentals.element('#classic-node-count').textContent, '4 local');
assert.doesNotMatch(rentalGrid(), /BARO|cloud-node/);

// A stopped reporter must not leave its last process owner on an apparently
// usable GPU. Keep the device inventory and independent Slurm queue intact.
const offlineGpus = browser();
await flush();
offlineGpus.evaluate(`
  Object.assign(liveState.snapshot.slurm.data.squeue[0], {
    node_list_or_reason:'devbox', req_gpus:'2', alloc_gpus:'2',
    gpu_allocations:[{node:'devbox',gres_indices:[0,1]}]
  });
  liveState.snapshot.nodes[0].data.gpus = [0,1].map(id => ({
    id, slurm_gres_index:id, gpu_utilization:87, vram_total_mb:49152, vram_total_used_mb:32768,
    processes:id===0 ? [{pid:1,slurm_job_id:'1',username:'lab-user'}] : []
  }));
  normalizeSnapshot(liveState.snapshot); render();
`);
const offlineCards = () => JSON.parse(offlineGpus.evaluate('JSON.stringify(nodes[0].gpus.map(g=>gpuBlockMarkup(nodes[0],g)))'));
for (const card of offlineCards()) {
  assert.match(card, / occupied/);
  assert.doesNotMatch(card, /Offline/);
  assert.match(card, /Training/);
  assert.match(card, /data-allocation="\[&quot;1&quot;,&quot;lab-user&quot;\]"/);
}
// Linked highlights follow verified allocations, including the idle GPU.
// Neither a different owner with the same ID nor another job of that owner matches.
const linked = browser({hidden:true});
const linkedRows = [0, 1, 2, 3].map(i => linked.element('row-' + i));
const links = [['1','lab-user'], ['1','other'], ['1','lab-user'], ['2','lab-user']].map((data, i) =>
  ({dataset:{allocation:JSON.stringify(data)}, closest:() => linkedRows[i]}));
const focusLink = linked.element('#node-grid [data-allocation]:focus-visible');
linked.evaluate('document').querySelectorAll = selector => selector.endsWith('[data-allocation]') ? links : linkedRows;
for (const [link, expected] of [
  [links[0], [true,false,true,false]], [links[1], [false,false,false,false]],
  [links[2], [true,false,true,false]], [null, [false,false,false,false]]
]) {
  focusLink.dataset = link?.dataset || {};
  linked.evaluate('syncLinkedGpus()');
  assert.deepEqual(linkedRows.map(row => row.classList.contains('linked-job')), expected);
}
// Slurm reserved two GPUs, but one of the scheduler indices is unmapped.
offlineGpus.evaluate('liveState.snapshot.nodes[0].data.gpus[1].slurm_gres_index=null; normalizeSnapshot(liveState.snapshot); render()');
assert.match(offlineGpus.element('#node-grid').innerHTML, /GPUS <strong>— \/ 2/);
assert.match(offlineCards()[0], /Training/);
assert.match(offlineCards()[1], /Allocation unavailable/);
assert.doesNotMatch(offlineCards()[1], /data-allocation=/);
assert.match(offlineGpus.evaluate('jobDetailMarkup("1")'), /Server 1 \/ GPU 0 \(1 of 2 mapped\)/);
offlineGpus.evaluate('liveState.snapshot.nodes[0].data.gpus[1].slurm_gres_index=1; normalizeSnapshot(liveState.snapshot); render()');
assert.match(offlineGpus.element('#node-grid').innerHTML, /GPUS <strong>2 \/ 2/);
const assertOfflineCards = () => {
  const cards = offlineCards();
  assert.equal(cards.length, 2);
  for (const [index, card] of cards.entries()) {
    assert.match(card, /is-offline/);
    assert.match(card, /<\/svg>Offline<\/span>/);
    assert.match(card, /aria-disabled="true"/);
    assert.match(card, new RegExp(`GPU ${index}`));
    assert.match(card, /gpu-job-placeholder/);
    assert.match(card, /GPU unavailable/);
    assert.doesNotMatch(card, /Training|lab-user|data-job=|data-source=|role="meter"|aria-valuenow=|87%|GiB/);
    assert.doesNotMatch(card, /class="[^"]*\b(?:occupied|unallocated)\b/);
  }
  offlineGpus.evaluate('showNode("devbox")');
  const detail = offlineGpus.element('#dialog-content').innerHTML;
  assert.match(detail, /Server Off · GPUs unavailable/);
  assert.doesNotMatch(detail, /Training|lab-user|data-job=|87%|32\.0 \/ 48\.0/);
};
// The exact Off boundary also applies if a detail is opened between polls.
offlineGpus.evaluate('nodes[0].receivedAt=Date.now()-180000');
assertOfflineCards();
offlineGpus.evaluate('showJob("1")');
assert.doesNotMatch(offlineGpus.element('#dialog-content').innerHTML, /Server 1 \/ GPU/);
assert.match(offlineGpus.element('#dialog-content').innerHTML, /Device mapping unavailable/);
offlineGpus.evaluate('liveState.snapshot.nodes[0].receivedAt=Date.now()-180000; normalizeSnapshot(liveState.snapshot); render();');
assertOfflineCards();
assert.match(offlineGpus.element('#job-rows').innerHTML, /Training/);
assert.equal(offlineGpus.evaluate('liveState.snapshot.nodes[0].data.gpus[0].processes.length'), 1);
// Cloud process reports use the same unavailable state.
offlineGpus.evaluate('liveState.snapshot.nodes[0].data.source_type="cloud"; normalizeSnapshot(liveState.snapshot)');
assertOfflineCards();
offlineGpus.evaluate('delete liveState.snapshot.nodes[0].data.source_type; liveState.error="Request failed"; normalizeSnapshot(liveState.snapshot)');
assert.equal(offlineGpus.evaluate('nodeStatus(nodes[0]).connection'), 'Unknown');
assert.ok(offlineCards().every(card => !card.includes('is-offline')));
offlineGpus.evaluate('liveState.error=null; liveState.snapshot.nodes[0].receivedAt=Date.now(); liveState.snapshot.slurm.receivedAt=Date.now()-180000; normalizeSnapshot(liveState.snapshot)');
assert.equal(offlineGpus.evaluate('nodeStatus(nodes[0]).connection'), 'On');
assert.equal(offlineGpus.evaluate('nodeStatus(nodes[0]).slurm'), 'Unknown');
assert.ok(offlineCards().every(card => !card.includes('is-offline') && !card.includes('data-allocation=')));
// Fresh reports restore both the active GPU and the reserved GPU with no process.
offlineGpus.evaluate('liveState.snapshot.slurm.receivedAt=Date.now(); normalizeSnapshot(liveState.snapshot); render(); showNode("devbox");');
for (const card of offlineCards()) {
  assert.match(card, / occupied/);
  assert.doesNotMatch(card, /Offline/);
  assert.match(card, /Training/);
  assert.match(card, /lab-user/);
  assert.match(card, /aria-valuenow="87"/);
  assert.doesNotMatch(card, /is-offline|aria-disabled/);
}

// Disk availability must use the reported free value, not total minus used:
// reserved filesystem blocks are not available to ordinary users.
const storage = browser();
await flush();
const visibleText = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
storage.evaluate(`Object.assign(liveState.snapshot.nodes[0].data, {
  disk_path: '/', total_disk_gb: 1759, used_disk_gb: 1655, free_disk_gb: 15,
  subdisk_path: '/data', total_subdisk_gb: 14194, used_subdisk_gb: 12887, free_subdisk_gb: 591
}); normalizeSnapshot(liveState.snapshot); renderNodes(); showNode('devbox');`);
for (const selector of ['#node-grid', '#dialog-content']) {
  const html = storage.element(selector).innerHTML;
  assert.match(visibleText(html), /Main disk ?: \/ 99\.1% used · 15 GiB free/);
  assert.match(visibleText(html), /Data disk ?: \/data 96% used · 591 GiB free/);
  assert.deepEqual([...html.matchAll(/class="storage-meter"[^>]*aria-valuenow="([^"]+)"/g)].map(match => Number(match[1])), [1655 / 1670 * 100, 12887 / 13478 * 100]);
  assert.doesNotMatch(html, /104 GiB free|1307 GiB free|storage-heading/);
  assert.equal((html.match(/data-risk=/g) || []).length, 1);
  assert.match(html, /data-risk="Critical".*aria-label="Critical: low disk space"/);
}
assert.match(visibleText(storage.element('#dialog-content').innerHTML), /1655 GiB used · 1759 GiB total capacity/);
// Storage ranks local accounts before taking three. The admin still occupies disk space.
const ranked = browser();
await flush();
const rankedMarkup = expression => {
  ranked.evaluate(`${expression}; renderLiveDialog();`);
  return ranked.element('#stbody').innerHTML;
};
const rankedCard = rankedMarkup(`
  const diskReport = nodes[0].raw;
  Object.assign(diskReport, {
    subdisk_path: '/data', total_subdisk_gb: 105, used_subdisk_gb: 80, free_subdisk_gb: 20,
    storage_rankings: {data: {measured_at: Date.now(), rows:
      [['delta', 1], ['mindw', 35], ['alpha', 20], ['gamma', 5], ['beta', 10]]
        .map(([user, gib]) => ({user, bytes:gib * 1024 ** 3}))}}
  });
  nodes.push({id:'BARO4',isCloud:true,raw:diskReport});
  Object.assign($('#detail-dialog'), {open:true,dataset:{view:'storage'}});
`);
assert.equal(rankedCard.match(/class="stcard"/g).length, 4);
assert.doesNotMatch(rankedCard, /mindw|BARO|delta/);
assert.match(visibleText(rankedCard), /1 alpha 20 GiB 20.0% 2 beta 10 GiB 10.0% 3 gamma 5 GiB 5.0% Measured .* KST/);
assert.match(rankedCard, /stkey3" style="flex:45"/);
assert.match(rankedCard, /stkey4" style="flex:20"/);
assert.equal(rankedCard.match(/Ranking unavailable/g).length, 3);
const changedDisk = rankedMarkup('diskReport.used_subdisk_gb = 30');
assert.match(changedDisk, /Disk usage changed/);
assert.doesNotMatch(changedDisk, /stkey0" style=/);
assert.match(rankedMarkup('diskReport.used_subdisk_gb = 80; nodes[0].stale = true'), /Stale · .* KST/);
assert.match(rankedMarkup('nodes[0].stale = false; diskReport.storage_rankings.data.measured_at -= 12 * 3600000'), /Measured · .* KST/);
assert.match(rankedMarkup('diskReport.storage_rankings.data.measured_at = Date.now() - 14 * 3600000 + 1'), /Measured · .* KST/);
assert.match(rankedMarkup('diskReport.storage_rankings.data.measured_at -= 1'), /Stale · .* KST/);
assert.match(rankedMarkup('diskReport.storage_rankings.data.rows = []'), /No eligible users/);
assert.doesNotMatch(rankedMarkup("diskReport.storage_rankings.data.rows = [{user:'<script>',bytes:1}]"), /<script>|ststamp/);
assert.equal(ranked.requests.length, 1);

const markup = raw => storage.evaluate(`storageMarkup({raw:${JSON.stringify(raw)}, stale:false})`);
assert.match(visibleText(markup({total_disk_gb:100, used_disk_gb:100, free_disk_gb:0})), /100% used · 0 GiB free/);
assert.match(markup({total_disk_gb:100, used_disk_gb:0, free_disk_gb:95}), /aria-valuenow="0"/);
for (const free of [null, undefined, -1, 101, '50']) {
  const html = markup({total_disk_gb:100, used_disk_gb:50, free_disk_gb:free});
  assert.match(html, /Not reported/);
  assert.match(visibleText(html), /— used · — free/);
  assert.doesNotMatch(html, /aria-valuenow=|style="width:|50 GiB free|Data disk|storage-heading/);
}
for (const used of [-1, 101, 99, '50', null]) {
  const html = markup({total_disk_gb:100, used_disk_gb:used, free_disk_gb:5});
  assert.match(visibleText(html), /— used · 5 GiB free/);
  assert.doesNotMatch(html, /aria-valuenow=|style="width:/);
}
for (const total of [0, -1, '100', null]) {
  const html = markup({total_disk_gb:total, used_disk_gb:50, free_disk_gb:5});
  assert.match(visibleText(html), /— used · 5 GiB free/);
  assert.doesNotMatch(html, /aria-valuenow=|style="width:/);
}
assert.match(markup({total_disk_gb:100, free_disk_gb:0.5}), /0\.5 GiB free/);
assert.match(markup({total_disk_gb:4096, free_disk_gb:2048}), /2048 GiB free/);
assert.match(markup({total_disk_gb:100, free_disk_gb:1, disk_path:'/<script>bad</script>'}), /&lt;script&gt;/);
// Base both limits on the usable capacity, not reserved blocks or a rounded percent.
const risk = (disk, used, free) => {
  const raw = {[`total_${disk}_gb`]:20000, [`used_${disk}_gb`]:used, [`free_${disk}_gb`]:free};
  return storage.evaluate(`storageMarkup({raw:${JSON.stringify(raw)}, receivedAt:Date.now(), stale:false})`).match(/data-risk="(\w+)"/)?.[1];
};
assert.equal(risk('disk', 180, 20), 'Critical');
assert.equal(risk('disk', 1900, 100), 'Warning');
assert.equal(risk('disk', 1899, 100), undefined);
assert.equal(risk('disk', 11000, 200), undefined);
assert.equal(risk('subdisk', 11000, 200), 'Warning');
assert.equal(risk('subdisk', 9500, 500), 'Warning');
assert.equal(risk('subdisk', 14152, 42), 'Warning');
assert.equal(risk('subdisk', 14152, 0), 'Critical');
assert.equal(risk('subdisk', 18000, 501), undefined);
for (const invalid of [null, -1, 21000, '200']) assert.equal(risk('disk', invalid, 10), undefined);
storage.evaluate('liveState.error="Request failed"; normalizeSnapshot(liveState.snapshot); renderNodes(); showNode("devbox");');
for (const selector of ['#node-grid', '#dialog-content']) {
  const html = storage.element(selector).innerHTML;
  assert.match(html, /15 GiB free/);
  assert.doesNotMatch(html, /data-risk=/);
  assert.equal([...html.matchAll(/class="storage-meter"[^>]*aria-valuenow=/g)].length, 2);
}
storage.evaluate('liveState.snapshot.nodes[0].receivedAt=Date.now()-180000; normalizeSnapshot(liveState.snapshot); renderNodes();');
assert.doesNotMatch(storage.element('#node-grid').innerHTML, /15 GiB free|class="storage-meter"[^>]*aria-valuenow=/);
storage.evaluate('liveState.error=null; liveState.snapshot.nodes[0].receivedAt=Date.now()-180000; normalizeSnapshot(liveState.snapshot); renderNodes();');
assert.match(storage.element('#node-grid').innerHTML, /Stale report/);
assert.doesNotMatch(storage.element('#node-grid').innerHTML, /data-risk=/);

// The compact cards and detail dialog must distinguish real zero usage from
// unavailable metrics, including impossible VRAM usage above device capacity.
const metrics = browser();
await flush();
const renderMetrics = code => metrics.evaluate(`${code}; normalizeSnapshot(liveState.snapshot); renderNodes(); showNode('devbox');`);
renderMetrics('Object.assign(liveState.snapshot.nodes[0].data.gpus[0], {gpu_utilization:0,vram_total_used_mb:0})');
const gpuCard = () => metrics.evaluate('gpuBlockMarkup(nodes[0], nodes[0].gpus[0])');
assert.match(visibleText(gpuCard()), /UTIL 0% VRAM 0% \(0 \/ 1 GiB\)/);
assert.equal([...gpuCard().matchAll(/role="meter"/g)].length, 2);
assert.equal([...gpuCard().matchAll(/aria-valuenow="0"/g)].length, 2);
assert.match(metrics.element('#dialog-content').innerHTML, /0\.0 \/ 1\.0 GiB/);
assert.match(metrics.element('#dialog-content').innerHTML, /0%/);
renderMetrics('Object.assign(liveState.snapshot.nodes[0].data.gpus[0], {gpu_utilization:99,vram_total_used_mb:30720,vram_total_mb:49152})');
assert.match(visibleText(gpuCard()), /UTIL 99% VRAM 63% \(30 \/ 48 GiB\)/);
assert.match(gpuCard(), /aria-label="UTIL"[^>]*aria-valuenow="99"/);
assert.match(gpuCard(), /aria-label="VRAM"[^>]*aria-valuenow="62\.5"/);
renderMetrics('Object.assign(liveState.snapshot.nodes[0].data.gpus[0], {vram_total_used_mb:2048,vram_total_mb:1024})');
assert.equal(metrics.evaluate('nodes[0].gpus[0].memoryUsed'), null);
for (const selector of ['#node-grid', '#dialog-content']) {
  assert.match(visibleText(metrics.element(selector).innerHTML), /VRAM —/);
  assert.doesNotMatch(metrics.element(selector).innerHTML, /2(?:\.0)? \/ 1(?:\.0)? GiB|200%/);
}
for (const value of ['null', 'NaN', '-1', '101']) {
  renderMetrics(`Object.assign(liveState.snapshot.nodes[0].data, {cpu_percent:${value},ram_percent:${value}});
    liveState.snapshot.nodes[0].data.gpus[0].gpu_utilization=${value}`);
  assert.match(metrics.element('#node-grid').innerHTML, /Not reported/);
  assert.doesNotMatch(gpuCard(), /aria-valuenow=|style="width:/);
  assert.match(visibleText(gpuCard()), /UTIL — VRAM —/);
  assert.doesNotMatch(metrics.element('#node-grid').innerHTML, /--p:|NaN%|101%|-1%|>0%/);
  assert.match(metrics.element('#dialog-content').innerHTML, /Compute —/);
}
renderMetrics('Object.assign(liveState.snapshot.nodes[0].data.gpus[0], {gpu_utilization:77,vram_total_used_mb:512,collection_error:null});liveState.error="Request failed"');
assert.match(visibleText(gpuCard()), /UTIL 77% VRAM 50%/);
assert.doesNotMatch(gpuCard(), / my-gpu| unallocated/);
assert.match(metrics.element('#dialog-content').innerHTML, /Compute 77%/);
for (const cause of ['liveState.snapshot.nodes[0].receivedAt=Date.now()-180000', 'liveState.snapshot.nodes[0].data.gpus[0].collection_error="Query failed"']) {
  renderMetrics(`liveState.error=null; liveState.snapshot.nodes[0].receivedAt=Date.now();
    Object.assign(liveState.snapshot.nodes[0].data.gpus[0], {gpu_utilization:77,vram_total_used_mb:512,collection_error:null}); ${cause}`);
  for (const selector of ['#node-grid', '#dialog-content']) {
    assert.match(visibleText(metrics.element(selector).innerHTML), /VRAM —/);
    assert.doesNotMatch(metrics.element(selector).innerHTML, /77%|0\.5 \/ 1(?:\.0)? GiB|--p:/);
  }
  assert.doesNotMatch(gpuCard(), /aria-valuenow=|style="width:/);
}

// Server CPU/RAM summaries represent Slurm reservations, not the collector's
// measured utilization. Scheduler idle counts exclude unavailable/Other CPUs.
const allocations = browser();
await flush();
const resourceFixture = {
  name: 'devbox', state: 'MIXED', cpus: 64, alloc_cpus: 60, idle_cpus: 4,
  real_memory: 512000, alloc_memory: 432128
};
const renderAllocations = (overrides = {}, code = '') => allocations.evaluate(`
  liveState.error = null;
  liveState.snapshot.nodes[0].receivedAt = Date.now();
  liveState.snapshot.slurm.receivedAt = Date.now();
  liveState.snapshot.slurm.data.sinfo = [${JSON.stringify({...resourceFixture, ...overrides})}];
  Object.assign(liveState.snapshot.nodes[0].data, {cpu_percent: 1, ram_percent: 2});
  ${code}; normalizeSnapshot(liveState.snapshot); renderNodes();`);
const resources = () => JSON.parse(allocations.evaluate('JSON.stringify(nodes[0].slurmResources)'));
// Extract a complete resource row without depending on whether text values have
// nested spans, then inspect its visible text and explanatory tooltip separately.
const resourceRow = label => {
  const html = allocations.element('#node-grid').innerHTML;
  const labelAt = html.indexOf(`>${label}</span>`);
  assert.ok(labelAt >= 0, `Missing ${label} summary`);
  const start = html.lastIndexOf('<div class="resource-row', labelAt);
  assert.ok(start >= 0, `Missing ${label} resource row`);
  let depth = 0;
  for (const tag of html.slice(start).matchAll(/<\/?div\b[^>]*>/g)) {
    depth += tag[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return html.slice(start, start + tag.index + tag[0].length);
  }
  assert.fail(`Unclosed ${label} resource row`);
};
const rowText = label => resourceRow(label).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const assertNoFree = (label, reason) => {
  assert.match(rowText(label), new RegExp(reason));
  assert.doesNotMatch(rowText(label), /\bFree\b/);
  assert.doesNotMatch(resourceRow(label), /class="meter|width:[\d.]+%/);
};

renderAllocations();
assert.deepEqual(resources(), {
  cpu: {total: 64, allocated: 60, free: 4},
  ram: {total: 500, allocated: 422, free: 78}
});
assert.equal(rowText('CPU'), 'CPU 4 free / 64');
assert.equal(rowText('RAM'), 'RAM 78 free / 500 GiB');
assert.match(resourceRow('CPU'), /60 allocated · 4 free · 64 total · Slurm/);
assert.match(resourceRow('RAM'), /422 GiB allocated · 78 GiB free · 500 GiB total · Slurm/);
// Only Classic adds bars. The numbers above remain free / total in both designs.
for (const [label, usage] of [['CPU', 93.75], ['RAM', 84.4]]) {
  const row = resourceRow(label);
  assert.match(row, /class="classic-only allocation-meter" role="meter"/);
  assert.equal(Number(row.match(/aria-valuenow="([^"]+)"/)[1]), usage);
}
assert.doesNotMatch(rowText('CPU'), /1%/);
assert.doesNotMatch(rowText('RAM'), /2%/);

for (const [allocated, free] of [[0, 64], [64, 0], [60, 0]]) {
  renderAllocations({alloc_cpus: allocated, idle_cpus: free});
  assert.deepEqual(resources().cpu, {total: 64, allocated, free});
  assert.equal(rowText('CPU'), `CPU ${free} free / 64`);
}
for (const [allocated, free] of [[0, 500], [512000, 0]]) {
  renderAllocations({alloc_memory: allocated});
  assert.deepEqual(resources().ram, {total: 500, allocated: allocated / 1024, free});
  assert.equal(rowText('RAM'), `RAM ${free} free / 500 GiB`);
}
renderAllocations({real_memory: 522240, mem_spec_limit: 10240});
assert.deepEqual(resources().ram, {total: 500, allocated: 422, free: 78});
renderAllocations({cpus: 128, alloc_cpus: 36, idle_cpus: 92,
  real_memory: 1536000, alloc_memory: 221184});
assert.equal(rowText('CPU'), 'CPU 92 free / 128');
assert.equal(rowText('RAM'), 'RAM 1284 free / 1500 GiB');
renderAllocations({real_memory: 512512, alloc_memory: 432128});
assert.equal(rowText('RAM'), 'RAM 78.5 free / 500.5 GiB');

for (const invalid of [
  {cpus: null}, {cpus: 0}, {cpus: -1}, {cpus: '64'}, {cpus: 64.5},
  {alloc_cpus: null}, {alloc_cpus: -1}, {alloc_cpus: 65}, {alloc_cpus: 60.5},
  {idle_cpus: null}, {idle_cpus: -1}, {idle_cpus: 5}, {idle_cpus: 0.5}
]) {
  renderAllocations(invalid);
  assert.equal(resources().cpu, null, JSON.stringify(invalid));
  assertNoFree('CPU', 'Not reported');
  assert.equal(rowText('RAM'), 'RAM 78 free / 500 GiB');
}
for (const invalid of [
  {real_memory: null}, {real_memory: 0}, {real_memory: -1}, {real_memory: '512000'},
  {alloc_memory: null}, {alloc_memory: -1}, {alloc_memory: 512001},
  {mem_spec_limit: -1}, {mem_spec_limit: 512000}, {mem_spec_limit: 512001},
  {mem_spec_limit: 100000}
]) {
  renderAllocations(invalid);
  assert.equal(resources().ram, null, JSON.stringify(invalid));
  assertNoFree('RAM', 'Not reported');
  assert.equal(rowText('CPU'), 'CPU 4 free / 64');
}
for (const field of ['cpus', 'alloc_cpus', 'idle_cpus', 'real_memory', 'alloc_memory']) {
  renderAllocations({}, `delete liveState.snapshot.slurm.data.sinfo[0].${field}`);
  assertNoFree(['cpus', 'alloc_cpus', 'idle_cpus'].includes(field) ? 'CPU' : 'RAM', 'Not reported');
}

const vacantGpu = 'liveState.snapshot.nodes[0].data.gpus = [{id:0, slurm_gres_index:0, processes:[]}]';
renderAllocations({}, vacantGpu);
assert.equal(allocations.evaluate('ruleCapacity(nodes[0])'), '1 / 1 unallocated');
for (const state of ['DOWN', 'MIXED+DRAIN', 'FAIL', 'MAINT', 'UNKNOWN', 'UNK', 'unk+PLANNED', 'NOT_RESPONDING', 'IDLE*']) {
  renderAllocations({state}, vacantGpu);
  assert.equal(allocations.evaluate('ruleCapacity(nodes[0])'), '— unallocated');
  assert.match(allocations.element('#node-grid').innerHTML, /Allocation unavailable/);
  assertNoFree('CPU', 'Unavailable');
  assertNoFree('RAM', 'Unavailable');
}
renderAllocations({}, 'liveState.error="Request failed"');
assert.equal(rowText('CPU'), 'CPU 4 free / 64');
assert.equal(rowText('RAM'), 'RAM 78 free / 500 GiB');
for (const cause of [
  'liveState.snapshot.slurm.receivedAt = Date.now() - 180000',
  'liveState.error = "Request failed";liveState.snapshot.slurm.receivedAt=Date.now()-180000'
]) {
  renderAllocations({}, cause);
  assertNoFree('CPU', 'Stale');
  assertNoFree('RAM', 'Stale');
}
renderAllocations({}, 'liveState.snapshot.nodes[0].receivedAt = Date.now() - 180000');
assert.equal(rowText('CPU'), 'CPU 4 free / 64');
assert.equal(rowText('RAM'), 'RAM 78 free / 500 GiB');

// Standalone utilization retains its percentage semantics without restoring bars.
for (const [value, expected] of [[0, '0%'], [45, '45%'], [100, '100%'], [null, '—'], [-1, '—'], [101, '—']]) {
  const markup = allocations.evaluate(`resourceMarkup('CPU', ${JSON.stringify(value)})`);
  assert.equal(visibleText(markup), `CPU ${expected}`);
  assert.doesNotMatch(markup, /class="meter|width:[\d.]+%/);
}

console.log('PASS: relocated refresh control and error-only connection status, hidden startup/pause, abort and visibility resume, 15-second cadence, 5-second manual cooldown, quota/error backoff and recovery, incomplete snapshot retention/15-second recovery/expiry/empty-queue handling, retained stale data, 3-minute freshness, independent server reporting and Slurm states/unknowns/compound flags, disk availability/reserves/units/missing/zero/stale handling, card/detail metric bounds/zero/stale/error handling, and Classic bars alongside Slurm CPU/RAM free/total capacity/idle/reserves/invalid/state/freshness handling.');
