'use strict';

/**
 * recon-audit — "which selectors broke after a UI update?"
 *
 * Give it a live page and the selectors an existing script uses; it reports each
 * as ok (1 match) / broken (0) / ambiguous (>1) / error, and exits non-zero when
 * anything needs fixing — so it can gate a check. Pair broken ones with
 * `node bin/recon.js <url>` to get fresh replacements.
 *
 * Standalone CLI: depends only on Playwright.
 *
 * Usage:
 *   node bin/recon-audit.js <url> --selectors <file> [options]
 *
 *   --selectors <file>      newline-delimited selectors (# comments / blank lines
 *                           ignored), or a .json array of strings / {name,selector}
 *   --ready <css>           wait until visible before auditing
 *   --channel <name>        browser channel, e.g. "chrome"
 *   --user-data-dir <path>  reuse a logged-in profile
 *   --headless              run without a visible window (default: headed)
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const { auditSelectors, waitForReady } = require('../lib/recon');

function parseArgs(argv) {
  let url = null;
  const o = { selectorsFile: null, ready: null, channel: null, userDataDir: null, headless: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--selectors') o.selectorsFile = argv[(i += 1)];
    else if (a === '--ready') o.ready = argv[(i += 1)];
    else if (a === '--channel') o.channel = argv[(i += 1)];
    else if (a === '--user-data-dir') o.userDataDir = argv[(i += 1)];
    else if (a === '--headless') o.headless = true;
    else if (a.startsWith('--')) throw new Error(`unknown flag: ${a}`);
    else if (!url) url = a;
    else throw new Error(`unexpected argument: ${a}`);
  }
  if (!url) throw new Error('a URL is required');
  if (!o.selectorsFile) throw new Error('--selectors <file> is required');
  return { url, o };
}

function loadSelectors(file) {
  const raw = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.json')) return JSON.parse(raw);
  return raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

async function launch(o) {
  const opts = { headless: o.headless, ...(o.channel ? { channel: o.channel } : {}) };
  if (o.userDataDir) {
    const ctx = await chromium.launchPersistentContext(o.userDataDir, opts);
    return { page: ctx.pages()[0] || (await ctx.newPage()), close: () => ctx.close() };
  }
  const browser = await chromium.launch(opts);
  const ctx = await browser.newContext();
  return { page: await ctx.newPage(), close: () => browser.close() };
}

async function main() {
  const { url, o } = parseArgs(process.argv.slice(2));
  const selectors = loadSelectors(o.selectorsFile);
  if (!selectors.length) throw new Error(`no selectors found in ${o.selectorsFile}`);

  const { page, close } = await launch(o);
  let report;
  try {
    await page.goto(url, { waitUntil: 'commit', timeout: 60000 }).catch(() => {});
    await waitForReady(page, { ready: o.ready });
    report = await auditSelectors(page, selectors);
  } finally {
    await close().catch(() => {});
  }

  const order = { broken: 0, ambiguous: 1, error: 2, ok: 3 };
  const mark = { ok: 'OK        ', broken: 'BROKEN    ', ambiguous: 'AMBIGUOUS ', error: 'ERROR     ' };
  console.log(`\nSelector audit -- ${url}`);
  for (const r of [...report.results].sort((a, b) => order[a.status] - order[b.status])) {
    console.log(`  ${mark[r.status]} (${r.matches})  ${r.name ? r.name + ': ' : ''}${r.selector}`);
  }
  const s = report.summary;
  console.log(`\n${s.ok}/${s.total} ok - ${s.broken} broken - ${s.ambiguous} ambiguous - ${s.error} error`);
  process.exit(s.broken || s.ambiguous || s.error ? 2 : 0);
}

main().catch((err) => {
  console.error('recon-audit failed:', err.message);
  process.exit(1);
});
