import { renderIcon } from '../components/icons.js';
import { escapeHtml } from '../components/custom_controls.js';
import { showToast } from '../components/toast.js';
import {
  DONATION_URL,
  mountRotatingDonationButton
} from '../components/donation.js';
import { EXPORT_PLATFORMS, MEDIA_EXTENSIONS } from '../services/validators.js';

export const ABOUT_REPO_URL = 'https://github.com/riiicil/rj-auto-metadata';
export const ABOUT_ISSUES_URL = 'https://github.com/riiicil/rj-auto-metadata/issues';

export const ABOUT_SOCIAL_LINKS = Object.freeze([
  {
    id: 'youtube',
    platform: 'YouTube',
    handle: 'RJ AUTO',
    icon: 'youtube',
    url: 'https://www.youtube.com/@rj-auto'
  },
  {
    id: 'tiktok',
    platform: 'TikTok',
    handle: 'rjriiicil',
    icon: 'tiktok',
    url: 'https://www.tiktok.com/@rjriiicil'
  },
  {
    id: 'instagram',
    platform: 'Instagram',
    handle: 'riiicil',
    icon: 'instagram',
    url: 'https://www.instagram.com/riiicil/'
  },
  {
    id: 'facebook',
    platform: 'Facebook',
    handle: 'RJ Auto',
    icon: 'facebook',
    url: 'https://www.facebook.com/rjriiicilauto/'
  },
  {
    id: 'github',
    platform: 'GitHub',
    handle: 'riiicil',
    icon: 'github',
    url: 'https://github.com/riiicil'
  }
]);

const SHORTCUTS = Object.freeze([
  { label: 'Switch Views', keys: ['Ctrl', '1–5'] },
  { label: 'Multi-Select Items', keys: ['Ctrl', 'Click'] },
  { label: 'Range Select Items', keys: ['Shift', 'Click'] },
  { label: 'Inspect or Edit Item', keys: ['Double-Click'] },
  { label: 'Dismiss Dialog or Menu', keys: ['Esc'] }
]);

async function openSafeExternalUrl(url) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) {
    return;
  }
  try {
    if (typeof globalThis.window?.rjMeta?.openExternal === 'function') {
      await globalThis.window.rjMeta.openExternal(cleanUrl);
      return;
    }
    globalThis.window?.open?.(cleanUrl, '_blank', 'noopener,noreferrer');
  } catch {
    showToast('Unable to open external link.', 'error');
  }
}

export function buildSystemInfoText(state) {
  const version = state?.appVersion || 'unknown';
  const platform = state?.platform || 'desktop';
  const deps = state?.dependencies || {};
  const fmtDep = (key, label) => {
    const info = deps[key];
    if (!info) {
      return `${label}: unknown`;
    }
    return info.installed
      ? `${label}: installed (${info.version || 'detected'})`
      : `${label}: missing`;
  };
  return [
    `RJ Auto Metadata v${version}`,
    `Platform: ${platform}`,
    fmtDep('exiftool', 'ExifTool'),
    fmtDep('ghostscript', 'Ghostscript'),
    fmtDep('ffmpeg', 'FFmpeg')
  ].join('\n');
}

export function mountAboutPage(container, ctx) {
  const { store } = ctx;
  const cleanupFns = [];

  const platformNames = EXPORT_PLATFORMS.map((p) => p.label).join(', ');
  const formatCount = MEDIA_EXTENSIONS.length;
  const platformCount = EXPORT_PLATFORMS.length;

  container.innerHTML = `
    <div class="page-frame">
      <div class="page-scroll">
        <div class="page-stack about-stack">
          <section class="about-hero" aria-label="Application overview">
            <div class="about-hero-identity">
              <img
                class="about-hero-logo"
                src="assets/logo_rj.png"
                alt="RJ Auto Metadata"
                width="40"
                height="40"
              />
              <div class="about-hero-copy">
                <div class="about-hero-title-row">
                  <h1 class="about-hero-title">RJ Auto Metadata</h1>
                  <span class="version-badge tabular-nums" id="aboutVersionBadge">v—</span>
                </div>
                <p class="about-hero-desc">
                  Local-first AI microstock metadata generator, ExifTool embedder, and ${platformCount}-platform CSV exporter.
                </p>
                <div class="about-meta-strip">
                  <span>MIT License</span>
                  <span class="about-meta-dot" aria-hidden="true">&middot;</span>
                  <span>100% Local</span>
                  <span class="about-meta-dot" aria-hidden="true">&middot;</span>
                  <span>Zero Telemetry</span>
                </div>
              </div>
            </div>
            <div class="about-hero-actions">
              <button
                type="button"
                class="btn btn--sm btn--donation"
                id="aboutDonationBtn"
                data-donation-url="${escapeHtml(DONATION_URL)}"
                title="Support development (${escapeHtml(DONATION_URL)})"
              ></button>
              <button
                type="button"
                class="btn btn--sm"
                id="aboutReportIssueBtn"
                data-external-url="${escapeHtml(ABOUT_ISSUES_URL)}"
                title="Report a bug or request a feature on GitHub"
              >
                ${renderIcon('bug')}<span>Report Issue</span>
              </button>
            </div>
          </section>

          <section class="rc-settings-section" aria-label="Connect and social links">
            <h2 class="rc-settings-heading">Connect &amp; Socials</h2>
            <div class="about-social-grid" id="aboutSocialGrid">
              ${ABOUT_SOCIAL_LINKS.map(
                (item) => `
                  <button
                    type="button"
                    class="about-social-card"
                    data-social-id="${escapeHtml(item.id)}"
                    data-external-url="${escapeHtml(item.url)}"
                    title="${escapeHtml(`${item.platform}: ${item.handle} (${item.url})`)}"
                    aria-label="${escapeHtml(`Open ${item.platform} ${item.handle}`)}"
                  >
                    <span class="about-social-icon">${renderIcon(item.icon)}</span>
                    <span class="about-social-meta">
                      <span class="about-social-platform">${escapeHtml(item.platform)}</span>
                      <span class="about-social-handle">${escapeHtml(item.handle)}</span>
                    </span>
                    <span class="about-social-arrow">${renderIcon('arrowUpRight')}</span>
                  </button>
                `
              ).join('')}
            </div>
          </section>

          <div class="about-two-col">
            <section class="rc-settings-section" aria-label="Capabilities and privacy">
              <h2 class="rc-settings-heading">Capabilities &amp; Privacy</h2>
              <div class="rc-settings-panel">
                <div class="rc-settings-row about-row">
                  <div class="rc-settings-row-info">
                    <span class="rc-settings-row-label">Supported Media (${formatCount} formats)</span>
                    <span class="rc-settings-row-desc">Raster (JPG, PNG, WebP, TIFF, GIF, PSD), Vectors (SVG, EPS, AI), and Video (MP4, MOV, MKV, AVI, WebM).</span>
                  </div>
                </div>
                <div class="rc-settings-row about-row">
                  <div class="rc-settings-row-info">
                    <span class="rc-settings-row-label">CSV Export Schemas (${platformCount} platforms)</span>
                    <span class="rc-settings-row-desc">${escapeHtml(platformNames)}.</span>
                  </div>
                </div>
                <div class="rc-settings-row about-row">
                  <div class="rc-settings-row-info">
                    <span class="rc-settings-row-label">Local-First Privacy</span>
                    <span class="rc-settings-row-desc">API keys are encrypted with OS safeStorage, zero analytics are collected, and source files stay untouched by default.</span>
                  </div>
                </div>
              </div>
            </section>

            <section class="rc-settings-section" aria-label="Keyboard shortcuts">
              <h2 class="rc-settings-heading">Keyboard Shortcuts</h2>
              <div class="rc-settings-panel">
                ${SHORTCUTS.map(
                  (row) => `
                    <div class="rc-settings-row about-shortcut-row">
                      <span class="about-shortcut-label">${escapeHtml(row.label)}</span>
                      <span class="about-shortcut-keys">
                        ${row.keys
                          .map((k) => `<kbd class="about-kbd mono">${escapeHtml(k)}</kbd>`)
                          .join('<span class="about-kbd-plus" aria-hidden="true">+</span>')}
                      </span>
                    </div>
                  `
                ).join('')}
              </div>
            </section>
          </div>

          <section class="rc-settings-section" aria-label="Credits and diagnostics">
            <h2 class="rc-settings-heading">Stack &amp; Diagnostics</h2>
            <div class="rc-settings-panel">
              <div class="rc-settings-row about-row">
                <div class="rc-settings-row-info">
                  <span class="rc-settings-row-label">Author &amp; License</span>
                  <span class="rc-settings-row-desc">Built by riiicil and released under the MIT License.</span>
                </div>
              </div>
              <div class="rc-settings-row about-row">
                <div class="rc-settings-row-info">
                  <span class="rc-settings-row-label">Core Runtime Stack</span>
                  <span class="rc-settings-row-desc">Electron, FastAPI, SQLModel, ExifTool, Ghostscript, FFmpeg, and resvg.</span>
                </div>
              </div>
              <div class="rc-settings-row about-row">
                <div class="rc-settings-row-info">
                  <span class="rc-settings-row-label">System Diagnostics</span>
                  <span class="rc-settings-row-desc" id="aboutDiagnosticsSummary">Copies app version, platform, and CLI tool status without any secrets or file paths.</span>
                </div>
                <div class="rc-settings-row-control">
                  <button type="button" class="btn btn--sm" id="aboutCopySysInfoBtn">
                    ${renderIcon('copy')}<span>Copy System Info</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>

      <footer class="hud-footer">
        <div class="hud-footer-meta">
          <span class="hud-stats-badge is-ready">
            <span class="hud-status-dot" aria-hidden="true"></span>
            <span id="aboutFooterLabel">RJ Auto Metadata · MIT License</span>
          </span>
        </div>
        <div class="hud-footer-actions">
          <button
            type="button"
            class="btn btn--sm"
            id="aboutOpenRepoBtn"
            data-external-url="${escapeHtml(ABOUT_REPO_URL)}"
          >
            ${renderIcon('github')}<span>Open Repository</span>
          </button>
        </div>
      </footer>
    </div>
  `;

  const donationBtn = container.querySelector('#aboutDonationBtn');
  if (donationBtn) {
    cleanupFns.push(mountRotatingDonationButton(donationBtn, { intervalMs: 3600 }));
  }

  container.querySelectorAll('[data-external-url]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetUrl = btn.getAttribute('data-external-url');
      void openSafeExternalUrl(targetUrl);
    });
  });

  container.querySelector('#aboutCopySysInfoBtn')?.addEventListener('click', async () => {
    const text = buildSystemInfoText(store.getState());
    try {
      if (globalThis.navigator?.clipboard?.writeText) {
        await globalThis.navigator.clipboard.writeText(text);
        showToast('System info copied to clipboard.', 'success');
      } else {
        showToast('Clipboard API unavailable.', 'warning');
      }
    } catch {
      showToast('Failed to copy system info.', 'error');
    }
  });

  function render(state) {
    const versionBadge = container.querySelector('#aboutVersionBadge');
    const footerLabel = container.querySelector('#aboutFooterLabel');
    const cleanVer = String(state?.appVersion || '').trim();
    if (versionBadge) {
      versionBadge.textContent = cleanVer ? `v${cleanVer}` : 'v4.0.0';
    }
    if (footerLabel) {
      footerLabel.textContent = cleanVer
        ? `RJ Auto Metadata v${cleanVer} · MIT License`
        : 'RJ Auto Metadata · MIT License';
    }
  }

  render(store.getState());
  cleanupFns.push(store.subscribe(render));

  return () => {
    cleanupFns.forEach((fn) => fn());
  };
}
