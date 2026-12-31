# Test results (2026-12-16)

Every entry below was run in this session. "Not run" means it was not run.

## Token pipeline (Node, no dependencies)

| Check | Command | Result |
| --- | --- | --- |
| Validation of all sources (references, names, values, duplicates, theme parity) | `node design-system/scripts/build-tokens.mjs` | PASS, 0 errors; wrote 5 generated files |
| Stale-output check | `node design-system/scripts/build-tokens.mjs --check` | PASS "token outputs up to date (5 files)" |
| Unit tests (11) | `node --test design-system/tests/tokens.test.mjs` | PASS 11/11 |
| WCAG contrast, 33 pairs × light and dark | `node design-system/scripts/build-tokens.mjs --report` | PASS 66/66 (lowest 4.51:1 warning text on warning background, light) |

### AT-DS-01: one semantic token change reaches Web and Android
Change: `themes/light.json` `color.action.primary.background` from `{color.primary.600}` to `{color.primary.700}`, then regenerate.

| Output | Before | After | Dark theme |
| --- | --- | --- | --- |
| Web `tokens.css` (`:root`) | `#2563EB` | `#1D4ED8` | unchanged (`#60A5FA`) |
| Android `InventumTokens.kt` `InventumLightColors.ActionPrimaryBackground` | `0xFF2563EB` | `0xFF1D4ED8` | unchanged (`0xFF60A5FA`) |

Then the change was reverted and regenerated. A separate check confirmed the stale-output guard: after a source revert without regeneration, `--check` exited 1 listing 3 stale files; a hand-edit to `tokens.css` also made `--check` exit 1. After regeneration it exited 0.

## Web (`web-BluePrint`)

| Check | Command | Result |
| --- | --- | --- |
| TypeScript | `npm run type-check` | PASS (exit 0, no output) |
| Lint | `npx next lint` | PASS, "No ESLint warnings or errors" |
| Production build | `npx next build` | PASS (exit 0); 20 routes (static and dynamic). Token CSS present in `.next/static/css` (`--ds-color-action-primary-background:#2563eb`). |
| Tailwind colour output | compile with old and new config, diff | PASS, byte-identical CSS (2,821 lines), so no visual change |
| Unit tests | `npm test -- --runInBand` | **FAIL to start**: `jest.config.ts` does not type-check against Jest 30 types (pre-existing; file unchanged vs HEAD) |
| Unit tests, equivalent config | temporary JS config with the same options (deleted afterwards) `npx jest -c <tmp>` | PASS, 18 suites, 110 tests |
| Storybook | — | Not run (not installed) |

## Android (`android-BluePrint`)

| Check | Command | Result |
| --- | --- | --- |
| Kotlin compile, forced rerun | `./gradlew :app:compileDebugKotlin --rerun` | PASS, BUILD SUCCESSFUL in 38 s (task executed, not UP-TO-DATE) |
| Existing unit tests | `./gradlew :app:testDebugUnitTest` | PASS, 44 tests in 8 suites, 0 failures, 0 errors |
| Generated-token contrast tests (new, 2) | `./gradlew :app:testDebugUnitTest --tests "com.wmsplatform.ui.designsystem.*"` | PASS 2/2 (light and dark, 6 AA checks each) |
| Instrumented or device tests | — | Not run |
| Compose preview and gallery | — | Not built |

Environment note: the `ANDROID_HOME` variable points to a folder that does not exist; the build worked with the JDK from `JAVA_HOME` (Corretto 17).

## Brand assets and board

| Check | Method | Result |
| --- | --- | --- |
| SVG well-formedness | string check that each file starts with `<svg` | PASS for 5 logo files; not an XML schema validation |
| Creative-direction board | opened in the built-in browser and screenshotted (top and direction C sections) | PASS visually: all three directions render, sizes row and palette visible |
| Logo at 16, 24, 32, 48, 128 px | the same geometry as inline SVG in the board | PASS visually. The standalone files were not rasterised; no PNG export exists (no rasteriser installed). |
| Wordmark rendering | live text in the lockup SVG | Not verified: depends on DM Sans being installed on the viewer |

## Not run in this wave
- Storybook build and interaction tests; axe or Lighthouse accessibility scans; keyboard and screen-reader testing; visual regression baselines; the GitHub Actions run of the new `design-system` job (only the two commands were run locally); browser tests of the web application screens.
