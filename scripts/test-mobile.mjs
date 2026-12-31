import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const media = Object.assign(new EventTarget(), {matches: false});
const window = {matchMedia: () => media};
const focus = function () { document.activeElement = this; };
const shortcut = {focus};
let servers;
const grid = {
  querySelectorAll(selector) {
    if (selector === '.node-fold') return servers.map(card => card.button).filter(Boolean);
    assert.equal(selector, 'button.node-summary[data-node]');
    return servers.map(card => card.summary);
  }
};
const button = () => Object.assign(new EventTarget(), {
  dataset: {}, focus, setAttribute(key, value) { this[key] = value; },
  remove() { delete this.parentElement.button; },
  contains(target) { return this === target || target?.parentElement === this; },
  append(...buttons) { for (const child of buttons) child.parentElement = this; }
});
const more = button(), actions = button(), refresh = button(), installLine = button();
const header = {'mobile-more': more, 'mobile-actions': actions, 'retry-live': refresh};
for (const id of ['show-groups','show-rules','storage-open','theme-toggle','design-toggle','install-app']) header[id] = button();
const desktop = button();
refresh.before = refresh.after = (...buttons) => desktop.append(...buttons);
const document = Object.assign(new EventTarget(), {
  getElementById: id => header[id] || ({'node-grid': grid, 'jobs-shortcut': shortcut})[id],
  createElement: button, querySelector: selector => selector === '.install-line' && installLine
});
function server(id) {
  const regions = [{}, {}, {}];
  const card = {
    getAttribute: () => id,
    querySelectorAll: () => regions,
    querySelector: selector => selector === '.node-fold' ? card.button : null,
    regions
  };
  card.summary = {
    parentElement: card, dataset: {node: id}, focus,
    after(button) {
      assert.ok(!card.button, 'Only one fold control per server');
      card.button = Object.assign(button, {parentElement: card, previousElementSibling: this});
    }
  };
  return card;
}
function resize(matches) {
  media.matches = matches;
  media.dispatchEvent(new Event('change'));
}
servers = ['server2', 'devbox'].map(server);
runInNewContext(await readFile(new URL('../public/mobile.js', import.meta.url), 'utf8'), {window, document});
const {syncNodes} = window.dashboardMobile;
assert.ok(!servers[0].button);
resize(true);
assert.equal(more.hidden, false);
assert.ok(actions.hidden);
for (const id of ['show-groups','show-rules','storage-open','theme-toggle','design-toggle','install-app']) assert.ok(actions.contains(header[id]));
more.dispatchEvent(new Event('click'));
assert.equal(more['aria-expanded'], 'true');
assert.equal(actions.hidden, false);
document.dispatchEvent(Object.assign(new Event('keydown'), {key:'Escape'}));
assert.equal(more['aria-expanded'], 'false');
assert.equal(document.activeElement, more);
more.dispatchEvent(new Event('click'));
document.dispatchEvent(new Event('click'));
assert.ok(actions.hidden);
more.dispatchEvent(new Event('click'));
header['show-rules'].focus();
resize(false);
assert.ok(actions.hidden && more.hidden);
assert.ok(desktop.contains(header['show-rules']));
assert.ok(desktop.contains(header['storage-open']));
assert.ok(installLine.contains(header['install-app']));
assert.ok(desktop.contains(document.activeElement));
resize(true);
syncNodes();
for (const {button, regions} of servers) {
  assert.equal(button['aria-expanded'], 'true');
  assert.equal(button['aria-controls'], regions.map(region => region.id).join(' '));
  assert.ok(!button.dataset.node, 'Folding must not open server details');
}
assert.equal(new Set(servers.flatMap(card => card.regions.map(region => region.id))).size, 6);
servers[0].button.dispatchEvent(new Event('click'));
assert.equal(servers[0].button['aria-label'], 'Expand server2');
assert.equal(servers[1].button['aria-expanded'], 'true');

// A poll replaces every card. Preserve the folded server by ID, even if its position changes.
servers = ['devbox', 'server2'].map(server);
syncNodes('server2');
assert.equal(servers[0].button['aria-expanded'], 'true');
assert.equal(servers[1].button['aria-expanded'], 'false');
assert.equal(document.activeElement, servers[1].button);
resize(false);
assert.equal(document.activeElement, servers[1].summary);
assert.ok(!servers[1].button);
resize(true);
assert.equal(servers[1].button['aria-expanded'], 'false');
servers[1].button.dispatchEvent(new Event('click'));
assert.equal(servers[1].button['aria-label'], 'Collapse server2');
servers = [server('devbox')];
syncNodes('server2');
assert.equal(document.activeElement, shortcut);
console.log('Mobile server folding preserves the right server and focus across polls and rotation.');
