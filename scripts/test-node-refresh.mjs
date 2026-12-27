import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

// Record the production renderer's writes after a server card has been mounted.
const elements = new Map();
const element = selector => {
  if (!elements.has(selector)) elements.set(selector, {
    dataset: {}, classList: {toggle() {}}, addEventListener() {}, querySelector: element,
    setAttribute(name, value) { this[name] = value; }
  });
  return elements.get(selector);
};
const document = {hidden:true, querySelector:element, querySelectorAll:() => [], addEventListener() {}};
const context = vm.createContext({
  document, structuredClone, Date, Intl, AbortController, setTimeout, clearTimeout,
  window: {dashboardMotion:{}, addEventListener() {}}
});
const run = code => vm.runInContext(code, context);
for (const file of ['lab-users', 'app', 'gpu-jobs', 'live']) {
  run(await readFile(new URL(`../public/${file}.js`, import.meta.url), 'utf8'));
}
run(`liveState.snapshot = {
  nodes:[{receivedAt:Date.now(), data:{server_name:'devbox', gpus:[
    {id:0, uuid:'gpu-1', gpu_utilization:20, processes:[{pid:1,slurm_job_id:'1',username:'mindw'}]}
  ]}}],
  slurm:{receivedAt:Date.now(), data:{sinfo:[{name:'devbox', state:'MIXED'}],
    squeue:[{job_id:'1', name:'Training', user:'mindw', job_state:'RUNNING'}]}}
};
normalizeSnapshot(liveState.snapshot); renderNodes();`);
const grid = element('#node-grid'), article = element('article'), row = element('.gpu-job-row');
assert.match(grid.innerHTML, /data-job="1"/);
grid.children = [article];
article.querySelectorAll = selector => {
  assert.equal(selector, '.gpu-job-row');
  return [row];
};
// A metrics-only poll must not replace the grid, article, button, GPU or jobs.
const kept = [grid, article, element('.node-summary'), row, element('.gpu-job-items')];
for (const region of kept) region.innerHTML = region.outerHTML = 'mounted';
run('nodes[0].gpus[0].util = 67; renderNodes();');
for (const region of kept) {
  assert.equal(region.innerHTML, 'mounted');
  assert.equal(region.outerHTML, 'mounted');
}
const metrics = element('.gpu-metrics');
assert.match(metrics.innerHTML, /aria-valuenow="67"/);
metrics.innerHTML = 'mounted';
run('nodes[0].gpus[0].jobRecords[0].name = "<updated>"; renderNodes();');
assert.match(element('.gpu-job-items').innerHTML, /&lt;updated&gt;/);
assert.equal(metrics.innerHTML, 'mounted');
run('nodes[0].gpus[0].uuid = "replacement"; renderNodes();');
assert.match(row.outerHTML, /data-gpu-uuid="replacement"/);
assert.equal(grid.innerHTML, 'mounted');
run('nodes[0].gpus = []; renderNodes();');
assert.match(grid.innerHTML, /Waiting for the node collector/);
assert.doesNotMatch(grid.innerHTML, /gpu-job-row/);
console.log('PASS: Node refresh preserves stable controls and updates changed metrics, jobs and devices.');
