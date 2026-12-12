import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  EXPORT_PLATFORMS,
  ISO_3166_COUNTRIES,
  MEDIA_EXTENSIONS,
  MIRICANVAS_CONTENT_TYPES,
  PLATFORM_SUPPORTED_EXTENSIONS,
  SHUTTERSTOCK_IMAGE_CATEGORIES,
  SHUTTERSTOCK_VIDEO_CATEGORIES,
  VECTEEZY_LICENSES,
  detectMiriCanvasContentType,
  formatShutterstockEditorialDescription,
  isExtensionSupportedForPlatform,
  normalizeStatusBadge,
  stripShutterstockEditorialPrefix
} from '../../frontend/services/validators.js';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const frontendRoot = path.join(repoRoot, 'frontend');
const electronSrcRoot = path.join(repoRoot, 'electron', 'src');
const backendCsvPath = path.join(repoRoot, 'backend', 'app', 'services', 'csv_service.py');
const backendMediaPrepPath = path.join(repoRoot, 'backend', 'app', 'services', 'media_prep_service.py');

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
  assert.match(compCss, /\.rj-btn-link\s*\{/);
  assert.match(compCss, /\.is-spinning\s*\{/);
  assert.match(compCss, /\.rc-add-popover\s*\{/);
  assert.match(compCss, /\.custom-select-menu\.is-dropup/);
  assert.match(compCss, /\.custom-select-menu\.is-align-right/);
  assert.match(compCss, /\.custom-select-menu\.is-viewport-overlay\s*\{[^}]*left:\s*auto;/s);
  assert.match(compCss, /\.custom-select-option-action\s*\{/);
  assert.match(compCss, /\.rc-explorer-menu\s*\{/);
  assert.match(compCss, /\.platform-meta-triple:has\(\.custom-select\.is-open\)/);
  assert.match(compCss, /\.platform-meta-pair:has\(\.custom-select\.is-open\)/);
  assert.match(compCss, /\.platform-meta-group:has\(\.custom-select\.is-open\)/);
  assert.match(compCss, /\.modal-dialog--studio\s*\{[^}]*width:\s*min\(1060px,\s*100%\)/s);
  assert.match(compCss, /\.modal-dialog--bulk\s*\{[^}]*width:\s*min\(820px,\s*100%\)/s);
  assert.match(compCss, /\.modal-dialog--preview\s*\{/);
  assert.match(compCss, /\.btn--teal\s*\{/);
  assert.match(compCss, /\.btn--dep-installed/);
  assert.match(compCss, /\.btn--dep-progress/);
  assert.match(pagesCss, /\.hud-sidebar-scroll\s*\{/);
  assert.match(pagesCss, /\.hud-empty-state\s*\{/);
  assert.match(pagesCss, /\.logs-viewport\.is-empty\s*\{/);
  assert.match(pagesCss, /\.logs-empty-state/);
  assert.match(pagesCss, /\.log-line--success/);
  assert.match(pagesCss, /\.log-line-time\s*\{/);
  assert.match(pagesCss, /\.log-line-message\s*\{/);
  assert.match(pagesCss, /\.rc-ac-pagination\s*\{/);
  assert.match(pagesCss, /\.res-studio-toolbar\s*\{/);
  assert.match(pagesCss, /\.gallery-card-keywords\s*\{/);
  assert.match(pagesCss, /\.gallery-thumb-wrap\s*\{/);
  assert.match(pagesCss, /\.gallery-thumb-badges\s*\{/);
  assert.match(pagesCss, /\.rc-clip-card-keywords-col\s*\{/);
  assert.match(pagesCss, /\.gallery-grid\.view-list\s*\{/);
  assert.match(pagesCss, /\.item-modal-grid--split\s*\{[^}]*minmax\(320px,\s*38%\)/s);
  assert.match(pagesCss, /\.item-modal-preview-pane\s+\.item-preview-box\s*\{[^}]*max-height:\s*none;/s);
  assert.match(pagesCss, /#modalReEmbedBtn\s*\{[^}]*margin-left:\s*auto;/s);
  assert.match(pagesCss, /\.bulk-modal-pane\s*\{/);
  assert.match(pagesCss, /\.bulk-kw-groups\s*\{/);
  assert.match(pagesCss, /\.kw-chip--partial\s*\{/);
  assert.match(pagesCss, /\.item-modal-editor-pane\s*\{/);
  assert.match(pagesCss, /\.platform-meta-triple\s*\{/);
  assert.match(pagesCss, /\.platform-meta-pair\s*\{/);
  assert.match(pagesCss, /\.platform-meta-three-col\s*\{/);
  assert.match(pagesCss, /\.csv-preview-table\s*\{[^}]*table-layout:\s*fixed;/s);
  assert.match(pagesCss, /\.csv-preview-table\s+\.csv-col-left\s*\{/);
  assert.match(pagesCss, /\.csv-preview-table\s+\.csv-col-center\s*\{/);
  assert.match(pagesCss, /\.csv-preview-table\s+\.csv-checkbox-col\s*\{/);
  assert.match(pagesCss, /\.csv-preview-table\s+\.csv-col-left\s+\.custom-select-trigger\s*\{[^}]*justify-content:\s*space-between;\s*text-align:\s*left;/s);
  assert.match(pagesCss, /\.results-csv-layout\s*\{[^}]*minmax\(0,\s*1fr\)\s+360px;/s);
  assert.match(pagesCss, /\.platform-card-left\s*\{/);
  assert.match(pagesCss, /\.platform-card-info\s*\{/);
  assert.match(pagesCss, /\.platform-card-filename\s*\{[^}]*white-space:\s*nowrap;/s);
  assert.match(pagesCss, /\.platform-card-status\s*\{/);
  assert.match(pagesCss, /\.res-video-csv-note\s*\{/);
  assert.match(pagesCss, /\.csv-filename-stem\s*\{/);
  assert.match(pagesCss, /\.csv-inline-select-host\s*\{/);
  assert.match(pagesCss, /\.csv-pill-btn\s*\{/);
  assert.match(pagesCss, /\.key-verify-summary\s*\{/);
  assert.match(pagesCss, /\.key-verify-details\s*\{/);
  assert.match(pagesCss, /\.ws-preview-grid\s*\{/);
  assert.match(pagesCss, /\.ws-editorial-fields\s*\{/);
  assert.match(pagesCss, /\.studio-grid-card-details\s*\{/);
  assert.match(pagesCss, /\.gallery-thumb-badges\s*>\s*\.status-dot-badge\s*\{/);
  assert.match(compCss, /input\[type='date'\]\s*\{[^}]*color-scheme:\s*dark;/s);
});

test('HTML shell enforces offline CSP, 5-route activity bar with About in footer, monochrome version tag, and local fonts', () => {
  const indexHtml = fs.readFileSync(path.join(frontendRoot, 'index.html'), 'utf-8');
  const cspMatch = indexHtml.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(cspMatch, 'Expected Content-Security-Policy meta tag in index.html');
  const cspContent = cspMatch[1];
  assert.match(cspContent, /default-src 'self' app:\/\/rjam/);
  assert.match(cspContent, /img-src 'self' app:\/\/rjam data: blob: http:\/\/127\.0\.0\.1:\*/);
  assert.match(cspContent, /media-src 'self' app:\/\/rjam data: blob: http:\/\/127\.0\.0\.1:\*/);
  assert.match(cspContent, /connect-src 'self' app:\/\/rjam http:\/\/127\.0\.0\.1:\* ws:\/\/127\.0\.0\.1:\*/);
  assert.match(cspContent, /font-src 'self' app:\/\/rjam data:/);
  assert.equal(cspContent.includes('localhost'), false, 'index.html CSP must not allow localhost');
  assert.equal(/\bapp:(?!\/\/rjam)/.test(cspContent), false, 'index.html CSP must pin app://rjam instead of bare app:');
  assert.equal(cspContent.includes('frame-ancestors'), false, 'index.html meta CSP must not declare frame-ancestors');
  assert.doesNotMatch(indexHtml, /https:\/\/fonts\.googleapis/i);

  assert.match(indexHtml, /id="navWorkspaceBtn"[^>]*data-route="workspace"/);
  assert.match(indexHtml, /id="navResultsBtn"[^>]*data-route="results"/);
  assert.match(indexHtml, /id="navLogsBtn"[^>]*data-route="logs"/);
  assert.match(indexHtml, /id="navSettingsBtn"[^>]*data-route="settings"/);
  assert.match(indexHtml, /id="navAboutBtn"[^>]*data-route="about"/);
  // Settings lives in .sidebar-nav below Logs; About sits in .sidebar-footer
  assert.match(indexHtml, /class="sidebar-nav"[\s\S]*?id="navLogsBtn"[\s\S]*?id="navSettingsBtn"[\s\S]*?<\/nav>\s*<div class="sidebar-footer"[\s\S]*?id="navAboutBtn"/);
  assert.doesNotMatch(indexHtml, /navOpenLogsBtn/);
  assert.match(indexHtml, /id="appVersionTag"/);
  assert.doesNotMatch(indexHtml, /id="appVersionTag"[^>]*>\s*\(v?4\.0\.0\)\s*</i);
  assert.match(indexHtml, /id="navResultsBtn"[\s\S]*?<path d="M18 22H4a2 2 0 0 1-2-2V6"/);
  assert.match(indexHtml, /id="navSettingsBtn"[\s\S]*?<circle cx="12" cy="12" r="3"/);
});

test('EXPORT_PLATFORMS, MEDIA_EXTENSIONS, PLATFORM_SUPPORTED_EXTENSIONS, and metadata helpers match backend contracts', () => {
  const csvSrc = fs.readFileSync(backendCsvPath, 'utf-8');
  const prepSrc = fs.readFileSync(backendMediaPrepPath, 'utf-8');

  for (const plat of EXPORT_PLATFORMS) {
    assert.ok(
      csvSrc.includes(`"${plat.filename}"`),
      `EXPORT_PLATFORMS filename "${plat.filename}" must match csv_service.py`
    );
  }
  assert.equal(EXPORT_PLATFORMS.length, 6);

  const mediaBlocksMatch = prepSrc.match(/IMAGE_EXTENSIONS[\s\S]*?SUPPORTED_MEDIA_EXTENSIONS/);
  assert.ok(mediaBlocksMatch, 'Expected IMAGE/VECTOR/VIDEO extension sets in media_prep_service.py');
  const backendExts = [...new Set([...mediaBlocksMatch[0].matchAll(/"(\.[a-z0-9]+)"/g)].map((m) => m[1]))];
  assert.equal(MEDIA_EXTENSIONS.length, 22);
  assert.ok(MEDIA_EXTENSIONS.includes('.psd'));
  for (const ext of backendExts) {
    assert.ok(MEDIA_EXTENSIONS.includes(ext), `MEDIA_EXTENSIONS missing backend extension ${ext}`);
  }
  assert.deepEqual(
    [...PLATFORM_SUPPORTED_EXTENSIONS.vecteezy].sort(),
    ['.eps', '.jpeg', '.jpg', '.mov', '.mp4', '.png', '.psd']
  );

  const platExtBlockMatch = csvSrc.match(/PLATFORM_SUPPORTED_EXTENSIONS[\s\S]*?VECTEEZY_LICENSES/);
  assert.ok(platExtBlockMatch, 'Missing PLATFORM_SUPPORTED_EXTENSIONS block in csv_service.py');
  for (const plat of EXPORT_PLATFORMS) {
    const match = platExtBlockMatch[0].match(
      new RegExp(`"${plat.id}":\\s*frozenset\\(\\s*\\{([\\s\\S]*?)\\}\\s*\\)`)
    );
    assert.ok(match, `Missing PLATFORM_SUPPORTED_EXTENSIONS entry for ${plat.id} in csv_service.py`);
    const expected = [...match[1].matchAll(/"(\.[a-z0-9]+)"/g)].map((m) => m[1]);
    assert.deepEqual(
      [...PLATFORM_SUPPORTED_EXTENSIONS[plat.id]].sort(),
      [...expected].sort(),
      `PLATFORM_SUPPORTED_EXTENSIONS mismatch for ${plat.id}`
    );
  }

  assert.equal(isExtensionSupportedForPlatform('depositphotos', 'clip.MP4'), true);
  assert.equal(isExtensionSupportedForPlatform('123rf', 'icon.png'), false);
  assert.deepEqual([...VECTEEZY_LICENSES], ['pro', 'free', 'editorial']);
  assert.equal(MIRICANVAS_CONTENT_TYPES.includes('SVG element'), true);
  assert.equal(MIRICANVAS_CONTENT_TYPES.includes('Video'), true);
  assert.equal(detectMiriCanvasContentType('photo.JPG'), 'Photo');
  assert.equal(detectMiriCanvasContentType('badge.png'), 'PNG element');
  assert.equal(detectMiriCanvasContentType('vector.svg'), 'SVG element');
  assert.equal(detectMiriCanvasContentType('clip.mp4'), 'Video');
  assert.equal(detectMiriCanvasContentType('anim.gif'), 'None');

  assert.equal(SHUTTERSTOCK_IMAGE_CATEGORIES.length, 26);
  assert.equal(SHUTTERSTOCK_VIDEO_CATEGORIES.length, 19);
  assert.equal(SHUTTERSTOCK_IMAGE_CATEGORIES.includes('Arts'), true);
  assert.equal(SHUTTERSTOCK_VIDEO_CATEGORIES.includes('Arts'), true);
  assert.equal(SHUTTERSTOCK_IMAGE_CATEGORIES.includes('The Arts'), false);
  assert.equal(SHUTTERSTOCK_VIDEO_CATEGORIES.includes('The Arts'), false);

  assert.equal(
    formatShutterstockEditorialDescription('Street crowd walking', {
      editorial: 'yes',
      location: 'Jakarta, Indonesia',
      editorialDate: '2026-12-01'
    }),
    'Jakarta, Indonesia - December 1 2026: Street crowd walking'
  );
  assert.equal(
    formatShutterstockEditorialDescription('Jakarta, Indonesia - December 1 2026: Street crowd walking', {
      editorial: 'no',
      location: 'Jakarta, Indonesia',
      editorialDate: '2026-12-01'
    }),
    'Street crowd walking'
  );
  assert.equal(
    stripShutterstockEditorialPrefix('Tokyo, Japan - March 5 2025: Neon crossing'),
    'Neon crossing'
  );

  assert.ok(ISO_3166_COUNTRIES.length >= 240);
  const codeSet = new Set(ISO_3166_COUNTRIES.map((c) => c.code));
  assert.equal(codeSet.size, ISO_3166_COUNTRIES.length);
  assert.ok(ISO_3166_COUNTRIES.some((c) => c.label === 'ID - Indonesia'));
  assert.ok(ISO_3166_COUNTRIES.some((c) => c.label === 'US - United States'));

  assert.equal(normalizeStatusBadge('running', 'prepare_media').label, 'Preparing');
  assert.equal(normalizeStatusBadge('running', 'ai_completion').label, 'Generating');
  assert.equal(normalizeStatusBadge('running', 'sanitize').label, 'Formatting');
  assert.equal(normalizeStatusBadge('running', 'copy_output').label, 'Saving');
  assert.equal(normalizeStatusBadge('running', 'embed_exif').label, 'Embedding');
  assert.equal(normalizeStatusBadge('completed', 'embed_exif').label, 'Completed');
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

test('Backend, UI, and Electron application sources contain zero legacy "The Arts" references', () => {
  const backendAppRoot = path.join(repoRoot, 'backend', 'app');
  const appFiles = [
    ...walkFiles(backendAppRoot, new Set(['.py'])),
    ...walkFiles(frontendRoot, new Set(['.html', '.css', '.js'])),
    ...walkFiles(electronSrcRoot, new Set(['.ts', '.js']))
  ];
  const legacyCategoryRe = /\bThe Arts\b/i;

  for (const file of appFiles) {
    const rel = path.relative(repoRoot, file);
    const content = fs.readFileSync(file, 'utf-8');
    assert.equal(
      legacyCategoryRe.test(content),
      false,
      `Legacy "The Arts" reference found in ${rel}; use canonical Shutterstock "Arts" instead`
    );
  }
});

test('Addendum 9 contracts: 6-col physical Vecteezy vs 5-col UI, Workspace in-place patch symbols, and Results CSV 3-line/left-align CSS', () => {
  const csvSrc = fs.readFileSync(backendCsvPath, 'utf-8');
  const resultsSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'results.js'), 'utf-8');
  const workspaceSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'workspace.js'), 'utf-8');
  const pagesCss = fs.readFileSync(path.join(frontendRoot, 'styles', 'pages.css'), 'utf-8');

  assert.match(
    csvSrc,
    /"vecteezy"\s*:\s*\[\s*"Filename",\s*"Title",\s*"Description",\s*"Keywords",\s*"License",\s*"Id"\s*\]/
  );
  assert.ok(
    resultsSrc.includes("return ['Filename', 'Title', 'Description', 'Keywords', 'License', 'Action'];"),
    'Results CSV preview for Vecteezy must keep 5 data columns without Id'
  );

  assert.ok(workspaceSrc.includes('lastQueueStructureKey'));
  assert.ok(workspaceSrc.includes('patchQueueRowsInPlace'));
  assert.equal(workspaceSrc.includes('lastQueueRenderKey'), false);

  assert.ok(pagesCss.includes('grid-template-columns: minmax(0, 1fr) 360px;'));
  assert.ok(pagesCss.includes('.platform-card-filename'));
  assert.match(
    pagesCss,
    /\.csv-preview-table\s+\.csv-col-left\s+\.custom-select-trigger\s*\{[^}]*text-align:\s*left;/
  );
});

test('Addendum 10 contracts: zero user-facing SQLite copy, dynamic SemVer shell, centered toasts, sidebar video note, canonical 560px thumbs, and dirty-only modal diff', () => {
  const indexHtml = fs.readFileSync(path.join(frontendRoot, 'index.html'), 'utf-8');
  assert.doesNotMatch(indexHtml, /\(v4\.0\.0\)/i);

  for (const dirName of ['pages', 'components']) {
    const dirPath = path.join(frontendRoot, dirName);
    for (const file of walkFiles(dirPath, new Set(['.js']))) {
      const raw = fs.readFileSync(file, 'utf-8');
      const withoutComments = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const rel = path.relative(repoRoot, file);
      assert.equal(
        /\bSQLite\b/i.test(withoutComments),
        false,
        `User-facing code in ${rel} must not expose internal "SQLite" wording`
      );
    }
  }

  const compCss = fs.readFileSync(path.join(frontendRoot, 'styles', 'components.css'), 'utf-8');
  assert.match(compCss, /\.toast\s*\{[^}]*align-items:\s*center;/s);
  assert.match(compCss, /\.toast-icon\s*\{[^}]*display:\s*inline-flex;/s);
  assert.match(compCss, /\.toast-close\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/s);

  const resultsSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'results.js'), 'utf-8');
  assert.ok(resultsSrc.includes("return ['4%', '15%', '27%', '25%', '10%', '11%', '8%'];"));
  assert.match(
    resultsSrc,
    /<div class="csv-platform-list" id="resPlatformList"><\/div>\s*<div class="res-video-csv-note" id="resVideoCsvNote"/
  );

  const thumbLoaderSrc = fs.readFileSync(path.join(frontendRoot, 'services', 'thumbnail_loader.js'), 'utf-8');
  assert.match(thumbLoaderSrc, /export const CANONICAL_THUMB_SIZE = 560;/);
  for (const relPath of [
    ['pages', 'workspace.js'],
    ['pages', 'results.js'],
    ['components', 'workspace_preview_modal.js'],
    ['components', 'item_detail_modal.js']
  ]) {
    const src = fs.readFileSync(path.join(frontendRoot, ...relPath), 'utf-8');
    assert.ok(src.includes('CANONICAL_THUMB_SIZE'), `${relPath.join('/')} must use CANONICAL_THUMB_SIZE`);
  }

  const modalSrc = fs.readFileSync(path.join(frontendRoot, 'components', 'item_detail_modal.js'), 'utf-8');
  assert.ok(modalSrc.includes('dirtyFields'));
  assert.ok(modalSrc.includes('dirtyPlatformMeta'));

  assert.equal(MEDIA_EXTENSIONS.length, 22);
  assert.ok(MEDIA_EXTENSIONS.includes('.psd'));
  assert.deepEqual(
    [...PLATFORM_SUPPORTED_EXTENSIONS.vecteezy].sort(),
    ['.eps', '.jpeg', '.jpg', '.mov', '.mp4', '.png', '.psd']
  );
});

test('Addendum 11 contracts: 6 canonical providers, Aivene/KoboiLLM URLs, donation CTA, single-page Settings, and CSS motion/reduced-motion guards', () => {
  const presetsSrc = fs.readFileSync(
    path.join(repoRoot, 'backend', 'app', 'core', 'provider_presets.py'),
    'utf-8'
  );
  assert.ok(presetsSrc.includes('https://api.koboillm.com/v1'));
  assert.ok(presetsSrc.includes('https://api.aivene.com/v1'));
  assert.ok(presetsSrc.includes('id="aivene"'));
  for (const removedUrl of [
    'api.groq.com',
    'api.mistral.ai',
    'api.blackbox.ai',
    'api.thisilabs.com',
    'litellm.koboi2026.biz.id'
  ]) {
    assert.equal(
      presetsSrc.includes(removedUrl),
      false,
      `provider_presets.py must not contain removed endpoint ${removedUrl}`
    );
  }

  const donationSrc = fs.readFileSync(path.join(frontendRoot, 'components', 'donation.js'), 'utf-8');
  assert.ok(donationSrc.includes('https://s.id/rjsupport'));
  for (const label of ['Send a coffee', 'Donate a coin', 'Support dev', 'Gift a pizza', 'Sponsor dev']) {
    assert.ok(donationSrc.includes(label), `donation.js must contain variant "${label}"`);
  }

  const settingsSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'settings.js'), 'utf-8');
  assert.equal(settingsSrc.includes('setTabVisionBtn'), false);
  assert.equal(settingsSrc.includes('setTabToolsBtn'), false);
  assert.equal(settingsSrc.includes('setImportLegacyBtn'), false);
  assert.ok(settingsSrc.includes('PSD'));
  assert.ok(settingsSrc.includes('aria-label="Installed"'));

  const logsSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'logs.js'), 'utf-8');
  assert.equal(logsSrc.includes("'All Jobs'"), false);
  assert.ok(logsSrc.includes('No jobs yet'));
  assert.ok(logsSrc.includes('confirmDeleteJob'));

  const tokensCss = fs.readFileSync(path.join(frontendRoot, 'styles', 'tokens.css'), 'utf-8');
  const compCss = fs.readFileSync(path.join(frontendRoot, 'styles', 'components.css'), 'utf-8');
  const pagesCss = fs.readFileSync(path.join(frontendRoot, 'styles', 'pages.css'), 'utf-8');

  assert.match(tokensCss, /--ease-out-expo:/);
  assert.match(tokensCss, /--motion-fast:/);
  assert.match(tokensCss, /--motion-base:/);
  assert.match(compCss, /\.hud-section-collapse\s*\{/);
  assert.match(compCss, /\.btn--donation\s*\{/);
  assert.match(compCss, /\.modal-dialog--completion/);
  assert.match(compCss, /\.modal-footer\.completion-modal-footer\s*\{/);
  assert.match(compCss, /\.rc-inline-note\s*\{[^}]*align-items:\s*center;/s);
  assert.match(compCss, /\.rj-tooltip\s*\{/);
  assert.match(pagesCss, /\.res-video-csv-note\s*\{[^}]*align-items:\s*center;/s);
  assert.match(compCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(pagesCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test('Sub-Phase 6.4 contracts: bulk PNG EXIF gate, 5 Results sort keys, offline/safeStorage banner host, and dialog listener cleanup', () => {
  const indexHtml = fs.readFileSync(path.join(frontendRoot, 'index.html'), 'utf-8');
  assert.match(indexHtml, /id="appSystemBanners"/);

  const layoutCss = fs.readFileSync(path.join(frontendRoot, 'styles', 'layout.css'), 'utf-8');
  assert.match(layoutCss, /\.app-system-banners\s*\{/);

  const appSrc = fs.readFileSync(path.join(frontendRoot, 'app.js'), 'utf-8');
  assert.equal(appSrc.includes('bridgeStatusPill'), false);
  assert.equal(appSrc.includes('bridgeStatusText'), false);
  assert.ok(appSrc.includes('bridgeOfflineBanner'));
  assert.ok(appSrc.includes('safeStorageWarningBanner'));

  const modalSrc = fs.readFileSync(path.join(frontendRoot, 'components', 'item_detail_modal.js'), 'utf-8');
  const csvOnlyMatch = modalSrc.match(/CSV_ONLY_EXIF_EXTENSIONS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(csvOnlyMatch, 'Expected CSV_ONLY_EXIF_EXTENSIONS set in item_detail_modal.js');
  assert.equal(csvOnlyMatch[1].includes("'.png'"), false);
  assert.ok(modalSrc.includes('hasPendingBulkEdits'));

  const stateSrc = fs.readFileSync(path.join(frontendRoot, 'state.js'), 'utf-8');
  const sortMatch = stateSrc.match(/VALID_RESULT_SORTS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(sortMatch, 'Expected VALID_RESULT_SORTS in state.js');
  for (const key of ['order', 'filename', 'title_len', 'kw_count', 'size']) {
    assert.ok(sortMatch[1].includes(`'${key}'`), `VALID_RESULT_SORTS missing '${key}'`);
  }
  assert.ok(stateSrc.includes("Object.prototype.hasOwnProperty.call(evt, 'error_code')"));
  assert.ok(stateSrc.includes("Object.prototype.hasOwnProperty.call(evt, 'error_message')"));

  const dialogSrc = fs.readFileSync(path.join(frontendRoot, 'components', 'dialog_modal.js'), 'utf-8');
  const removeMatches = dialogSrc.match(/modalRoot\.removeEventListener\('click',\s*onBackdropClick\)/g) || [];
  assert.equal(removeMatches.length, 2);
});

test('Sub-Phase 6.5 contracts: destructive confirm, post-run Retry Failed UI, and import-legacy dead code removal', () => {
  const apiBridgeSrc = fs.readFileSync(path.join(frontendRoot, 'services', 'api_bridge.js'), 'utf-8');
  assert.equal(apiBridgeSrc.includes('importLegacySettings'), false);
  assert.equal(apiBridgeSrc.includes('/api/settings/import-legacy'), false);
  assert.ok(apiBridgeSrc.includes('retryFailed('));
  assert.ok(apiBridgeSrc.includes('/retry-failed'));

  const wsSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'workspace.js'), 'utf-8');
  assert.ok(wsSrc.includes('openConfirmDialog'));
  assert.ok(wsSrc.includes('confirmDestructiveRun'));
  assert.ok(wsSrc.includes('wsRetryFailedBtn'));
  assert.ok(wsSrc.includes('api.retryFailed('));

  const dialogSrc = fs.readFileSync(path.join(frontendRoot, 'components', 'dialog_modal.js'), 'utf-8');
  assert.ok(dialogSrc.includes('onCancel'));
});

test('Sub-Phase 6.6 contracts: zero WebP/WebM copy, modal hotkey guard, btn--teal retry button, aria-expanded, 3 variable fonts, and zero legacy assets', () => {
  const aboutSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'about.js'), 'utf-8');
  assert.equal(/\bWebP\b|\bWebM\b/i.test(aboutSrc), false, 'about.js must not advertise unsupported WebP/WebM');

  const validatorsSrc = fs.readFileSync(path.join(frontendRoot, 'services', 'validators.js'), 'utf-8');
  const videoExtsMatch = validatorsSrc.match(/VIDEO_EXTENSIONS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(videoExtsMatch, 'Expected VIDEO_EXTENSIONS in validators.js');
  assert.equal(videoExtsMatch[1].includes('.webm'), false, 'VIDEO_EXTENSIONS must not include .webm');

  const modalSrc = fs.readFileSync(path.join(frontendRoot, 'components', 'item_detail_modal.js'), 'utf-8');
  const csvOnlyMatch = modalSrc.match(/CSV_ONLY_EXIF_EXTENSIONS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(csvOnlyMatch, 'Expected CSV_ONLY_EXIF_EXTENSIONS in item_detail_modal.js');
  assert.equal(csvOnlyMatch[1].includes('.webm'), false, 'CSV_ONLY_EXIF_EXTENSIONS must not include .webm');

  const appSrc = fs.readFileSync(path.join(frontendRoot, 'app.js'), 'utf-8');
  assert.match(appSrc, /modalRoot\s*&&\s*!modalRoot\.hidden/);

  const wsSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'workspace.js'), 'utf-8');
  assert.match(wsSrc, /class="btn btn--teal btn--sm" id="wsRetryFailedBtn"/);
  assert.equal(wsSrc.includes('class="btn btn--primary btn--sm" id="wsRetryFailedBtn"'), false);
  assert.ok(wsSrc.includes('aria-expanded'));

  const modalFocusPath = path.join(frontendRoot, 'components', 'modal_focus.js');
  assert.ok(fs.existsSync(modalFocusPath), 'Expected modal_focus.js accessibility helper');

  const fontFiles = fs.readdirSync(path.join(frontendRoot, 'assets', 'fonts')).sort();
  assert.deepEqual(fontFiles, [
    'inter-500.woff2',
    'jetbrains-mono-600.woff2',
    'plus-jakarta-sans-700.woff2'
  ]);

  assert.equal(fs.existsSync(path.join(repoRoot, 'assets', 'icon1.ico')), false);
  assert.equal(fs.existsSync(path.join(repoRoot, 'assets', 'qr.jpg')), false);
  assert.equal(fs.existsSync(path.join(repoRoot, 'assets', 'qr.png')), false);
});

test('Sub-Phase 6.7 contracts: consolidated tools path, Dont-show-again, Maintenance & Reset, and Results truncation notice', () => {
  const settingsSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'settings.js'), 'utf-8');
  assert.equal(settingsSrc.includes('RJ Auto Metadata\\\\tools'), false);
  assert.ok(settingsSrc.includes('.rjautometadata\\\\tools\\\\'));
  assert.ok(settingsSrc.includes('Maintenance &amp; Reset'));
  assert.ok(settingsSrc.includes('setResetSettingsBtn'));
  assert.ok(settingsSrc.includes('setFactoryResetBtn'));

  const validatorsSrc = fs.readFileSync(path.join(frontendRoot, 'services', 'validators.js'), 'utf-8');
  assert.ok(validatorsSrc.includes('skip_move_originals_confirm: false'));

  const dialogSrc = fs.readFileSync(path.join(frontendRoot, 'components', 'dialog_modal.js'), 'utf-8');
  assert.ok(dialogSrc.includes('dontShowAgainLabel'));
  assert.ok(dialogSrc.includes('dialogDontShowAgainCheckbox'));

  const resultsSrc = fs.readFileSync(path.join(frontendRoot, 'pages', 'results.js'), 'utf-8');
  assert.ok(resultsSrc.includes('resTruncationNotice'));

  const mainTs = fs.readFileSync(path.join(repoRoot, 'electron', 'src', 'main.ts'), 'utf-8');
  const toolsDirMatch = mainTs.match(/export function getToolsDir\(\): string \{([\s\S]*?)\n\}/);
  assert.ok(toolsDirMatch, 'Expected getToolsDir() in electron/src/main.ts');
  assert.ok(toolsDirMatch[1].includes("path.join(getAppDataRoot(), 'tools')"));
  assert.equal(toolsDirMatch[1].includes('EXPECTED_APP_NAME'), false);
});

test('Sub-Phase 6.8 contracts: pnpm pack, no tzdata collect, lockfile, CI, providers docstring, and CDP smoke script', () => {
  const electronPkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'electron', 'package.json'), 'utf-8')
  );
  assert.match(String(electronPkg.scripts?.pack || ''), /\bpnpm exec electron-builder --win\b/);
  assert.equal(String(electronPkg.scripts?.pack || '').includes('npx --yes'), false);

  const buildPs1 = fs.readFileSync(path.join(repoRoot, 'scripts', 'build.ps1'), 'utf-8');
  assert.equal(buildPs1.includes('--collect-data tzdata'), false);

  const providersPy = fs.readFileSync(
    path.join(repoRoot, 'backend', 'app', 'api', 'providers.py'),
    'utf-8'
  );
  assert.equal(providersPy.includes('9 supported'), false);
  assert.ok(providersPy.includes('6 supported AI provider presets'));

  assert.ok(fs.existsSync(path.join(repoRoot, 'backend', 'uv.lock')), 'Expected backend/uv.lock');
  assert.ok(
    fs.existsSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml')),
    'Expected .github/workflows/ci.yml'
  );
  assert.ok(
    fs.existsSync(path.join(repoRoot, 'scripts', 'cdp_smoke.mjs')),
    'Expected scripts/cdp_smoke.mjs'
  );
});

test('Sub-Phase 6.9 contracts: complete THIRD_PARTY_LICENSES.md, extraResources legal notices, and no .webp allowlist', () => {
  const notices = fs.readFileSync(path.join(repoRoot, 'THIRD_PARTY_LICENSES.md'), 'utf-8');
  assert.equal(notices.includes('See package metadata'), false);
  assert.equal(notices.includes('See package.json'), false);
  assert.match(notices, /\|\s*`resvg_py`\s*\|\s*`[^`]+`\s*\|\s*MIT\s*\|/);
  for (const pkg of ['websockets', 'httptools', 'PyYAML', 'watchfiles', 'python-dotenv']) {
    assert.ok(notices.includes(`| \`${pkg}\` |`), `THIRD_PARTY_LICENSES.md missing ${pkg}`);
  }
  assert.equal(notices.includes('| `electron` | `30.5.1` |'), false);

  const electronPkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'electron', 'package.json'), 'utf-8')
  );
  const extras = electronPkg.build?.extraResources || [];
  assert.ok(
    extras.some((item) => item?.from === '../LICENSE' && item?.to === 'LICENSE'),
    'electron/package.json extraResources must bundle ../LICENSE'
  );
  assert.ok(
    extras.some(
      (item) =>
        item?.from === '../THIRD_PARTY_LICENSES.md' && item?.to === 'THIRD_PARTY_LICENSES.md'
    ),
    'electron/package.json extraResources must bundle ../THIRD_PARTY_LICENSES.md'
  );

  const mainTs = fs.readFileSync(path.join(repoRoot, 'electron', 'src', 'main.ts'), 'utf-8');
  const openExtMatch = mainTs.match(/ALLOWED_OPEN_FILE_EXTENSIONS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(openExtMatch, 'Expected ALLOWED_OPEN_FILE_EXTENSIONS in electron/src/main.ts');
  assert.equal(openExtMatch[1].includes("'.webp'"), false);
});

test('Sub-Phase 6.10 / 7.6 / 8.5 contracts: v4.0.2 manifests, uv.lock, README, CHANGELOG, and CONTRIBUTING hygiene', () => {
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;

  const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf-8'));
  const electronPkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'electron', 'package.json'), 'utf-8')
  );
  assert.equal(rootPkg.version, '4.0.2');
  assert.equal(electronPkg.version, '4.0.2');

  const pyproject = fs.readFileSync(path.join(repoRoot, 'backend', 'pyproject.toml'), 'utf-8');
  assert.match(pyproject, /^version\s*=\s*"4\.0\.2"/m);

  const uvLock = fs.readFileSync(path.join(repoRoot, 'backend', 'uv.lock'), 'utf-8');
  assert.match(
    uvLock,
    /\[\[package\]\]\s*\r?\nname\s*=\s*"rj-auto-metadata-backend"\s*\r?\nversion\s*=\s*"4\.0\.2"/
  );

  const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf-8');
  assert.ok(readme.includes('4.0.2'), 'README.md must reference version 4.0.2');
  assert.ok(readme.includes('MIT License'), 'README.md must state MIT License');
  for (const forbidden of ['AGPL-3.0', 'GTK3', 'requirements.txt', 'main.py', 'Groq', 'Mistral', 'Blackbox']) {
    assert.equal(
      readme.includes(forbidden),
      false,
      `README.md must not contain stale v3 reference "${forbidden}"`
    );
  }
  assert.equal(emojiRe.test(readme), false, 'README.md must not contain native emoji');

  const changelog = fs.readFileSync(path.join(repoRoot, 'CHANGELOG.md'), 'utf-8');
  assert.ok(changelog.includes('## [4.0.2]'), 'CHANGELOG.md must include ## [4.0.2]');
  assert.ok(changelog.includes('## [4.0.1]'), 'CHANGELOG.md must include ## [4.0.1]');
  assert.ok(changelog.includes('## [4.0.0]'), 'CHANGELOG.md must include ## [4.0.0]');
  assert.equal(emojiRe.test(changelog), false, 'CHANGELOG.md must not contain native emoji');

  const contributing = fs.readFileSync(path.join(repoRoot, 'CONTRIBUTING.md'), 'utf-8');
  assert.equal(contributing.includes('Section 13'), false, 'CONTRIBUTING.md must not contain stale Section 13 reference');
  assert.equal(emojiRe.test(contributing), false, 'CONTRIBUTING.md must not contain native emoji');

  assert.ok(fs.existsSync(path.join(repoRoot, 'SC.url')), 'Expected SC.url in repo root');
  assert.ok(fs.existsSync(path.join(repoRoot, 'SUPPORT ME.url')), 'Expected SUPPORT ME.url in repo root');
  const rootUrlFiles = fs
    .readdirSync(repoRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.url'))
    .map((entry) => entry.name);
  assert.ok(rootUrlFiles.length >= 2, 'Expected SC.url and SUPPORT ME.url in repo root');
  for (const urlFile of rootUrlFiles) {
    const content = fs.readFileSync(path.join(repoRoot, urlFile), 'utf-8');
    assert.match(
      content,
      /^\[InternetShortcut\]\r?\nURL=https:\/\/[^\s]+/m,
      `${urlFile} must declare [InternetShortcut] and an explicit URL=https://... scheme`
    );
  }
  const indexDoc = fs.readFileSync(path.join(repoRoot, 'docs', 'INDEX.md'), 'utf-8');
  assert.ok(
    indexDoc.includes('SC.url') && indexDoc.includes('GitHub profile shortcut'),
    'docs/INDEX.md must match SC.url GitHub profile target'
  );
  const buildPs1 = fs.readFileSync(path.join(repoRoot, 'scripts', 'build.ps1'), 'utf-8');
  assert.ok(buildPs1.includes("'SC.url'"), 'scripts/build.ps1 must package SC.url');
  assert.ok(buildPs1.includes("'SUPPORT ME.url'"), 'scripts/build.ps1 must package SUPPORT ME.url');
});

test('Sub-Phase 7.3 contracts: dev.ps1 Electron safeStorage ownership, quoted backendEntry, and password-style masked CSS', () => {
  const devPs1 = fs.readFileSync(path.join(repoRoot, 'scripts', 'dev.ps1'), 'utf-8');
  assert.ok(
    devPs1.includes('if ($SmokeTest)') && devPs1.includes('@("`"$backendEntry`"")'),
    'scripts/dev.ps1 must quote $backendEntry and spawn backend/run.py directly only under -SmokeTest'
  );
  assert.ok(
    devPs1.includes('$env:RJ_BRIDGE_PORT = "$Port"') &&
      devPs1.includes('$env:RJ_META_BRIDGE_URL = "http://127.0.0.1:$Port"'),
    'scripts/dev.ps1 must always propagate -Port to RJ_BRIDGE_PORT and RJ_META_BRIDGE_URL'
  );
  const compCss = fs.readFileSync(
    path.join(repoRoot, 'frontend', 'styles', 'components.css'),
    'utf-8'
  );
  assert.match(
    compCss,
    /\.textarea-control\.is-keys-masked\s*\{[^}]*-webkit-text-security:\s*disc/s,
    'components.css must define .textarea-control.is-keys-masked with -webkit-text-security: disc'
  );
});
