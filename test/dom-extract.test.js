'use strict';

// Exercises the in-page extraction logic (lib/dom-extract.js) against the shared
// fixture using jsdom — real DOM coverage of accessible-name / role / row-
// container detection without needing a live browser. The Playwright-driven
// end-to-end pass over the same fixture lives in test/e2e/ (run on a machine
// with a browser via `npm run test:e2e`).

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { extractInteractive } = require('../lib/dom-extract');
const { buildCandidates } = require('../lib/recon');

const INTERACTIVE_SELECTOR = [
  'a[href]', 'button', 'input:not([type="hidden"])', 'select', 'textarea',
  '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
  '[role="tab"]', '[role="menuitem"]', '[role="option"]', '[role="combobox"]',
  '[contenteditable="true"]', '[onclick]',
].join(',');

let records;
let jsdomAvailable = true;

before(() => {
  let JSDOM;
  try {
    ({ JSDOM } = require('jsdom'));
  } catch {
    jsdomAvailable = false;
    return;
  }
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'recon-fixture.html'), 'utf8');
  const dom = new JSDOM(html);
  global.document = dom.window.document;
  global.window = dom.window;
  global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  records = extractInteractive(INTERACTIVE_SELECTOR);
});

function findByName(role, name) {
  return records.find((r) => r.role === role && r.name === name);
}

test('extracts the expected interactive elements from the fixture', (t) => {
  if (!jsdomAvailable) return t.skip('jsdom not installed');
  // Search, Export, Settings, 3x Edit, Add to List, Confirm + inputs
  assert.ok(records.length >= 9, `expected >=9 elements, got ${records.length}`);
});

test('captures data-testid on the search button', (t) => {
  if (!jsdomAvailable) return t.skip('jsdom not installed');
  const search = findByName('button', 'Search');
  assert.equal(search.dataAttrs['data-testid'], 'run-search');
  // and that test-id becomes the top-ranked candidate
  assert.equal(buildCandidates(search)[0].kind, 'testid');
});

test('derives accessible name from associated <label>', (t) => {
  if (!jsdomAvailable) return t.skip('jsdom not installed');
  const email = records.find((r) => r.id === 'email');
  assert.equal(email.role, 'textbox');
  assert.equal(email.name, 'Email');
});

test('reads placeholder', (t) => {
  if (!jsdomAvailable) return t.skip('jsdom not installed');
  const addr = records.find((r) => r.placeholder === 'Search address');
  assert.ok(addr, 'expected the placeholder input to be captured');
  assert.equal(addr.role, 'searchbox');
});

test('detects the row container for repeated Edit buttons', (t) => {
  if (!jsdomAvailable) return t.skip('jsdom not installed');
  const edits = records.filter((r) => r.role === 'button' && r.name === 'Edit');
  assert.equal(edits.length, 3, 'fixture has three Edit buttons');
  // Each Edit is scoped to its own row, so they become distinguishable. (Under
  // jsdom the row name comes from textContent, which lacks the inter-cell
  // spacing a real browser's innerText adds — so match by substring.)
  const rowNames = edits.map((e) => (e.container && e.container.name) || '');
  assert.ok(rowNames.some((n) => n.includes('123 Main St')));
  assert.ok(rowNames.some((n) => n.includes('456 Oak Ave')));
  assert.ok(rowNames.some((n) => n.includes('789 Pine Rd')));
  // ...and a scoped candidate is generated for them.
  const scoped = buildCandidates(edits[0]).find((c) => c.kind === 'scoped');
  assert.ok(scoped, 'expected a scoped candidate for a per-row Edit button');
});

test('rejects a framework-generated id (no stable id candidate)', (t) => {
  if (!jsdomAvailable) return t.skip('jsdom not installed');
  const settings = findByName('button', 'Settings');
  assert.equal(settings.id, 'css-1a2b3c');
  const kinds = buildCandidates(settings).map((c) => c.kind);
  assert.ok(!kinds.includes('id'), 'css-1a2b3c is generated and must not yield an id selector');
});

test('modal contents are present in the DOM (flow reveals them at runtime)', (t) => {
  if (!jsdomAvailable) return t.skip('jsdom not installed');
  // The confirm button exists in markup; in a live run it is hidden until the
  // flow clicks "Add to List". This asserts the fixture wires the dynamic case.
  const confirm = records.find((r) => r.dataAttrs['data-testid'] === 'confirm-add');
  assert.ok(confirm, 'expected the modal confirm button in the fixture');
});
