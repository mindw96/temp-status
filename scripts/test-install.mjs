import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const source = await readFile(new URL('../public/install.js', import.meta.url), 'utf8');
const settled = () => new Promise(setImmediate);

function page({saved = new Map(), userAgent = '', clipboard, mobile = true, inMenu = false} = {}) {
  const window = new EventTarget();
  const nodes = {};
  const getElementById = id => nodes[id] ??= Object.assign(new EventTarget(), {
    classList:new Set(), getClientRects:() => mobile && !inMenu ? [1] : [],
    closest:selector => selector === '#mobile-actions' && inMenu,
    select() { this.selected = true; }
  });
  const host = {
    html:'', replaceWith() {}, append() {},
    insertAdjacentHTML(position, html) { this.html += html; }
  };
  const document = {getElementById, body:host, querySelector:() => host, createElement:() => host};
  window.location = {origin:'https://example.org', pathname:'/a100', search:'?x=1', hash:'#main'};
  window.matchMedia = () => ({matches:false});
  window.localStorage = {getItem:key => saved.get(key), setItem:(key, value) => saved.set(key, value)};
  window.dashboardMotion = {openDialog(dialog) { dialog.open = true; }};
  runInNewContext(source, {document, window, navigator:{userAgent, clipboard}});
  return {host, nodes, window, button:nodes['install-app'], dialog:nodes['install-dialog']};
}

for (const userAgent of ['KAKAOTALK 11.2.0', 'NAVER(inapp; search; 1200; 1.0)', 'NaverApp', 'NAVER/1.0']) {
  let copied;
  const app = page({userAgent, clipboard:{writeText:async text => { copied = text; }}});
  assert.match(app.host.html, /open this page in Safari or Chrome/);
  app.button.dispatchEvent(new Event('click'));
  assert.ok(app.dialog.open);
  app.nodes['install-copy'].dispatchEvent(new Event('click'));
  await settled();
  assert.equal(copied, 'https://example.org/a100');
  assert.equal(app.nodes['install-copy-status'].textContent, 'Link copied.');
  assert.equal(app.nodes['install-link'].hidden, true);
}

for (const clipboard of [undefined, {writeText:async () => { throw Error('denied'); }}]) {
  const app = page({userAgent:'KakaoTalk', clipboard});
  app.nodes['install-copy'].dispatchEvent(new Event('click'));
  await settled();
  const link = app.nodes['install-link'];
  assert.equal(link.value, 'https://example.org/a100');
  assert.equal(link.hidden, false);
  assert.ok(link.selected);
  assert.match(app.nodes['install-copy-status'].textContent, /Select and copy/);
}

const saved = new Map();
const app = page({saved});
assert.doesNotMatch(app.host.html, /install-copy/);
assert.match(app.host.html, /aria-label="Install app"/);
assert.equal(app.button.classList.has('install-compact'), false);
app.button.dispatchEvent(new Event('click'));
app.dialog.open = false;
app.dialog.dispatchEvent(new Event('close'));
const later = page({saved});
assert.ok(later.button.classList.has('install-compact'));
assert.ok(!later.button.hidden);
later.button.dispatchEvent(new Event('click'));
assert.ok(later.dialog.open);

for (const modern of [true, false]) {
  const saved = new Map();
  const browser = page({saved});
  let prompts = 0;
  const event = new Event('beforeinstallprompt', {cancelable:true});
  event.prompt = async () => { prompts++; return modern ? {outcome:'dismissed'} : undefined; };
  if (!modern) event.userChoice = Promise.resolve({outcome:'dismissed'});
  browser.window.dispatchEvent(event);
  assert.equal(prompts, 0);
  browser.button.dispatchEvent(new Event('click'));
  await settled();
  assert.equal(prompts, 1);
  assert.ok(page({saved}).button.classList.has('install-compact'));
  browser.button.dispatchEvent(new Event('click'));
  assert.equal(prompts, 1);
  assert.ok(browser.dialog.open);
}
const privatePage = page({saved:null});
privatePage.dialog.dispatchEvent(new Event('close'));
assert.ok(privatePage.button.classList.has('install-compact'));
const menu = page({inMenu:true});
const installPrompt = new Event('beforeinstallprompt', {cancelable:true});
menu.window.dispatchEvent(installPrompt);
assert.ok(installPrompt.defaultPrevented, 'A closed More menu still captures the native install prompt');
const desktop = page({mobile:false});
const event = new Event('beforeinstallprompt', {cancelable:true});
desktop.window.dispatchEvent(event);
assert.equal(event.defaultPrevented, false);
console.log('PASS: Installation hints, copy fallback, dismissal persistence and native prompt reuse prevention.');
