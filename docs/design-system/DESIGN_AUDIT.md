# INVENTUM design audit (Phase 0)

Status: IMPLEMENTED (audit) · measured with grep and file reads on 2026-12-16 · no screenshots of the running product were taken in this pass.

## 1. What exists

| Surface | Location | Visual system in code |
| --- | --- | --- |
| Web application (Next 14, Tailwind 3) | `web-BluePrint/` | Tailwind palette hardcoded in `tailwind.config.ts` (blue primary, slate neutrals); DM Sans + IBM Plex Mono; `src/styles/globals.css` |
| Landing (Next 16, Tailwind 3) | `landing-BluePrint/` | Separate editorial system in `app/globals.css`: paper `#f4efe6`, ink `#14110e`, accent `#c2410c`; Exo 2 + Manrope |
| Android (Compose) | `android-BluePrint/app/src/main/java/com/wmsplatform/ui/Theme.kt` | Hand-written `WmsColorPalette` (light and dark high-contrast), `WmsDimens`, `WmsTheme` |
| Design notes | `android-BluePrint/ui_design.md`, `mobile_architecture.md` | Specifies DM Sans + IBM Plex Mono and a blue palette; not generated from code |
| Logo | none in the repo | No logo, favicon or app icon asset was found (`web-BluePrint/public` has only `og.png`). |

Conclusion: the three products do not share one visual language. The web and Android palettes are close (both blue-based, same success/warning/danger families) but not identical. The landing page uses an unrelated editorial identity.

## 2. Measured debt (grep, excluding node_modules)

| Metric | Web (`src`) | Landing (`app`, `components`) | Android (`ui`) |
| --- | --- | --- | --- |
| Hard-coded hex colour literals | 36 (chart series, toast icons, chart grid/axis colours in 4 files) | 13 | 48 `Color(0x…)` literals, all in `Theme.kt` (the palette itself, so this is the source, not a leak) |
| Raw Tailwind palette utilities (`bg-blue-500` style) | 7 | n/a | n/a |
| Arbitrary Tailwind values (`[#…]`, `[12px]`) | 5 | n/a | n/a |
| Inline `style` colours | 0 | n/a | n/a |
| Literal `.dp` sizes outside the palette | n/a | n/a | 56 |

Good news: the web app already uses semantic utilities almost everywhere (7 raw palette utilities in the whole `src`). The debt is concentrated in charts and toasts.

## 3. Inconsistencies found

1. **Two brands in production code.** Web/Android = blue + DM Sans. Landing = paper/ink/burnt orange + Exo 2 + Manrope. Resolved provisionally in [CREATIVE_DIRECTION_REVIEW.md](brand/CREATIVE_DIRECTION_REVIEW.md): one brand, with the orange kept as the accent.
2. **Value drift between web and Android.** Example: web `primary-600` = `#2563EB`; Android light `primary` = `#1D4ED8` (web `primary-700`). Dark primary differs in mood. Not reconciled in this wave (Android is not compiled here; see BLOCKERS).
3. **Charts bypass the palette.** `analytics/page.tsx`, `employees/page.tsx`, `widgets/dashboard/orders-chart.tsx` embed `#3B82F6`, `#22C55E`, `#EF4444`, `#94A3B8`, `#F1F5F9` directly.
4. **Skeleton defined twice.** `.skeleton` CSS class in `globals.css` and `shared/ui/skeleton.tsx`. Verify whether both are used before consolidating.
5. **Domain code in the shared UI layer.** `shared/ui/barcode-label.tsx` and `shared/ui/barcode-scanner.tsx` carry inventory behaviour; they belong in `widgets/inventory` or a scanner feature.
6. **Missing foundation primitives** that the mission lists and that the app needs: Typography, Stack, Grid, Container, Divider, Surface, Tooltip, Avatar, IconButton, StatusIndicator, FormField, Link, Stepper (exists as `steps.tsx`), ConfirmationDialog, Sheet.
7. **Font loading is remote.** Both web and landing load Google Fonts over the network. Self-hosting is a later decision (privacy and performance).

## 4. Component inventory: `web-BluePrint/src/shared/ui`

Usage = number of files outside the component that mention its name (`grep -lw`, scanned in `app`, `widgets`, `features`). A count of 0 means no direct reference was found, not that the component is unused.

| Component | File | Usage | Dependencies | Accessibility notes (from reading) | Recommended action |
| --- | --- | --- | --- | --- | --- |
| Button | `button.tsx` | 20 | `cva`-style variants | Needs visible focus check | EXTEND: map variants to `action.*` tokens |
| Badge | `badge.tsx` | 16 | variant map | Status must not rely on colour alone | EXTEND: text + icon status variants |
| Card / CardHeader / CardContent / CardFooter | `card.tsx` | 20 | none | Heading semantics depend on caller | KEEP |
| Input | `input.tsx` | 12 | forwardRef | Error association to be verified | EXTEND: error, read-only states |
| SearchInput | `search-input.tsx` | 4 | Input-like markup | Needs labelled search landmark | CONSOLIDATE into Input with adornment |
| Select | `select.tsx` | 11 | native `<select>` (verified) | Inherits native keyboard model; label association to verify | EXTEND: error and disabled states |
| Table | `table.tsx` | 6 | none | Sticky header and density missing | REFACTOR (see DATA_TABLE phase) |
| Modal | `modal.tsx` | 9 | no portal (verified) | No focus trap found by reading; verify focus management | KEEP, add focus management |
| Drawer | `drawer.tsx` | 2 | overlay logic duplicated with Modal | As Modal | CONSOLIDATE with Modal into one overlay primitive |
| EmptyState | `empty-state.tsx` | 14 | none | Good candidate for shared pattern | KEEP |
| KpiCard | `kpi-card.tsx` | 3 | Card | Numeric values need tabular figures | EXTEND → MetricCard |
| Skeleton / TableSkeleton | `skeleton.tsx` | 5 | `.skeleton` CSS class | Should respect reduced motion | CONSOLIDATE with `.skeleton` CSS |
| Spinner / FullPageSpinner | `spinner.tsx` | 0 direct | none | Needs role=status | VERIFY usage, then KEEP or DEPRECATE |
| Pagination | `pagination.tsx` | 2 | none | Labels to verify | KEEP |
| Steps | `steps.tsx` | 1 | none | Should expose current step | KEEP |
| CommandPalette | `command-palette.tsx` | 1 | none | Dialog semantics to verify | KEEP |
| OfflineBanner | `offline-banner.tsx` | 1 | none | `role=status` to verify | KEEP |
| ThemeToggle | `theme-toggle.tsx` | 1 | theme store | Needs accessible name | KEEP |
| BarcodeLabel | `barcode-label.tsx` | 1 | jsbarcode | Domain-specific | REFACTOR: move to `widgets/inventory` |
| BarcodeScanner | `barcode-scanner.tsx` | 2 | camera API | Domain-specific | REFACTOR: move to scanner feature |

Allowed actions used: KEEP, EXTEND, CONSOLIDATE, REFACTOR, REPLACE, DEPRECATE. Nothing was removed in this wave; the mission requires that working functionality is preserved.

## 5. Accessibility and responsive issues found by reading (not by running)

- Charts rely on colour to separate series; legends and labels should be added (Phase 15).
- Status badges in tables need text, which the current `Badge` supports but not all call sites use (verify per screen).
- No layout breakpoints are documented; Tailwind defaults are used implicitly.

## 6. Strengths to keep

- Semantic colour utilities already dominate the web code.
- Shared UI has a barrel file and unit tests for Button, Badge and Input.
- Tailwind config already defines a sensible spacing, radius and shadow scale; the token pipeline reproduces the same values.
- The Android theme already encodes WCAG-checked contrast (`WmsThemeContrastTest`).

## 7. What this audit did not cover

No browser run of the web app, no Android build, no visual regression baseline. Those are Phase 21 work and are recorded in [TEST_RESULTS.md](TEST_RESULTS.md) as not yet done.
