# Web components: changes in wave 2 (primitives)

Source: `web-BluePrint/src/shared/ui/`. Import from the barrel `@/shared/ui`.

## StatusIndicator (new)
- Purpose: show a status as text plus an icon. Colour alone never carries meaning.
- Props: `tone` (`success` | `warning` | `danger` | `info` | `neutral`), `children` (the label), `className`.
- Icon is `aria-hidden`; the text is the accessible label.
- Light and dark colour variants are both defined.
- Anti-pattern: using it with an empty label or a colour-only dot.
- Tests: `__tests__/status-indicator.test.tsx`.

## Input (extended: accessibility wiring)
- Error and helper text are now linked to the field with `aria-describedby`; invalid fields get `aria-invalid="true"`.
- The ids come from the input id, the label-derived id, or `useId()` when neither is given.
- A caller-supplied `aria-describedby` replaces the generated one (documented override).
- No visual change.
- Tests: `__tests__/input-a11y.test.tsx`, plus the existing `input.test.tsx`.

## Not added in this pass (on purpose)
Divider, Link, Typography, Stack, Tooltip and IconButton are not needed by a current screen. Add them when a screen needs them (the mission asks not to build unused components).

## Modal and Drawer (DS-P1-02: shared overlay)
- Both use `useOverlay` (`web-BluePrint/src/shared/ui/use-overlay.ts`): Escape closes, Tab and Shift+Tab stay inside the panel, focus moves in on open and returns to the element that opened it, body scroll locks and restores.
- Both render `role="dialog"`, `aria-modal="true"`, and `aria-labelledby` pointing at the title.
- The close button has an accessible name ("Закрыть") and is `type="button"`.
- With a title, the close button is the first focusable element, so it receives focus on open.
- Tests: `__tests__/overlay.test.tsx`.
- Not yet done: the Modal and Drawer call sites were not changed. Their public props are unchanged.

## Skeleton and barcode (DS-P1-03)
- Loading placeholders use one path: `Skeleton` / `TableSkeleton` (`shared/ui/skeleton.tsx`), which applies the single `.skeleton` class defined in `styles/globals.css`. Raw `className="skeleton ..."` markup was replaced in KPI cards and the warehouse zone list.
- The shimmer is stopped under `prefers-reduced-motion: reduce`. The design-token reduced-motion block only zeroes `--ds-motion-*` variables, so the shimmer needed its own rule.
- `BarcodeLabel` and `BarcodeScanner` moved from `shared/ui/` to `widgets/inventory/` (domain widgets). Their callers were updated: receiving, picking, and the warehouse page. Moved with `git mv`, so history follows the files.
