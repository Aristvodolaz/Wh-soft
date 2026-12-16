# Accessibility

Target: WCAG 2.2 AA for the Web experience. Status: colour contrast is automated and passing for the defined token pairs. Overall compliance is **not** claimed. Keyboard, screen-reader, focus-order and zoom testing are not done.

## 1. Colour contrast (automated, enforced in the build)

`design-system/tokens/contrast-pairs.json` lists 33 foreground/background pairs. The same 33 pairs are checked in the light and dark theme, 66 checks in total. All 66 pass. Command: `node design-system/scripts/build-tokens.mjs --report`.

Thresholds: text 4.5:1 (WCAG 1.4.3); non-text UI boundaries and focus indicators 3:1 (WCAG 1.4.11).

Lowest margins (candidates for review if values change):

| Pair (light theme) | Ratio | Minimum |
| --- | --- | --- |
| `status.warning.text` on `status.warning.background` | 4.51:1 | 4.5 |
| `status.success.text` on `status.success.background` | 4.57:1 | 4.5 |
| `inventory.available.text` on its background | 4.57:1 | 4.5 |

### Found and fixed during the build
- `text.muted` (`neutral.500`) on `surface.sunken` (`neutral.100`) was 4.34:1, below AA. Rule added: use `text.secondary` on sunken surfaces. The pair check now enforces `text.secondary`.

### Exceptions
- **Disabled text** (`text.disabled`) is exempt under WCAG 1.4.3 and is not in the pair list. Disabled controls still need a non-colour cue (dimmed border, cursor, label).
- **Decorative borders** (`border.default`) are not required to meet 3:1; interactive boundaries use `border.strong`, which is checked.

## 2. Status never by colour alone
Each operational status has a text foreground, a container background and is meant to carry a text label and, where possible, an icon. The tokens provide colour only; components must supply the label. Not yet verified in components.

## 3. Touch targets
Density tokens: comfortable 44 px minimum, handheld 56 px (glove use), compact 24 px (pointer-only desktop tables). Compact is below Material's 48 px and is an exception limited to dense desktop tables; it must not be used for touch-first screens.

## 4. Motion
Reduced motion sets every duration token to `0ms` in `tokens.css`. Components must read these tokens; components have not been audited yet.

## 5. Not yet tested
Keyboard navigation of shared components, focus order, screen-reader announcements, dialog focus management (Modal has no focus trap found by reading), zoom to 200% and 400% reflow, table semantics, TalkBack on Android, Android font scaling. These are tracked as DS-P1 tasks in the task graph.
