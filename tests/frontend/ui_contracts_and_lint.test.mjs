import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

function collectFiles(dirPath, extensions) {
  const results = [];
  if (!fs.existsSync(dirPath)) {
    return results;
  }
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, extensions));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Detect nested block comments that corrupt CSS lexers.
 */
export function hasNestedBlockComments(cssSource) {
  let depth = 0;
  for (let i = 0; i < cssSource.length - 1; i += 1) {
    if (cssSource[i] === '/' && cssSource[i + 1] === '*') {
      depth += 1;
      if (depth > 1) {
        return true;
      }
      i += 1;
    } else if (cssSource[i] === '*' && cssSource[i + 1] === '/') {
      if (depth > 0) {
        depth -= 1;
      }
      i += 1;
    }
  }
  return false;
}

const NATIVE_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/u;

test('Zero native emoji characters exist anywhere in frontend/, electron/src/, or tests/frontend/', () => {
  const files = [
    ...collectFiles(path.join(repoRoot, 'frontend'), ['.html', '.css', '.js']),
    ...collectFiles(path.join(repoRoot, 'electron', 'src'), ['.ts']),
    ...collectFiles(path.join(repoRoot, 'tests', 'frontend'), ['.mjs'])
  ];
  assert.ok(files.length >= 18);

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf-8');
    assert.equal(
      NATIVE_EMOJI_RE.test(content),
      false,
      `Native emoji prohibited in ${path.relative(repoRoot, file)}`
    );
  }
});

test('CSS stylesheets obey @layer rules, Raycast Dark Precision tokens, and zero nested comments', () => {
  assert.equal(hasNestedBlockComments('/* outer /* inner */ */'), true);
  assert.equal(hasNestedBlockComments('/* clean */ .a { color: red; }'), false);

  const tokensCss = fs.readFileSync(path.join(repoRoot, 'frontend', 'styles', 'tokens.css'), 'utf-8');
  const definedVars = new Set([...tokensCss.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));

  assert.ok(tokensCss.includes('#07080a'));
  assert.ok(tokensCss.includes('#079183'));
  assert.ok(tokensCss.includes('#14b8a6'));

  const cssFiles = collectFiles(path.join(repoRoot, 'frontend', 'styles'), ['.css']);
  assert.equal(cssFiles.length, 5);

  for (const file of cssFiles) {
    const css = fs.readFileSync(file, 'utf-8');
    const rel = path.relative(repoRoot, file);
    assert.equal(hasNestedBlockComments(css), false, `Nested CSS comment in ${rel}`);
    assert.equal(/#57c1ff/i.test(css), false, `Disallowed legacy accent #57c1ff in ${rel}`);
    assert.match(css, /@layer\s+\w+/, `Expected @layer block in ${rel}`);
    assert.equal(/https?:\/\//i.test(css), false, `External HTTP URL prohibited in ${rel}`);

    for (const match of css.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,[^)]+)?\)/g)) {
      assert.ok(definedVars.has(match[1]), `Undefined CSS custom property ${match[1]} in ${rel}`);
    }
  }

  const resetCss = fs.readFileSync(path.join(repoRoot, 'frontend', 'styles', 'reset.css'), 'utf-8');
  assert.match(resetCss, /\[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
  assert.match(resetCss, /ss03/);

  const layoutCss = fs.readFileSync(path.join(repoRoot, 'frontend', 'styles', 'layout.css'), 'utf-8');
  assert.match(layoutCss, /\.hud-footer/);
  assert.match(tokensCss, /--titlebar-height:\s*36px/);
  assert.match(tokensCss, /--sidebar-width:\s*48px/);
  assert.match(tokensCss, /--hud-footer-height:\s*46px/);
});

test('Frontend assets exist locally, CSP omits meta frame-ancestors, and zero hardcoded AI model IDs exist', () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'frontend', 'index.html'), 'utf-8');
  const tokensCss = fs.readFileSync(path.join(repoRoot, 'frontend', 'styles', 'tokens.css'), 'utf-8');

  assert.equal(indexHtml.includes('frame-ancestors'), false);
  assert.ok(indexHtml.includes('window.rjMeta') === false && fs.existsSync(path.join(repoRoot, 'frontend', 'app.js')));

  // Verify bundled fonts and images resolve cleanly on disk
  for (const match of tokensCss.matchAll(/url\(['"](\.\.\/assets\/[^'"]+)['"]\)/g)) {
    const assetPath = path.resolve(repoRoot, 'frontend', 'styles', match[1]);
    assert.ok(fs.existsSync(assetPath), `Missing bundled asset ${assetPath}`);
  }
  for (const match of indexHtml.matchAll(/src="(assets\/[^"]+)"/g)) {
    const assetPath = path.resolve(repoRoot, 'frontend', match[1]);
    assert.ok(fs.existsSync(assetPath), `Missing frontend asset ${assetPath}`);
  }

  // Zero hardcoded real provider model IDs across frontend/ and electron/src/
  const disallowedModelSlugs = [
    new RegExp(['gpt', '-4'].join(''), 'i'),
    new RegExp(['gpt', '-5'].join(''), 'i'),
    new RegExp(['gemini', '-1\\.5'].join(''), 'i'),
    new RegExp(['gemini', '-2\\.'].join(''), 'i'),
    new RegExp(['claude', '-3'].join(''), 'i'),
    new RegExp(['claude', '-4'].join(''), 'i'),
    new RegExp(['deepseek', '-v'].join(''), 'i'),
    new RegExp(['mistral', '-large'].join(''), 'i')
  ];

  const codeFiles = [
    ...collectFiles(path.join(repoRoot, 'frontend'), ['.html', '.js']),
    ...collectFiles(path.join(repoRoot, 'electron', 'src'), ['.ts'])
  ];
  for (const file of codeFiles) {
    const content = fs.readFileSync(file, 'utf-8');
    const rel = path.relative(repoRoot, file);
    for (const pat of disallowedModelSlugs) {
      assert.equal(pat.test(content), false, `Disallowed hardcoded AI model pattern ${pat} in ${rel}`);
    }
  }
});
