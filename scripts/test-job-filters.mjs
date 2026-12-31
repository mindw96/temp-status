import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

// Execute the production scripts with a small DOM. Filter changes must be local
// and retain their meaning when a fresh queue has no matching jobs.
const elements = new Map(), tools = new Map();
let requests = 0;
function element(selector) {
  assert.notEqual(selector, '#partition-filter', 'The removed partition control must not be accessed');
  assert.ok(!['.sample-note', '.node-key', '#sample-details', '.table-footer>span:last-child'].includes(selector),
    `Removed status UI must not be accessed: ${selector}`);
  if (!elements.has(selector)) {
    const listeners = new Map(), attributes = new Map(), classes = new Set();
    elements.set(selector, {innerHTML: '', textContent: '', value: '', disabled: false,
      dataset: {}, classList: {
        toggle(name, enabled) {if (enabled) classes.add(name); else classes.delete(name);},
        contains(name) {return classes.has(name);}
      },
      setAttribute(name, value) {attributes.set(name, String(value));},
      getAttribute(name) {return attributes.get(name) ?? null;}, showModal() {},
      addEventListener(name, callback) {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push(callback);
      },
      dispatch(name, value, options = {}) {
        if (value !== undefined) this.value = value;
        for (const callback of listeners.get(name) || []) callback({target: this, ...options});
      }
    });
  }
  return elements.get(selector);
}
const tabs = ['all', 'RUNNING', 'PENDING'].map(state => {
  const tab = element(`[data-state="${state}"]`); tab.dataset.state = state; return tab;
});
const sortButtons = ['id', 'name', 'user', 'priority'].map(key => {
  const button = element(`[data-job-sort="${key}"]`);
  button.dataset.jobSort = key;
  button.closest = selector => selector === 'th' ? element(`#sort-header-${key}`) : null;
  button.querySelector = selector => selector === '.job-sort-indicator' ? element(`#sort-indicator-${key}`) : null;
  return button;
});
const document = {
  hidden: true, querySelector: element,
  querySelectorAll: selector => selector === '.jobs-tabs [data-state]' ? tabs : selector === '[data-job-sort]' ? sortButtons : [],
  addEventListener() {}, modelContext: {registerTool(tool) {tools.set(tool.name, tool);}}
};
const context = vm.createContext({document, structuredClone, Date, Intl, AbortController,
  window: {addEventListener() {}, dashboardMotion: {openDialog(dialog) {dialog.showModal();}}}, setTimeout() {return 1;}, clearTimeout() {},
  fetch() {requests++; throw new Error('Filters must not request data');}
});
for (const name of ['lab-users.js', 'app.js', 'gpu-jobs.js', 'live.js']) {
  vm.runInContext(await readFile(new URL(`../public/${name}`, import.meta.url), 'utf8'), context);
}
const evaluate = code => vm.runInContext(code, context);
const plain = value => JSON.parse(JSON.stringify(value));
const ids = () => plain(evaluate('filteredJobs().map(job => job.id)'));
const visibleIds = () => [...element('#job-rows').innerHTML.matchAll(/<tr\b[^>]*><td[^>]*>([^<]*)<\/td>/g)].map(match => match[1]);
const apply = toolInput => plain(tools.get('filter_cluster_dashboard').execute(toolInput));
const job = (id, user, target, state = 'RUNNING', extra = {}) => ({
  job_id: String(id), name: `Long training job ${id}`, user, node_list_or_reason: target,
  job_state: state, partition: 'gpu', req_gpus: '1', time: '12:34:56', ...extra
});
function report(queue, reportedNodes = ['devbox', 'server2', 'ubuntu', 'server4']) {
  const snapshot = {nodes: reportedNodes.map(server_name => ({receivedAt: Date.now(), data: {server_name, gpus: []}})),
    slurm: {receivedAt: Date.now(), data: {sinfo: reportedNodes.map(name => ({name, state: 'MIXED'})), squeue: queue}}};
  evaluate(`liveState.snapshot = ${JSON.stringify(snapshot)}; normalizeSnapshot(liveState.snapshot); render();`);
}

// Localized input does not clear the table mid-composition. Both the raw
// Slurm reason and the human-readable label can be found with padded text.
report([job(1, 'mindw', '(Dependency)', 'PENDING', {req_gpus:0}), job(2, 'leejg', 'server2')]);
assert.equal(evaluate('jobs[0].gpus'), '0');
element('#job-search').dispatch('input', '감', {isComposing:true});
assert.deepEqual(visibleIds(), ['1','2']);
element('#job-search').dispatch('compositionend', '  민동욱  ');
assert.deepEqual(visibleIds(), ['1']);
for (const query of ['   Waiting for DEPENDENCY ', ' (Dependency) ']) {
  element('#job-search').dispatch('input', query);
  assert.deepEqual(visibleIds(), ['1']);
}
element('#job-search').dispatch('input', '');

// Policy limits arrive through the same snapshot, including zero-cap pools.
report([]);
const rulePools = [
  ['lg_s1_merging', 6], ['lg_s1_rag', 0], ['lg_s1_leesh', 2], ['lg_s1_open', null], ['lg_s1_cpu', 0],
  ['lg_s2_editing', 3], ['lg_s2_agent', 3], ['lg_s2_chunmei', 2],
  ['lg_s3_shared', 4], ['lg_s4_rag', 4], ['lg_s4_leeki', 2], ['lg_s4_zuchi', 0], ['lg_s4_shared', 0]
].map(([qos, gpus]) => ({qos, gpus}));
const freshRules = () => evaluate(`liveState.error = null;
  liveState.snapshot.slurm.receivedAt = Date.now();
  liveState.snapshot.slurm.data.gpu_rules = {status:'ok', collected_at:new Date().toISOString(), pools:${JSON.stringify(rulePools)}};`);
freshRules();
element('#show-rules').dispatch('click');
assert.match(element('#dialog-content').innerHTML, /GPU allocation rules/);
const ruleSection = node => element('#dialog-content').innerHTML.split('<h3 translate="no">' + node + '</h3>')[1].split('</section>')[0];
const ruleRow = (node, pool) => {
  const row = ruleSection(node).split('<th scope="row">' + pool + '</th>')[1].split('</tr>')[0];
  return [...row.matchAll(/<td[^>]*>([^<]+)<\/td>/g)].map(match => match[1]);
};
assert.deepEqual(ruleRow('Server 1','Merging'), ['0','6','6']);
assert.deepEqual(ruleRow('Server 1','R&amp;R'), ['0','0','0']);
const hiddenRuleNames = /Leesh|Mei|LeeKI|Zuchi|lg_s1_leesh|lg_s2_chunmei|lg_s4_leeki|lg_s4_zuchi/;
assert.deepEqual(ruleRow('Server 4','R&amp;R'), ['0','4','4']);
assert.doesNotMatch(element('#dialog-content').innerHTML, hiddenRuleNames);
assert.deepEqual(ruleRow('Server 2','Editing'), ['0','3','3']);
assert.doesNotMatch(ruleSection('Server 4'), /NDMI/, 'No GPU report cannot prove an NDMI reservation');
assert.deepEqual(ruleRow('Server 3','Shared'), ['0','4','4']);
assert.doesNotMatch(element('#dialog-content').innerHTML, /lg_s1_open|lg_s1_cpu/);
for (const [reason, code] of [
  ['missing rules', 'delete liveState.snapshot.slurm.data.gpu_rules'],
  ['query failure', "liveState.snapshot.slurm.data.gpu_rules.status = 'unavailable'"],
  ['stale source', 'liveState.snapshot.slurm.data.gpu_rules.collected_at = new Date(Date.now() - FRESHNESS_MS - 1).toISOString()'],
  ['future source', 'liveState.snapshot.slurm.data.gpu_rules.collected_at = new Date(Date.now() + 61000).toISOString()'],
  ['stale report', 'liveState.snapshot.slurm.receivedAt -= FRESHNESS_MS'],
  ['failed refresh', "liveState.error = 'Fetch failed'"]
]) {
  freshRules(); evaluate(code);
  assert.match(evaluate('gpuRulesMarkup()'), /Current GPU rules unavailable/, reason);
  assert.doesNotMatch(evaluate('gpuRulesMarkup()'), /<td/, 'Unavailable rules must not look like zero capacity');
}
freshRules();
evaluate("liveState.snapshot.slurm.data.gpu_rules.pools.find(pool => pool.qos === 'lg_s4_zuchi').gpus = 2");
assert.doesNotMatch(evaluate('gpuRulesMarkup()'), /Zuchi|lg_s4_zuchi/, 'Zuchi is excluded regardless of its reported cap');
freshRules();
evaluate("liveState.snapshot.slurm.data.gpu_rules.pools.push({qos:'lg_s1_<img src=x onerror=alert(1)>',gpus:null})");
assert.match(evaluate('gpuRulesMarkup()'), /&lt;img/);
assert.doesNotMatch(evaluate('gpuRulesMarkup()'), /<img/);
assert.match(evaluate('gpuRulesMarkup()'), /Not specified/);
freshRules();
evaluate(`$('#detail-dialog').open = true; $('#detail-dialog').scrollTop = 123;
  liveState.snapshot.slurm.data.gpu_rules.pools[0].gpus = 5; render();`);
assert.deepEqual(ruleRow('Server 1','Merging'), ['0','5','5']);
assert.doesNotMatch(element('#dialog-content').innerHTML, hiddenRuleNames);
assert.equal(element('#detail-dialog').scrollTop, 123, 'Refreshing an open Rule view preserves dialog scroll');

// A live Rule view counts allocations, independent of the table filters, group
// membership or visible GPU processes. Shared devices have no NDMI quota.
report([
  job(1, 'mindw', 'devbox', 'R', {qos:'lg_s1_merging', req_gpus:'8', alloc_gpus:'2'}),
  job(2, 'mindw', 'devbox', 'PD', {qos:'lg_s1_merging', req_gpus:'2'}),
  job(3, 'mindw', 'devbox', 'CD', {qos:'lg_s1_merging', alloc_gpus:'3'}),
  job(4, 'alice', 'server[2,4]', 'R', {qos:'lg_s2_editing', alloc_gpus:'3', gpu_allocations:[
    {node:'server2',gres_indices:[0,1]}, {node:'server4',gres_indices:[1]}
  ]}),
  job(5, 'bob', 'server4', 'R', {qos:'lg_s4_rag', gpu_allocations:[{node:'server4',gres_indices:[0]}]})
]);
freshRules();
evaluate(`liveState.snapshot.nodes[3].data.gpus = [0,1,2,3,4,5,6,7].map(id => ({
  id, slurm_gres_index:id < 2 ? null : id - 2, processes:id === 0 ? [{pid:1},{pid:2}] : []
})); normalizeSnapshot(liveState.snapshot); state.search='unmatched'; render(); state.search='';`);
assert.deepEqual(ruleRow('Server 1','Merging'), ['2','6','4']);
assert.match(evaluate('pendingPoolUsage("lg_s1_merging")'), /Server 1 · Merging · 2 \/ 6 allocated · 4 quota left/);
assert.equal(evaluate('pendingPoolUsage("lg_s1_leesh")'), '');
assert.equal(evaluate('pendingPoolUsage("lg_s4_zuchi")'), '');
assert.deepEqual(ruleRow('Server 2','Editing'), ['2','3','1']);
assert.deepEqual(ruleRow('Server 4','R&amp;R'), ['1','4','3']);
assert.match(ruleSection('Server 4'), /4 \/ 6 unallocated/);
assert.deepEqual(plain(evaluate("slurmCapacity(nodes.find(n => n.id === 'server4'))")), {total: 6, unallocated: 4});
assert.match(ruleSection('Server 4'), /NDMI \(GPU 0–1\).*1 \/ 2 with processes/);
// The open dialog must follow the next report when all eight devices rejoin Slurm.
evaluate(`liveState.snapshot.nodes[3].data.gpus.forEach(g => g.slurm_gres_index = g.id);
  liveState.snapshot.slurm.data.gpu_rules.pools.find(p => p.qos === 'lg_s4_shared').gpus = 4;
  normalizeSnapshot(liveState.snapshot); render();`);
assert.doesNotMatch(ruleSection('Server 4'), /NDMI/);
assert.match(ruleSection('Server 4'), /6 \/ 8 unallocated/);
assert.deepEqual(ruleRow('Server 4', 'Shared'), ['0','4','4']);
evaluate(`liveState.snapshot.nodes[3].receivedAt -= FRESHNESS_MS;
  liveState.snapshot.slurm.data.gpu_rules.pools.find(p=>p.qos==='lg_s2_editing').gpus=1;
  normalizeSnapshot(liveState.snapshot); render();`);
assert.doesNotMatch(ruleSection('Server 4'), /NDMI/);
assert.match(ruleSection('Server 4'), /— unallocated/);
assert.deepEqual(ruleRow('Server 2','Editing'), ['2','1','0'], 'A reduced cap cannot leave negative quota');
report([
  job(6, 'alice', 'devbox', 'R', {alloc_gpus:'2'}),
  job(7, 'bob', 'server[2,4]', 'R', {qos:'lg_s2_agent', alloc_gpus:'3'}),
  job(8, 'bob', 'server4', 'CG', {qos:'lg_s4_rag', req_gpus:'1'})
]);
freshRules();
evaluate('render()');
assert.deepEqual(ruleRow('Server 1','Merging'), ['—','6','—'], 'Missing QoS makes the affected node ambiguous');
assert.deepEqual(ruleRow('Server 2','A&amp;D'), ['—','3','—'], 'Never charge a multi-node total to one server');
assert.deepEqual(ruleRow('Server 4','R&amp;R'), ['—','4','—'], 'A request is not an allocation');
assert.deepEqual(ruleRow('Server 2','Editing'), ['0','3','3']);
evaluate('showGroups(); render();');
assert.match(element('#dialog-content').innerHTML, /Research groups/);
assert.doesNotMatch(element('#dialog-content').innerHTML, /GPU allocation rules/);
element('#detail-dialog').open = false;
assert.equal(requests, 0, 'Opening and refreshing Rule uses the existing snapshot');

// Exact names and compressed/multiple-node allocations, with no range expansion.
for (const [hostlist, name, expected] of [
  ['server20', 'server2', false], ['server2', 'server2', true],
  ['devbox,server2', 'server2', true], ['devbox server2', 'devbox', true],
  ['server[2,4]', 'server2', true], ['server[2,4]', 'server3', false],
  ['devbox,server[2-4],ubuntu', 'ubuntu', true], ['server[2-4]', 'server4', true],
  ['server[2-4]', 'server20', false], ['server[02-04]', 'server02', true],
  ['server[02-04]', 'server2', false], ['server[2-4]', 'server02', false],
  ['rack[1-2]node[01-03]', 'rack2node03', true],
  ['rack[1-2]node[01-03]', 'rack3node03', false],
  ['server[1-999999999999999999999999999999]', 'server2', true],
  ['server[2-4', 'server2', false], ['server[[2]]', 'server2', false],
  ['server[4-2]', 'server2', false], ['server[a-z]', 'server2', false]
]) assert.equal(evaluate(`hostlistContains(${JSON.stringify(hostlist)}, ${JSON.stringify(name)})`), expected, `${hostlist} / ${name}`);

const original = [
  job(1, 'alice', 'devbox'), job(2, 'alice', 'server2'), job(3, 'bob', 'server[2,4]'),
  job(4, 'alice', '(Resources)', 'PENDING', {req_node_list: 'server2', batch_host: 'server2'}),
  job(5, 'bob', 'server20'), job(6, 'alice', 'server2', 'PENDING'),
  job(7, 'alice', '(null)', 'CONFIGURING'), job(8, 'carol', 'ubuntu')
];
report(original);
let nodeRenders = 0;
context.window.dashboardMotion.captureMeters = () => {nodeRenders++;};
assert.deepEqual(plain(evaluate('jobFilterServers()')), ['devbox', 'server2', 'ubuntu', 'server4']);
assert.match(element('#job-user-filter').innerHTML, /value="alice"/);
assert.match(element('#job-server-filter').innerHTML, /value="@unassigned"/);
assert.equal(element('#reset-job-filters').disabled, true);
assert.deepEqual(apply({server: 'server2'}).visibleJobIds, ['2', '3', '4']);
assert.equal(element('#total-jobs').textContent, 3);
assert.equal(element('#running-jobs').textContent, 2);
assert.equal(element('#pending-jobs').textContent, 1);
assert.deepEqual(apply({user: 'alice'}).visibleJobIds, ['2', '4']);
assert.deepEqual(apply({search: 'training job 3'}).visibleJobIds, []);
assert.match(element('#job-rows').innerHTML, /No matching jobs/);
assert.deepEqual(apply({user: 'bob'}).visibleJobIds, ['3']);
assert.deepEqual(apply({server: 'devbox'}).visibleJobIds, []);
assert.deepEqual(apply({server: '@unassigned', user: 'alice', search: ''}).visibleJobIds, ['4', '6', '7']);
assert.equal(element('#pending-jobs').textContent, 2);
assert.deepEqual(apply({jobState: 'PENDING'}).visibleJobIds, ['4', '6']);
assert.throws(() => apply({partition: 'gpu'}), /Unsupported filter/);
assert.equal(tools.get('filter_cluster_dashboard').inputSchema.properties.partition, undefined);
assert.throws(() => apply({server: 'server20'}), /Unsupported filter/);
assert.throws(() => apply({user: 123}), /Unsupported filter/);

element('#reset-job-filters').dispatch('click');
assert.equal(nodeRenders, 0, 'Filtering and resetting jobs must not rebuild GPU cards');
delete context.window.dashboardMotion.captureMeters;

// The reason is a compact entry point to the same job dialog used by the name
// and arrow. Keep Slurm's original detail and explain the reported blocker.
for (const [raw, label, explanation] of [
  ['(QOSGrpGRES)', 'Pool resource limit', 'all jobs using this QoS'],
  ['QOSMaxGRESPerUser', 'User GPU limit', 'this user'],
  ['(JobArrayTaskLimit)', 'Array task limit', 'simultaneously'],
  ['(job requeued in held state)', 'Held after requeue', 'released'],
  ['(DependencyNeverSatisfied)', 'Dependency cannot be satisfied', 'cannot meet'],
  ['(Dependency)', 'Waiting for dependency', 'another job'],
  ['(JobHeldUser)', 'Held by user', 'account coordinator'],
  ['(Resources)', 'Insufficient resources', 'at the same time'],
  ['(Priority)', 'Waiting for priority', 'higher priority'],
  ['(Nodes required for job are DOWN, DRAINED or reserved for jobs in higher priority partitions)', 'Requested node unavailable', 'required node'],
  ['(ReqNodeNotAvail, UnavailableNodes:server2)', 'Requested node unavailable', 'required node']
]) {
  report([job(109, 'alice', raw, 'PD', {qos:'lg_s1_rag'})]);
  const row = element('#job-rows').innerHTML;
  assert.ok(row.includes('class="job-reason" data-job="109"'), raw);
  assert.ok(row.includes('>' + label + '</button>') && row.includes(explanation), raw);
  evaluate('showJob("109")');
  const details = element('#dialog-content').innerHTML;
  assert.ok(details.includes(raw) && details.includes(explanation), raw);
  if (raw.includes('QOS')) assert.ok(details.includes('lg_s1_rag'));
}
report([job(109, 'alice', '', 'PD', {reason:'job_requeued_in_held_state'})]);
assert.match(element('#job-rows').innerHTML, />Held after requeue<\/button>/);
assert.match(evaluate('jobDetailMarkup("109")'), /job_requeued_in_held_state/);
report([job(109, 'alice', '(QOSGrpGRES)', 'PD', {qos:'lg_s1_merging'}),
  job(110, 'bob', 'devbox', 'R', {qos:'lg_s1_merging',alloc_gpus:'6'})]);
freshRules();
assert.match(evaluate('jobDetailMarkup("109")'), /6 \/ 6 allocated · 0 quota left/);
evaluate('liveState.snapshot.slurm.receivedAt -= FRESHNESS_MS');
assert.doesNotMatch(evaluate('jobDetailMarkup("109")'), /quota left/);
report([job(109, 'alice', '(<unknown "code">)', 'PD'), job(110, 'bob', 'constructor', 'PD')]);
assert.match(element('#job-rows').innerHTML, /&lt;unknown &quot;code&quot;&gt;/);
assert.doesNotMatch(element('#job-rows').innerHTML, /<unknown|native code/);
assert.match(evaluate('jobDetailMarkup("109")'), /&lt;unknown &quot;code&quot;&gt;/);
report([job(109, 'alice', 'server2')]);
assert.doesNotMatch(element('#job-rows').innerHTML, /job-reason/);
assert.doesNotMatch(evaluate('jobDetailMarkup("109")'), /Pending reason/);

// Pending jobs are associated only with explicitly requested nodes. A reason,
// apparent target, batch host, or shared partition is not a server assignment.
// Prefer the scheduler code if a generic node message masks the pool limit.
report([job(109,'alice','(Nodes required for job are DOWN, DRAINED or reserved for jobs in higher priority partitions)','PD',
  {reason:'QOSGrpGRES',qos:'lg_s1_merging'}),job(110,'bob','devbox','R',{qos:'lg_s1_merging',alloc_gpus:'6'})]);
freshRules();
evaluate('render()');
assert.match(element('#job-rows').innerHTML, /Pool resource limit · Merging 6\/6/);
assert.match(evaluate('jobDetailMarkup("109")'), /data-pool-node="devbox"/);
assert.match(evaluate('gpuRulesMarkup("devbox")'), /rule-target/);
assert.doesNotMatch(evaluate('gpuRulesMarkup()'), /quota-open/);
evaluate('myUser="leesh"');
assert.match(evaluate('gpuRulesMarkup()'), /class="rule-my-group"><th scope="row">Merging/);
evaluate('myUser=""');

const factors = {age:45, site:2746, association:0, fairshare:0, job_size:0, partition:0, qos:0, tres:0, nice:0};
report([job(42,'alice','(Priority)','PD',{priority:2791,priority_factors:factors})]);
assert.match(element('#job-rows').innerHTML, /job-priority-button" data-job="42"/);
evaluate('showPriority("42")');
assert.match(element('#dialog-content').innerHTML,/2,791.*Site policy.*\+2,746.*Waiting time.*\+45/s);
assert.doesNotMatch(element('#dialog-content').innerHTML,/Nice adjustment|rounded|weighted GPU-hours/);
evaluate('liveState.snapshot.slurm.data.priority_policy="labgpu24_v1"');
assert.match(evaluate('priorityMarkup("42")'), /GPU allocation history.*weighted GPU-hours.*\+2,746.*1,000 points over 7 days.*\+45/s);
report([job(42,'alice','(Priority)','PD',{priority:2788,priority_factors:{...factors,nice:-2}})]);
assert.match(evaluate('priorityMarkup("42")'), /Nice adjustment.*-2.*rounded/s);
report([job(42,'alice','(Priority)','PD',{priority:9})]);
assert.match(evaluate('priorityMarkup("42")'), /total score only/);
evaluate('liveState.error="Failed"');
assert.doesNotMatch(evaluate('priorityMarkup("42")'), /priority-score|Site policy/);
evaluate('liveState.error=null');
report([job(42,'alice','devbox','R',{time_limit:'1-01:00:00',time:'29:00'})]);
assert.match(evaluate('priorityMarkup("42")'), /no longer pending/);
assert.match(evaluate('jobDetailMarkup("42")'), /1d 31m.*Time limit reached at \(est\.\).*KST/s);
for (const time of ['invalid','0:99:00','-1:11:00','07:23:77']) {
  report([job(42,'alice','devbox','R',{time_limit:'10:00:00',time})]);
  assert.doesNotMatch(evaluate('jobDetailMarkup("42")'), /Time remaining|Time limit reached/);
}
// Show the last reported Slurm time budget only when a running job is close to its limit.
const targetRows = () => element('#job-rows').innerHTML;
report([job(42, 'alice', 'devbox', 'R', {time_limit:'06:00:00', time:'05:52:00'}),
  job(43, 'bob', '(Resources)', 'PD', {time_limit:'00:10:00', time:'00:00', req_node_list:'ubuntu'})]);
assert.match(targetRows(), /class="job-state">Running ·.*>Server 1<.*class="job-limit".*8m left/);
assert.match(targetRows(), /class="job-state">Pending ·.*>Server 3 requested<.*Insufficient resources/);
tabs[2].dispatch('click');
assert.doesNotMatch(targetRows(), /class="job-state"|class="job-limit"/);
assert.match(targetRows(), /Requested: Server 3/);
tabs[1].dispatch('click');
assert.doesNotMatch(targetRows(), /class="job-state"/);
assert.match(targetRows(), /8m left/);
tabs[0].dispatch('click');
evaluate("liveState.error = 'Unavailable'; renderJobs()");
assert.doesNotMatch(targetRows(), /class="job-limit"/);
evaluate("liveState.error = null; liveState.snapshot.slurm.receivedAt -= FRESHNESS_MS; renderJobs()");
assert.doesNotMatch(targetRows(), /class="job-limit"/);
for (const [time_limit, time, hint] of [
  ['01:00:00','44:59'], ['01:00:00','45:00','15m left'], ['1-00:00:00','23:59:59','1s left'],
  ['00:01:00','01:00','Limit reached'], ['00:01:00','01:01','Limit reached'],
  ['UNLIMITED','12:00'], ['00:00:00','00:00'], ['00:10:00','invalid'], ['00:10:00',undefined]
]) {
  report([job(42, 'alice', 'devbox', 'R', {time_limit, time})]);
  if (hint) assert.ok(targetRows().includes(hint));
  else assert.doesNotMatch(targetRows(), /class="job-limit"/);
}
const pendingQueue = [
  job(101, 'alice', '(Resources)', 'PENDING', {req_node_list: 'devbox,server2', batch_host: 'ubuntu', priority: 12345}),
  job(102, 'alice', '(Priority)', 'PD', {req_node_list: 'server[2,4]', priority: 0}),
  job(103, 'bob', '(Resources)', 'PENDING', {req_node_list: 'server20'}),
  job(104, 'bob', '(ReqNodeNotAvail, UnavailableNodes:server2)', 'PENDING', {batch_host: 'server2', priority: '12345'}),
  job(105, 'alice', 'server2', 'PENDING', {req_node_list: '(null)', batch_host: 'server2', priority: null}),
  job(106, 'alice', '(Resources)', 'PENDING', {req_node_list: ' ubuntu ', priority: 4294967294}),
  job(107, 'bob', 'server4', 'RUNNING', {req_node_list: 'server2', priority: 56789})
];
report(pendingQueue);
const priorityCells = () => [...element('#job-rows').innerHTML.matchAll(/<td class="mono job-priority">(?:<button [^>]*>)?([^<]+)(?:<\/button>)?<\/td>/g)].map(([, score]) => score);
assert.deepEqual(priorityCells(), ['12,345', '0', '—', '—', '—', '—', '—']);
assert.doesNotMatch(element('#job-rows').innerHTML, />Priority \d/);
for (const [id, score] of [[101, '12,345'], [102, '0']]) {
  evaluate(`showJob('${id}')`);
  assert.ok(element('#dialog-content').innerHTML.includes(`<dt>Slurm priority</dt><dd>${score}</dd>`));
}
evaluate('showJob("107")');
assert.doesNotMatch(element('#dialog-content').innerHTML, /Slurm priority/);
assert.deepEqual(apply({server: 'server2'}).visibleJobIds, ['101', '102']);
assert.equal(element('#total-jobs').textContent, 2);
assert.equal(element('#pending-jobs').textContent, 2);
assert.equal(element('#running-jobs').textContent, 0);
assert.deepEqual(apply({server: 'devbox'}).visibleJobIds, ['101']);
assert.deepEqual(apply({server: 'server4'}).visibleJobIds, ['102', '107']);
assert.deepEqual(apply({server: 'ubuntu'}).visibleJobIds, ['106']);
assert.match(element('#job-rows').innerHTML, /Server 3 requested/);
assert.deepEqual(apply({server: '@unassigned'}).visibleJobIds, ['101', '102', '103', '104', '105', '106']);
assert.match(element('#job-rows').innerHTML, /Server not specified/);
// Search accepts reported hostnames and display aliases, but not batch hosts.
assert.deepEqual(apply({server: '', search: 'devbox'}).visibleJobIds, ['101']);
assert.deepEqual(apply({search: 'Server 1'}).visibleJobIds, ['101']);
assert.deepEqual(apply({search: 'Server 3'}).visibleJobIds, ['106']);
assert.deepEqual(apply({search: 'Server1'}).visibleJobIds, ['101']);
assert.deepEqual(apply({search: 'Server3'}).visibleJobIds, ['106']);
assert.deepEqual(apply({server: 'server2', search: '', user: 'bob'}).visibleJobIds, []);
assert.deepEqual(apply({user: 'alice', jobState: 'PENDING'}).visibleJobIds, ['101', '102']);
assert.deepEqual(apply({jobState: 'RUNNING'}).visibleJobIds, []);
assert.equal(element('#pending-jobs').textContent, 2, 'Status counts retain the user/server filters');
evaluate('showJob("106")');
assert.match(element('#dialog-content').innerHTML, /<dt>Requested nodes<\/dt><dd>Server 3<\/dd>/);
assert.doesNotMatch(element('#dialog-content').innerHTML, /<dt>Assigned nodes<\/dt><dd>Server 3/);
evaluate('showJob("105")');
assert.match(element('#dialog-content').innerHTML, /<dt>Requested nodes<\/dt><dd>Not specified<\/dd>/);
assert.doesNotMatch(element('#dialog-content').innerHTML, /Slurm priority/);
element('#reset-job-filters').dispatch('click');
evaluate('liveState.snapshot.slurm.receivedAt -= FRESHNESS_MS; renderJobs(); showJob("101");');
assert.deepEqual(priorityCells(), pendingQueue.map(() => '—'));
assert.doesNotMatch(element('#dialog-content').innerHTML, /Slurm priority/);

// Missing or malformed metadata cannot silently assign a pending job. Slurm's
// common empty sentinels also remain in the unassigned view without throwing.
const noRequest = [undefined, null, '', '  ', '(null)', '(none)', 'None', 'N/A', '—', 123, {}, ['server2']];
element('#reset-job-filters').dispatch('click');
report(noRequest.map((req_node_list, index) => job(200 + index, 'alice', 'server2', 'PENDING', {req_node_list, batch_host: 'server2'})));
assert.deepEqual(apply({server: 'server2'}).visibleJobIds, []);
assert.equal(apply({server: '@unassigned'}).visibleJobIds.length, noRequest.length);
assert.match(element('#job-rows').innerHTML, /Server not specified/);
assert.equal(visibleIds().length, 10);

// Pending pagination includes requested-server jobs and resets/clamps when
// filters change or a new report moves the job from requested to assigned nodes.
element('#reset-job-filters').dispatch('click');
report(Array.from({length: 23}, (_, index) => job(300 + index, 'alice', '(Resources)', 'PENDING', {req_node_list: 'server2'})));
apply({server: 'server2', user: 'alice', jobState: 'PENDING'});
assert.equal(element('#pending-jobs').textContent, 23);
assert.equal(visibleIds().length, 10);
assert.equal(element('#page-number').textContent, '1 / 3');
element('#next-page').onclick();
element('#next-page').onclick();
assert.deepEqual(visibleIds(), ['320', '321', '322']);
report([job(300, 'alice', 'server4', 'RUNNING', {req_node_list: 'server2'})]);
assert.deepEqual(ids(), []);
assert.equal(element('#page-number').textContent, '1 / 1');
assert.deepEqual(apply({server: 'server4', jobState: 'RUNNING'}).visibleJobIds, ['300']);
assert.deepEqual(apply({server: '@unassigned', jobState: 'all'}).visibleJobIds, []);

// Filter controls reset page immediately, without a fetch, and each combines
// with the others. Clear filters returns the entire queue and first page.
element('#reset-job-filters').dispatch('click');
report(Array.from({length: 36}, (_, index) => job(index + 1, index % 2 ? 'bob' : 'alice', 'server2')));
assert.deepEqual(visibleIds(), Array.from({length: 10}, (_, index) => String(index + 1)));
assert.equal(element('#page-number').textContent, '1 / 4');
assert.equal(element('#result-count').textContent, '36 jobs · Showing 1–10');
assert.equal(element('#prev-page').disabled, true);
assert.equal(element('#next-page').disabled, false);
element('#next-page').onclick();
assert.deepEqual(visibleIds(), Array.from({length: 10}, (_, index) => String(index + 11)));
assert.equal(element('#result-count').textContent, '36 jobs · Showing 11–20');
element('#prev-page').onclick();
assert.equal(element('#page-number').textContent, '1 / 4');
evaluate('liveState.page = 4; renderJobs();');
assert.deepEqual(visibleIds(), ['31', '32', '33', '34', '35', '36']);
assert.equal(element('#page-number').textContent, '4 / 4');
assert.equal(element('#result-count').textContent, '36 jobs · Showing 31–36');
assert.equal(element('#prev-page').disabled, false);
assert.equal(element('#next-page').disabled, true);
// A refreshed queue that shrinks clamps to its last valid page.
report(Array.from({length: 21}, (_, index) => job(index + 1, index % 2 ? 'bob' : 'alice', 'server2')));
assert.equal(element('#page-number').textContent, '3 / 3');
assert.deepEqual(visibleIds(), ['21']);
assert.equal(element('#result-count').textContent, '21 jobs · Showing 21–21');
report(Array.from({length: 36}, (_, index) => job(index + 1, index % 2 ? 'bob' : 'alice', 'server2')));
evaluate('liveState.page = 4; renderJobs();');
element('#job-user-filter').dispatch('change', 'alice');
assert.equal(evaluate('liveState.page'), 1);
assert.equal(ids().length, 18);
assert.equal(element('#page-number').textContent, '1 / 2');
assert.equal(visibleIds().length, 10);
evaluate('liveState.page = 2;');
element('#job-server-filter').dispatch('change', 'server2');
assert.equal(evaluate('liveState.page'), 1);
evaluate('liveState.page = 2;');
element('#job-search').dispatch('input', 'training');
assert.equal(evaluate('liveState.page'), 1);
evaluate('liveState.page = 2;');
tabs[1].dispatch('click');
assert.equal(evaluate('liveState.page'), 1);
assert.equal(evaluate('state.jobState'), 'RUNNING');
evaluate('liveState.page = 2;');
apply({user: 'bob'});
assert.equal(evaluate('liveState.page'), 1);

// A disappearing selected user is retained. Refresh must not broaden a filter
// to all users when their final job finishes or the whole queue becomes empty.
report([job(40, 'carol', 'devbox')]);
assert.deepEqual(ids(), []);
assert.equal(element('#job-user-filter').value, 'bob');
assert.match(element('#job-user-filter').innerHTML, /bob · No current jobs/);
assert.equal(element('#job-server-filter').value, 'server2');
report([]);
assert.deepEqual(ids(), []);
assert.equal(element('#job-user-filter').value, 'bob');
assert.equal(evaluate('state.server'), 'server2');
assert.match(element('#job-rows').innerHTML, /colspan="7"/);
assert.match(element('#job-rows').innerHTML, /No jobs in the latest report/);
assert.equal(element('#page-number').textContent, '1 / 1');
assert.equal(element('#prev-page').disabled, true);
assert.equal(element('#next-page').disabled, true);
report([job(41, 'bob', 'server2')]);
assert.deepEqual(ids(), ['41']);
assert.doesNotMatch(element('#job-user-filter').innerHTML, /No current jobs/);

// Unknown nodes reported by Slurm are also selectable, ordered after the lab
// aliases. A vanished selected node remains selected as a zero-match option.
report([job(42, 'bob', 'extra-node')], ['devbox', 'extra-node']);
assert.deepEqual(apply({server: 'extra-node'}).visibleJobIds, ['42']);
report([job(43, 'bob', 'devbox')]);
assert.equal(element('#job-server-filter').value, 'extra-node');
assert.match(element('#job-server-filter').innerHTML, /extra-node · No current jobs/);
assert.deepEqual(ids(), []);

// Partition changes do not limit the remaining user/server filters or node cards.
element('#reset-job-filters').dispatch('click');
apply({user: 'bob', server: 'devbox'});
report([job(43, 'bob', 'devbox', 'RUNNING', {partition: 'other'})]);
assert.equal(evaluate('state.partition'), undefined);
assert.deepEqual(ids(), ['43']);
assert.deepEqual(plain(evaluate('currentNodes().map(node => node.id)')), ['devbox', 'server2', 'ubuntu', 'server4']);

// Clearing also clears the shared status and search filters.
apply({jobState: 'RUNNING', search: 'job'});
element('#reset-job-filters').dispatch('click');
assert.deepEqual(plain(evaluate('state')), {jobState: 'all', search: '', user: '', server: '', group: ''});
assert.equal(evaluate('liveState.page'), 1);
assert.equal(element('#job-search').value, '');
assert.equal(element('#job-user-filter').value, '');
assert.equal(element('#job-server-filter').value, '');
assert.equal(element('#reset-job-filters').disabled, true);
assert.deepEqual(ids(), ['43']);
assert.equal(requests, 0);

// Group membership is based on the owner's exact username and combines with
// the current filters. A refresh with no jobs must keep the selection active.
const groupQueue = [
  ...Array.from({length: 11}, (_, index) => job(300 + index, 'mindw', 'server2')),
  job(91, 'mindw', 'server2', 'RUNNING', {name: 'Group probe'}),
  job(92, 'mindw', 'devbox', 'RUNNING', {name: 'Group probe'}),
  job(93, 'mindw', '(Resources)', 'PENDING', {name: 'Group probe', req_node_list: 'server2'}),
  job(94, 'kimhy', 'server2', 'RUNNING', {name: 'Group probe'}),
  job(95, 'mindw-guest', 'server2', 'RUNNING', {name: 'Group probe'}),
  job(96, 'nash', 'server4'),
  job(97, 'kangmk', 'server4')
];
const groupFilter = element('#job-group-filter');
report(groupQueue);
assert.match(groupFilter.innerHTML, /<option value="">All groups<\/option>/);
assert.match(groupFilter.innerHTML, /<option translate="no" value="RAG&amp;Reasoning">RAG&amp;Reasoning<\/option>/);
element('#next-page').onclick();
assert.equal(evaluate('liveState.page'), 2);
groupFilter.dispatch('change', 'RAG&Reasoning');
assert.equal(evaluate('liveState.page'), 1);
assert.equal(element('#reset-job-filters').disabled, false);
assert.deepEqual(apply({server: 'server2', search: 'group probe', jobState: 'RUNNING'}).visibleJobIds, ['91', '94']);
assert.deepEqual(apply({user: 'mindw'}).visibleJobIds, ['91']);
report([]);
assert.equal(groupFilter.value, 'RAG&Reasoning');
assert.deepEqual(ids(), []);
report(groupQueue);
assert.deepEqual(ids(), ['91']);
element('#reset-job-filters').dispatch('click');
assert.equal(groupFilter.value, '');
assert.equal(element('#reset-job-filters').disabled, true);
assert.ok(ids().includes('95'), 'All groups includes users outside the group list');
groupFilter.dispatch('change', 'Unassigned');
assert.deepEqual(ids(), ['96', '97']);
element('#reset-job-filters').dispatch('click');

// Escaping still protects names in widened cells, titles, and select labels.
const unusualName = 'Training <script> & "full name"';
report([job(44, 'user<one>"', 'devbox', 'RUNNING', {name: unusualName})]);
const markup = element('#job-rows').innerHTML;
const cells = markup.match(/<td(?:\s|>).*?<\/td>/g) || [];
assert.equal(cells.length, 7);
assert.match(cells[3], /class="mono job-priority">—<\/td>/);
assert.match(cells[4], />1<\/td>/);
assert.match(cells[5], /class="job-target-cell\b/);
assert.match(cells[6], /class="table-arrow"/);
assert.match(markup, /class="job-name-cell"/);
assert.match(markup, /title="Training &lt;script&gt; &amp; &quot;full name&quot;"/);
assert.doesNotMatch(markup, /<script>|partition-chip|12:34:56|class="job-status\b/);
assert.match(element('#job-user-filter').innerHTML, /user&lt;one&gt;&quot;/);

// Requested nodes are untrusted report text in both the row and detail dialog.
const unusualRequest = 'server2<script> & "host"';
report([job(45, 'alice', '(Resources)', 'PENDING', {req_node_list: unusualRequest})]);
assert.match(element('#job-rows').innerHTML, /server2&lt;script&gt; &amp; &quot;host&quot;/);
assert.doesNotMatch(element('#job-rows').innerHTML, /<script>/);
evaluate('showJob("45")');
assert.match(element('#dialog-content').innerHTML, /server2&lt;script&gt; &amp; &quot;host&quot;/);
assert.doesNotMatch(element('#dialog-content').innerHTML, /<script>/);

// Requested memory preserves units and scope without turning missing data into
// zero, or treating an explicit all-node-memory request as a zero allocation.
for (const [raw, expected] of [
  [{req_mem: '4G', req_mem_scope: 'total'}, '4 GiB total'],
  [{job_id: '46_[2-8%3]', req_mem: '59G', req_mem_scope: 'total'}, '59 GiB per array task'],
  [{req_mem: '32768M', req_mem_scope: 'node'}, '32 GiB per node'],
  [{req_mem: '2048M', req_mem_scope: 'cpu'}, '2 GiB per CPU'],
  [{req_mem: '512Mc'}, '512 MiB per CPU'],
  [{req_mem: '1.5Tn'}, '1.5 TiB per node'],
  [{req_mem: '64G'}, '64 GiB'],
  [{req_mem: '0M', req_mem_scope: 'node'}, 'All node memory'],
  [{req_mem: '0n'}, 'All node memory'],
  ...[{}, {req_mem: ''}, {req_mem: '-4G'}, {req_mem: 'NaN'},
    {req_mem: '<script>'}, {req_mem: '0'}, {req_mem: '0', req_mem_scope: 'total'},
    {req_mem: '4Gc', req_mem_scope: 'total'}].map(raw => [raw, 'Not reported'])
]) {
  report([job(46, 'alice', 'devbox', 'RUNNING', {req_cpus: '2', ...raw})]);
  evaluate(`showJob(${JSON.stringify(raw.job_id || '46')})`);
  const dialog = element('#dialog-content').innerHTML;
  assert.ok(dialog.includes(`<dt>Requested RAM</dt><dd>${expected}</dd>`), JSON.stringify(raw));
  assert.match(dialog, /<dt>Requested CPUs<\/dt><dd>2<\/dd>/);
  assert.doesNotMatch(dialog, /<script>/);
}
report([job(47, 'alice', '(Priority)', 'PENDING', {req_mem: '32G', req_mem_scope: 'total'})]);
evaluate('showJob("47")');
assert.match(element('#dialog-content').innerHTML, /<dt>Requested RAM<\/dt><dd>32 GiB total<\/dd>/);
assert.match(element('#dialog-content').innerHTML, /<dt>Requested CPUs<\/dt><dd>Not reported<\/dd>/);

// Runtime limits come only from the dedicated field, for pending and running
// jobs alike. Elapsed time remains separate, and unavailable is never zero.
for (const [value, expected] of [
  ['00:30:00', '30m'], ['01:30:00', '1h 30m'],
  ['2-00:00:00', '2d'], ['1-12:01:05', '1d 12h 1m 5s'],
  ['30-00:00:00', '30d'], ['00:00:00', '0s'], ['UNLIMITED', 'Unlimited'],
  ...[undefined, null, '', 'NOT_SET', '90', 90, {}, '<script>', '1-24:00:00',
    '01:60:00', '-01:30:00', '00:00:60'].map(value => [value, 'Not reported'])
]) {
  for (const state of ['RUNNING', 'PENDING']) {
    report([job(48, 'alice', state === 'PENDING' ? '(Resources)' : 'devbox', state,
      {time_limit: value, time: '12:34:56'})]);
    evaluate('showJob("48")');
    const dialog = element('#dialog-content').innerHTML;
    assert.ok(dialog.includes(`<dt>Requested time limit</dt><dd>${expected}</dd>`), JSON.stringify({value, state}));
    assert.ok(dialog.includes(`<dt>Elapsed</dt><dd>${state === 'PENDING' ? 'Not started' : '12h 34m 56s'}</dd>`));
    assert.doesNotMatch(dialog, /<script>/);
  }
}

// Requested and allocated GPUs must not be derived from the number of devices
// with matching processes. Multiple processes on one device still mean one GPU.
report([job(54901, 'alice', 'server2', 'RUNNING', {req_gpus: '2', alloc_gpus: '2'})]);
evaluate(`liveState.snapshot.nodes.find(n => n.data.server_name === 'server2').data.gpus = [
  {id: 0, processes: [{pid: 10, slurm_job_id: '54901'}, {pid: 11, slurm_job_id: '54901'}]},
  {id: 2, processes: []}
]; normalizeSnapshot(liveState.snapshot); showJob('54901');`);
assert.match(element('#dialog-content').innerHTML, /<dt>Requested GPUs<\/dt><dd>2<\/dd>/);
assert.match(element('#dialog-content').innerHTML, /<dt>Slurm allocated GPUs<\/dt><dd>2<\/dd>/);
assert.match(element('#dialog-content').innerHTML, /<dt>GPUs with observed processes<\/dt><dd>1 GPU · Server 2 \/ GPU 0<\/dd>/);
assert.doesNotMatch(element('#dialog-content').innerHTML, /Server 2 \/ GPU 2/);
evaluate(`liveState.snapshot.slurm.receivedAt = Date.now() - FRESHNESS_MS - 1; showJob('54901');`);
assert.match(element('#dialog-content').innerHTML, /Unavailable while Slurm data is stale/);
assert.doesNotMatch(element('#dialog-content').innerHTML, /1 GPU ·/);
for (const [state, raw, expected] of [
  ['RUNNING', {req_gpus: '0', alloc_gpus: '0'}, '0'],
  ['RUNNING', {req_gpus: '2'}, 'Not reported'],
  ['PENDING', {req_gpus: '2'}, 'Not allocated yet']
]) {
  report([job(48, 'alice', 'server2', state, raw)]);
  evaluate('showJob("48")');
  assert.ok(element('#dialog-content').innerHTML.includes(`<dt>Slurm allocated GPUs</dt><dd>${expected}</dd>`));
}

// Allocation owns the card even with zero utilization and no GPU processes.
// Node3 deliberately has an NVML index that differs from its GRES index.
const ownerQueue = [
  job(54901, 'ryujh', 'server2', 'RUNNING', {req_gpus: '2', alloc_gpus: '2',
    gpu_allocations: [{node: 'server2', gres_indices: [0, 2]}]}),
  job(54902, 'ryujh', 'server2', 'RUNNING', {req_gpus: '2', alloc_gpus: '2',
    gpu_allocations: [{node: 'server2', gres_indices: [3, 5]}]}),
  job(60000, 'alice', 'ubuntu', 'RUNNING', {gpu_allocations: [{node: 'ubuntu', gres_indices: [2]}]}),
  job(60001, 'pending-user', '(Resources)', 'PENDING', {gpu_allocations: [{node: 'server2', gres_indices: [1]}]})
];
report(ownerQueue);
evaluate(`liveState.snapshot.nodes.find(n => n.data.server_name === 'server2').data.gpus =
  Array.from({length: 8}, (_, id) => ({id, minor_number: id, slurm_gres_index: id,
    gpu_utilization: 0, vram_total_mb: 49152, vram_total_used_mb: 4,
    processes: id === 0 ? [{pid: 10, slurm_job_id: '54901'}] : []}));
liveState.snapshot.nodes.find(n => n.data.server_name === 'ubuntu').data.gpus =
  [2, 3, 0, 1].map((minor, id) => ({id, minor_number: minor, slurm_gres_index: minor, processes: []}));
normalizeSnapshot(liveState.snapshot); render();`);
assert.deepEqual(plain(evaluate("nodes.find(n => n.id === 'server2').gpus.map(g => g.allocationRecords.map(r => r.jobId))")),
  [['54901'], [], ['54901'], ['54902'], [], ['54902'], [], []]);
assert.deepEqual(plain(evaluate("nodes.find(n => n.id === 'ubuntu').gpus.map(g => g.allocationRecords.map(r => r.jobId))")),
  [['60000'], [], [], []]);
const idleMarkup = () => evaluate("gpuBlockMarkup(nodes.find(n => n.id === 'server2'), nodes.find(n => n.id === 'server2').gpus[2])");
const cardOccupied = markup => markup.match(/^<div class="([^"]*)"/)[1].split(/\s+/).includes('occupied');
const cardUnallocated = markup => markup.match(/^<div class="([^"]*)"/)[1].split(/\s+/).includes('unallocated');
assert.doesNotMatch(element('#node-grid').innerHTML, /class="gpu-blocks|class="gpu-slot/);
assert.equal(cardOccupied(idleMarkup()), true, 'A reserved, idle GPU highlights its detail card');
assert.equal(cardUnallocated(idleMarkup()), false, 'A reserved GPU with no process is not gray');
assert.match(idleMarkup(), /data-source="allocation"/);
assert.match(idleMarkup(), /54901/); assert.match(idleMarkup(), /ryujh/);
assert.match(idleMarkup(), /aria-label="UTIL"[^>]*aria-valuenow="0"/);
assert.match(idleMarkup(), /류정환\(ryujh\)/);
assert.doesNotMatch(idleMarkup(), /No process observed|Observed: ryujh/);
assert.equal(evaluate("nodes.find(n => n.id === 'server2').gpus[2].allocated"), true);
// Compact cards keep the GPU and owner ahead of the job name and put measured
// metrics last. Multiple records must retain every link, with one GPU label.
const singleCard = idleMarkup();
const gpuAt = singleCard.indexOf('>GPU 2</span>');
const ownerAt = singleCard.indexOf('class="gpu-job-meta"');
const nameAt = singleCard.indexOf('class="gpu-job-name"');
const metricsAt = singleCard.indexOf('class="gpu-metrics"');
assert.ok(ownerAt >= 0 && ownerAt < gpuAt && gpuAt < nameAt && nameAt < metricsAt);
// An unallocated GPU reserves the same job-name line without inventing a job
// or user. Keep the reason accessible and keep real warnings visible.
const vacantCard = evaluate(`(() => {
  const node = nodes.find(n => n.id === 'server2');
  return gpuBlockMarkup(node, node.gpus[1]);
})()`);
assert.equal(cardOccupied(vacantCard), false);
assert.equal(cardUnallocated(vacantCard), true, 'A fresh mapped GPU with no allocation is gray');
const emptySlot = server => evaluate(`(() => {
  const node = nodes.find(n => n.id === ${JSON.stringify(server)});
  return gpuBlockMarkup(node, node.gpus[1]);
})()`);
evaluate(`liveState.snapshot.slurm.data.squeue.push({
  job_id:'77701', job_state:'R', node_list_or_reason:'server2', req_gpus:'1', alloc_gpus:'1', gpu_allocations:null
}); normalizeSnapshot(liveState.snapshot);`);
assert.equal(cardUnallocated(emptySlot('server2')), false);
assert.match(emptySlot('server2'), /<span class="gpu-job-status">Allocation unavailable<\/span>/);
evaluate("showNode('server2')");
assert.match(element('#dialog-content').innerHTML, /<span class="gpu-job-empty">Allocation unavailable<\/span>/);
assert.equal(cardUnallocated(emptySlot('ubuntu')), true, 'Missing Server 2 indices do not affect another server');
evaluate(`Object.assign(liveState.snapshot.slurm.data.squeue.at(-1), {req_gpus:'', alloc_gpus:''});
  normalizeSnapshot(liveState.snapshot);`);
assert.equal(cardUnallocated(emptySlot('server2')), true, 'A job with no GPU request does not suppress an unallocated slot');
evaluate('liveState.snapshot.slurm.data.squeue.pop(); normalizeSnapshot(liveState.snapshot);');
for (const override of ["{stale:true}", "{slurmFresh:false}", "{isCloud:true}"]) {
  assert.equal(cardUnallocated(evaluate(`(() => {
    const node = nodes.find(n => n.id === 'server2');
    return gpuBlockMarkup({...node,...${override}}, node.gpus[1]);
  })()`)), false);
}
assert.equal(cardUnallocated(evaluate(`(() => {
  const node = nodes.find(n => n.id === 'server2');
  return gpuBlockMarkup(node, {...node.gpus[1], error:'unavailable'});
})()`)), false);
assert.match(vacantCard, /<span class="gpu-card-header"><span class="gpu-job-status idle-note">Unallocated<\/span><span class="gpu-job-index gpu-id">GPU 1<\/span><\/span>/);
assert.match(vacantCard, /<span class="gpu-job-name gpu-job-placeholder" aria-hidden="true">&nbsp;<\/span>/);
assert.doesNotMatch(vacantCard, /data-job=|gpu-job-id|gpu-job-user/);
assert.ok(vacantCard.indexOf('gpu-job-placeholder') < vacantCard.indexOf('class="gpu-metrics"'));
assert.equal(evaluate(`(() => {
  const node = nodes.find(n => n.id === 'server2');
  return gpuJobsMarkup(node, node.gpus[1]);
})()`), '<span class="gpu-job-empty">Unallocated</span>');
assert.match(evaluate(`(() => {
  const node = nodes.find(n => n.id === 'server2');
  return gpuBlockMarkup(node, {...node.gpus[1], error: 'unavailable'});
})()`), /<span class="gpu-job-status">GPU report unavailable<\/span>/);
const sharedCard = evaluate(`(() => {
  const node = nodes.find(n => n.id === 'server2'), gpu = node.gpus[2];
  return gpuBlockMarkup(node, {...gpu, jobRecords: [...gpu.jobRecords, ...node.gpus[3].jobRecords]});
})()`);
assert.deepEqual([...sharedCard.matchAll(/data-job="([^"]+)"/g)].map(match => match[1]), ['54901', '54902']);
assert.equal([...sharedCard.matchAll(/>GPU 2<\/span>/g)].length, 1);
assert.equal([...sharedCard.matchAll(/class="gpu-job-name"/g)].length, 2);
assert.match(sharedCard, />Long training job 54901<\/span>/);
assert.match(sharedCard, />Long training job 54902<\/span>/);
assert.match(sharedCard, /class="gpu-more" data-node="server2" data-detail-gpu="2".*>\+1 more<\/button>/);
assert.ok(sharedCard.lastIndexOf('class="gpu-job-name"') < sharedCard.indexOf('class="gpu-metrics"'));
assert.equal([...sharedCard.matchAll(/role="meter"/g)].length, 2);
evaluate('showJob("54901")');
assert.match(element('#dialog-content').innerHTML, /<dt>Allocated GPU devices<\/dt><dd>Server 2 \/ GPU 0, Server 2 \/ GPU 2<\/dd>/);
assert.match(element('#dialog-content').innerHTML, /<dt>GPUs with observed processes<\/dt><dd>1 GPU · Server 2 \/ GPU 0<\/dd>/);
// A fresh node with a missing map cannot use its display index as a substitute.
evaluate("delete liveState.snapshot.nodes.find(n => n.data.server_name === 'server2').data.gpus[2].slurm_gres_index; normalizeSnapshot(liveState.snapshot);");
assert.doesNotMatch(idleMarkup(), /54901|ryujh/);
assert.match(idleMarkup(), /<span class="gpu-job-status">Allocation unavailable<\/span>/);
assert.equal(cardOccupied(idleMarkup()), false, 'Missing device mapping cannot invent an allocation highlight');
assert.equal(cardUnallocated(idleMarkup()), false, 'A missing device mapping is not an unallocated GPU');
evaluate("liveState.snapshot.nodes.find(n => n.data.server_name === 'server2').data.gpus[2].slurm_gres_index = 2; liveState.snapshot.slurm.receivedAt = Date.now() - FRESHNESS_MS - 1; normalizeSnapshot(liveState.snapshot);");
assert.doesNotMatch(idleMarkup(), /54901|ryujh/);
assert.match(idleMarkup(), /<span class="gpu-job-status">Slurm data stale<\/span>/);
assert.equal(cardOccupied(idleMarkup()), false, 'Stale Slurm ownership cannot keep an idle GPU highlighted');
assert.equal(cardUnallocated(idleMarkup()), false, 'Stale Slurm ownership is not an unallocated GPU');
// Ending a job clears its allocation on the next snapshot, even if an older
// node report still contains process information for that job.
evaluate("liveState.snapshot.slurm.receivedAt = Date.now(); liveState.snapshot.slurm.data.squeue = liveState.snapshot.slurm.data.squeue.filter(j => j.job_id !== '54901'); normalizeSnapshot(liveState.snapshot);");
assert.doesNotMatch(idleMarkup(), /54901|ryujh/);
assert.match(idleMarkup(), /Unallocated/);
assert.equal(cardOccupied(idleMarkup()), false, 'Ending an idle job clears the card highlight');

// Model badges describe reported hardware, independently of reservations or
// activity. Removing the state badge must not alter allocation ownership.
const fullQueue = [job(61000, 'mindw', 'server2', 'RUNNING', {req_gpus: '4', alloc_gpus: '4',
  gpu_allocations: [{node: 'server2', gres_indices: [0, 1, 2, 3]}]})];
const renderFullNode = (code = '') => {
  evaluate('liveState.error = null');
  report(fullQueue, ['server2']);
  evaluate(`liveState.snapshot.nodes[0].data.gpus =
    [2, 3, 0, 1].map((gres, id) => ({id, slurm_gres_index: gres, gpu_name: 'NVIDIA RTX A6000',
      gpu_utilization: 0, vram_total_mb: 49152, vram_total_used_mb: 4, processes: []}));
    ${code}; normalizeSnapshot(liveState.snapshot); renderNodes();`);
};
const renderedBadge = () => {
  const html = element('#node-grid').innerHTML;
  const match = html.match(/<span class="node-model-badge"[^>]*>([^<]*)(?:<span class="node-unallocated"> · \d+ unallocated<\/span>)?<\/span>/);
  assert.ok(match, 'Reported GPU model and count must render in the header');
  assert.doesNotMatch(html, /class="state-badge|class="node-model"/);
  return match[1];
};
renderFullNode();
assert.equal(renderedBadge(), 'A6000 × 4');
assert.equal(evaluate('nodes[0].state'), 'MIXED');
assert.deepEqual(plain(evaluate('nodes[0].gpus.map(g => g.util)')), [0, 0, 0, 0]);
assert.deepEqual(plain(evaluate('nodes[0].gpus.map(g => g.processes.length)')), [0, 0, 0, 0]);
assert.deepEqual(plain(evaluate('nodes[0].gpus.map(g => g.allocated)')), [true, true, true, true]);
assert.match(element('#node-grid').innerHTML, /민동욱\(mindw\)/);

const firstCard = () => evaluate('gpuBlockMarkup(nodes[0], nodes[0].gpus[0])');
assert.equal(cardOccupied(firstCard()), true);

// Missing activity metrics do not erase a fresh, verified allocation.
renderFullNode('liveState.snapshot.nodes[0].data.gpus.forEach(g => {g.gpu_utilization = null; g.vram_total_used_mb = null;})');
assert.equal(renderedBadge(), 'A6000 × 4');
assert.deepEqual(plain(evaluate('nodes[0].gpus.map(g => g.allocated)')), [true, true, true, true]);
assert.match(element('#node-grid').innerHTML, /민동욱\(mindw\)/);
assert.equal(cardOccupied(firstCard()), true, 'Missing activity metrics do not erase allocation color');
renderFullNode('liveState.snapshot.nodes[0].data.gpus[0].collection_error = "GPU metrics unavailable"');
assert.equal(cardOccupied(firstCard()), true, 'A metrics error does not erase verified Slurm ownership');
assert.match(firstCard(), /data-source="allocation"/);

// A process is an explicit observation, not a reservation. Only a fresh,
// error-free node report may keep this fallback highlighted.
for (const [reason, code, expected] of [
  ['fresh process', '', true],
  ['stale node', 'liveState.snapshot.nodes[0].receivedAt = Date.now() - FRESHNESS_MS - 1', false],
  ['failed refresh', 'liveState.error = "Request failed"', false],
  ['GPU collection error', 'liveState.snapshot.nodes[0].data.gpus[0].collection_error = "unavailable"', false],
  ['stale Slurm, fresh process', 'liveState.snapshot.slurm.receivedAt = Date.now() - FRESHNESS_MS - 1', true]
]) {
  renderFullNode(`liveState.snapshot.slurm.data.squeue[0].gpu_allocations = [];
    liveState.snapshot.nodes[0].data.gpus[0].processes = [{pid: 10, slurm_job_id: '61000', username: 'mindw'}];
    ${code}`);
  assert.equal(cardOccupied(firstCard()), expected, reason);
  assert.doesNotMatch(firstCard(), /data-source="allocation"/, reason);
  if (expected) assert.match(firstCard(), /Observed: 민동욱\(mindw\)/, reason);
}

// Mixed inventories count each model separately; missing reports never imply
// installed hardware. Compacting must preserve distinct model identities.
for (const [model, expected] of [
  ['NVIDIA RTX A6000', 'A6000 × 4'],
  ['NVIDIA H200 NVL', 'H200 × 4'],
  ['NVIDIA RTX PRO 6000 Blackwell Server Edition', 'RTX PRO 6000 × 4'],
  ['NVIDIA RTX 6000 Ada Generation', 'RTX 6000 Ada Generation × 4'],
  ['', 'Unknown model × 4']
]) {
  renderFullNode(`liveState.snapshot.nodes[0].data.gpus.forEach(g => {g.gpu_name = ${JSON.stringify(model)}})`);
  assert.equal(renderedBadge(), expected);
}
renderFullNode(`liveState.snapshot.nodes[0].data.gpus.forEach((g, index) => {
  g.gpu_name = index < 2 ? (index ? 'RTX A6000' : 'NVIDIA RTX A6000') : 'NVIDIA H200 NVL';
})`);
assert.equal(renderedBadge(), 'A6000 × 2 / H200 × 2');
for (const code of ['liveState.snapshot.nodes[0].data.gpus = []', 'liveState.snapshot.nodes = []']) {
  renderFullNode(code);
  assert.equal(renderedBadge(), 'No GPU report');
}
renderFullNode('liveState.snapshot.nodes[0].data.gpus[0].gpu_name = "<script> & \\"model\\""');
assert.match(element('#node-grid').innerHTML, /&lt;script&gt; &amp; &quot;model&quot; × 1/);
assert.doesNotMatch(element('#node-grid').innerHTML, /<script>/);

for (const [reason, code] of [
  ['one free GPU', 'liveState.snapshot.slurm.data.squeue[0].gpu_allocations[0].gres_indices = [0, 1, 2]'],
  ['process activity alone', `liveState.snapshot.slurm.data.squeue[0].gpu_allocations = [];
    liveState.snapshot.nodes[0].data.gpus.forEach(g => {g.gpu_utilization = 100; g.vram_total_used_mb = 49152; g.processes = [{pid: g.id + 1, slurm_job_id: '61000', username: 'mindw'}];})`],
  ['failed idle card', 'liveState.snapshot.slurm.data.squeue = []; liveState.snapshot.nodes[0].data.gpus[1].collection_error = "unavailable"'],
  ['drained node', 'liveState.snapshot.slurm.data.sinfo[0].state = "MIXED+DRAIN"; liveState.snapshot.slurm.data.squeue = []'],
  ['duplicate device map', 'liveState.snapshot.nodes[0].data.gpus[1].slurm_gres_index = 2'],
  ['missing device map', 'delete liveState.snapshot.nodes[0].data.gpus[1].slurm_gres_index'],
  ['negative device map', 'liveState.snapshot.nodes[0].data.gpus[1].slurm_gres_index = -1'],
  ['noninteger device map', 'liveState.snapshot.nodes[0].data.gpus[1].slurm_gres_index = 1.5'],
  ['string device map', 'liveState.snapshot.nodes[0].data.gpus[1].slurm_gres_index = "3"'],
  ['missing Slurm report', 'liveState.snapshot.slurm = null'],
  ['stale node report', 'liveState.snapshot.nodes[0].receivedAt = Date.now() - FRESHNESS_MS - 1'],
  ['stale Slurm report', 'liveState.snapshot.slurm.receivedAt = Date.now() - FRESHNESS_MS - 1'],
  ['failed refresh', 'liveState.error = "Request failed"'],
  ['cloud node', 'liveState.snapshot.nodes[0].data.source_type = "cloud"'],
  ['pending job', 'liveState.snapshot.slurm.data.squeue[0].job_state = "PENDING"'],
  ['completed job', 'liveState.snapshot.slurm.data.squeue[0].job_state = "COMPLETED"']
]) {
  renderFullNode(code);
  assert.equal(renderedBadge(), 'A6000 × 4', reason);
  const summary = element('#node-grid').innerHTML.match(/class="node-unallocated"> · (\d+) unallocated/);
  const counts = {'one free GPU': '1', 'process activity alone': '0', 'pending job': '4', 'completed job': '4'};
  assert.equal(summary?.[1], counts[reason], reason);
  if (reason === 'failed refresh') {
    assert.match(element('#node-grid').innerHTML, /Last reported · Live status unavailable/);
    assert.match(element('#node-grid').innerHTML, /data-source="last-allocation"/);
    assert.doesNotMatch(element('#node-grid').innerHTML, /data-source="allocation"| my-gpu| unallocated/);
  }
  if (['missing Slurm report', 'stale node report', 'stale Slurm report'].includes(reason)) {
    assert.deepEqual(plain(evaluate('nodes[0].gpus.map(g => g.allocated)')), [false, false, false, false], reason);
    assert.doesNotMatch(element('#node-grid').innerHTML, /data-source="allocation"/, reason);
    assert.match(element('#node-grid').innerHTML, reason === 'stale node report' ? /Server Off · GPUs unavailable/ : /GPU data stale|Slurm data stale/, reason);
  }
}
for (const status of ['DOWN', 'MIXED+DRAIN', 'FAIL', 'MAINT', 'UNKNOWN', 'NOT_RESPONDING', 'POWER_DOWN', 'REBOOT', 'FUTURE', 'ALLOCATED*']) {
  renderFullNode(`liveState.snapshot.slurm.data.sinfo[0].state = ${JSON.stringify(status)}`);
  assert.equal(renderedBadge(), 'A6000 × 4');
  assert.equal(evaluate('nodes[0].state'), status);
  evaluate('showNode("server2")');
  assert.ok(element('#dialog-content').innerHTML.includes(status));
}
evaluate('liveState.error = null');

// Display names do not change account identities, filtering, or job ownership.
element('#reset-job-filters').dispatch('click');
const namedJobs = [job(701, 'mindw', 'devbox'), job(702, 'kimjh', 'server2'),
  job(703, 'phdkimjh', 'server2'), job(704, 'guest-user', 'ubuntu')];
report(namedJobs);
assert.equal(evaluate('Object.keys(userDisplayNames).length'), 28);
assert.equal(evaluate('displayUserName("mindw")'), '민동욱(mindw)');
assert.equal(evaluate('displayUserName("phdkimjh")'), '김정환(phdkimjh)');
for (const unknown of ['guest-user', 'constructor', '__proto__', 'Mindw']) {
  assert.equal(evaluate(`displayUserName(${JSON.stringify(unknown)})`), unknown);
}
assert.match(element('#job-user-filter').innerHTML, /value="mindw">민동욱\(mindw\)<\/option>/);
assert.match(element('#job-rows').innerHTML, /김지호\(kimjh\)/);
assert.match(element('#job-rows').innerHTML, /guest-user/);
for (const search of ['민동욱', 'mindw', '민동욱(mindw)']) assert.deepEqual(apply({search}).visibleJobIds, ['701']);
assert.deepEqual(apply({search: '김정환', server: 'server2'}).visibleJobIds, ['703']);
assert.deepEqual(apply({search: '', server: '', user: 'mindw'}).visibleJobIds, ['701']);
assert.equal(evaluate('state.user'), 'mindw');
assert.deepEqual(plain(evaluate('jobs.map(j => j.user)')), ['mindw', 'kimjh', 'phdkimjh', 'guest-user']);
evaluate('showJob("703")');
assert.match(element('#dialog-content').innerHTML, /김정환\(phdkimjh\)/);
report([job(704, 'guest-user', 'ubuntu')]);
assert.match(element('#job-user-filter').innerHTML, /value="mindw">민동욱\(mindw\) · No current jobs/);
element('#reset-job-filters').dispatch('click');

// Sorting covers the entire filtered queue before pagination and starts in
// descending order. Numeric IDs and Slurm array subtasks retain natural order.
const shuffledIds = ['99', '1000', '2', '101', '100_10', '7', '100', '20', '100_2', '3', '999', '10', '42', '4', '8'];
const ascendingIds = ['2', '3', '4', '7', '8', '10', '20', '42', '99', '100', '100_2', '100_10', '101', '999', '1000'];
report(shuffledIds.map(id => job(id, 'mindw', 'devbox')));
assert.deepEqual(ids(), shuffledIds, 'No sort is forced before the user selects a column');
assert.deepEqual(plain(evaluate('jobSort')), {key: null, direction: 'desc'});
for (const key of ['id', 'name', 'user', 'priority']) {
  assert.equal(element(`#sort-header-${key}`).getAttribute('aria-sort'), 'none');
  assert.equal(element(`#sort-indicator-${key}`).textContent, '↕');
}
const unsortedSnapshot = plain(evaluate('jobs'));
element('#next-page').onclick();
assert.equal(evaluate('liveState.page'), 2);
sortButtons[0].dispatch('click');
assert.deepEqual(plain(evaluate('jobSort')), {key: 'id', direction: 'desc'});
assert.equal(evaluate('liveState.page'), 1, 'Choosing a sort returns to the first page');
assert.deepEqual(ids(), ascendingIds.toReversed());
assert.deepEqual(visibleIds(), ascendingIds.toReversed().slice(0, 10));
assert.equal(element('#total-jobs').textContent, shuffledIds.length);
assert.equal(element('#sort-header-id').getAttribute('aria-sort'), 'descending');
assert.equal(element('#sort-indicator-id').textContent, '↓');
assert.equal(sortButtons[0].classList.contains('is-active'), true);
assert.match(sortButtons[0].getAttribute('aria-label'), /sort ascending$/);
element('#next-page').onclick();
assert.deepEqual(visibleIds(), ['8', '7', '4', '3', '2']);
sortButtons[0].dispatch('click');
assert.deepEqual(ids(), ascendingIds);
assert.deepEqual(visibleIds(), ascendingIds.slice(0, 10));
assert.equal(element('#sort-header-id').getAttribute('aria-sort'), 'ascending');
assert.equal(element('#sort-indicator-id').textContent, '↑');
assert.match(sortButtons[0].getAttribute('aria-label'), /sort descending$/);
assert.deepEqual(plain(evaluate('jobs')), unsortedSnapshot, 'Sorting never mutates the source job array or its rows');

// Names use case-insensitive natural text order; matching names use the job ID
// in the same direction, so refreshed input order cannot shuffle tied rows.
const sortingQueue = [
  job(2, 'mindw', 'devbox', 'RUNNING', {name: 'train2'}),
  job(10, 'ryujh', '(Resources)', 'PENDING', {name: 'train10', req_node_list: 'server2'}),
  job(20, 'kangjh', 'devbox', 'RUNNING', {name: 'Alpha'}),
  job(21, 'kimjh', 'server2', 'RUNNING', {name: 'alpha'}),
  job(30, 'mindw', 'server2', 'RUNNING', {name: 'beta'}),
  job(31, 'kangjh', 'devbox', 'RUNNING', {name: 'beta'})
];
report(sortingQueue);
sortButtons[1].dispatch('click');
assert.deepEqual(plain(evaluate('jobSort')), {key: 'name', direction: 'desc'});
assert.deepEqual(ids(), ['10', '2', '31', '30', '21', '20']);
assert.equal(element('#sort-header-id').getAttribute('aria-sort'), 'none');
assert.equal(element('#sort-header-name').getAttribute('aria-sort'), 'descending');
assert.equal(sortButtons[0].classList.contains('is-active'), false);
sortButtons[1].dispatch('click');
assert.deepEqual(ids(), ['20', '21', '30', '31', '2', '10']);
report(sortingQueue.toReversed());
assert.deepEqual(ids(), ['20', '21', '30', '31', '2', '10']);
assert.equal(element('#sort-header-name').getAttribute('aria-sort'), 'ascending');

// User sorting follows visible Korean names, not account IDs (류 precedes 민).
// Unknown users retain their account labels and natural numerical ordering.
sortButtons[2].dispatch('click');
assert.deepEqual(plain(evaluate('jobSort')), {key: 'user', direction: 'desc'});
assert.deepEqual(ids(), ['30', '2', '10', '21', '31', '20']);
assert.equal(element('#sort-header-name').getAttribute('aria-sort'), 'none');
assert.equal(element('#sort-header-user').getAttribute('aria-sort'), 'descending');
sortButtons[2].dispatch('click');
assert.deepEqual(ids(), ['20', '31', '21', '10', '2', '30']);
assert.deepEqual(apply({user: 'mindw'}).visibleJobIds, ['2', '30']);
assert.deepEqual(apply({server: 'server2'}).visibleJobIds, ['30']);
assert.deepEqual(apply({jobState: 'PENDING'}).visibleJobIds, []);
element('#reset-job-filters').dispatch('click');
assert.deepEqual(ids(), ['20', '31', '21', '10', '2', '30']);
assert.deepEqual(plain(evaluate('jobSort')), {key: 'user', direction: 'asc'}, 'Clearing filters preserves the selected sort');
const refreshedQueue = [...sortingQueue.toReversed(), job(40, 'mindw', 'devbox', 'RUNNING', {name: 'train3'})];
report(refreshedQueue);
assert.deepEqual(ids(), ['20', '31', '21', '10', '2', '30', '40']);
assert.deepEqual(apply({user: 'mindw', search: 'train'}).visibleJobIds, ['2', '40']);
report([]);
assert.deepEqual(ids(), []);
assert.equal(element('#sort-header-user').getAttribute('aria-sort'), 'ascending');
report(refreshedQueue);
assert.deepEqual(ids(), ['2', '40'], 'Both filtering and sorting persist after an empty report');
element('#reset-job-filters').dispatch('click');
report([job(61, 'guest10', 'devbox'), job(60, 'guest2', 'devbox')]);
assert.deepEqual(ids(), ['60', '61']);
sortButtons[2].dispatch('click');
assert.deepEqual(ids(), ['61', '60']);
const validSort = plain(evaluate('jobSort'));
evaluate('setJobSort("partition")');
assert.deepEqual(plain(evaluate('jobSort')), validSort, 'Unsupported columns cannot replace the active sort');

const priorityQueue = [
  job(7, 'mindw', '(Resources)', 'PENDING', {priority: 0}),
  job(60, 'mindw', 'devbox', 'RUNNING', {priority: 999999}),
  job(91, 'mindw', '(Resources)', 'PENDING', {priority: 9}),
  job(12, 'mindw', '(Resources)', 'PENDING', {priority: '50000'}),
  job(11, 'mindw', '(Resources)', 'PD', {priority: 12345}),
  job(23, 'mindw', '(Resources)', 'PENDING', {priority: 9}),
  job(70, 'mindw', '(Resources)', 'PENDING')
];
report(priorityQueue);
const prioritySource = plain(evaluate('jobs'));
const priorityButton = element('[data-job-sort="priority"]');
priorityButton.dispatch('click');
assert.deepEqual(visibleIds(), ['11', '91', '23', '7', '70', '60', '12']);
assert.equal(element('#sort-header-priority').getAttribute('aria-sort'), 'descending');
assert.equal(element('#sort-indicator-priority').textContent, '↓');
assert.equal(element('#sort-header-user').getAttribute('aria-sort'), 'none');
assert.match(priorityButton.getAttribute('aria-label'), /sort ascending$/);
priorityButton.dispatch('click');
assert.deepEqual(visibleIds(), ['7', '23', '91', '11', '12', '60', '70']);
assert.equal(element('#sort-header-priority').getAttribute('aria-sort'), 'ascending');
assert.equal(element('#sort-indicator-priority').textContent, '↑');
assert.match(priorityButton.getAttribute('aria-label'), /sort descending$/);
assert.deepEqual(plain(evaluate('jobs')), prioritySource, 'Priority sorting preserves collector data');
evaluate('liveState.snapshot.slurm.receivedAt -= FRESHNESS_MS; renderJobs();');
assert.deepEqual(visibleIds(), ['7', '11', '12', '23', '60', '70', '91']);
assert.deepEqual(priorityCells(), Array(priorityQueue.length).fill('—'));
report(priorityQueue.toReversed());
assert.deepEqual(visibleIds(), ['7', '23', '91', '11', '12', '60', '70'], 'A fresh report restores score order');
assert.equal(requests, 0, 'Every sort and filter change remains local');

// Group/pool badges follow fresh job QoS, even for an idle allocation. A
// group member can use either pool; their username and GPU index are not proof.
const renderPoolNode = (code = '', server = 'server4', qoses = ['lg_s4_rag', 'lg_s4_shared', 'lg_s4_open', 'unknown', undefined]) => {
  evaluate('liveState.error = null');
  report(qoses.map((qos, id) =>
    job(72000 + id, 'kimhy', server, 'RUNNING', {qos,
      gpu_allocations: [{node: server, gres_indices: [id]}]})), [server]);
  evaluate(`liveState.snapshot.nodes[0].data.gpus = Array.from({length: 8}, (_, id) =>
    ({id, slurm_gres_index: id, gpu_utilization: 0, processes: []}));
    ${code}; normalizeSnapshot(liveState.snapshot); renderNodes();`);
};
const poolCard = id => evaluate(`gpuBlockMarkup(nodes[0], nodes[0].gpus[${id}])`);
const poolLabels = html => [...html.matchAll(/class="gpu-pool-badge"[^>]*>([^<]*)<\/span>/g)].map(match => match[1]);
renderPoolNode();
assert.deepEqual(poolLabels(poolCard(0)), ['R&amp;R']);
assert.deepEqual(poolLabels(poolCard(1)), ['Shared']);
assert.deepEqual(poolLabels(poolCard(2)), ['Shared'], 'Server 4 Unassigned/open jobs use the Shared display label');
for (const id of [0, 1]) {
  assert.match(poolCard(id), /김하영\(kimhy\)/);
  assert.match(poolCard(id), /data-source="allocation"/);
  assert.match(poolCard(id), /data-allocation=/);
  assert.equal(evaluate(`nodes[0].gpus[${id}].processes.length`), 0);
}
for (const id of [3, 4, 5]) assert.deepEqual(poolLabels(poolCard(id)), [], 'Unknown/missing QoS and idle GPUs have no pool badge');
renderPoolNode('', 'server4', []);
assert.equal(evaluate('ruleCapacity(nodes[0])'), '8 / 8 unallocated');
for (const id of [0,1]) assert.match(poolCard(id), /Unallocated/);
for (const missing of [[0], [0,1], [0,1,2,3,4,5,6,7]]) {
  renderPoolNode(`for (const id of ${JSON.stringify(missing)}) liveState.snapshot.nodes[0].data.gpus[id].slurm_gres_index = null;`, 'server4', []);
  assert.match(poolCard(0), /Allocation unavailable/);
  assert.doesNotMatch(element('#node-grid').innerHTML, /NDMI/);
  assert.equal(evaluate('ruleCapacity(nodes[0])'), '— unallocated');
}
const ndmiLayout = `liveState.snapshot.nodes[0].data.gpus.forEach(g => g.slurm_gres_index = g.id < 2 ? null : g.id - 2);
  liveState.snapshot.nodes[0].data.gpus[0].id = '0';
  liveState.snapshot.nodes[0].data.gpus[0].processes = [{username:'kimhy', slurm_job_id:'72000'}];`;
renderPoolNode(ndmiLayout, 'server4', [undefined]);
assert.deepEqual(poolLabels(poolCard(0)), ['NDMI'], 'Occupied NDMI slots do not require a matching QoS');
assert.deepEqual(poolLabels(poolCard(1)), [], 'An idle NDMI slot has no badge');
assert.match(poolCard(1), /<span class="gpu-job-status">Allocation NDMI<\/span>/);
renderPoolNode(ndmiLayout + "liveState.snapshot.nodes[0].data.gpus[0].processes.push({slurm_job_id:'72001'});", 'server4', ['lg_s4_rag', 'lg_s4_zuchi']);
assert.equal(evaluate('nodes[0].gpus[0].jobRecords.length'), 2);
assert.deepEqual(poolLabels(poolCard(0)), ['NDMI'], 'Multiple jobs on an NDMI slot still show only one project badge');
renderPoolNode('', 'server2', ['lg_s4_rag', 'lg_s4_shared', 'lg_s4_open', 'lg_s4_zuchi', 'lg_s4_leeki', 'lg_s1_leesh']);
assert.deepEqual(poolLabels(element('#node-grid').innerHTML), [], 'QoS must match the server as well as the job');
for (const [server, qoses, labels, title] of [
  ['devbox', ['lg_s1_rag', 'lg_s1_merging', 'lg_s1_leesh', 'lg_s1_open', 'lg_s1_cpu', '__proto__'], ['R&amp;R', 'Merging', 'Leesh'], 'Merging allocation'],
  ['server2', ['lg_s2_editing', 'lg_s2_agent', 'lg_s2_chunmei', 'lg_s2_open', 'lg_s2_cpu', 'lg_s1_rag'], ['Editing', 'A&amp;D', 'Mei'], 'Agent&amp;Diffusion allocation'],
  ['server4', ['lg_s4_rag', 'lg_s4_shared', 'lg_s4_open', 'lg_s4_zuchi', 'lg_s4_leeki', 'lg_s4_cpu'], ['R&amp;R', 'Shared', 'Shared', 'Zuchi', 'LeeKI'], 'Shared allocation']
]) {
  renderPoolNode('', server, qoses);
  assert.deepEqual(poolLabels(element('#node-grid').innerHTML), labels);
  assert.deepEqual([...element('#node-grid').innerHTML.matchAll(/data-pool="([^"]*)"/g)].map(m => m[1]), labels);
  assert.ok(poolCard(1).includes(`title="${title}"`));
  assert.match(poolCard(0), /김하영\(kimhy\)/, 'A user name cannot override the reported job QoS');
  for (const [reason, code] of [
    ['stale node', 'liveState.snapshot.nodes[0].receivedAt = Date.now() - FRESHNESS_MS - 1'],
    ['stale Slurm', 'liveState.snapshot.slurm.receivedAt = Date.now() - FRESHNESS_MS - 1'],
    ['failed refresh', 'liveState.error = "Request failed"']
  ]) {
    renderPoolNode(code, server, qoses);
    assert.deepEqual(poolLabels(element('#node-grid').innerHTML), [], `${server}: ${reason}`);
  }
}
renderPoolNode('', 'ubuntu', ['lg_s1_rag', 'lg_s2_agent', 'lg_s2_chunmei', 'lg_s4_shared']);
assert.deepEqual(poolLabels(element('#node-grid').innerHTML), [], 'Unconfigured servers do not inherit other pool labels');
evaluate('liveState.error = null');

// Identity is a local shortcut. It must never imply ownership from a process
// name or from membership of a group, or transfer a pin to another user's ID.
const prefs = new Map();
context.window.localStorage = {setItem:(k,v)=>prefs.set(k,v), removeItem:k=>prefs.delete(k)};
context.window.dashboardMotion.closeDialog = dialog => {dialog.open = false;};
element('#my-account').focus = () => {};
element('#reset-job-filters').dispatch('click');
const personal = [
  job(200, 'alice', 'devbox', 'R', {alloc_gpus:'1',gpu_allocations:[{node:'devbox',gres_indices:[0]}]}),
  job(201, 'bob', 'devbox', 'R', {alloc_gpus:'1',gpu_allocations:[{node:'devbox',gres_indices:[1]}]}),
  job(202, 'alice', '(Priority)', 'PD')
];
report(personal);
evaluate(`liveState.snapshot.nodes[0].data.gpus = [0,1].map(id => ({id, slurm_gres_index:id,
  processes:id===1 ? [{username:'alice'}] : []})); normalizeSnapshot(liveState.snapshot); render();`);
element('#my-jobs').dispatch('click');
assert.match(element('#dialog-content').innerHTML,/민동욱\(mindw\)/);
assert.match(element('#dialog-content').innerHTML,/value="alice"/);
element('#my-account').value = 'alice';
element('#my-jobs-form').onsubmit({preventDefault(){}});
assert.equal(element('#my-jobs').getAttribute('aria-pressed'), 'true');
assert.deepEqual(ids().sort(), ['200', '202']);
assert.equal((element('#node-grid').innerHTML.match(/ my-gpu/g)||[]).length, 1);
const savedJobPrefs = () => JSON.parse(prefs.get('gpu-dashboard-my-jobs'));
assert.equal(savedJobPrefs().owner, 'alice');
tabs[1].dispatch('click');
element('#job-server-filter').dispatch('change','devbox');
assert.equal(savedJobPrefs().server, 'devbox');
assert.equal(savedJobPrefs().tab, 'RUNNING');
assert.deepEqual(ids(), ['200']);
element('#reset-job-filters').dispatch('click');
assert.equal(element('#my-jobs').getAttribute('aria-pressed'), 'false');
element('#my-jobs').dispatch('click');
assert.equal(element('#job-user-filter').value, 'alice');
evaluate('jobSort.key="id"; jobSort.direction="asc"; showJob("202")');
element('#pin-job').dispatch('click');
assert.deepEqual(ids(), ['202','200']);
assert.equal(savedJobPrefs().pins.length, 1);
assert.doesNotMatch(JSON.stringify(savedJobPrefs()), /Long training/);
evaluate('liveState.snapshot.slurm.receivedAt -= FRESHNESS_MS; normalizeSnapshot(liveState.snapshot); render()');
assert.doesNotMatch(element('#node-grid').innerHTML, / my-gpu/);
assert.equal(savedJobPrefs().pins.length, 1);
report([job(202,'bob','devbox')]);
assert.equal(savedJobPrefs().pins.length, 0);
assert.deepEqual(ids(), []);
element('#my-jobs-settings').dispatch('click');
element('#forget-account').onclick();
assert.equal(prefs.size, 0);
assert.equal(element('#my-jobs-settings').hidden, true);
assert.equal(requests, 0);

// The demo renderer has the same seven-column, ten-row pagination contract.
evaluate('liveState.mode = "demo"; nodes = demoData.nodes; jobs = demoData.jobs; partitionMeta = demoData.partitions; renderJobs();');
evaluate('renderNodes()');
assert.equal(renderedBadge(), 'H100 × 8');
assert.match(element('#node-grid').innerHTML, />RTX 4090 × 4<\/span>/);
assert.doesNotMatch(element('#node-grid').innerHTML, /NVIDIA/);
assert.equal((element('#job-rows').innerHTML.match(/<td(?:\s|>)/g) || []).length, 10 * 7);
assert.deepEqual(priorityCells(), Array(10).fill('—'));
assert.doesNotMatch(element('#job-rows').innerHTML, /partition-chip/);
element('#next-page').onclick();
assert.equal(visibleIds().length, 2);
assert.equal(element('#page-number').textContent, '2 / 2');
assert.equal(element('#next-page').disabled, true);
console.log('Slurm job filter tests passed: exact hostlists, pending semantics, combined filters, pagination, numeric and array ID sorting, natural name sorting, Korean display-user sorting, priority sorting, accessible sort state, refresh/filter sort retention, immutable source rows, reset, counts, escaping, seven columns with separate priority, blank unallocated job-name line with retained warnings, compact hardware badges, and fresh allocation/process highlights on GPU detail cards.');
