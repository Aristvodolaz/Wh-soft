# Token architecture

Status: IMPLEMENTED for Web (CSS variables and Tailwind colours) and Android (Kotlin colours, dimensions, density, motion) and marketing (CSS and Markdown palette). Not yet used by Storybook or Compose screens.

## 1. Single source of truth

All tokens live in `design-system/tokens/` as W3C DTCG-shaped JSON (`$value`, `$type`). Generated files are marked `GENERATED` and must never be edited by hand.

```
design-system/tokens/
  primitives/   color.json  dimension.json  typography.json  motion.json  elevation.json
  semantic/     layout.json  typography.json          (theme-independent purpose tokens)
  themes/       light.json   dark.json                (semantic colour, one file per theme)
  density/      comfortable.json  compact.json  handheld.json
  contrast-pairs.json                                 (WCAG pairs enforced by the build)
```

Generated outputs (do not edit):

| Output | Path | Consumer |
| --- | --- | --- |
| CSS custom properties | `web-BluePrint/src/shared/design-tokens/tokens.css` | `src/styles/globals.css` (imported) |
| TypeScript token object and theme maps | `web-BluePrint/src/shared/design-tokens/tokens.ts` | `tailwind.config.ts` |
| Kotlin colours, dimensions, density, motion | `android-BluePrint/app/src/main/java/com/wmsplatform/ui/designsystem/InventumTokens.kt` | Compose (not yet wired into `Theme.kt`) |
| Marketing palette | `design-system/generated/marketing/brand-palette.css` and `.md` | presentations, proposals, email |

## 2. Layers

1. **Primitive** (raw values): `color.primary.600 = #2563EB`, `space.4 = 16px`, `motion.duration.instant = 80ms`.
2. **Semantic** (purpose): `color.text.primary`, `color.action.primary.background`, `color.status.danger.text`, `layout.page.padding`, `typography.bodyMedium`. Semantic colour lives in the theme files so each theme can map the same purpose to different primitives.
3. **Component** (specific): not created yet. The mission asks to avoid these unless semantic tokens are not enough. The first component tokens will be added when a component cannot be expressed with semantic tokens.

Dark theme is a separate file with its own mapping, not an inversion. Example: primary action is `primary.600` in light and `primary.400` in dark, with dark text on it.

## 3. Naming

- Path segments: camelCase or digits, starting with a lowercase letter or digit (`backgroundHover`, `2xl`). Enforced by the validator.
- CSS: `--ds-` prefix, dots become hyphens, camelCase becomes kebab-case: `color.action.primary.backgroundHover` → `--ds-color-action-primary-background-hover`.
- Kotlin: PascalCase of the path without the `color.` prefix: `ActionPrimaryBackgroundHover`.
- Density: `density.control.height` → `--ds-density-control-height`, `[data-density="compact"]` overrides.

## 4. Density and motion

- Density files define the same paths with different values (control height 40/32/56 px, row height 48/32/64 px, touch target 44/24/56 px). CSS applies overrides with `[data-density="compact"]` and `[data-density="handheld"]`; comfortable is the default.
- Density does not create new brand themes. There is one light and one dark theme.
- Motion durations are tokens. Under `prefers-reduced-motion: reduce`, the generated CSS sets every duration to `0ms`.

## 5. Validation (runs before every build)

`design-system/scripts/tokens-lib.mjs` rejects:
- missing reference targets (`{color.nope}`);
- circular references;
- invalid hex colours (accepts `#RRGGBB` and `#RRGGBBAA`), dimensions, durations, font weights (100 to 900), cubic-bezier easings;
- duplicate definitions inside one file or across base files;
- invalid token names;
- unsupported `$type` values;
- theme or density sets that do not define the same paths;
- typography roles missing a required field;
- WCAG contrast failures for every pair in `contrast-pairs.json` (both themes).

## 6. Commands

```powershell
node design-system/scripts/build-tokens.mjs            # validate and regenerate outputs
node design-system/scripts/build-tokens.mjs --check    # validate and fail if generated files are stale (CI)
node design-system/scripts/build-tokens.mjs --report   # print the WCAG contrast table
node --test design-system/tests/tokens.test.mjs        # unit tests for the pipeline
```

## 7. Decisions and limits

- **No Style Dictionary or Terrazzo.** The pipeline is about 330 lines of library code with zero dependencies, and the sources are DTCG-shaped, so either tool can be adopted later without changing the sources. Revisit if the output count grows beyond these five files.
- **Only whole-string references** (`"{a.b}"`) are supported. Embedded interpolation is not.
- **Shadows** are CSS shadow strings, not the DTCG composite type, because Tailwind and CSS consume them directly.
- **Typography roles** are composite tokens emitted as individual CSS variables (`--ds-typography-body-medium-font-size`). Tailwind's `fontSize` is not yet driven by tokens; it is unchanged.
- **Tailwind wiring** is limited to colours (`primary`, `success`, `warning`, `danger`, `info`, `neutral`, `accent`). Spacing, radius and shadows still come from the hand-written config and carry the same values. Their migration is a separate step.
- **Android** outputs compile with the app (`:app:compileDebugKotlin`) and have a contrast test. `Theme.kt` does not use them yet; that migration is DS-P1-07 ([BLOCKERS.md](BLOCKERS.md)).

## 8. Changing a token (the workflow)

1. Edit the value in the source JSON (usually a primitive, or a semantic alias in `themes/`).
2. Run `node design-system/scripts/build-tokens.mjs`.
3. Run `node --test design-system/tests/tokens.test.mjs`.
4. Commit the source and generated files together. CI fails if they disagree.
