// Canonical token pipeline: load DTCG-style JSON, resolve references, validate, render outputs.
// Zero dependencies (Node >= 18). Only whole-string references like "{color.neutral.50}" are supported.
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DESIGN_SYSTEM_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
// DS_TOKENS_DIR lets tests and the change-propagation check run against a scratch copy of the sources.
const TOKENS_DIR = process.env.DS_TOKENS_DIR ? resolve(process.env.DS_TOKENS_DIR) : join(DESIGN_SYSTEM_DIR, 'tokens');

export const SOURCES = {
  base: [
    'primitives/color.json', 'primitives/dimension.json', 'primitives/typography.json',
    'primitives/motion.json', 'primitives/elevation.json', 'primitives/opacity.json',
    'semantic/layout.json', 'semantic/typography.json', 'semantic/component.json',
  ],
  themes: { light: 'themes/light.json', dark: 'themes/dark.json' },
  densities: { comfortable: 'density/comfortable.json', compact: 'density/compact.json', handheld: 'density/handheld.json' },
  contrast: 'contrast-pairs.json',
};

const NAME_RE = /^[a-z0-9][a-zA-Z0-9]*$/;
const REF_RE = /^\{([^{}]+)\}$/;
const VALUE_RULES = {
  color: [/^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/, 'hex color #RRGGBB or #RRGGBBAA'],
  dimension: [/^-?\d+(\.\d+)?(px|em|rem)$/, 'dimension such as 16px or 0.02em'],
  duration: [/^\d+(\.\d+)?ms$/, 'duration such as 120ms'],
  cubicBezier: [/^cubic-bezier\([^)]+\)$/, 'cubic-bezier(...)'],
};

// Missing-token guard: every group below must exist, and the listed paths must exist in every theme / density.
export const REQUIRED = {
  baseGroups: ['color', 'space', 'radius', 'border', 'elevation', 'opacity', 'motion', 'layout', 'breakpoint', 'typography', 'component'],
  themePaths: ['color.canvas', 'color.surface.default', 'color.text.primary', 'color.border.default', 'color.focus.ring',
    'color.action.primary.background', 'color.action.primary.text', 'color.action.destructive.background', 'color.action.destructive.text',
    'color.status.success.text', 'color.status.warning.text', 'color.status.danger.text', 'color.status.info.text', 'color.overlay.scrim'],
  densityPaths: ['density.control.height', 'density.row.height', 'density.touchTarget.min'],
};

export function readSource(rel) {
  return JSON.parse(readFileSync(join(TOKENS_DIR, rel), 'utf8'));
}

// Flatten one token file into Map<path, {type, value, file}>. Duplicates inside one file are errors.
export function flatten(tree, file, errors) {
  const out = new Map();
  const walk = (node, prefix, inheritedType) => {
    const type = node.$type ?? inheritedType;
    for (const [key, child] of Object.entries(node)) {
      if (key.startsWith('$') || typeof child !== 'object' || child === null) continue;
      const path = prefix ? `${prefix}.${key}` : key;
      if (!NAME_RE.test(key)) errors.push(`${file}: invalid token name "${path}" (use camelCase or digits)`);
      if ('$value' in child) {
        if (out.has(path)) errors.push(`${file}: duplicate definition "${path}"`);
        out.set(path, { type: child.$type ?? type, value: child.$value, file });
      } else {
        walk(child, path, type);
      }
    }
  };
  walk(tree, '', undefined);
  return out;
}

// Merge several flattened files into one map, reporting cross-file duplicates.
export function mergeMaps(maps, errors, label) {
  const out = new Map();
  for (const m of maps) {
    for (const [path, entry] of m) {
      if (out.has(path)) errors.push(`${label}: duplicate definition "${path}" in ${entry.file}`);
      out.set(path, entry);
    }
  }
  return out;
}

// Resolve a path against an ordered list of maps (first match wins). Detects missing and circular references.
export function resolvePath(path, maps, errors, stack = []) {
  if (stack.includes(path)) {
    errors.push(`circular reference: ${[...stack, path].join(' -> ')}`);
    return undefined;
  }
  const entry = maps.map((m) => m.get(path)).find(Boolean);
  if (!entry) {
    errors.push(`missing reference target "${path}" (referenced from ${stack.at(-1) ?? 'root'})`);
    return undefined;
  }
  return resolveValue(entry.value, maps, errors, [...stack, path]);
}

function resolveValue(value, maps, errors, stack) {
  if (typeof value === 'string') {
    const m = REF_RE.exec(value);
    return m ? resolvePath(m[1], maps, errors, stack) : value;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveValue(v, maps, errors, stack)]));
  }
  return value;
}

export function validateValue(path, entry, value, errors) {
  const rule = VALUE_RULES[entry.type];
  if (entry.type === 'typography') {
    const keys = ['fontFamily', 'fontWeight', 'fontSize', 'lineHeight', 'letterSpacing'];
    for (const k of keys) if (value?.[k] === undefined) errors.push(`${path}: typography missing "${k}"`);
    return;
  }
  if (entry.type === 'opacity') {
    if (typeof value !== 'number' || value < 0 || value > 1) errors.push(`${path}: opacity must be a number between 0 and 1`);
    return;
  }
  if (entry.type === 'fontWeight') {
    if (!Number.isInteger(value) || value < 100 || value > 900) errors.push(`${path}: fontWeight must be an integer 100-900`);
    return;
  }
  if (entry.type === 'fontFamily' || entry.type === 'shadow') {
    if (typeof value !== 'string' || value.trim() === '') errors.push(`${path}: ${entry.type} must be a non-empty string`);
    return;
  }
  if (!rule) {
    errors.push(`${path}: unsupported $type "${entry.type}" (${entry.file})`);
    return;
  }
  if (typeof value !== 'string' || !rule[0].test(value)) errors.push(`${path}: invalid ${entry.type} "${value}" (expected ${rule[1]})`);
}

// Load and validate every source. Returns { base, themes, densities, contrast, errors }.
export function loadTokens() {
  const errors = [];
  const baseMaps = SOURCES.base.map((f) => flatten(readSource(f), f, errors));
  const base = mergeMaps(baseMaps, errors, 'base');
  const themes = {};
  const densities = {};
  for (const [name, f] of Object.entries(SOURCES.themes)) themes[name] = flatten(readSource(f), f, errors);
  for (const [name, f] of Object.entries(SOURCES.densities)) densities[name] = flatten(readSource(f), f, errors);

  // Variant parity: every theme / density must define exactly the same paths.
  for (const [label, set] of [['theme', themes], ['density', densities]]) {
    const names = Object.keys(set);
    const reference = new Set(set[names[0]].keys());
    for (const n of names.slice(1)) {
      const keys = new Set(set[n].keys());
      for (const k of reference) if (!keys.has(k)) errors.push(`${label} "${n}" is missing "${k}" present in "${names[0]}"`);
      for (const k of keys) if (!reference.has(k)) errors.push(`${label} "${n}" has extra "${k}" not in "${names[0]}"`);
    }
  }

  for (const g of REQUIRED.baseGroups) if (![...base.keys()].some((p) => p === g || p.startsWith(g + '.'))) errors.push(`missing required token group "${g}"`);
  for (const [n, m] of Object.entries(themes)) for (const p of REQUIRED.themePaths) if (!m.has(p)) errors.push(`theme "${n}" is missing required token "${p}"`);
  for (const [n, m] of Object.entries(densities)) for (const p of REQUIRED.densityPaths) if (!m.has(p)) errors.push(`density "${n}" is missing required token "${p}"`);

  // Resolve each set against its own map first, then the shared base map. Validate typed values.
  const resolveSet = (set) => {
    const out = new Map();
    for (const [path, entry] of set) {
      const value = resolvePath(path, [set, base], errors);
      validateValue(path, entry, value, errors);
      out.set(path, { type: entry.type, value, file: entry.file });
    }
    return out;
  };
  const resolvedBase = resolveSet(base);
  const resolvedThemes = Object.fromEntries(Object.entries(themes).map(([n, m]) => [n, resolveSet(m)]));
  const resolvedDensities = Object.fromEntries(Object.entries(densities).map(([n, m]) => [n, resolveSet(m)]));

  const contrast = readSource(SOURCES.contrast).pairs;
  return { base: resolvedBase, themes: resolvedThemes, densities: resolvedDensities, contrast, errors };
}

// WCAG 2.x relative luminance and contrast ratio for #RRGGBB values.
export function luminance(hex) {
  const n = hex.replace('#', '').slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

export function checkContrast(theme, pairs, errors) {
  return pairs.map((p) => {
    const fg = theme.get(p.fg)?.value;
    const bg = theme.get(p.bg)?.value;
    if (!fg || !bg) {
      errors.push(`contrast pair references unknown token: ${p.fg} / ${p.bg}`);
      return { ...p, ratio: null, ok: false };
    }
    if (fg.length !== 7 || bg.length !== 7) {
      errors.push(`contrast pair uses alpha colour, unsupported: ${p.fg} / ${p.bg}`);
      return { ...p, ratio: null, ok: false };
    }
    const ratio = contrastRatio(fg, bg);
    const ok = ratio >= p.min;
    if (!ok) errors.push(`contrast ${ratio.toFixed(2)} < ${p.min}: ${p.fg} on ${p.bg}`);
    return { ...p, fg: fg, bg: bg, ratio, ok };
  });
}

const kebab = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const cssName = (path) => `--ds-${path.split('.').map(kebab).join('-')}`;
const pascal = (path) => path.split('.').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('');
const cssValue = (v) => (typeof v === 'object' ? Object.values(v).join(' ') : String(v));
const HEADER = 'GENERATED FROM design-system/tokens by design-system/scripts/build-tokens.mjs. Do not edit by hand.';

function renderVars(map, filter = () => true) {
  return [...map].filter(([p, e]) => filter(p, e)).map(([p, e]) => {
    if (e.type === 'typography') {
      return Object.entries(e.value).map(([k, v]) => `  ${cssName(`${p}.${k}`)}: ${v};`).join('\n');
    }
    return `  ${cssName(p)}: ${cssValue(e.value)};`;
  }).join('\n');
}

export function renderCss(t) {
  const base = renderVars(t.base);
  const light = renderVars(t.themes.light, (p, e) => e.type === 'color');
  const dark = renderVars(t.themes.dark, (p, e) => e.type === 'color');
  const dense = (name) => renderVars(t.densities[name], (p) => p.startsWith('density.'));
  const motionZero = [...t.base].filter(([, e]) => e.type === 'duration').map(([p]) => `    ${cssName(p)}: 0ms;`).join('\n');
  return `/* ${HEADER} */
:root {
${base}
${light}
${dense('comfortable')}
}

[data-theme="dark"],
.dark {
${dark}
}

[data-density="compact"] {
${dense('compact')}
}

[data-density="handheld"] {
${dense('handheld')}
}

@media (prefers-reduced-motion: reduce) {
  :root {
${motionZero}
  }
}
`;
}

function nest(map, pick) {
  const root = {};
  for (const [p, e] of map) {
    if (!pick(p)) continue;
    const parts = p.split('.');
    let node = root;
    for (const part of parts.slice(0, -1)) node = node[part] ??= {};
    node[parts.at(-1)] = e.value;
  }
  return root;
}

export function renderWebTs(t) {
  const base = nest(t.base, () => true);
  const flat = (m, pick) => Object.fromEntries([...m].filter(([p]) => pick(p)).map(([p, e]) => [p, e.value]));
  return `// ${HEADER}
// Plain TypeScript with no imports so it can be loaded by tailwind.config.ts.

export const tokens = ${JSON.stringify(base, null, 2)} as const

export const themes = {
  light: ${JSON.stringify(flat(t.themes.light, (p) => t.themes.light.get(p).type === 'color'), null, 2)},
  dark: ${JSON.stringify(flat(t.themes.dark, (p) => t.themes.dark.get(p).type === 'color'), null, 2)},
} as const

export const densities = {
  comfortable: ${JSON.stringify(flat(t.densities.comfortable, (p) => p.startsWith('density.')), null, 2)},
  compact: ${JSON.stringify(flat(t.densities.compact, (p) => p.startsWith('density.')), null, 2)},
  handheld: ${JSON.stringify(flat(t.densities.handheld, (p) => p.startsWith('density.')), null, 2)},
} as const
`;
}

const toArgb = (hex) => {
  const h = hex.slice(1);
  const argb = h.length === 6 ? `FF${h}` : `${h.slice(6, 8)}${h.slice(0, 6)}`;
  return `0x${argb.toUpperCase()}`;
};

const kSp = (v) => `${v.replace('px', '')}.sp`;
const kEm = (v) => `(${v.replace('em', '')}).em`;
function typographyBlock(t) {
  return [...t.base].filter(([, e]) => e.type === 'typography').map(([p, e]) => {
    const n = pascal(p.replace(/^typography\./, ''));
    const v = e.value;
    return [`    val ${n}Size = ${kSp(v.fontSize)}`, `    val ${n}LineHeight = ${kSp(v.lineHeight)}`, `    const val ${n}Weight = ${v.fontWeight}`, `    val ${n}LetterSpacing = ${kEm(v.letterSpacing)}`].join('\n');
  }).join('\n');
}

export function renderKotlin(t) {
  const colorBlock = (set) => [...set].filter(([, e]) => e.type === 'color').map(([p, e]) => {
    const name = pascal(p.replace(/^color\./, ''));
    return `    val ${name} = Color(${toArgb(e.value)})`;
  }).join('\n');
  const dimBlock = (map, prefixes) => [...map].filter(([p, e]) => e.type === 'dimension' && prefixes.some((x) => p.startsWith(x))).map(([p, e]) => {
    const v = e.value;
    if (!v.endsWith('px')) return null;
    return `    val ${pascal(p)}: Dp = ${v.replace('px', '.dp')}`;
  }).filter(Boolean).join('\n');
  const densityBlock = (name) => [...t.densities[name]].filter(([p]) => p.startsWith('density.')).map(([p, e]) => `    val ${pascal(p.replace(/^density\./, ''))}: Dp = ${e.value.replace('px', '.dp')}`).join('\n');
  const light = colorBlock(t.themes.light);
  const dark = colorBlock(t.themes.dark);
  return `// ${HEADER}
package com.wmsplatform.ui.designsystem

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

object InventumLightColors {
${light}
}

object InventumDarkColors {
${dark}
}

object InventumDimens {
${dimBlock(t.base, ['space.', 'radius.', 'border.', 'layout.', 'breakpoint.', 'component.'])}
}

object InventumDensityComfortable {
${densityBlock('comfortable')}
}

object InventumDensityCompact {
${densityBlock('compact')}
}

object InventumDensityHandheld {
${densityBlock('handheld')}
}

object InventumMotion {
${[...t.base].filter(([, e]) => e.type === 'duration').map(([p, e]) => `    const val ${pascal(p.replace(/^motion\./, ''))}Ms = ${parseInt(e.value, 10)}`).join('\n')}
${[...t.base].filter(([, e]) => e.type === 'cubicBezier').map(([p, e]) => `    val ${pascal(p.replace(/^motion\./, ''))} = floatArrayOf(${e.value.match(/\(([^)]+)\)/)[1].split(',').map((n) => n.trim() + 'f').join(', ')})`).join('\n')}
}

object InventumOpacity {
${[...t.base].filter(([, e]) => e.type === 'opacity').map(([p, e]) => `    const val ${pascal(p.replace(/^opacity\./, ''))} = ${e.value}f`).join('\n')}
}

object InventumType {
${typographyBlock(t)}
}
`;
}

export function renderMarketing(t) {
  const rows = [...t.base].filter(([p, e]) => e.type === 'color' && p.startsWith('color.'))
    .map(([p, e]) => `| \`${p.replace(/^color\./, '')}\` | \`${e.value}\` |`).join('\n');
  const css = [...t.base].filter(([, e]) => e.type === 'color').map(([p, e]) => `  ${cssName(p)}: ${e.value};`).join('\n');
  return {
    css: `/* ${HEADER} Brand reference palette for printed and presentation assets. */\n:root {\n${css}\n}\n`,
    md: `# INVENTUM brand palette (generated)\n\n${HEADER}\n\n| Token | Hex |\n| --- | --- |\n${rows}\n`,
  };
}

// ---- Tailwind mapping (consumed by tailwind.config.ts via spread; see TOKEN_ARCHITECTURE.md) ----
export function renderTailwind(t) {
  const px = (prefix) => Object.fromEntries([...t.base].filter(([p, e]) => p.startsWith(prefix) && e.type !== 'typography').map(([p, e]) => [p.slice(prefix.length), e.value]));
  const colors = {};
  for (const [p, e] of t.base) if (e.type === 'color' && p.startsWith('color.')) {
    const [, group, step] = p.split('.');
    if (step === undefined) colors[group] = e.value; else (colors[group] ??= {})[step] = e.value;
  }
  const theme = {
    colors,
    spacing: px('space.'),
    borderRadius: px('radius.'),
    borderWidth: Object.fromEntries([...t.base].filter(([p]) => p.startsWith('border.width.')).map(([p, e]) => [p.slice('border.width.'.length), e.value])),
    boxShadow: px('elevation.'),
    fontSize: px('typography.fontSize.'),
    fontFamily: px('typography.fontFamily.'),
    screens: px('breakpoint.'),
    opacity: px('opacity.'),
    transitionDuration: px('motion.duration.'),
    transitionTimingFunction: px('motion.easing.'),
  };
  return `// ${HEADER}
// Tailwind theme.extend mapping. Plain data with no imports.

export const tailwindTheme = ${JSON.stringify(theme, null, 2)} as const
`;
}

// ---- Compose theme mapping ----
const camel = (path) => path.split('.').map((s, i) => (i ? s.charAt(0).toUpperCase() + s.slice(1) : s)).join('');
const MATERIAL_ROLES = {
  primary: 'color.action.primary.background', onPrimary: 'color.action.primary.text',
  primaryContainer: 'color.selection.background', onPrimaryContainer: 'color.selection.text',
  secondary: 'color.action.secondary.text', onSecondary: 'color.action.secondary.background',
  background: 'color.canvas', onBackground: 'color.text.primary',
  surface: 'color.surface.default', onSurface: 'color.text.primary',
  surfaceVariant: 'color.surface.sunken', onSurfaceVariant: 'color.text.secondary',
  outline: 'color.border.strong', outlineVariant: 'color.border.default',
  error: 'color.action.destructive.background', onError: 'color.action.destructive.text',
  errorContainer: 'color.status.danger.background', onErrorContainer: 'color.status.danger.text',
  scrim: 'color.overlay.scrim',
};
const MATERIAL_TYPE = {
  displayLarge: 'display', headlineLarge: 'heading1', headlineMedium: 'heading2', headlineSmall: 'heading3',
  titleLarge: 'heading4', titleMedium: 'title', bodyLarge: 'bodyLarge', bodyMedium: 'bodyMedium', bodySmall: 'bodySmall',
  labelLarge: 'label', labelMedium: 'caption', labelSmall: 'overline',
};

export function renderCompose(t) {
  const colorPaths = [...t.themes.light].filter(([, e]) => e.type === 'color').map(([p]) => p);
  const argb = (map, p) => { const e = map.get(p); if (!e) throw new Error(`Compose mapping: missing theme token ${p}`); return `Color(${toArgb(e.value)})`; };
  const fields = colorPaths.map((p) => `    val ${camel(p.replace(/^color\./, ''))}: Color,`).join('\n');
  const instance = (name, map) => `val ${name} = InventumColors(\n${colorPaths.map((p) => `    ${camel(p.replace(/^color\./, ''))} = ${argb(map, p)},`).join('\n')}\n)`;
  const scheme = (fn, map, build) => `fun ${fn}(): ColorScheme = ${build}(\n${Object.entries(MATERIAL_ROLES).map(([r, p]) => `    ${r} = ${argb(map, p)},`).join('\n')}\n)`;
  const typo = Object.entries(MATERIAL_TYPE).map(([role, tok]) => {
    const e = t.base.get(`typography.${tok}`);
    if (!e) throw new Error(`Compose mapping: missing typography.${tok}`);
    const n = pascal(tok);
    return `    ${role} = TextStyle(fontSize = InventumType.${n}Size, lineHeight = InventumType.${n}LineHeight, fontWeight = FontWeight(InventumType.${n}Weight), letterSpacing = InventumType.${n}LetterSpacing),`;
  }).join('\n');
  return `// ${HEADER}
package com.wmsplatform.ui.designsystem

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight

/** Every semantic colour token of one theme. Names mirror the token path without the color prefix. */
data class InventumColors(
${fields}
)

${instance('InventumLightSemanticColors', t.themes.light)}

${instance('InventumDarkSemanticColors', t.themes.dark)}

${scheme('inventumLightColorScheme', t.themes.light, 'lightColorScheme')}

${scheme('inventumDarkColorScheme', t.themes.dark, 'darkColorScheme')}

val InventumMaterialTypography = Typography(
${typo}
)

val InventumShapes = Shapes(
    extraSmall = RoundedCornerShape(InventumDimens.RadiusSm),
    small = RoundedCornerShape(InventumDimens.RadiusControl),
    medium = RoundedCornerShape(InventumDimens.RadiusCard),
    large = RoundedCornerShape(InventumDimens.RadiusXl),
    extraLarge = RoundedCornerShape(InventumDimens.Radius2xl),
)
`;
}
