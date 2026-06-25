'use strict';

/**
 * <AUTOMATION NAME> — generated from a recon map by the playwright-recon skill.
 *
 * Source map: data/recon/<run>/index.json (captured <timestamp>)
 * Every selector below was verified unique against the live DOM during recon.
 * Do NOT add coordinate clicks; if a step breaks, re-run recon for that screen
 * and replace the selector, don't reach for page.mouse.click(x, y).
 */

const { launchBrowser, closeBrowser } = require('../lib/browser');
const { createLogger } = require('../lib/logger');

async function run({ logger } = {}) {
  const log = logger || createLogger({ logDir: 'data/logs' });
  const launched = await launchBrowser({ logger: log });
  const { page } = launched;

  try {
    // ── Screen 1 ─────────────────────────────────────────────────────────────
    await page.goto('<URL>', { waitUntil: 'networkidle' });

    // Selectors pasted verbatim from the recon map's `recommended.expression`.
    // Example shapes (replace with real ones from your map):
    //   await page.getByTestId('search-submit').click();
    //   await page.getByRole('button', { name: 'Save' }).click();
    //   await page.getByLabel('Email').fill(process.env.LOGIN_EMAIL);
    //   await page.getByPlaceholder('Search address').fill('...');

    // RECON: re-map needed here if this screen changes ↓
    // await page.getByRole(...).click();
    // await page.waitForURL('**/next-screen**');

    // ── Screen 2 ─────────────────────────────────────────────────────────────
    // (only after recon has mapped this screen too)

    log.info('automation: complete', {});
  } finally {
    await closeBrowser({
      browser: launched.browser,
      context: launched.context,
      tempDownloadDir: launched.tempDownloadDir,
      persistentMode: launched.persistentMode,
      logger: log,
    }).catch(() => {});
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error('automation failed:', err.message);
    process.exit(1);
  });
}

module.exports = { run };
