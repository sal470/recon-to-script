'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  buildCandidates,
  looksStable,
  SELECTOR_RANK,
  classifyAudit,
  normalizeFlow,
  validateAction,
} = require('../lib/recon');

// ── looksStable ─────────────────────────────────────────────────────────────
test('looksStable accepts human-authored tokens', () => {
  assert.equal(looksStable('search-submit'), true);
  assert.equal(looksStable('email'), true);
});

test('looksStable rejects framework-generated tokens', () => {
  assert.equal(looksStable(':r3:'), false);          // React useId
  assert.equal(looksStable('css-1q2w3e'), false);     // emotion/styled
  assert.equal(looksStable('ember42'), false);
  assert.equal(looksStable('a1b2c3d4e5'), false);     // hash-ish
  assert.equal(looksStable(''), false);
});

// ── buildCandidates ranking ───────────────────────────────────────────────
test('test-id outranks every other candidate', () => {
  const raw = {
    tag: 'button', type: null, role: 'button', name: 'Save',
    id: 'save-btn', nameAttr: null, placeholder: null,
    dataAttrs: { 'data-testid': 'save' },
  };
  const c = buildCandidates(raw);
  assert.equal(c[0].kind, 'testid');
  assert.match(c[0].expression, /getByTestId\('save'\)/);
});

test('role+name preferred over id and css when no test-id', () => {
  const raw = {
    tag: 'button', type: null, role: 'button', name: 'Save',
    id: 'save-btn', nameAttr: null, placeholder: null, dataAttrs: {},
  };
  const kinds = buildCandidates(raw).map((x) => x.kind);
  assert.equal(kinds[0], 'role');
  assert.ok(kinds.indexOf('role') < kinds.indexOf('id'));
});

test('candidates are sorted by the stability ladder', () => {
  const raw = {
    tag: 'input', type: 'text', role: 'textbox', name: 'Email',
    id: 'email', nameAttr: 'email', placeholder: 'you@example.com', dataAttrs: {},
  };
  const ranks = buildCandidates(raw).map((x) => x.rank);
  const sorted = [...ranks].sort((a, b) => a - b);
  assert.deepEqual(ranks, sorted);
});

test('no candidate ever emits coordinate / mouse clicks', () => {
  const raw = {
    tag: 'div', type: null, role: 'button', name: 'Skip Trace',
    id: null, nameAttr: null, placeholder: null, dataAttrs: {},
  };
  for (const c of buildCandidates(raw)) {
    assert.doesNotMatch(c.expression, /mouse|click\(\s*\d/);
  }
});

test('SELECTOR_RANK orders testid best and css worst', () => {
  assert.ok(SELECTOR_RANK.testid < SELECTOR_RANK.role);
  assert.ok(SELECTOR_RANK.css === Math.max(...Object.values(SELECTOR_RANK)));
});

// ── classifyAudit (repair-mode diagnosis) ─────────────────────────────────
test('classifyAudit maps match counts to repair statuses', () => {
  assert.equal(classifyAudit(1), 'ok');         // healthy
  assert.equal(classifyAudit(0), 'broken');     // UI changed, selector gone
  assert.equal(classifyAudit(3), 'ambiguous');  // redesign added siblings
  assert.equal(classifyAudit(-1), 'error');     // malformed selector
});

// ── scoped selectors (per-row / per-list controls) ────────────────────────
test('a per-row control gets a scoped candidate anchored on its row', () => {
  const raw = {
    tag: 'button', type: null, role: 'button', name: 'Edit',
    id: null, nameAttr: null, placeholder: null, dataAttrs: {},
    container: { role: 'row', name: '123 Main St' },
  };
  const scoped = buildCandidates(raw).find((c) => c.kind === 'scoped');
  assert.ok(scoped, 'expected a scoped candidate');
  assert.match(scoped.expression, /getByRole\('row', \{ name: '123 Main St' \}\)\.getByRole\('button', \{ name: 'Edit' \}\)/);
});

test('scoped ranks below text but above id/css', () => {
  assert.ok(SELECTOR_RANK.scoped > SELECTOR_RANK.text);
  assert.ok(SELECTOR_RANK.scoped < SELECTOR_RANK.id);
  assert.ok(SELECTOR_RANK.css === Math.max(...Object.values(SELECTOR_RANK)));
});

// ── flow normalization + action validation (dynamic capture) ──────────────
test('normalizeFlow accepts a single screen and fills defaults', () => {
  const [screen] = normalizeFlow({ url: 'https://x.test/search' });
  assert.equal(screen.url, 'https://x.test/search');
  assert.equal(screen.name, '/search');
  assert.deepEqual(screen.actions, []);
});

test('normalizeFlow validates nested actions', () => {
  assert.throws(
    () => normalizeFlow([{ name: 's', actions: [{ do: 'frobnicate' }] }]),
    /unknown action "frobnicate"/
  );
});

test('validateAction requires selector and value where needed', () => {
  assert.throws(() => validateAction({ do: 'click' }), /requires a selector/);
  assert.throws(() => validateAction({ do: 'fill', selector: '#x' }), /requires a value/);
  assert.equal(validateAction({ do: 'fill', selector: '#x', value: 'hi' }), true);
  assert.equal(validateAction({ do: 'waitMs', value: 500 }), true);
});
