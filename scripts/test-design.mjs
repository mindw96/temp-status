import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const asset = name => readFile(new URL(`../public/${name}`, import.meta.url), 'utf8');
const source = await asset('theme.js');
const designKey = 'gpu-dashboard-design', themeKey = 'gpu-dashboard-theme';
const modern = 'v261011';

for (const page of ['index.html', 'a100.html']) {
  const html = await asset(page);
  const search = html.match(/<input [^>]*type="search"[^>]*>/)?.[0];
  for (const attribute of ['autocomplete="off"', 'autocapitalize="off"', 'spellcheck="false"']) {
    assert.ok(search?.includes(attribute), page + ' ' + attribute);
  }
  assert.match(html, page === 'index.html' ? /href="\/aigs".*?>AIGS<\/span>/ : /<title>NLP Lab\. AIGS Status<\/title>/);
  assert.doesNotMatch(html, /A100/);
  assert.match(html.split('<link rel="stylesheet"')[0], /<script src="\/?theme\.js"><\/script>/, page);
  const buttons = [...html.matchAll(/<button\b[^>]* id="(theme|design)-toggle"[^>]*>.*?<\/button>/gs)];
  assert.deepEqual(buttons.map(button => button[1]).sort(), ['design', 'theme'], page);
  assert.equal(html.slice(buttons[0].index + buttons[0][0].length, buttons[1].index).trim(), '', page);
  assert.match(buttons.find(button => button[1] === 'design')[0], /<span class="design-toggle-label">Classic<\/span>/, page);
}

function browser(saved) {
  const dataset = {designVersion: modern}, label = {};
  const button = children => Object.assign(new EventTarget(), {
    dataset: {}, setAttribute() {}, querySelector: selector => children[selector],
    click() {this.dispatchEvent(new Event('click'));}
  });
  const design = button({'.design-toggle-label': label});
  const theme = button({'.theme-toggle-label': {}, '.t-icon-swap': {dataset: {}}});
  const buttons = {'design-toggle': design, 'theme-toggle': theme};
  const document = Object.assign(new EventTarget(), {
    readyState: 'loading', documentElement: {dataset}, querySelector: () => null,
    getElementById: id => document.readyState === 'loading' ? null : buttons[id]
  });
  const window = Object.assign(new EventTarget(), {
    matchMedia: () => ({matches: false, addEventListener() {}}),
    localStorage: {getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value)}
  });
  vm.runInNewContext(source, {window, document}, {filename: 'theme.js'});
  const beforePaint = {...dataset};
  document.readyState = 'interactive';
  document.dispatchEvent(new Event('DOMContentLoaded'));
  return {
    design, theme, beforePaint,
    check(version, mode) {
      assert.equal(dataset.designVersion, version);
      assert.equal(dataset.theme, mode);
      assert.equal(label.textContent, version === modern ? 'Classic' : 'Modern');
    },
    sync(key, newValue) {
      if (key === null) saved.clear();
      else saved.set(key, newValue);
      window.dispatchEvent(Object.assign(new Event('storage'), {key, newValue, storageArea: window.localStorage}));
    }
  };
}

const saved = new Map();
const page = browser(saved);
page.check(modern, 'light');
page.design.click();
page.check('classic', 'light');
assert.equal(saved.get(designKey), 'classic');
assert.equal(saved.has(themeKey), false);
page.theme.click();
page.check('classic', 'dark');
assert.equal(saved.get(themeKey), 'dark');

const reload = browser(saved);
assert.deepEqual(reload.beforePaint, {designVersion: 'classic', theme: 'dark'});
reload.check('classic', 'dark');
reload.design.click();
reload.check(modern, 'dark');
assert.equal(saved.get(designKey), modern);
reload.sync(designKey, 'classic');
reload.check('classic', 'dark');
reload.sync(themeKey, 'light');
reload.check('classic', 'light');
reload.sync(themeKey, 'dark');
reload.sync(null, null);
reload.check(modern, 'light');

browser(new Map([[designKey, 'unknown']])).check(modern, 'light');
const blocked = browser(null); // Both storage methods throw.
blocked.check(modern, 'light');
blocked.design.click();
blocked.theme.click();
blocked.check('classic', 'dark');
console.log('PASS: Dashboard design controls, pre-paint selection, independent theme, storage sync and fallback.');

// Installation uses one native prompt per gesture and an accessible manual
// fallback. Do not show installation controls inside an installed window.
const installSource = await asset('install.js');
for (const installed of [true, false]) {
  const target = new EventTarget(), button = new EventTarget();
  const record = {mounted:0, prompt:0, instructions:0};
  const element = {replaceWith(){record.mounted++},append(){},insertAdjacentHTML(){}};
  button.getClientRects = () => [1];
  target.matchMedia = () => ({matches:installed});
  target.dashboardMotion = {openDialog(){record.instructions++}};
  const document = {body:element,querySelector:()=>element,createElement:()=>element,getElementById:()=>button};
  vm.runInNewContext(installSource, {document,window:target,navigator:{}});
  assert.equal(record.mounted, installed ? 0 : 1);
  if (installed) continue;
  const prompt = new Event('beforeinstallprompt',{cancelable:true});
  prompt.prompt = async () => record.prompt++;
  target.dispatchEvent(prompt);
  assert.ok(prompt.defaultPrevented);
  button.dispatchEvent(new Event('click'));
  assert.equal(record.prompt, 1);
  button.dispatchEvent(new Event('click'));
  assert.equal(record.instructions, 1);
  target.dispatchEvent(new Event('appinstalled'));
  assert.ok(button.hidden);
}
