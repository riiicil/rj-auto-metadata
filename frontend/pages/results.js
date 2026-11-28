export function mountResultsPage(container, ctx) {
  const state = ctx.store.getState();
  container.innerHTML = `
    <div class="page-shell">
      <div class="page-scroll">
        <div class="card">
          <div class="section-heading">
            <span class="section-title">Results & CSV Export</span>
            <span class="badge badge--neutral">${state.jobs.length} jobs</span>
          </div>
          <p class="field-hint">
            Metadata inspection table and 6-platform CSV exporter mount in Sub-Phase 5.3.
          </p>
        </div>
      </div>
    </div>
  `;
  return () => {};
}
