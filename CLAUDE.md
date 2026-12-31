# BluePrint (INVENTUM) — project instructions

## Design system (applies to all UI work)
- Canonical design source: `design-system/tokens/` (DTCG JSON). Generated files are listed in `docs/design-system/TOKEN_ARCHITECTURE.md`. Never edit generated files by hand.
- After any token change: `node design-system/scripts/build-tokens.mjs`, then `node --test design-system/tests/tokens.test.mjs`. Commit sources and generated outputs together.
- Reuse existing components first: `web-BluePrint/src/shared/ui/` and `widgets/`; Android `app/src/main/java/com/wmsplatform/ui/`.
- Use semantic tokens. No new hard-coded hex colours in components (chart series are the documented exception). No arbitrary spacing or type sizes without a reason.
- Icons: Lucide only on web. No emoji as operational icons.
- Every status shows text (and an icon where possible), never colour alone.
- Support light and dark themes, and reduced motion, for every new surface.
- Full rules: `docs/design-system/DESIGN_GOVERNANCE.md`. The project skill `inventum-design-system` applies them automatically.

## Working rules
- Do not commit or revert changes you did not make. The working tree can contain other sessions' work.
- Business rules for inventory logic change only with confirmation.
