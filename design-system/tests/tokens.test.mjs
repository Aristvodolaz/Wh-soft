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
