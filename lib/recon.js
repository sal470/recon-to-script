'use strict';

/**
 * Recon engine — "examine the live page, emit stable selectors."
 *
 * Given a Playwright `page` already navigated to the target screen, this walks
 * the DOM, finds every interactive element, and for each one computes a ranked
 * list of candidate selectors. Each candidate is then *verified against the
 * live page* — we only trust a selector that resolves to exactly one element.
 *
 * The output is a JSON "site map" that the author phase (Claude, following the
 * playwright-recon SKILL) turns into a committed, deterministic Playwright
 * script. The whole point: spend reasoning once, up front, against the real
 * DOM — so the generated script uses role/label/test-id selectors and never
 * falls back to fragile mouse-coordinate clicks.
 *
 * Selector-priority ladder (best → worst), enforced by SELECTOR_RANK below:
 *   1. test-id        data-testid / data-test / data-qa            (most stable)
 *   2. role+name      getByRole(role, { name })                    (a11y tree)
 *   3. label          getByLabel(text)
 *   4. placeholder    getByPlaceholder(text)
 *   5. text           getByText(text, { exact })
 *   6. scoped         getByRole(row, {name}).getByRole(...)        (rows / lists)
 *   7. id             #id  (only if it looks human-authored, not generated)
 *   8. css            scoped CSS path                              (last resort)
 *
 * Mouse coordinates are never emitted. If nothing here resolves uniquely the
 * element gets `recommended: null`; when it's one of N identical controls (a
 * table of "Edit" buttons) a `positionalFallback` (.nth(i)) is offered instead,
 * explicitly flagged as brittle so the author knows it's a last resort.
 */

const { extractInteractive } = require('./dom-extract');

// Lower number = more stable / preferred.
const SELECTOR_RANK = {
  testid: 1,
  role: 2,
  label: 3,
  placeholder: 4,
  text: 5,
  scoped: 6,
  id: 7,
  css: 8,
};

const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="combobox"]',
  '[contenteditable="true"]',
  '[onclick]',
].join(',');

/**
 * Heuristic: does an id/class look human-authored (stable) rather than
 * framework-generated (e.g. React's "css-1q2w3e", "ember42", ":r3:"). Generated
 * tokens churn on every build, so we refuse to base a selector on them.
 */
function looksStable(token) {
  if (!token) return false;
  if (token.length > 40) return false;
  if (/^:r[0-9a-z]+:?$/i.test(token)) return false;     // React useId
  if (/\b(css|sc|jsx|emotion)-[a-z0-9]{4,}\b/i.test(token)) return false;
  if (/^[a-z]+\d{2,}$/i.test(token)) return false;       // ember42, mui-1234
  if (/[0-9a-f]{8}/i.test(token)) return false;          // hash-ish chunk
  return true;
}

function cssEscape(value) {
  return String(value).replace(/["\\]/g, '\\$&');
}

/**
 * Pull the raw, serializable facts about every interactive element out of the
 * page in one round-trip. The in-page logic lives in lib/dom-extract.js so it
 * can be exercised under jsdom in tests; Playwright serializes it and runs it in
 * the browser. Selector *construction* happens in Node (below), unit-testable.
 */
async function collectRawElements(page) {
  return page.evaluate(extractInteractive, INTERACTIVE_SELECTOR);
}

/**
 * Build the ranked candidate selectors for one raw element. Returns an array of
 * { kind, expression, locator } where:
 *   - `expression` is the Playwright source to paste into the generated script
 *   - `locator`    is the spec we use to verify uniqueness on the live page
 */
function buildCandidates(raw) {
  const candidates = [];
  const add = (kind, expression, locator) => candidates.push({ kind, rank: SELECTOR_RANK[kind], expression, locator });

  // 1. test-id
  const testIdKey = ['data-testid', 'data-test', 'data-qa'].find((k) => raw.dataAttrs[k]);
  if (testIdKey) {
    const v = raw.dataAttrs[testIdKey];
    add('testid', `page.getByTestId('${cssEscape(v)}')`, { type: 'css', value: `[${testIdKey}="${cssEscape(v)}"]` });
  }

  // 2. role + accessible name
  if (raw.role && raw.name) {
    add(
      'role',
      `page.getByRole('${raw.role}', { name: '${cssEscape(raw.name)}' })`,
      { type: 'role', role: raw.role, name: raw.name }
    );
  }

  // 3. label (form controls) — reuse accessible name as the label text
  if (['textbox', 'searchbox', 'combobox', 'checkbox', 'radio'].includes(raw.role) && raw.name) {
    add('label', `page.getByLabel('${cssEscape(raw.name)}')`, { type: 'label', name: raw.name });
  }

  // 4. placeholder
  if (raw.placeholder) {
    add('placeholder', `page.getByPlaceholder('${cssEscape(raw.placeholder)}')`, { type: 'placeholder', name: raw.placeholder });
  }

  // 5. visible text (links / buttons)
  if (['link', 'button', 'menuitem', 'tab', 'option'].includes(raw.role) && raw.name) {
    add('text', `page.getByText('${cssEscape(raw.name)}', { exact: true })`, { type: 'text', name: raw.name, exact: true });
  }

  // 6. scoped — disambiguate a per-row control by anchoring on its row/list item
  if (raw.container && raw.container.role && raw.container.name && raw.role && raw.name) {
    add(
      'scoped',
      `page.getByRole('${raw.container.role}', { name: '${cssEscape(raw.container.name)}' })` +
        `.getByRole('${raw.role}', { name: '${cssEscape(raw.name)}' })`,
      { type: 'scoped', container: { role: raw.container.role, name: raw.container.name }, inner: { role: raw.role, name: raw.name } }
    );
  }

  // 7. stable id
  if (raw.id && looksStable(raw.id)) {
    add('id', `page.locator('#${cssEscape(raw.id)}')`, { type: 'css', value: `#${cssEscape(raw.id)}` });
  }

  // 8. css fallback — name attribute or tag+type
  if (raw.nameAttr) {
    add('css', `page.locator('${raw.tag}[name="${cssEscape(raw.nameAttr)}"]')`, { type: 'css', value: `${raw.tag}[name="${cssEscape(raw.nameAttr)}"]` });
  } else if (raw.type) {
    add('css', `page.locator('${raw.tag}[type="${cssEscape(raw.type)}"]')`, { type: 'css', value: `${raw.tag}[type="${cssEscape(raw.type)}"]` });
  }

  return candidates.sort((a, b) => a.rank - b.rank);
}

/** Count matches for a verification spec against the live page. */
async function countMatches(page, locator) {
  try {
    let loc;
    if (locator.type === 'role') loc = page.getByRole(locator.role, { name: locator.name, exact: false });
    else if (locator.type === 'label') loc = page.getByLabel(locator.name);
    else if (locator.type === 'placeholder') loc = page.getByPlaceholder(locator.name);
    else if (locator.type === 'text') loc = page.getByText(locator.name, { exact: !!locator.exact });
    else if (locator.type === 'scoped') {
      loc = page
        .getByRole(locator.container.role, { name: locator.container.name })
        .getByRole(locator.inner.role, { name: locator.inner.name });
    } else loc = page.locator(locator.value);
    return await loc.count();
  } catch {
    return -1; // malformed selector — treat as unusable
  }
}

/**
 * Classify how many elements a selector matched on the live page. This is the
 * heart of "repair mode": a healthy selector matches exactly one element; zero
 * means the UI changed and the selector is broken; more than one means it went
 * ambiguous (a redesign added siblings) and will click the wrong thing.
 *
 * @param {number} matches  count from page.locator(...).count(), or -1 on error
 * @returns {'ok'|'broken'|'ambiguous'|'error'}
 */
function classifyAudit(matches) {
  if (matches < 0) return 'error';
  if (matches === 0) return 'broken';
  if (matches === 1) return 'ok';
  return 'ambiguous';
}

/**
 * Audit the selectors an existing automation relies on against the live page —
 * the diagnosis half of repairing a script after a browser-UI update.
 *
 * Each entry is checked with page.locator(css), which understands Playwright's
 * CSS pseudo-classes (`:has-text(...)`, `:visible`, etc.), so the CSS-style
 * selectors that scripts like lib/propstream.js already use can be pasted in
 * directly. Anything `classifyAudit` flags as broken/ambiguous is what you then
 * re-map with reconPage to get a fresh `recommended` selector.
 *
 * @param {import('playwright').Page} page  already navigated to the screen
 * @param {Array<string|{name?:string, selector:string}>} selectors
 * @param {object} [opts]
 * @param {object} [opts.logger]
 * @returns {Promise<{url:string, results:Array, summary:object}>}
 */
async function auditSelectors(page, selectors, { logger } = {}) {
  const log = logger || { info() {}, warn() {} };
  const results = [];

  for (const entry of selectors) {
    const selector = typeof entry === 'string' ? entry : entry.selector;
    const name = typeof entry === 'string' ? null : entry.name || null;
    const matches = await countMatches(page, { type: 'css', value: selector });
    const status = classifyAudit(matches);
    results.push({ name, selector, matches, status });
    if (status !== 'ok') log.warn('audit: selector needs attention', { selector, status, matches });
  }

  const summary = { total: results.length, ok: 0, broken: 0, ambiguous: 0, error: 0 };
  for (const r of results) summary[r.status] += 1;

  log.info('audit: done', summary);
  return { url: page.url(), capturedAt: new Date().toISOString(), results, summary };
}

const VALID_ACTIONS = ['click', 'fill', 'press', 'select', 'hover', 'check', 'uncheck', 'waitFor', 'waitMs'];

/**
 * Validate one flow action. Throws on a malformed step so a typo in a flow file
 * fails loudly up front rather than mid-run. Pure — safe to unit test.
 */
function validateAction(a) {
  if (!a || typeof a !== 'object') throw new Error('action must be an object');
  if (!VALID_ACTIONS.includes(a.do)) throw new Error(`unknown action "${a.do}" (expected one of: ${VALID_ACTIONS.join(', ')})`);
  if (['click', 'fill', 'press', 'select', 'hover', 'check', 'uncheck', 'waitFor'].includes(a.do) && !a.selector && a.do !== 'press') {
    throw new Error(`action "${a.do}" requires a selector`);
  }
  if (['fill', 'select', 'press'].includes(a.do) && a.value === undefined) {
    throw new Error(`action "${a.do}" requires a value`);
  }
  return true;
}

/**
 * Normalize a flow config (the steps recon performs to reveal dynamic UI) into
 * an array of screen descriptors. Accepts a single screen object or an array;
 * fills defaults and validates every action. Pure — safe to unit test.
 *
 * Screen shape: { name?, url?, ready?, all?, actions?: [{do, selector?, value?, state?}] }
 */
function normalizeFlow(flow) {
  const screens = Array.isArray(flow) ? flow : [flow];
  return screens.map((s, i) => {
    if (!s || typeof s !== 'object') throw new Error(`screen ${i} must be an object`);
    const actions = s.actions || [];
    if (!Array.isArray(actions)) throw new Error(`screen ${i} actions must be an array`);
    actions.forEach(validateAction);
    return {
      name: s.name || (s.url ? new URL(s.url).pathname : `screen-${i + 1}`),
      url: s.url || null,
      ready: s.ready || null,
      all: !!s.all,
      actions,
    };
  });
}

/**
 * Wait for the page to be meaningfully ready before snapshotting. `networkidle`
 * is unreliable on SPAs that poll or hold websockets open (PropStream does), so
 * we wait for DOM content, then either a caller-supplied "ready" anchor element
 * or a short settle. Always resolves — readiness is best-effort, not fatal.
 */
async function waitForReady(page, { ready, settleMs = 800, timeout = 30000, logger } = {}) {
  const log = logger || { info() {}, warn() {} };
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  if (ready) {
    await page
      .locator(ready)
      .first()
      .waitFor({ state: 'visible', timeout })
      .catch(() => log.warn('recon: ready selector never became visible', { ready }));
  } else {
    await page.waitForLoadState('load').catch(() => {});
    await page.waitForTimeout(settleMs);
  }
}

/**
 * Perform a sequence of flow actions to drive the page into the state we want
 * to map (open a modal, expand a dropdown, tick a checkbox). Selectors are CSS
 * (Playwright pseudo-classes allowed). Throws if a step fails so recon doesn't
 * silently snapshot the wrong screen.
 */
async function performActions(page, actions = [], { logger } = {}) {
  const log = logger || { info() {}, warn() {} };
  for (const a of actions) {
    validateAction(a);
    const loc = a.selector ? page.locator(a.selector).first() : null;
    if (a.do === 'click') await loc.click();
    else if (a.do === 'fill') await loc.fill(String(a.value));
    else if (a.do === 'select') await loc.selectOption(a.value);
    else if (a.do === 'hover') await loc.hover();
    else if (a.do === 'check') await loc.check();
    else if (a.do === 'uncheck') await loc.uncheck();
    else if (a.do === 'press') await (loc ? loc.press(String(a.value)) : page.keyboard.press(String(a.value)));
    else if (a.do === 'waitFor') await page.locator(a.selector).first().waitFor({ state: a.state || 'visible' });
    else if (a.do === 'waitMs') await page.waitForTimeout(Number(a.value) || 500);
    log.info('recon: action done', { do: a.do, selector: a.selector || null });
  }
}

/**
 * Run recon on an already-navigated page.
 *
 * @param {import('playwright').Page} page
 * @param {object}  [opts]
 * @param {object}  [opts.logger]      createLogger() instance (optional)
 * @param {boolean} [opts.visibleOnly] skip off-screen / hidden elements (default true)
 * @returns {Promise<object>} the site map
 */
async function reconPage(page, { logger, visibleOnly = true } = {}) {
  const log = logger || { info() {}, warn() {} };
  log.info('recon: collecting interactive elements', { url: page.url() });

  const raw = await collectRawElements(page);
  const considered = visibleOnly ? raw.filter((r) => r.visible) : raw;
  log.info('recon: elements found', { total: raw.length, considered: considered.length });

  // Document-order position of each element within its (role + name) group, so a
  // control that can't be uniquely selected can still get a positional fallback.
  const groupTotal = new Map();
  for (const r of considered) {
    const key = `${r.role} ${r.name}`;
    groupTotal.set(key, (groupTotal.get(key) || 0) + 1);
  }
  const groupSeen = new Map();

  const elements = [];
  for (const r of considered) {
    const candidates = buildCandidates(r);
    let recommended = null;
    const verified = [];

    for (const c of candidates) {
      const matches = await countMatches(page, c.locator);
      const unique = matches === 1;
      verified.push({ kind: c.kind, expression: c.expression, matches, unique });
      if (unique && !recommended) recommended = { kind: c.kind, expression: c.expression };
    }

    const key = `${r.role} ${r.name}`;
    const idx = groupSeen.get(key) || 0;
    groupSeen.set(key, idx + 1);

    // Brittle last resort: only when nothing resolved uniquely and the element
    // is one of N identical (role+name) controls. Positional, so flagged loudly.
    let positionalFallback = null;
    if (!recommended && r.role && r.name && groupTotal.get(key) > 1) {
      positionalFallback = {
        expression: `page.getByRole('${cssEscape(r.role)}', { name: '${cssEscape(r.name)}' }).nth(${idx})`,
        index: idx,
        of: groupTotal.get(key),
        warning: 'positional (.nth) — order-dependent; prefer a scoped or test-id selector if one can be added',
      };
    }

    elements.push({
      role: r.role,
      name: r.name,
      tag: r.tag,
      type: r.type,
      recommended,                 // null => no stable unique selector
      positionalFallback,          // present only when recommended is null and the control repeats
      candidates: verified,
      rect: r.rect,                // reference only; never used for clicking
    });
  }

  const withSelector = elements.filter((e) => e.recommended).length;
  const withFallbackOnly = elements.filter((e) => !e.recommended && e.positionalFallback).length;
  log.info('recon: done', { mapped: elements.length, withStableSelector: withSelector, positionalOnly: withFallbackOnly });

  return {
    url: page.url(),
    title: await page.title().catch(() => ''),
    capturedAt: new Date().toISOString(),
    stats: { interactive: elements.length, withStableSelector: withSelector, positionalOnly: withFallbackOnly },
    elements,
  };
}

module.exports = {
  reconPage,
  auditSelectors,
  classifyAudit,
  buildCandidates,
  looksStable,
  SELECTOR_RANK,
  waitForReady,
  performActions,
  normalizeFlow,
  validateAction,
};
