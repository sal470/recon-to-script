# Recon → Committed Script — Quickstart

Build a Playwright automation by **mapping the real site first**, then letting
Claude write the whole script in one pass. No more "run it, see where it
breaks, patch, repeat."

There is exactly **one** step you have to do yourself, because it must run on
the machine where you're already logged into the site (your Mac). Everything
after that, Claude does.

---

## The one command (run on your Mac)

Make sure **Chrome is fully closed** (the automation borrows your logged-in
profile), then from the project folder:

```bash
npm run recon -- "<paste the URL of the screen you want to automate>" --name my-flow
```

Real example:

```bash
npm run recon -- "https://app.propstream.com/search" --name propstream-search
```

That's it. A browser opens, the page is mapped, and a folder appears at:

```
data/recon/propstream-search-<timestamp>/
```

### Multi-step flows (e.g. login → search → export)

Run the command once per screen, adding each URL. Or capture them in one go:

```bash
npm run recon -- "<screen-1-url>" "<screen-2-url>" "<screen-3-url>" --name propstream-export
```

### Modals, dropdowns, anything that only appears after you click

A plain URL only maps what's on screen at load. To map a popup/modal/dropdown,
use a **flow file** that tells recon what to click first (see
`skill/templates/flow.example.json`):

```bash
npm run recon -- --flow my-flow.json --name propstream-export
```

Each step says what to do (`click`, `fill`, `check`, `waitFor`, …); recon
performs them, then maps the revealed screen. If you'd rather not hand-write the
JSON, just describe the clicks to Claude and it'll generate the flow file for
you.

### Slow / single-page apps

If a page loads content gradually, add `--ready "<a css selector that appears
when the page is ready>"` so recon waits for real content instead of guessing.

---

## Then hand it to Claude

Tell Claude: **"author the script from `data/recon/<that-folder>`"** (or paste
the folder's `index.json` + the `*.json` files into the chat).

Claude then, on its own:
- reads the verified selectors,
- writes the complete deterministic Playwright script using the skill's
  selector-priority ladder (role / label / test-id — never mouse coordinates),
- wires it into the repo conventions, runs the tests, commits, and pushes.

---

## Why bother

- **Pay once.** The reasoning cost happens during authoring. The finished
  script then runs forever at **zero API-token cost** — no AI in the loop at
  runtime.
- **No coordinate clicks.** Every selector was verified unique against the live
  DOM before a line was written, so the script doesn't shatter on the next
  layout tweak.

## When an existing automation breaks (UI changed)

This is the everyday use case. Don't rewrite — diagnose which selector died,
then swap it.

1. Put the selectors that screen uses in a file, one per line (or paste them to
   Claude and it'll make the file). Then audit them against the live screen:

   ```bash
   npm run recon:audit -- "<screen-url>" --selectors my-selectors.txt --name my-flow
   ```

   You get a report like:

   ```
   ✓ ok        (1)  button:has-text("Save")
   ✗ BROKEN    (0)  .old-search-box input
   ⚠ AMBIGUOUS (2)  button.primary
   ```

   The ✗ and ⚠ lines are what the UI change broke. (If everything's ✓, the
   problem isn't a selector — it's timing or navigation, and Claude will say so.)

2. Re-map that screen to get the replacements:

   ```bash
   npm run recon -- "<screen-url>" --name my-flow
   ```

3. Hand Claude both `data/recon/audit-…` and `data/recon/my-flow-…` folders.
   Claude produces the minimal patch — swapping only the broken selectors for
   verified new ones, leaving everything else alone.

## Flags

| flag        | meaning                                                        |
|-------------|----------------------------------------------------------------|
| `--name X`  | output folder name under `data/recon/` (default: the hostname) |
| `--headed`  | force a visible browser (`npm run recon` already does this)    |
| `--all`     | include hidden / off-screen elements too                       |

Captured maps in `data/recon/` are **gitignored** — they hold site-specific
selectors and screenshots, so they stay on your machine and never get pushed.
