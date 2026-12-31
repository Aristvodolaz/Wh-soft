---
name: inventum-design-system
description: Use for any INVENTUM UI work: web screens and components, Android Compose screens, landing pages, marketing templates, visual reviews and design-token changes. Enforces shared tokens, reused components, accessibility, both themes and the generated-token workflow.
---

# INVENTUM design system

Read `docs/design-system/DESIGN_GOVERNANCE.md` before the first UI change in a session. Use these steps:

1. **Find what exists.** Check `web-BluePrint/src/shared/ui/`, `web-BluePrint/src/widgets/`, and `android-BluePrint/app/src/main/java/com/wmsplatform/ui/`. Reuse before creating.
2. **Use tokens, not literals.** Web: Tailwind semantic utilities or `--ds-*` variables (`web-BluePrint/src/shared/design-tokens/tokens.css`). Android: `InventumLightColors` / `InventumDarkColors` / `InventumDimens` in `ui/designsystem/` (generated). Do not add hex colours to components.
3. **Change tokens only in the source.** Edit `design-system/tokens/*.json`, run `node design-system/scripts/build-tokens.mjs`, then `node --test design-system/tests/tokens.test.mjs`.
4. **Check the states.** Default, hover, focus-visible, pressed, disabled, loading, error, empty. Status uses text and an icon.
5. **Check both themes and reduced motion.** Dark is designed separately from light; do not invert.
6. **Check accessibility.** Text contrast 4.5:1, non-text 3:1, labels on inputs, keyboard path, touch targets (44 px comfortable, 56 px handheld).
7. **Report evidence.** Say what compiled, what rendered and what was not checked. Do not claim VERIFIED without the checks.

Do not invent customers, testimonials, numbers or capabilities in marketing copy. Do not change inventory business rules as part of a visual change.
