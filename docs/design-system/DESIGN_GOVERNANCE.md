# Design governance

Applies to every agent and human that changes UI in this repository.

## Rules
1. **Reuse before creating.** Check `web-BluePrint/src/shared/ui` and `widgets/` before writing a component. Check `android-BluePrint/app/src/main/java/com/wmsplatform/ui/` before writing a Compose component.
2. **Use semantic tokens.** Web: `bg-primary-600`, `text-neutral-900`, or the `--ds-*` CSS variables. Android: `InventumLightColors` / `WmsTheme` palette. Do not hard-code hex colours in components. Chart series colours are the only exception (see below).
3. **No uncontrolled spacing or type.** Use the spacing scale (4/8/12/16/24/32 px) and the typography roles. No arbitrary Tailwind values (`p-[13px]`) without a reason in the PR.
4. **Icons:** web uses Lucide only. Do not add emoji or a second icon family.
5. **Interaction patterns:** dialogs, status labels and empty states use the shared components. Do not invent a new confirm pattern.
6. **Accessibility is part of done:** labels, focus-visible, contrast pairs and reduced motion must hold. Run the contrast report when you change a colour token.
7. **Themes:** light and dark both must work for any new surface. Test both.
8. **Stories and tests:** a new shared component needs unit tests (Jest for web, JVM tests for Android) and, once Storybook exists, a story.
9. **Token changes:** edit the source JSON in `design-system/tokens/`, run the build, commit generated files with the source. Never hand-edit generated files.
10. **Visual changes:** a change to a visual baseline needs reviewer approval. Do not regenerate baselines to hide a regression.

## Allowed exceptions (documented)
- Chart series colours may use the categorical palette tokens; they must be paired with a legend and a text label, not colour alone.
- Third-party brand assets (for example a payment provider logo) keep their own colours.
- Compact density (24–32 px targets) is allowed only in pointer-first data tables.

## Where this is enforced
| Rule | Enforced by | Status |
| --- | --- | --- |
| Generated tokens match sources | `build-tokens.mjs --check` (CI job `design-system`) | ACTIVE after the CI change in this wave |
| Token validity and contrast | `tokens-lib.mjs` at build | ACTIVE |
| Token pipeline behaviour | `design-system/tests/tokens.test.mjs` | ACTIVE |
| Hard-coded colour detection in components | not yet | PLANNED (incremental, warn-only first) |
| Storybook build (`npm run build-storybook`) | ACTIVE for shared primitives (Button, Input, Badge, StatusIndicator, Modal, Drawer) | not yet run in CI |
| Storybook accessibility (axe) and interaction tests | not yet (addon installed, no runtime run) | NOT_STARTED (DS-P1-08) |
| Visual regression | not yet | PLANNED |

## Agent instructions
- Project-level rules for agents: [CLAUDE.md](../../CLAUDE.md) at the repository root.
- Project skill: `.claude/skills/inventum-design-system/SKILL.md`, applied automatically for UI, Android, landing and marketing work.
- Do not create a second design skill. Extend this one.

## Ownership and approvals
- Creative direction: provisional (Direction C). Owner approval is pending.
- Token changes to brand colours (`color.primary`, `color.accent`) require owner review before merge.
- Changes to contrast thresholds require accessibility review.
