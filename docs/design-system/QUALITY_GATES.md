# Design system quality gates

| Gate | Command | Blocking in CI? | Status (2026-12-16) |
| --- | --- | --- | --- |
| Token schema, references, naming, values | `node design-system/scripts/build-tokens.mjs` | yes (job `design-system`) | PASS (0 errors) |
| Generated outputs up to date | `node design-system/scripts/build-tokens.mjs --check` | yes | PASS |
| Token pipeline unit tests | `node --test design-system/tests/tokens.test.mjs` | yes | PASS 11/11 |
| WCAG contrast (33 pairs × 2 themes) | part of the build; report via `--report` | yes | PASS 66/66 |
| Theme parity (same keys in light and dark) | part of the build and tests | yes | PASS |
| Web type-check | `npm run type-check` (web) | yes (existing web job) | PASS |
| Web lint | `npx next lint` | yes (existing web job) | PASS, no warnings |
| Web production build | `npx next build` | yes (existing web job) | PASS (exit 0) |
| Web unit tests | `npm test` | yes (existing web job) | **FAIL to start** (pre-existing `jest.config.ts` type error). Equivalent config: PASS 110/110. See BLOCKERS. |
| Tailwind colour output unchanged | compile before/after and diff | manual, recorded | PASS (byte-identical CSS) |
| Storybook build | — | — | BLOCKED (not installed) |
| Visual regression | — | — | PLANNED |
| Android Kotlin compile | `./gradlew :app:compileDebugKotlin --rerun` | — | PASS (BUILD SUCCESSFUL) |
| Android unit tests | `./gradlew :app:testDebugUnitTest` | — | PASS (44 existing + 2 new contrast tests) |
| Hard-coded colour detection | — | — | PLANNED (warn-only, incremental) |
| Accessibility automation (axe) | — | — | PLANNED |

Rule from the mission: a component is VERIFIED only when it compiles, renders, supports its states, uses tokens, works in both themes, passes applicable accessibility checks, and has docs and tests. No component reaches VERIFIED in this wave.
