import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

// Use the real motion code with reduced motion and a detached original button.
// Each location represents one valid destination after a report replaces it.
const window = {matchMedia: () => ({matches:true, addEventListener() {}})};
const document = {
  contains: element => element.isConnected, querySelectorAll: () => [], addEventListener() {},
  querySelector: selector => locations.get(selector)
};
const locations = new Map();
const dialog = {
  classList: {add() {}, remove() {}},
  showModal() {this.open = true; document.activeElement = this;},
  close() {this.open = false; document.activeElement = null;}
};
runInNewContext(await readFile(new URL('../public/motion.js', import.meta.url), 'utf8'),
  {window, document, CSS:{escape:String}, clearTimeout});
const {captureFocus, restoreFocus, openDialog, closeDialog} = window.dashboardMotion;

function check(control, expected, ...alternatives) {
  const {dataset, action, gpu, inDialog} = control;
  for (const open of inDialog ? [false] : [false, true]) {
    locations.clear();
    for (const selector of [expected, ...alternatives]) {
      locations.set(selector, {focus(options) {
        assert.equal(options.preventScroll, true);
        document.activeElement = this;
      }});
    }
    const button = document.activeElement = {
      dataset, isConnected:true, classList:{contains:name => name === action},
      closest: selector => ({'[data-gpu-index]':gpu && {dataset:gpu}, dialog:inDialog, '#job-rows':action})[selector]
    };
    if (open) openDialog(dialog);
    const saved = open ? null : captureFocus(document);
    button.isConnected = false;
    if (open) closeDialog(dialog);
    else restoreFocus(saved);
    assert.equal(document.activeElement, locations.get(expected), `${open ? 'Close' : 'Refresh'} → ${expected}`);
  }
}

const data = {job:'job_24'};
const name = '#job-rows .job-name[data-job="job_24"]';
const node = '#node-grid [data-node="server2"]';
const link = '[data-gpu-server="server2"][data-gpu-uuid="physical-b"] .gpu-job-link[data-job="job_24"]';
const gpu = {gpuServer:'server2', gpuIndex:'0', gpuUuid:'physical-b'};
for (const action of ['job-name','job-reason','job-priority-button','table-arrow']) {
  check({action, dataset:data}, `#job-rows .${action}[data-job="job_24"]`, name, '#node-grid ' + link);
}
check({action:'job-reason', dataset:data}, name);
check({action:'job-priority-button', dataset:data}, '#job-search', '#node-grid ' + link);
check({dataset:{node:'server2'}}, node);
check({dataset:data, gpu}, '#node-grid ' + link, node, name);
check({dataset:data, gpu:{...gpu, gpuUuid:''}}, '#node-grid [data-gpu-server="server2"][data-gpu-index="0"] .gpu-job-link[data-job="job_24"]');
check({dataset:data, gpu}, node, name);
check({dataset:data, gpu, inDialog:true}, '#dialog-content ' + link, '#node-grid ' + link);
check({dataset:data, gpu, inDialog:true}, '#close-dialog', '#node-grid ' + link);
check({dataset:{poolNode:'server2'}, inDialog:true}, '#dialog-content [data-pool-node="server2"]');
check({dataset:{ruleServer:'server2'}, inDialog:true}, '#dialog-content [data-rule-server="server2"]');
check({dataset:{a100Job:'uid-a'}}, '#a100-job-cards [data-a100-job="uid-a"]');
check({dataset:{a100Job:'uid-a'}}, '#a100-search');

const search = document.activeElement = {isConnected:true, dataset:{}, id:'job-search'};
restoreFocus(captureFocus({contains:() => false}));
assert.equal(document.activeElement, search);
console.log('Dashboard keyboard focus survives refresh, removed controls and modal close.');
