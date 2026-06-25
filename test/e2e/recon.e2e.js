'use strict';

/**
 * End-to-end recon test — drives the FULL pipeline through a real browser
 * against the local fixture page (no PropStream, no network, no login).
 *
 * This is the green-light test: it proves reconPage produces verified, unique
 * selectors, that auditSelectors classifies broken/ambiguous correctly, and
 * that a flow (performActions) reveals a modal so its controls get mapped.
 *
 * It needs a real browser, so it is NOT part of `npm test` (which stays
 * browser-free for CI). Run it on a machine with Chromium installed:
 *
 *   npx playwright install chromium   # once
 *   npm run test:e2e
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { chromium } = require('playwright');

const { reconPage, auditSelectors, performActions, waitForReady } = require('../../lib/recon');

const FIXTURE = 'file://' + path.join(__dirname, '..', 'fixtures', 'recon-fixture.html');

let browser;
let page;

before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.goto(FIXTURE);
  await waitForReady(page, { ready: 'button[data-testid="run-search"]' });
});

after(async () => {
  if (browser) await browser.close();
});

test('e2e: test-id button resolves to a unique getByTestId selector', async () => {
  const map = await reconPage(page, { logger: null });
  const search = map.elements.find((e) => e.name === 'Search' && e.role === 'button');
  assert.ok(search, 'Search button mapped');
  assert.equal(search.recommended.kind, 'testid');
  assert.match(search.recommended.expression, /getByTestId\('run-search'\)/);
});

test('e2e: per-row Edit buttons get a unique scoped selector (not dropped)', async () => {
  const map = await reconPage(page, { logger: null });
  const edits = map.elements.filter((e) => e.role === 'button' && e.name === 'Edit');
  assert.equal(edits.length, 3, 'three Edit buttons mapped');
  // Every one must resolve uniquely — via scoping or, worst case, positional.
  for (const e of edits) {
    const resolved = e.recommended || e.positionalFallback;
    assert.ok(resolved, `Edit button has a usable selector: ${JSON.stringify(e)}`);
  }
  // At least one should be the clean scoped form (row-anchored), proving the
  // scoping logic verifies unique against the live DOM.
  const scoped = edits.find((e) => e.recommended && e.recommended.kind === 'scoped');
  assert.ok(scoped, 'at least one Edit resolved via a scoped row selector');
});

test('e2e: audit flags a broken and an ambiguous selector', async () => {
  const report = await auditSelectors(
    page,
    [
      { name: 'good', selector: 'button[data-testid="run-search"]' }, // 1 → ok
      { name: 'gone', selector: '.does-not-exist-anymore' },          // 0 → broken
      { name: 'many', selector: 'button' },                            // >1 → ambiguous
    ],
    { logger: null }
  );
  const by = Object.fromEntries(report.results.map((r) => [r.name, r.status]));
  assert.equal(by.good, 'ok');
  assert.equal(by.gone, 'broken');
  assert.equal(by.many, 'ambiguous');
});

test('e2e: a flow reveals the modal so its controls become mappable', async () => {
  // Modal confirm button is display:none until "Add to List" is clicked.
  const before = await reconPage(page, { logger: null });
  const confirmBefore = before.elements.find((e) => e.name === 'Confirm');
  assert.equal(confirmBefore, undefined, 'Confirm hidden before the flow runs');

  await performActions(page, [
    { do: 'click', selector: 'button[data-testid="open-modal"]' },
    { do: 'waitFor', selector: '[role=dialog]' },
  ], { logger: null });

  const after = await reconPage(page, { logger: null });
  const confirmAfter = after.elements.find((e) => e.name === 'Confirm');
  assert.ok(confirmAfter, 'Confirm mapped after the flow opens the modal');
  assert.equal(confirmAfter.recommended.kind, 'testid');
});
