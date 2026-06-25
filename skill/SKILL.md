---
name: playwright-recon
description: >-
  Author a committed, deterministic Playwright automation from a recon map of a
  live site, instead of writing blind and patching where it fails. Use when the
  user wants to build or harden a browser automation for a website/SaaS
  (PropStream, Follow Up Boss, any portal): first map the real DOM into stable
  selectors with bin/recon.js, then generate the full script in one
  pass using role/label/test-id selectors — never mouse coordinates. Also use to
  retrofit an existing brittle script that relies on coordinate clicks.
---

# Playwright Recon → Committed Deterministic Script

## The model

Two phases, and the whole value is in keeping them separate:

1. **Recon (runs once, on the user's machine, against the live logged-in site).**
   `bin/recon.js` opens the real Chrome profile (via `lib/browser.js`),
   navigates to each screen, and writes a JSON "site map" + screenshot per
   screen into `data/recon/<run>/`. Each interactive element gets a ranked,
   **uniqueness-verified** list of selector candidates and one `recommended`
   selector (or `null` if nothing resolved uniquely).

2. **Author (this skill, runs anywhere — including the cloud container).**
   You read those maps and write the complete Playwright script up front. No
   live browser needed here: the map already told you the exact, verified
   selectors. You pay reasoning cost once; the committed script then runs
   forever at **zero API-token cost** because no model is in the loop at
   runtime. (Contrast: live agentic browsing re-bills the whole DOM every run.)

You cannot map a page that does not exist yet, so for multi-step flows the user
re-runs recon on each subsequent screen after performing the prior step. Treat
each screen's map as ground truth for that screen only.

## Why this exists

Writing automations blind means the script clicks where an element *probably*
is, fails, and gets patched — often degrading into fragile
`page.mouse.click(x, y)` calls that break on the next layout change. Recon
removes the guessing: every selector in the generated script was verified
against the real DOM before a line was written.

## Workflow

### Step 1 — Run recon (user, locally)

Static screens:

```bash
node bin/recon.js <url> [moreUrls...] --name <slug> [--ready <css>] [--headed] [--all]
```

Dynamic UI (modals, dropdowns, anything that only appears after interaction) —
use a **flow file** so recon performs actions and *then* snapshots the revealed
state. See `templates/flow.example.json`:

```bash
node bin/recon.js --flow flows/propstream-export.json --name propstream-export
```

Each flow screen is `{ name, url?, ready?, all?, actions[] }`; actions are
`click | fill | press | select | hover | check | uncheck | waitFor | waitMs`. A
screen with no `url` maps the *current* state (e.g. right after the previous
screen opened a modal). This is the right tool whenever a control isn't in the
initial DOM — without it those elements simply won't appear in the map.

`--ready <css>` (and a screen's `ready`) waits for that element to be visible
before snapshotting — more reliable than network-idle on SPAs like PropStream.

The user must run this where the target site is already logged in (their Mac /
Windows box), because it reuses their Chrome profile. Output lands in
`data/recon/<slug>-<timestamp>/` with `index.json`, one `NN-*.json` map and one
`NN-*.png` screenshot per screen.

If you (Claude) are in the cloud container, you cannot run recon yourself — ask
the user to run the command above and report the output folder, or paste the
`index.json` + map files.

### Step 2 — Read the maps

Read `index.json`, then each screen's `*.json`. For every action the automation
needs, find the matching element by its `role` + `name` and take its
`recommended.expression` verbatim — that string is ready to paste.

### Step 3 — Author the script (selector-priority discipline)

Use selectors strictly in this order; stop at the first that the map verified as
unique:

1. `getByTestId(...)`     — data-testid / data-test / data-qa
2. `getByRole(role, { name })`
3. `getByLabel(...)`
4. `getByPlaceholder(...)`
5. `getByText(..., { exact: true })`
6. **scoped** — `getByRole('row', { name }).getByRole('button', { name })` for a
   control that repeats per row/list item (recon emits this as the `scoped` kind)
7. `locator('#stable-id')`
8. scoped `locator('css')` — last resort

**Never emit `page.mouse.click(x, y)` or coordinate/position clicks.** The
`rect` field in the map is reference only (for ordering / sanity), never for
clicking.

When an element's `recommended` is `null`:
- If the map gives a `positionalFallback` (`.nth(i)`), the element is one of N
  identical controls. You *may* use it, but it's order-dependent and brittle —
  surface it to the user and recommend a `data-testid` or a scoped anchor as the
  durable fix. Never silently rely on it.
- If there's no fallback either, flag the element; ask the user to add a
  `data-testid` or confirm a manual selector. Do **not** invent a coordinate
  click to paper over it.

Build the script from `templates/automation.template.js`. Requirements:

- Reuse `lib/browser.js` (`launchBrowser` / `closeBrowser`) and
  `lib/logger.js`, matching repo conventions (CommonJS, `'use strict'`, JSDoc).
- Use web-first assertions / auto-waiting (`await locator.click()`,
  `expect(locator).toBeVisible()`), not arbitrary `sleep()`.
- Add one explicit readiness wait per screen transition (`waitForURL`,
  `waitForLoadState('networkidle')`, or waiting on a known element) rather than
  fixed delays.
- For each multi-step transition, leave a `// RECON: re-map needed here if this
  screen changes` marker so future maintenance is obvious.

### Step 4 — Note what you couldn't verify

End your hand-off with a short list of: any elements with `recommended: null`,
any screens not yet recon'd (later steps of a flow), and any selector you had to
choose at rank 6–7 (id/css) that may need a sturdier hook later. This is the
honest residue — the script is ~85–95% solid, not magic.

## Repair mode — fixing a script after a browser-UI update

This is the most common reason to reach for the skill: an automation that
worked yesterday now fails because the site shipped a UI change and a selector
no longer matches. The loop turns "run it and watch it fail" into a targeted
diagnose-and-swap.

1. **Identify the failing screen and the selectors used there.** From the error
   (e.g. a timeout on a `locator`) and the script, gather the selectors that
   screen depends on into a list — one per line, or a JSON array — e.g.
   `data/recon/<screen>.selectors.txt`. The CSS-style selectors in
   `lib/propstream.js` (including `:has-text(...)`) can be pasted verbatim.

2. **Audit them against the live screen** (user runs locally):

   ```bash
   npm run recon:audit -- "<screen-url>" --selectors <list-file> --name <slug>
   ```

   The report flags each selector `ok` (1 match), `broken` (0), `ambiguous`
   (>1), or `error`. `broken`/`ambiguous` are exactly the ones the UI change
   affected. If everything is `ok`, the failure is *not* a selector — look at
   timing, navigation/`waitForURL`, or auth instead, and say so.

3. **Re-map that screen** to get replacements:

   ```bash
   npm run recon -- "<screen-url>" --name <slug>
   ```

4. **Swap.** For each broken/ambiguous selector, find the same element in the
   fresh map (match on `role` + visible `name`) and replace the dead selector
   with its `recommended.expression`. Change nothing else — keep the
   surrounding control flow intact. Then re-run the audit to confirm the report
   is all `ok`.

When the user gives you an `audit-*` folder and a `recon` folder, do steps 4
yourself: read both, produce the minimal diff that swaps only the failing
selectors, and list each old→new mapping in your hand-off.

## Hardening an existing script

To retrofit a brittle file (e.g. `lib/propstream.js`'s coordinate clicks): have
the user recon the relevant screens, then replace each `mouse.click` / fragile
selector with the map's `recommended.expression`, leaving the surrounding
control flow intact. Verify counts of `mouse.click` / `position:` drop.

## Guardrails

- Recon and the generated automation drive third-party sites. Confirm the user
  is authorized and not violating the site's Terms of Service before building
  automation intended for public/shared use.
- Keep credentials, account-specific selectors, and captured `data/recon/`
  output out of any public repo. The skill and engine are generic and safe to
  share; the maps are not.
