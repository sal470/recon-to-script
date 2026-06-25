# recon-to-script

> Examine a live web page for **stable, verified selectors first**, then write or repair the Playwright automation in one pass — instead of writing it blind and patching where it fails.

[![CI](https://github.com/sal470/recon-to-script/actions/workflows/ci.yml/badge.svg)](https://github.com/sal470/recon-to-script/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)

## The problem

Browser automations are usually written by guessing where an element is, running the script, watching it fail, patching it, and repeating. The result rots into brittle selectors and — at worst — hard-coded `page.mouse.click(x, y)` coordinate clicks that shatter the moment the layout shifts.

**recon-to-script** removes the guessing. It walks the live DOM, builds ranked selector candidates for every interactive element, and **verifies each one against the real page** — keeping only selectors that resolve to exactly one element. You author from facts, not assumptions.

It also pays off economically: a finished Playwright script runs at **zero LLM-token cost** because there's no model in the loop at runtime — unlike agentic "let the AI drive the browser" approaches that re-read the whole page on every run.

## What it does

| | |
|---|---|
| **Map** | Walk a screen → ranked, uniqueness-verified selectors as a JSON site map + screenshot. |
| **Repair** | Audit the selectors an existing script uses → flag which are `broken` (0 matches) or `ambiguous` (>1) after a UI change. |
| **Dynamic UI** | A flow file performs clicks/fills/etc. to reveal modals & dropdowns, *then* maps the revealed state. |
| **Repeated structures** | Per-row controls (one "Edit" per table row) get a scoped `getByRole('row', { name }).getByRole(...)` selector instead of being dropped as ambiguous. |

### Selector-priority ladder

Selectors are chosen most-stable-first, and **coordinate clicks are never emitted**:

```
test-id  >  role + name  >  label  >  placeholder  >  text  >  scoped (row/list)  >  stable id  >  CSS
```

## Quick start

```bash
npm install
npx playwright install chromium

# Map a public page
npm run recon -- "https://example.com" --name example

# Map a logged-in app by reusing your real Chrome profile
npm run recon -- "https://app.example.com/search" \
  --channel chrome --user-data-dir "$HOME/recon-profile" --name search

# Audit an existing script's selectors after a UI change
npm run recon:audit -- "https://app.example.com/search" --selectors my-selectors.txt
```

Output lands in `./recon-output/<name>-<timestamp>/` — a JSON map + screenshot per screen. Each interactive element looks like:

```json
{
  "role": "button",
  "name": "Add to List",
  "recommended": { "kind": "testid", "expression": "page.getByTestId('add-to-list')" },
  "candidates": [ { "kind": "testid", "matches": 1, "unique": true }, ... ]
}
```

You (or an LLM coding assistant) then paste `recommended.expression` straight into the script.

### Mapping dynamic UI (modals, dropdowns)

A plain URL only maps what's visible at load. To map something revealed by interaction, use a flow file (see [`skill/templates/flow.example.json`](skill/templates/flow.example.json)):

```bash
npm run recon -- --flow my-flow.json --name checkout
```

## Use as a Claude Code skill

This repo doubles as a [Claude Code](https://claude.com/claude-code) skill. The [`skill/`](skill/) folder contains `SKILL.md` (the build + repair workflow an agent follows) and templates, so an assistant can run recon and author the full script for you.

## How it's built

- **`lib/recon.js`** — the engine: ranks candidates, verifies uniqueness on the live page, scopes repeated controls, classifies audit results.
- **`lib/dom-extract.js`** — the in-page DOM reader. Self-contained so Playwright serializes it for `page.evaluate`, *and* it runs under jsdom in tests.
- **`bin/`** — dependency-light CLIs (`recon`, `recon-audit`).

## Tests

```bash
npm test        # unit + jsdom DOM-extraction tests (no browser needed)
npm run test:e2e   # full pipeline through real Chromium against a local fixture
```

CI runs both on every push.

## License

MIT — see [LICENSE](LICENSE).
