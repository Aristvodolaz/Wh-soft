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
