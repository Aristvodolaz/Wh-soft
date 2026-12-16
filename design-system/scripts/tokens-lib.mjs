// Canonical token pipeline: load DTCG-style JSON, resolve references, validate, render outputs.
// Zero dependencies (Node >= 18). Only whole-string references like "{color.neutral.50}" are supported.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DESIGN_SYSTEM_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOKENS_DIR = join(DESIGN_SYSTEM_DIR, 'tokens');

export const SOURCES = {
  base: [
    'primitives/color.json', 'primitives/dimension.json', 'primitives/typography.json',
    'primitives/motion.json', 'primitives/elevation.json',
    'semantic/layout.json', 'semantic/typography.json',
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

object InventumLightColors {
${light}
}

object InventumDarkColors {
${dark}
}

object InventumDimens {
${dimBlock(t.base, ['space.', 'radius.', 'border.', 'layout.'])}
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
