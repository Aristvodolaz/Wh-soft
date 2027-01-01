# Brand book notes (DS-P2-01, initial visual edition)

Status: IMPLEMENTED (HTML and PDF). Provisional. Built on Direction C (Adaptive Operations), the working direction approved 2026-12-16 (commit 61f2d554).

## Deliverables

| File | Status |
| --- | --- |
| `design-system/brand/brand-book/inventum-brand-book.html` | IMPLEMENTED. Single self-contained file: inline CSS and SVG, no scripts, no external URLs, no font files. Print rules: `@page` A4 landscape, one section per page break. |
| `design-system/brand/brand-book/inventum-brand-book.pdf` | VERIFIED as a render. Headless Microsoft Edge, 16 pages, A4 landscape. Checked visually on pages 3, 4, 5, 7, 9, 13 and 14 (rendered with poppler). |
| `docs/implementation/adaptive-platform/BRAND_BOOK_NOTES.md` | This file. |

No token source, generated file, logo SVG or existing brand document was changed.

## How values are produced

- Colours, font stacks, type scale, motion durations and the generated CSS custom properties come from `design-system/tokens/**` through `design-system/scripts/tokens-lib.mjs` (`loadTokens`, `renderCss`, `checkContrast`). The build script is kept outside the repository.
- Contrast ratios are computed by `checkContrast` against `design-system/tokens/contrast-pairs.json`: 33 pairs, light and dark, all pass (text 4.5:1, non-text 3:1).
- Logo drawings are the existing SVGs in `design-system/brand/logo/`, inlined with the XML namespace removed so the file contains no URLs.
- Icons are copied from the installed `lucide-react` v0.400.0 package (ISC).
- Positioning, claims and tone come from `docs/design-system/brand/BRAND_STRATEGY.md`. Logo rules, type, icon and motion rules come from `docs/design-system/brand/BRAND_IDENTITY.md`.

## Gaps and decisions (for the owner)

1. **Dark logo origin colour `#EA580C`** is used in `inventum-symbol-dark.svg` but is not a token value. The nearest token is `accent.600` `#C2410C`, which is used for light. Decide whether to add a dark accent token or change the logo file. The book shows the file value and labels it as not a token.
2. **`border.default` is decorative.** It is `neutral.200` on white, below 3:1, and it is not in `contrast-pairs.json`. Input and control boundaries use `border.strong` or `action.secondary.border`. A future token-test change could cover this, but it was not changed here.
3. **The three-month offer is confirmed.** The free pilot lasts three calendar months (owner's decision of 2027-01-01). The brand book still carries the old note as "not an approved claim yet".
4. **Fonts are not bundled.** DM Sans and IBM Plex Mono are referenced by name. Machines without them fall back to `system-ui` or `monospace`, so the PDF shows the fallback glyphs where the fonts are not installed. Confirm the OFL licences before bundling.
5. **Wordmark is live text** (BLOCKERS item 3). Outlines and PNG exports are still needed before print.
6. **Trademark clearance is not done** (BLOCKERS item 4). The book states this on the cover and in the logo section.
7. **Dark theme and Android palette** are unreviewed (BLOCKERS items 7 and 9).
8. **Compact density** allows 24 px touch targets, an accepted exception (BLOCKERS item 10).
9. **Direction A and B** are kept only as an appendix reference, using the table in CREATIVE_DIRECTION_REVIEW.md.

## Verification log

- `node --test design-system/tests/tokens.test.mjs`: exit 0, 11 of 11 pass (run at the start of this task).
- Build script run: exit 0. Output: 33 light pairs all pass, 33 dark pairs all pass.
- HTML checks: 0 occurrences of `http`/`https`, 0 script, link, img or src tags, 0 e-mail or contact patterns, no owner names, no legal company names and no geographic identifiers.
- PDF: 16 pages, MediaBox 841.92 x 594.96 pt (A4 landscape), no URI or Launch actions.
- Not done: no automated accessibility scan (axe) and no visual regression baseline (BLOCKERS item 11). The PDF was checked by eye only.

---

# Edition 2 (Brand Identity agent)

Status: Direction C remains **PROVISIONAL, pending owner approval**. Project history records it as the working direction (commit 61f2d554); the owner approval itself was not re-confirmed in this task, so the book now says "pending owner approval".

## Kept (valid, reused)

Edition 1 book pages, the five existing logo SVGs (symbol, symbol-dark, symbol-mono, favicon, legacy lockup), `creative-directions.html` (overview board), and all token-derived CSS and contrast tables. Nothing in tokens, generated files, scripts or tests was touched.

## Changed or added

| Path | Change |
| --- | --- |
| `design-system/brand/concepts/direction-{a,b,c}-*.html` | NEW. One full preview per direction: concept, logo, wordmark, symbol, colours, type, dashboard, mobile, marketing hero. |
| `design-system/brand/concepts/svg/` | NEW. Symbol and wordmark SVG per direction (A and B wordmarks are live text, concept only). |
| `design-system/brand/concepts/evaluation-matrix.md` | NEW. Six criteria. A 20, B 19, C 26 of 30. C marked PROVISIONAL. |
| `design-system/brand/logo/inventum-{primary,horizontal,vertical,symbol-only,light-background,dark-background,monochrome,small-size,app-icon}.svg` | NEW. Wordmark is stroked paths, no font dependency (closes the "live text" gap for these files). |
| `design-system/brand/logo/png/` | NEW. 12 PNG exports rendered with headless Edge. Light/primary/horizontal/vertical/symbol/mono/small/app icon/favicon. Transparent background except the light and dark background files. |
| `design-system/brand/brand-book/inventum-brand-book.html` and `.pdf` | EDITED. 12 new chapter pages (strategy, tone of voice, logo system, incorrect usage, layout and grid, illustration, product interface, mobile, marketing, email signature, commercial proposal, presentation) plus Appendix C. Cover, title, footer and appendix wording changed from "approved" to "provisional". PDF regenerated: 29 pages A4 landscape. |
| `design-system/brand/screenshots/` | NEW. PDF page renders (70 dpi) and concept page screenshots. |

The existing favicon file is reused as the favicon in the set (16 px grid, unchanged).

## Colours and tokens

All Direction C and book colours are canonical token values. Concept-only colours (Direction A teal) are labelled as not tokens. **Proposed token for the Design System agent:** `color.accent.500 = #EA580C`, used for the origin module on dark backgrounds and in the app icon (5.67:1 on neutral.950, computed). It was already used in `inventum-symbol-dark.svg`, so this is the same open gap as item 1 above. No token file was edited.

## Verification

- `node --test design-system/tests/tokens.test.mjs`: exit 0, 17 pass, 0 fail (run after the changes; the test file itself was modified by another workstream).
- Book HTML: 0 `http` strings, 0 script tags, no e-mail patterns. Sample content uses bracket placeholders. No owner, company, domain or geographic identifiers were added.
- PDF render check: poppler pages viewed by eye (contact sheets) for pages 13 to 29; illustration page re-rendered at 100 dpi after a fix.
- Not done: automated accessibility scan, print proofing, trademark clearance, licensed fonts bundling, professionally drawn wordmark. Headless Edge could not render windows smaller than about 96 px, so the 16, 24 and 32 px PNGs are not exported (favicon is exported at 128 and 512).
