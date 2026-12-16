# INVENTUM brand identity (provisional, Direction C)

Status: IMPLEMENTED as files. Provisional until owner approval. Source files are in `design-system/brand/logo/`.

## 1. Logo system

### Mark: the module staircase
Six modules form a staircase. The bottom-left module is the accent colour: it is the first shelf. Every other module is the primary blue. The shape reads as modules that grow from one shelf to a full layout.

| File | Use |
| --- | --- |
| `logo/inventum-symbol.svg` | Primary mark on light backgrounds |
| `logo/inventum-symbol-dark.svg` | Mark on dark backgrounds (blue lightened, accent brightened) |
| `logo/inventum-symbol-mono.svg` | Single colour, `currentColor`, for print, embossing and watermarks |
| `logo/inventum-favicon.svg` | 16 px optimised (larger modules, 1-unit gaps) |
| `logo/inventum-lockup-horizontal.svg` | Mark plus wordmark (live text, see caveat) |

Still to produce (not yet made): vertical lockup, compact lockup, app icon set (iOS and Android adaptive layers), 32/48/128 px PNG exports, and outlined wordmark. See [BLOCKERS.md](../BLOCKERS.md).

### Wordmark
"INVENTUM" in DM Sans Bold (700), letter-spacing 1.5 at 26 px in the lockup file. The wordmark is live text in the SVG. **Before any print or external distribution, convert it to outlines** in a vector editor. The font is not bundled, so the SVG depends on the viewer having DM Sans or the fallback.

### Construction
- Grid: 48 × 48 units. Module 12 × 12, corner radius 2.5, gap 3 (one quarter of a module).
- Favicon grid: 16 × 16 units, module 4 × 4, radius 1, gap 1.
- Visual verification: sizes 16, 24, 32, 48 and 128 px were rendered and checked in the concept board (see [TEST_RESULTS.md](../TEST_RESULTS.md)).

### Clear space and minimum size
- **Clear space:** keep a margin equal to one module (one quarter of the mark's height) on every side.
- **Minimum size:** 16 px digital (favicon version); 24 px for the full mark; 6 mm in print. The 6 mm and 24 px rules are design proposals that were not checked on physical print or device screens.

### Background rules
- Use the light mark on `surface.default` light and on `paper.default`.
- Use the dark mark on `canvas` dark (`neutral.950`) and on `surface.default` dark.
- Use the mono mark on any single-colour background with sufficient contrast (3:1 minimum for non-text graphics).

### Incorrect usage
- Do not rotate, skew, outline or add shadows to the mark.
- Do not recolour the origin module with a colour other than the accent.
- Do not add or remove modules, or stack them in a different order.
- Do not place the mark on busy photography without a solid container.
- Do not use the symbol alone as a substitute for the full name in legal or contract contexts.

### Colour restrictions
Primary mark: `primary.600` `#2563EB` and `accent.600` `#C2410C`. Do not use `primary.500` (`#3B82F6`) for the mark: it fails the 3:1 non-text contrast on white.

### Trademark and legal
This identity has **not** been checked for trademark availability. A separate legal clearance review is required before use in commerce. This document does not claim that the name or mark is available.

## 2. Colour
Primitives, semantic themes, operational (inventory) colours and contrast results are defined in the token source: [../TOKEN_ARCHITECTURE.md](../../TOKEN_ARCHITECTURE.md) and [../ACCESSIBILITY.md](../../ACCESSIBILITY.md). Brand colours for print: `design-system/generated/marketing/brand-palette.md`.

Brand palette (primitives):
- **Primary:** blue scale, anchor `primary.600` `#2563EB`.
- **Accent:** burnt orange, anchor `accent.600` `#C2410C` (inherited from the landing page). Use for the origin module, highlights and marketing calls to action. Do not use it for status.
- **Neutrals:** slate scale (`neutral`).
- **Status:** success, warning, danger, info. Operational semantics in [../TOKEN_ARCHITECTURE.md](../../TOKEN_ARCHITECTURE.md).
- **Marketing paper and ink:** `paper.default` `#F4EFE6`, `ink.default` `#14110E`.

Colour never carries status alone. Every status uses text and, where possible, an icon.

## 3. Typography
- **Product UI and display:** DM Sans (regular, medium, semibold, bold). Open Font License (expected; confirm in [../../../design-system/brand/ASSET_LICENSES.md](../../../design-system/brand/ASSET_LICENSES.md)).
- **Figures, SKUs and codes:** IBM Plex Mono (regular, medium). Open Font License (expected).
- **Landing (current):** Exo 2 headings and Manrope body. Kept until the landing migration decision in [BLOCKERS.md](../BLOCKERS.md) is taken. The migration to DM Sans is recommended but not applied.
- Operational quantities and prices use tabular numerals (`font-variant-numeric: tabular-nums`). Type styles are in `tokens/semantic/typography.json`.
- Long localised labels: layouts must tolerate roughly 30% longer strings than English. Not yet tested in the product.

## 4. Iconography
- **Web:** Lucide (`lucide-react`, already a dependency; ISC licence). One family only.
- **Android:** not decided. The platform default is Material Symbols (Apache 2.0). Choosing it would be a second icon family; the recommended option is to adopt Lucide-equivalent glyphs. Recorded as an open decision.
- Default size 20 px in controls, 16 px in dense tables, 24 px in navigation. Stroke width 2 px, rounded caps and joins.
- Never use emoji as an operational icon.
- Icons always have an accessible name or a visible text label.

## 5. Illustration and photography
Not designed in this wave. The brand uses the module geometry for empty states and onboarding. Photography direction is deferred to the marketing kit phase.

## 6. Motion
See [../MOTION.md](../../MOTION.md) (to be written in the motion phase). Current tokens: instant 80 ms, fast 120 ms, standard 200 ms, deliberate 320 ms. Reduced motion sets all durations to 0 ms in the generated CSS.
