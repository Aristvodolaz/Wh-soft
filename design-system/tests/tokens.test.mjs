// Run: node --test design-system/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as lib from '../scripts/tokens-lib.mjs';

const REPO_ROOT = resolve(lib.DESIGN_SYSTEM_DIR, '..');
const BUILD = join(lib.DESIGN_SYSTEM_DIR, 'scripts', 'build-tokens.mjs');

test('canonical sources load with zero validation errors', () => {
  const t = lib.loadTokens();
  assert.deepEqual(t.errors, []);
  assert.equal(t.base.get('color.primary.600').value, '#2563EB');
});

test('alias references resolve to the primitive value', () => {
  const t = lib.loadTokens();
  assert.equal(t.themes.light.get('color.action.primary.background').value, '#2563EB');
  assert.equal(t.themes.dark.get('color.canvas').value, '#020617');
});

test('missing reference target is reported', () => {
  const errors = [];
  const map = new Map([['a', { type: 'color', value: '{does.not.exist}', file: 'x' }]]);
  lib.resolvePath('a', [map], errors);
  assert.match(errors.join('\n'), /missing reference target "does.not.exist"/);
});

test('circular reference is reported', () => {
  const errors = [];
  const map = new Map([
    ['a', { type: 'color', value: '{b}', file: 'x' }],
    ['b', { type: 'color', value: '{a}', file: 'x' }],
  ]);
  lib.resolvePath('a', [map], errors);
  assert.match(errors.join('\n'), /circular reference/);
});

test('invalid hex, unknown type and duplicates are reported', () => {
  const errors = [];
  lib.validateValue('color.bad', { type: 'color', file: 'inline' }, '#GG0000', errors);
  lib.validateValue('color.ok', { type: 'color', file: 'inline' }, '#FF000080', errors);
  lib.validateValue('x.unknown', { type: 'widget', file: 'inline' }, '1', errors);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /invalid color "#GG0000"/);
  assert.match(errors[1], /unsupported [$]type "widget"/);
  const dupErrors = [];
  lib.mergeMaps([lib.flatten({ c: { $type: 'color', x: { $value: '#000000' } } }, 'a.json', dupErrors), lib.flatten({ c: { $type: 'color', x: { $value: '#111111' } } }, 'b.json', dupErrors)], dupErrors, 'base');
  assert.match(dupErrors.join('\n'), /duplicate definition "c.x"/);
});

test('WCAG contrast math matches known reference values', () => {
  // Black on white is 21:1 by definition.
  assert.ok(Math.abs(lib.contrastRatio('#000000', '#FFFFFF') - 21) < 0.01);
  // #2563EB on white is 5.17:1 (documented in the accessibility notes).
  assert.ok(Math.abs(lib.contrastRatio('#2563EB', '#FFFFFF') - 5.17) < 0.02);
});

test('every semantic theme key exists in both light and dark themes', () => {
  const t = lib.loadTokens();
  const light = [...t.themes.light.keys()].sort();
  const dark = [...t.themes.dark.keys()].sort();
  assert.deepEqual(dark, light);
});

test('all WCAG pairs pass in both themes', () => {
  const t = lib.loadTokens();
  for (const map of Object.values(t.themes)) {
    const errors = [];
    const rows = lib.checkContrast(map, t.contrast, errors);
    assert.deepEqual(errors, []);
    assert.ok(rows.every((r) => r.ok));
  }
});

test('Kotlin colour literals use uppercase 0x with ARGB order', () => {
  const t = lib.loadTokens();
  const kt = lib.renderKotlin(t);
  assert.match(kt, /val OverlayScrim = Color\(0x8C0F172A\)/);
  assert.match(kt, /val Canvas = Color\(0xFFF8FAFC\)/);
  assert.doesNotMatch(kt, /0X/);
});

test('reduced-motion block zeroes every duration token', () => {
  const css = lib.renderCss(lib.loadTokens());
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /--ds-motion-duration-instant: 0ms;/);
});

test('generated outputs are up to date with the canonical sources', () => {
  // Fails when someone edits tokens without regenerating (stale generated files).
  execFileSync(process.execPath, [BUILD, '--check'], { cwd: REPO_ROOT, stdio: 'pipe' });
});

// ---- Scratch-copy tests: run the real build against a modified copy of the sources. ----
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'ds-tokens-'));
  cpSync(join(lib.DESIGN_SYSTEM_DIR, 'tokens'), join(dir, 'tokens'), { recursive: true });
  return { dir, tokens: join(dir, 'tokens'), out: join(dir, 'out') };
}
function build(s, ...args) {
  return spawnSync(process.execPath, [BUILD, ...args], { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, DS_TOKENS_DIR: s.tokens, DS_OUT_ROOT: s.out } });
}
function edit(file, fn) {
  const j = JSON.parse(readFileSync(file, 'utf8'));
  fn(j);
  writeFileSync(file, JSON.stringify(j, null, 2));
}
const OUT_WEB = 'web-BluePrint/src/shared/design-tokens';
const OUT_KT = 'android-BluePrint/app/src/main/java/com/wmsplatform/ui/designsystem';

test('generation is deterministic: two renders are byte-identical', () => {
  const a = lib.loadTokens();
  const b = lib.loadTokens();
  for (const f of ['renderCss', 'renderWebTs', 'renderTailwind', 'renderKotlin', 'renderCompose']) assert.equal(lib[f](a), lib[f](b));
});

test('opacity outside 0..1 is rejected', () => {
  const errors = [];
  lib.validateValue('opacity.bad', { type: 'opacity', file: 'inline' }, 1.5, errors);
  lib.validateValue('opacity.ok', { type: 'opacity', file: 'inline' }, 0.5, errors);
  assert.equal(errors.length, 1);
});

test('a canonical change in a scratch copy reaches CSS, TypeScript, Tailwind, Kotlin and Compose outputs', () => {
  const s = scratch();
  try {
    assert.equal(build(s).status, 0);
    edit(join(s.tokens, 'primitives/color.json'), (j) => { j.color.primary['600'].$value = '#1F52D6'; });
    const r = build(s);
    assert.equal(r.status, 0, r.stderr);
    const read = (rel) => readFileSync(join(s.out, rel), 'utf8');
    assert.match(read(`${OUT_WEB}/tokens.css`), /--ds-color-primary-600: #1F52D6;/);
    assert.match(read(`${OUT_WEB}/tokens.ts`), /#1F52D6/);
    assert.match(read(`${OUT_WEB}/tailwind-theme.ts`), /"600": "#1F52D6"/);
    assert.match(read(`${OUT_KT}/InventumTokens.kt`), /Color\(0xFF1F52D6\)/);
    assert.match(read(`${OUT_KT}/InventumComposeTheme.kt`), /primary = Color\(0xFF1F52D6\)/);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('stale generated files are detected by --check', () => {
  const s = scratch();
  try {
    assert.equal(build(s).status, 0);
    assert.equal(build(s, '--check').status, 0);
    const css = join(s.out, OUT_WEB, 'tokens.css');
    writeFileSync(css, readFileSync(css, 'utf8') + '\n/* hand edit */\n');
    const r = build(s, '--check');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Stale generated token files/);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('the build fails on a missing reference, a circular reference, an invalid value and a missing required group', () => {
  const cases = [
    ['primitives/color.json', (j) => { j.color.primary['600'].$value = '{color.nope.1}'; }, /missing reference target "color.nope.1"/],
    ['primitives/color.json', (j) => { j.color.primary['600'].$value = '{color.primary.700}'; j.color.primary['700'].$value = '{color.primary.600}'; }, /circular reference/],
    ['primitives/color.json', (j) => { j.color.primary['600'].$value = 'blue'; }, /invalid color "blue"/],
    ['primitives/opacity.json', (j) => { j.opacity.disabled.$value = 2; }, /opacity must be a number between 0 and 1/],
  ];
  for (const [file, mutate, expected] of cases) {
    const s = scratch();
    try {
      edit(join(s.tokens, file), mutate);
      const r = build(s);
      assert.equal(r.status, 1, `expected failure for ${expected}`);
      assert.match(r.stderr, expected);
    } finally { rmSync(s.dir, { recursive: true, force: true }); }
  }
});

test('removing a theme token from one theme or a required group is reported', () => {
  const s = scratch();
  try {
    edit(join(s.tokens, 'themes/dark.json'), (j) => { delete j.color.focus; });
    const r = build(s);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /theme "dark" is missing "color.focus.ring"/);
    assert.match(r.stderr, /theme "dark" is missing required token "color.focus.ring"/);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
  const t = scratch();
  try {
    edit(join(t.tokens, 'primitives/opacity.json'), (j) => { j.opacity = { $type: 'opacity' }; });
    const r = build(t);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /missing required token group "opacity"/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});
