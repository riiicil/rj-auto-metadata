export function mountSettingsPage(container, ctx) {
  const state = ctx.store.getState();
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-scroll">
        <div class="card">
          <div class="section-heading">
            <span class="section-title">Provider & Tool Settings</span>
            <span class="badge badge--teal">${state.providers.length} providers</span>
          </div>
          <p class="field-hint">
            Provider configuration, key verification, and on-demand tool downloader mount in Sub-Phase 5.3.
          </p>
        </div>
      </div>
    </div>
  `;
  return () => {};
}
