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

## Inventory domain components (DS-P1-04)
Location: `web-BluePrint/src/widgets/inventory/`. Pure presentational components: no API calls, the parent passes values in.
- `StockStatus`: state badge for stock (`available`, `low`, `out`, `reserved`, `incoming`, `expiring`, `expired`, `damaged`, `blocked`, `discrepancy`). Colours come from `--ds-color-inventory-<state>-text|background`. Each state has a Russian label and a Lucide icon. Numbers use `tabular-nums`.
- `LowStockIndicator`: `quantity` and `threshold`. Zero shows "Нет в наличии", at or below threshold shows "Мало", otherwise renders nothing.
- `StockDiscrepancyIndicator`: `expected` and `counted`. Shows the signed difference ("Расхождение +3", "Расхождение −2" with a true minus), or "Без расхождений" when equal.
- `QuantityStepper`: controlled (`value`, `onChange`), with `min`, `max`, `step`, `disabled`. Buttons are disabled at the bounds. Buttons carry the field label in their accessible name.
- Contrast: all 14 inventory pairs are in `contrast-pairs.json` and pass in both themes (`build-tokens.mjs --report`, 0 failures).
- Known gap: `QuantityStepper` buttons are 36 px. Handheld density needs 56 px touch targets. Use the handheld density tokens when a handheld screen adopts this component.
- Tests: `__tests__/stock-components.test.tsx`.

## Wave 3: component set, states and Storybook
New (all in `web-BluePrint/src/shared/ui/`, exported from the barrel; styled with `var(--ds-*)` semantic tokens, so light and dark follow the token layer):
- `IconButton` (required `label` becomes the accessible name; `loading`, `disabled`, sizes sm/md/lg where lg is 48 px).
- `QuantityInput` (label, min/max/step, unit, error, helper, loading, disabled, `size="lg"` for touch; empty input reports `null`).
- `ErrorState` (`role="alert"`, icon plus title).
- `Navigation` (landmark with `aria-label`, `aria-current="page"`, vertical, horizontal or responsive, `renderLink` for next/link).
- `StockLevel` (text plus icon plus optional `role="meter"`; classification helper `stockLevelState`; presentation only, thresholds come from the caller).
- `ProductListItem`, `ProductCard` (loading skeleton, selectable).
- `InventoryOperationForm` (quantity, location, note; validates completeness and a caller-supplied maximum only; no API calls, no inventory rules).
- Aliases: `Dialog` = `Modal`, `DataTable` = `Table`.

Extended (existing classes kept, so existing tests still pass): `Button` (dark variants, `aria-busy`, reduced motion, `xl` height fixed to `h-12`), `Input`, `Select` (id, `aria-invalid`, `aria-describedby`, dark), `SearchInput` (accessible name, clear label, disabled, dark), `Badge` and `EmptyState` (dark), `Skeleton` (hidden from assistive tech, dark shimmer), `Table` (`loading`, `error`, `errorAction`, `caption`, `aria-sort`, dark).

Contrast fixes found by the Storybook scan (white text on 500-level fills was 2.15 to 3.76:1): `Button` primary now `primary-600` (5.17), danger `danger-600` (4.83), success `success-700` (5.02), warning `warning-700` (5.02). `Badge` draft uses `neutral-600` on `neutral-100` (6.92); shipped uses `info-700` (4.89).

Storybook: `src/stories/` (existing component stories) and `src/shared/ui/stories/` (`foundations.stories.tsx`: brand, colours, themes, typography, spacing/radius/elevation, icons; `catalogue.stories.tsx`: buttons, forms, feedback, navigation, data display, inventory components, product workflow). Toolbar globals: Theme (light, dark) and Density (comfortable, compact, handheld). Screenshots at 390, 768 and 1440 px (light) and 390 px (dark): `docs/design-system/screenshots/`.
Tests: `src/shared/ui/__tests__/components.test.tsx` (21 tests).
