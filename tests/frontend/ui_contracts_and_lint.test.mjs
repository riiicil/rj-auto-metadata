import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { EXPORT_PLATFORMS } from '../../frontend/services/validators.js';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const frontendRoot = path.join(repoRoot, 'frontend');
const electronSrcRoot = path.join(repoRoot, 'electron', 'src');
const backendCsvPath = path.join(repoRoot, 'backend', 'app', 'services', 'csv_service.py');

function walkFiles(dir, extensions) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, extensions));
    } else if (extensions.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

test('CSS layer contract, RJ Suite tokens, undefined variable audit, and zero nested comments pass', () => {
  const stylesDir = path.join(frontendRoot, 'styles');
  const expectedFiles = [
    ['tokens.css', '@layer tokens'],
    ['reset.css', '@layer reset'],
    ['layout.css', '@layer layout'],
    ['components.css', '@layer components'],
    ['pages.css', '@layer pages']
  ];

  const tokensCss = fs.readFileSync(path.join(stylesDir, 'tokens.css'), 'utf-8');
  assert.match(tokensCss, /--titlebar-height:\s*36px/);
  assert.match(tokensCss, /font-weight:\s*100 900/);
  assert.match(tokensCss, /--rc-border-subtle:/);
  assert.match(tokensCss, /--rc-border-card:/);
  assert.match(tokensCss, /--accent-emerald:/);
  assert.match(tokensCss, /--text-primary:\s*#ffffff/i);

  const definedVars = new Set(
    [...tokensCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1])
  );

  for (const [filename, layerDecl] of expectedFiles) {
    const fullPath = path.join(stylesDir, filename);
    assert.ok(fs.existsSync(fullPath), `Missing CSS file ${filename}`);
    const content = fs.readFileSync(fullPath, 'utf-8');

    assert.ok(content.includes(layerDecl), `${filename} must declare ${layerDecl}`);
    assert.doesNotMatch(content, /\/\*[\s\S]*?\/\*/g, `${filename} must not contain nested CSS block comments`);
    assert.doesNotMatch(content, /#57c1ff/i, `${filename} contains banned color #57c1ff`);
    assert.doesNotMatch(content, /https?:\/\//i, `${filename} contains external http(s) URL`);

    for (const m of content.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)) {
      assert.ok(definedVars.has(m[1]), `${filename} references undefined CSS variable ${m[1]}`);
    }
  }

  const layoutCss = fs.readFileSync(path.join(stylesDir, 'layout.css'), 'utf-8');
  const compCss = fs.readFileSync(path.join(stylesDir, 'components.css'), 'utf-8');
  const pagesCss = fs.readFileSync(path.join(stylesDir, 'pages.css'), 'utf-8');
  assert.match(layoutCss, /\.hud-footer\s*\{/);
  assert.match(layoutCss, /\.hud-stats-badge\s*\{/);
  assert.match(compCss, /\.hud-section-box\s*\{[^}]*overflow:\s*visible;[^}]*flex-shrink:\s*0;/s);
  assert.match(compCss, /\.card-title\s*\{/);
  assert.match(compCss, /\.rc-settings-panel\s*\{/);
  assert.match(compCss, /\.rc-settings-row\s*\{/);
  assert.match(compCss, /\.hud-queue-row\s*\{/);
  assert.match(compCss, /\.row-border-glow\s*\{/);
  assert.match(compCss, /\.rc-dep-table\s*\{/);
  assert.match(compCss, /\.platform-toggle-card\.is-active\s*\{/);
  assert.match(compCss, /\.kw-chips-wrap\s*\{/);
  assert.match(pagesCss, /\.hud-sidebar-scroll\s*\{/);
  assert.match(pagesCss, /\.hud-empty-state\s*\{/);
});

test('HTML shell enforces offline CSP, 4-route activity bar, monochrome version tag, and local fonts', () => {
  const indexHtml = fs.readFileSync(path.join(frontendRoot, 'index.html'), 'utf-8');
  assert.match(indexHtml, /default-src 'self' app:/);
  assert.match(indexHtml, /font-src 'self' app:/);
  assert.doesNotMatch(indexHtml, /https:\/\/fonts\.googleapis/i);

  assert.match(indexHtml, /id="navWorkspaceBtn"[^>]*data-route="workspace"/);
  assert.match(indexHtml, /id="navResultsBtn"[^>]*data-route="results"/);
  assert.match(indexHtml, /id="navLogsBtn"[^>]*data-route="logs"/);
  assert.match(indexHtml, /id="navSettingsBtn"[^>]*data-route="settings"/);
  assert.doesNotMatch(indexHtml, /navOpenLogsBtn/);
  assert.match(indexHtml, /id="appVersionTag"/);
});

test('EXPORT_PLATFORMS matches backend csv_service.py filenames cleanly', () => {
  const csvSrc = fs.readFileSync(backendCsvPath, 'utf-8');
  for (const plat of EXPORT_PLATFORMS) {
    assert.ok(
      csvSrc.includes(`"${plat.filename}"`),
      `EXPORT_PLATFORMS filename "${plat.filename}" must match csv_service.py`
    );
  }
  assert.equal(EXPORT_PLATFORMS.length, 6);
});

test('UI and Electron sources contain zero native emojis and zero hardcoded AI model slugs', () => {
  const files = [
    ...walkFiles(frontendRoot, new Set(['.html', '.css', '.js'])),
    ...walkFiles(electronSrcRoot, new Set(['.ts', '.js']))
  ];
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;
  const bannedModelsRe = /\b(gpt-4|gpt-5|gemini-1\.5|gemini-2\.|claude-3|claude-4|deepseek-v|mistral-large)/i;

  for (const file of files) {
    const rel = path.relative(repoRoot, file);
    const content = fs.readFileSync(file, 'utf-8');
    assert.equal(emojiRe.test(content), false, `Native emoji found in ${rel}`);
    assert.equal(bannedModelsRe.test(content), false, `Hardcoded AI model slug found in ${rel}`);
  }
});
