#!/usr/bin/env node
// Usage:
//   node design-system/scripts/build-tokens.mjs            validate, then write generated outputs
//   node design-system/scripts/build-tokens.mjs --check    validate, then fail if any generated file is stale
//   node design-system/scripts/build-tokens.mjs --report   print WCAG contrast table for both themes
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as lib from './tokens-lib.mjs';

// DS_OUT_ROOT redirects every output to a scratch root (used for the change-propagation check).
const REPO_ROOT = process.env.DS_OUT_ROOT ? resolve(process.env.DS_OUT_ROOT) : resolve(lib.DESIGN_SYSTEM_DIR, '..');
const OUTPUTS = {
  'web-BluePrint/src/shared/design-tokens/tokens.css': (t) => lib.renderCss(t),
  'web-BluePrint/src/shared/design-tokens/tokens.ts': (t) => lib.renderWebTs(t),
  'web-BluePrint/src/shared/design-tokens/tailwind-theme.ts': (t) => lib.renderTailwind(t),
  'android-BluePrint/app/src/main/java/com/wmsplatform/ui/designsystem/InventumTokens.kt': (t) => lib.renderKotlin(t),
  'android-BluePrint/app/src/main/java/com/wmsplatform/ui/designsystem/InventumComposeTheme.kt': (t) => lib.renderCompose(t),
  'design-system/generated/marketing/brand-palette.css': (t) => lib.renderMarketing(t).css,
  'design-system/generated/marketing/brand-palette.md': (t) => lib.renderMarketing(t).md,
};

const args = new Set(process.argv.slice(2));
const tokens = lib.loadTokens();
const contrastRows = {};
for (const [name, map] of Object.entries(tokens.themes)) {
  contrastRows[name] = lib.checkContrast(map, tokens.contrast, tokens.errors);
}

if (tokens.errors.length) {
  console.error(`Token validation failed with ${tokens.errors.length} error(s):`);
  for (const e of tokens.errors) console.error(`  - ${e}`);
  process.exit(1);
}

if (args.has('--report')) {
  for (const [name, rows] of Object.entries(contrastRows)) {
    console.log(`\n## ${name} theme (${rows.length} pairs)`);
    for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.ratio.toFixed(2).padStart(6)}:1  min ${String(r.min).padEnd(3)} ${r.fg}  on  ${r.bg}`);
  }
}

const stale = [];
for (const [rel, render] of Object.entries(OUTPUTS)) {
  const target = join(REPO_ROOT, rel);
  const content = render(tokens);
  if (args.has('--check')) {
    const current = existsSync(target) ? readFileSync(target, 'utf8') : null;
    if (current !== content) stale.push(rel);
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    console.log(`wrote ${rel}`);
  }
}

if (args.has('--check')) {
  if (stale.length) {
    console.error('Stale generated token files (run node design-system/scripts/build-tokens.mjs):');
    for (const s of stale) console.error(`  - ${s}`);
    process.exit(1);
  }
  console.log(`token outputs up to date (${Object.keys(OUTPUTS).length} files)`);
}
