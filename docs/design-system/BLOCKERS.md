# Blockers and decisions needed

Status legend: BLOCKED = work cannot proceed. DECISION = work continues on a provisional choice until someone decides.

| # | Type | Item | Impact | What unblocks it |
| --- | --- | --- | --- | --- |
| 1 | RESOLVED | Owner approved Direction C (Adaptive Operations) as the working direction (2026-12-16). Palette and logo follow the approval; trademark clearance is still open (item 4). | None for direction | — |
| 2 | RESOLVED | Web `npm test` starts and passes (the Jest configuration no longer fails; 25 suites, 174 tests at the last run). The earlier note about CI failing at this step is obsolete. | None | - |
| 3 | BLOCKED | Wordmark is live text; no outlined version; no PNG exports | Logo not print-ready; viewer-dependent wordmark | Install a verified SVG rasteriser or outliner (free dev tool, within mission permission) and export; or outline in a vector editor. |
| 4 | DECISION + legal | Trademark and legal clearance for "INVENTUM" and the mark | Cannot be used in commerce until cleared | Separate legal review. Not claimed in any document. |
| 5 | BLOCKED | Figma: MCP plugin needs authorisation (`/mcp`). Figma library not created. Sending design context to Figma is an external transfer. | No Figma source of truth | User authorises Figma through `/mcp` and approves what is shared. |
| 6 | RESOLVED | Storybook 8.6 is installed and `build-storybook` succeeds. Catalogue stories live in `src/shared/ui/stories/` because Tailwind scans `src/shared` but not `src/stories`. | None | - |
| 7 | DECISION | Android `Theme.kt` still uses its own palette. Generated values differ slightly (light primary `#1D4ED8` in Android vs `#2563EB` in web). Adopting tokens changes the warehouse palette. | Two colour sources until migrated; product behaviour unchanged for now | Owner decision and on-device check for glove and scanner contrast; then DS-P1-07. |
| 8 | DECISION | Landing uses Exo 2 + Manrope and a paper/ink/accent palette. Web and Android use DM Sans + blue. | Two visual languages in public and product | Owner decision to migrate landing (DS-P2-03). Not changed. |
| 9 | DECISION | Dark theme values are a first proposal designed separately; not reviewed by a designer or on devices. | Dark quality unknown beyond contrast numbers | Design review plus on-device check. |
| 10 | DECISION | Compact density allows 24 px touch targets (pointer-only tables). | Accessibility exception | Accessibility review; restrict further if touch is used. |
| 11 | BLOCKED | Visual regression baselines and automated accessibility scanning (axe) not set up. | No automated visual or a11y evidence | DS-P1-08 and DS-P1-09 after components exist. |
| 12 | NOTE | Concurrent work on the same branch: another session committed three changes during this wave (repo isolation, DB pick-line fix, Android cleartext fix), and other uncommitted Android scanner files exist. They are not part of this work and were not committed or changed here. | Commits must stay path-scoped | Coordinate; commit only design-system paths. |
| 13 | NOTE | claude-mem memory saving is paused (usage allowance). | None for the deliverables | Resumes when the allowance renews (per its status message). |
| 14 | NOTE | Environment: `ANDROID_HOME` points to a missing folder. | None (builds work with `JAVA_HOME` JDK 17 and the SDK in the user profile) | Correct the variable on the machine when convenient. |
| 15 | DECISION | Android Material colour scheme and typography still use the warehouse high-contrast palette (item 7). `WmsTheme` now also provides generated semantic colours, handheld density and shapes; the new composables use those. | Two palettes until the owner approves | Owner decision, then switch `WmsTheme` to `inventumLightColorScheme()` and `InventumMaterialTypography`. |
| 16 | NOTE | `tailwind.config.ts` and `src/styles/globals.css` were outside the wave 3 write scope. Tailwind is not yet switched to `tailwind-theme.ts`; the `.skeleton` shimmer colours in globals.css are light-only (the `Skeleton` component overrides them in dark). | Tailwind spacing, radius and shadow still hand-written (same values) | Allow a small config change in a later wave. |
