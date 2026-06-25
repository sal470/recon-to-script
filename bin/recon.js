'use strict';

/**
 * recon — map a live page (or a multi-step flow) into stable, verified Playwright
 * selectors, written to disk as a JSON "site map" + screenshot per screen.
 *
 * Standalone CLI: depends only on Playwright. Launch a fresh browser, or reuse a
 * logged-in profile with --channel/--user-data-dir to map authenticated pages.
 *
 * Usage:
 *   node bin/recon.js <url> [moreUrls...] [options]
 *   node bin/recon.js --flow <flow.json> [options]
 *
 * Options:
 *   --name <slug>           output folder name under ./recon-output (default: host)
 *   --ready <css>           wait until this selector is visible before snapshotting
 *   --all                   include hidden/off-screen elements too
 *   --flow <file>           JSON flow that performs actions to reveal dynamic UI
 *                           (modals, dropdowns) before snapshotting. See
 *                           skill/templates/flow.example.json.
 *   --channel <name>        browser channel, e.g. "chrome" (use your installed Chrome)
 *   --user-data-dir <path>  reuse a persistent profile so you map logged-in pages
 *   --headless              run without a visible window (default: headed)
 *
 * Example (map a logged-in app via your Chrome profile):
 *   node bin/recon.js https://app.example.com/search \
 *     --channel chrome --user-data-dir "$HOME/recon-profile" --name search
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const { reconPage, normalizeFlow, performActions, waitForReady } = require('../lib/recon');

function parseArgs(argv) {
  const urls = [];
  const o = { name: null, ready: null, all: false, flow: null, channel: null, userDataDir: null, headless: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--name') o.name = argv[(i += 1)];
    else if (a === '--ready') o.ready = argv[(i += 1)];
    else if (a === '--flow') o.flow = argv[(i += 1)];
    else if (a === '--channel') o.channel = argv[(i += 1)];
    else if (a === '--user-data-dir') o.userDataDir = argv[(i += 1)];
    else if (a === '--all') o.all = true;
    else if (a === '--headless') o.headless = true;
    else if (a.startsWith('--')) throw new Error(`unknown flag: ${a}`);
    else urls.push(a);
  }
  if (!o.flow && !urls.length) throw new Error('provide at least one URL, or --flow <file>');
  return { urls, o };
}

function slugify(s) {
  return String(s).replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'recon';
}

function buildScreens(urls, o) {
  if (o.flow) return normalizeFlow(JSON.parse(fs.readFileSync(o.flow, 'utf8')));
  return urls.map((url) => ({ name: new URL(url).pathname, url, ready: o.ready, all: o.all, actions: [] }));
}

async function launch(o) {
  const opts = { headless: o.headless, ...(o.channel ? { channel: o.channel } : {}) };
  if (o.userDataDir) {
    const ctx = await chromium.launchPersistentContext(o.userDataDir, opts);
    return { ctx, page: ctx.pages()[0] || (await ctx.newPage()), close: () => ctx.close() };
  }
  const browser = await chromium.launch(opts);
  const ctx = await browser.newContext();
  return { ctx, page: await ctx.newPage(), close: () => browser.close() };
}

async function main() {
  const { urls, o } = parseArgs(process.argv.slice(2));
  const screens = buildScreens(urls, o);
  const slug = slugify(o.name || (screens[0].url ? new URL(screens[0].url).hostname : 'recon'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(process.cwd(), 'recon-output', `${slug}-${stamp}`);
  fs.mkdirSync(outDir, { recursive: true });

  const { page, close } = await launch(o);
  const maps = [];
  try {
    for (let i = 0; i < screens.length; i += 1) {
      const s = screens[i];
      if (s.url) await page.goto(s.url, { waitUntil: 'commit', timeout: 60000 }).catch(() => {});
      await performActions(page, s.actions);
      await waitForReady(page, { ready: s.ready });
      const map = await reconPage(page, { visibleOnly: !(s.all || o.all) });
      const base = slugify(`${String(i + 1).padStart(2, '0')}-${s.name || 'root'}`);
      fs.writeFileSync(path.join(outDir, `${base}.json`), JSON.stringify(map, null, 2));
      await page.screenshot({ path: path.join(outDir, `${base}.png`), fullPage: true }).catch(() => {});
      maps.push({ url: s.url || `(state: ${s.name})`, base, stats: map.stats });
    }
  } finally {
    await close().catch(() => {});
  }

  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({ slug, capturedAt: stamp, screens: maps }, null, 2));
  console.log(`\nRecon complete -> ${path.relative(process.cwd(), outDir)}`);
  for (const m of maps) {
    console.log(`  ${m.url}`);
    console.log(`    interactive: ${m.stats.interactive}, stable selectors: ${m.stats.withStableSelector}, positional-only: ${m.stats.positionalOnly}`);
  }
}

main().catch((err) => {
  console.error('recon failed:', err.message);
  process.exit(1);
});
