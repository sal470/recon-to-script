'use strict';

/**
 * In-page DOM extraction for recon — the code that runs *inside the browser* to
 * report observable facts about every interactive element.
 *
 * It lives in its own module for two reasons:
 *   1. Playwright serializes `extractInteractive` and runs it in the page via
 *      `page.evaluate(extractInteractive, selector)`. Because the function is
 *      fully self-contained (all helpers defined inside it, no module-scope or
 *      Node references), it survives serialization intact.
 *   2. The same function can be exercised under jsdom in tests — giving real
 *      coverage of accessible-name / role / row-container detection without a
 *      live browser.
 *
 * It only reads the DOM (globals: document, window, getComputedStyle). It never
 * constructs selectors — that happens back in Node (lib/recon.js) so it stays
 * unit-testable.
 *
 * @param {string} selector  the interactive-element CSS union to query
 * @returns {Array<object>}  one raw record per matched element
 */
function extractInteractive(selector) {
  function accessibleName(el) {
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const t = labelledby
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .filter(Boolean)
        .map((n) => n.textContent.trim())
        .join(' ')
        .trim();
      if (t) return t;
    }
    if (el.labels && el.labels.length) {
      const t = Array.from(el.labels).map((l) => l.textContent.trim()).join(' ').trim();
      if (t) return t;
    }
    if (el.tagName === 'INPUT' && (el.type === 'submit' || el.type === 'button')) {
      if (el.value) return el.value.trim();
    }
    const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    return text.slice(0, 120);
  }

  function implicitRole(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'submit' || t === 'button' || t === 'reset') return 'button';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    return null;
  }

  // Nearest repeated-structure ancestor (table row, list item, option). Gives a
  // scope to disambiguate controls that repeat per row, e.g. one "Edit" button
  // per result. We only trust a container that has its own readable name (the
  // row's text), since that's what makes the scope addressable.
  function containerOf(el) {
    const host = el.closest('tr, li, [role="row"], [role="listitem"], [role="option"]');
    if (!host || host === el) return null;
    const tag = host.tagName.toLowerCase();
    const role = host.getAttribute('role') || (tag === 'tr' ? 'row' : tag === 'li' ? 'listitem' : null);
    if (!role) return null;
    const name = (host.innerText || host.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    return name ? { role, name } : null;
  }

  const nodes = Array.from(document.querySelectorAll(selector));
  return nodes.map((el, index) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    const visible =
      rect.width > 0 &&
      rect.height > 0 &&
      style.visibility !== 'hidden' &&
      style.display !== 'none' &&
      Number(style.opacity) > 0;

    const dataAttrs = {};
    for (const attr of el.attributes) {
      if (attr.name.startsWith('data-')) dataAttrs[attr.name] = attr.value;
    }

    return {
      index,
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || null,
      role: implicitRole(el),
      name: accessibleName(el),
      id: el.id || null,
      nameAttr: el.getAttribute('name') || null,
      placeholder: el.getAttribute('placeholder') || null,
      href: el.getAttribute('href') || null,
      dataAttrs,
      container: containerOf(el),
      visible,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    };
  });
}

module.exports = { extractInteractive };
