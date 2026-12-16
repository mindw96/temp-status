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
  runInNewContext(readFileSync(new URL(`../public/${file}.js`, import.meta.url), 'utf8'), {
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
mock.timers.reset();
console.log('PASS: A100 unavailable vs zero, retry after tab resume, and cached rankings across KST midnight.');
