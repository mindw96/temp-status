import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mock} from 'node:test';
import {runInNewContext} from 'node:vm';

mock.timers.enable({apis:['Date', 'setTimeout', 'setInterval'], now:Date.parse('2026-06-01T14:57:59Z')});
const advance = async ms => {mock.timers.tick(ms); await new Promise(setImmediate);};
const iso = time => new Date(time).toISOString();

function page(file, response) {
  const nodes = {}, requests = [];
  const node = selector => nodes[selector] ??= {
    addEventListener(name, handler) {this[name] = handler;},
    querySelector:node, querySelectorAll:() => [{...node('tab'), dataset:{period:'today'}}],
    dataset:{}, setAttribute() {}, removeAttribute() {}, focus() {}, replaceChildren() {}, append() {}
  };
  const document = node('document');
  document.createElement = document.createTextNode = node;
  const scripts = file === 'a100' ? ['lab-users',file] : [file];
  runInNewContext(scripts.map(name => readFileSync(new URL(`../public/${name}.js`, import.meta.url), 'utf8')).join('\n'), {
    document, window:node('window'), Date, AbortController, setTimeout, clearTimeout, setInterval, clearInterval,
    fetch:async () => {
      requests.push(Date.now());
      const body = response();
      return {ok:!!body, status:body ? 200 : 503, json:async () => body};
    }
  });
  return {node, requests, hide(hidden) {document.hidden = hidden; document.visibilitychange();}};
}

let report = {schema_version:1, collected_at:iso(Date.now()), jobs_collected_at:iso(Date.now()), jobs:[]};
const a100 = page('a100', () => report && {report, server_time:iso(Date.now()), received_at:iso(Date.now())});
await advance(0);
const count = a100.node('#a100-active-count'), cards = a100.node('#a100-job-cards');
assert.equal(count.textContent, '0');
a100.node('#a100-dialog').open = true;
report = {...report, errors:['jobs_unavailable']};
a100.node('#a100-search').input({target:{value:'training'}});
await advance(30_000);
assert.equal(count.textContent, '—');
assert.match(cards.innerHTML, /current job list is unavailable/);
assert.match(a100.node('#a100-dialog-content').innerHTML, /Job status unavailable/);
a100.node('#a100-dialog').open = false;
report = null;
await advance(30_000);
a100.hide(true);
await advance(30_000);
a100.hide(false);
await advance(0);
assert.equal(a100.requests.length, 3, 'resuming must respect the 60-second retry delay');
report = {schema_version:1, collected_at:iso(Date.now()), jobs_collected_at:iso(Date.now()),
  jobs:[{name:'training', status:'Running', gpus:[{collected_at:iso(Date.now() - 180_000), utilization_pct:91}]},
    {name:'training-finished', status:'Succeeded'}]};
await advance(30_000);
assert.equal(a100.requests.length, 4);
assert.equal(count.textContent, '1 / 1');
assert.match(cards.innerHTML, /GPU measurement is stale/);
assert.doesNotMatch(cards.innerHTML, /91%|training-finished/);
a100.hide(true);

const midnight = Date.parse('2026-06-01T15:00:00Z');
const period = {start:'2026-05-31T15:00:00Z', total:0, users:0, top:[]};
const rankings = page('sbatch-rankings', () => ({
  serverTime:Date.now(), receivedAt:Date.now() < midnight ? Date.now() : Date.now() - 179_000, stale:false,
  rankings:{version:1, status:'ok', timezone:'Asia/Seoul', collected_at:iso(Date.now()), history_start:null,
    periods:{today:Date.now() < midnight ? period : {...period, start:iso(midnight)}, week:period, month:period, all:{...period, start:null}}}
}));
rankings.node('#sbatch-rankings-launcher').click();
await advance(0);
const status = rankings.node('#sbatch-rankings-status');
assert.equal(status.hidden, true);
await advance(1000);
assert.match(status.textContent, /Updates are delayed/);
assert.equal(rankings.requests.length, 1);
await advance(29_000);
assert.equal(rankings.requests.length, 2);
assert.equal(status.hidden, true);
await advance(1000);
assert.equal(status.hidden, true);
rankings.hide(true);
await advance(1);
rankings.hide(false);
assert.match(status.textContent, /Updates are delayed/);
assert.equal(rankings.requests.length, 2);

// A successful rental snapshot with no report is distinct from failed transport,
// a stale report, an unhealthy section, or a fresh report with zero running jobs.
rankings.hide(true);
let rentalSnapshot = {server_time:iso(Date.now()), received_at:null, stale:true, report:null};
const rental = page('a100', () => rentalSnapshot);
const connection = rental.node('#a100-connection'), summary = rental.node('#a100-summary');
const jobs = rental.node('.a100-jobs'), grid = rental.node('#a100-job-cards');
const search = rental.node('#a100-search'), active = rental.node('#a100-active-count');
assert.equal(connection.dataset.state, 'loading');
await advance(0);
assert.equal(connection.textContent, 'No current report · Available during rental periods');
assert.equal(rental.node('#a100-refresh .refresh-label').textContent, 'Refresh Now');
assert.equal(rental.node('#a100-refresh').disabled, true);
await advance(5_000);
assert.equal(rental.node('#a100-refresh').disabled, false);
assert.equal(summary.hidden, true);
assert.equal(jobs.hidden, true);
assert.equal(active.textContent, '—');
rentalSnapshot = null;
await advance(25_000);
assert.match(connection.textContent, /HTTP 503/);
assert.doesNotMatch(connection.textContent, /rental|stale/);
const freshRental = () => {
  const time = iso(Date.now());
  return {server_time:time, received_at:time, stale:false, report:{
    schema_version:1, collected_at:time, jobs_collected_at:time, errors:[],
    quota:{gpu_used:3, gpu_limit:8, collected_at:time},
    storage:{used_bytes:1024 ** 3, limit_bytes:2 * 1024 ** 3, collected_at:time},
    jobs:[
      {id:'j1', name:'train', owner:'mindw', status:'Running', reason:'ImagePullBackOff', pods:[{age_minutes:0}],
        gpus:[{collected_at:time, utilization_pct:23, memory_used_mib:256, memory_total_mib:1024}]},
      {name:'test', owner:'kangjh', status:'Running'},
      {name:'old', owner:'mindw', status:'Succeeded'}
    ]
  }};
};
rentalSnapshot = freshRental();
await advance(60_000);
assert.equal(connection.hidden, true);
assert.equal(summary.hidden, false);
assert.equal(jobs.hidden, false);
assert.match(summary.innerHTML, /Lab GPU quota.*>5 .*remaining/);
assert.match(summary.innerHTML, /Requested \/ limit.*3 \/ 8/);
assert.match(summary.innerHTML, /Free GPUs across the cluster may differ/);
assert.match(summary.innerHTML, /width:50%;--a100-hue:/);
assert.equal(active.textContent, '2');
assert.doesNotMatch(grid.innerHTML, /Running|old/);
assert.match(grid.innerHTML, /width:23%;--a100-hue:140/);
assert.match(grid.innerHTML, /width:25%;--a100-hue:140/);
assert.match(grid.innerHTML, /retry the image download/);
assert.match(grid.innerHTML, /Pod age &lt; 1m/);
assert.match(grid.innerHTML, /Runtime unavailable/);
assert.match(grid.innerHTML, /23%.*25%/);
search.compositionstart();
search.input({target:{value:'ㅁ'},isComposing:true});
search.input({target:{value:'미'}});
assert.equal(active.textContent, '2');
search.compositionend({target:{value:' 민동욱 '}});
assert.equal(active.textContent, '1 / 2');
assert.match(grid.innerHTML, /train/);
assert.doesNotMatch(grid.innerHTML, />test</);
search.input({target:{value:'  TEST '}});
assert.match(grid.innerHTML, />test</);
search.input({target:{value:'   '}});
assert.equal(active.textContent, '2');
assert.match(grid.innerHTML, /aria-label="train GPU utilization"/);
const owner = rental.node('#a100-owner');
let optionWrites = 0, options = owner.innerHTML;
Object.defineProperty(owner, 'innerHTML', {
  get() {return options;},
  set(html) {optionWrites++; options = html; this.value = '';}
});
owner.value = 'mindw';
owner.change({target:owner});
rentalSnapshot = freshRental();
const train = rentalSnapshot.report.jobs[0];
train.gpus.push({...train.gpus[0]});
train.pods = [{age_minutes:61}, {age_minutes:1560}];
rentalSnapshot.report.quota.gpu_used = 8;
await advance(30_000);
assert.match(summary.innerHTML, />0 .*remaining/);
assert.match(grid.innerHTML, /Oldest Pod age 1d 2h/);
assert.equal(optionWrites, 0, 'polling the same owners leaves the open select untouched');
assert.equal(active.textContent, '1 / 2');
for (const ordinal of [1,2]) {
  for (const metric of ['utilization','memory usage']) {
    assert.ok(grid.innerHTML.includes(`aria-label="train GPU ${ordinal} of 2 ${metric}"`));
  }
}
rentalSnapshot = freshRental();
rentalSnapshot.report.jobs[0].owner = 'visitor';
await advance(30_000);
assert.equal(optionWrites, 1);
assert.match(owner.innerHTML, /민동욱\(mindw\)/);
assert.match(owner.innerHTML, />visitor<\/option>/);
assert.equal(owner.value, 'mindw', 'keep the selected owner when their jobs disappear');
assert.equal(active.textContent, '0 / 2');
owner.value = '';
owner.change({target:owner});
rentalSnapshot = freshRental();
rentalSnapshot.report.jobs[0].started_at = iso(Date.now() - 120_000);
rentalSnapshot.report.errors = ['quota_unavailable'];
await advance(30_000);
assert.match(summary.innerHTML, /Lab quota is unavailable/);
assert.match(grid.innerHTML, />2m<\/span>/);
assert.doesNotMatch(grid.innerHTML, /Pod age/);
assert.doesNotMatch(summary.innerHTML, />5 .*remaining|3 \/ 8/);
assert.equal(active.textContent, '2');
rentalSnapshot = freshRental();
rentalSnapshot.report.jobs[0].pods = [{age_minutes:10}, {}];
rentalSnapshot.report.collected_at = iso(Date.now() - 181_000);
await advance(30_000);
assert.match(connection.textContent, /report is stale/);
assert.match(summary.innerHTML, /Lab quota data is stale/);
assert.equal(active.textContent, '—');
assert.doesNotMatch(grid.innerHTML, /23%|25%|Oldest Pod age/);
rentalSnapshot = null;
await advance(30_000);
assert.match(connection.textContent, /HTTP 503.*last received report/);
rentalSnapshot = {server_time:iso(Date.now()), received_at:null, stale:true, report:null};
await advance(60_000);
assert.equal(connection.dataset.state, 'empty');
assert.equal(grid.innerHTML, '');
assert.equal(summary.innerHTML, '');
rental.hide(true);
mock.timers.reset();
console.log('PASS: A100 rental, errors, quota, GPU freshness, Korean search, tab resume and rankings across KST midnight.');
