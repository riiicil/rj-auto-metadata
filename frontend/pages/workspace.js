export function mountWorkspacePage(container, ctx) {
  const state = ctx.store.getState();
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-scroll">
        <div class="card">
          <div class="section-heading">
            <span class="section-title">Workspace Shell Ready</span>
            <span class="badge badge--teal">${state.settings.provider || 'Gemini'}</span>
          </div>
          <p class="field-hint">
            Desktop shell and live FastAPI bridge initialized. Workspace controls mount in Sub-Phase 5.3.
          </p>
        </div>
      </div>
      <footer class="hud-footer">
        <div class="hud-footer-meta"><span>Status: Ready</span></div>
        <div class="hud-footer-actions"></div>
      </footer>
    </div>
  `;
  return () => {};
}
