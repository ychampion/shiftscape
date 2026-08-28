import type { SiteHeaderModel, WebMcpStatusActions, WebMcpStatusModel } from "./types";

function connectionStateLabel(state: SiteHeaderModel["connectionState"]): string {
  switch (state) {
    case "connecting":
      return "Connecting";
    case "live":
      return "Live";
    case "reconnecting":
      return "Reconnecting";
    case "offline":
      return "Offline";
  }
}

export function WebMcpStatus({
  model,
  actions,
}: {
  readonly model: WebMcpStatusModel;
  readonly actions: WebMcpStatusActions;
}) {
  const availabilityLabel =
    model.availability === "ready"
      ? `${model.registeredToolCount} tools registered`
      : model.availability === "unsupported"
        ? "Browser support required"
        : model.availability === "registering"
          ? "Registering tools"
          : "Registration failed";

  return (
    <details className="ss-webmcp" data-availability={model.availability}>
      <summary aria-label={`WebMCP: ${model.label}. Open connection details`}>
        <span className="ss-status-dot" aria-hidden="true" />
        <span>
          <span className="ss-webmcp__name">WebMCP</span>
          <span className="ss-webmcp__state">{model.label}</span>
        </span>
        <span className="ss-chevron" aria-hidden="true">
          ⌄
        </span>
      </summary>
      <div className="ss-webmcp__popover">
        <div className="ss-webmcp__popover-heading">
          <span className="ss-kicker">Agent connection</span>
          <strong>{availabilityLabel}</strong>
        </div>
        <p>{model.detail}</p>
        <p className="ss-webmcp__browser-hint">{model.browserHint}</p>
        <label htmlFor="ss-webmcp-prompt">Exact prompt</label>
        <textarea id="ss-webmcp-prompt" rows={4} readOnly value={model.exactPrompt} />
        <div className="ss-webmcp__actions">
          <button
            type="button"
            className="ss-button ss-button--secondary"
            onClick={() => void actions.onCopyPrompt(model.exactPrompt)}
          >
            Copy exact prompt
          </button>
          <button
            type="button"
            className="ss-button ss-button--quiet"
            onClick={actions.onOpenInspector}
          >
            Inspect tools
          </button>
        </div>
      </div>
    </details>
  );
}

export function SiteHeader({
  model,
  webMcp,
  webMcpActions,
  onResetWorkspace,
}: {
  readonly model: SiteHeaderModel;
  readonly webMcp: WebMcpStatusModel;
  readonly webMcpActions: WebMcpStatusActions;
  readonly onResetWorkspace?: () => void;
}) {
  return (
    <header className="ss-product-header">
      <div className="ss-product-header__identity">
        <a className="ss-wordmark" href="#site-workspace" aria-label="Shiftscape site workspace">
          <img src="/shiftscape-mark.svg" alt="" width="22" height="29" />
          <span>Shiftscape</span>
        </a>
        <span className="ss-product-header__rule" aria-hidden="true" />
        <div className="ss-product-header__site">
          <strong>{model.siteName}</strong>
          <span>
            {model.operationLabel} · {model.shiftWindowLabel}
          </span>
        </div>
      </div>

      <div className="ss-product-header__actions">
        <span
          className="ss-connection"
          data-state={model.connectionState}
          role="status"
          aria-label={`${connectionStateLabel(model.connectionState)}: ${model.connectionLabel}`}
        >
          <span className="ss-status-dot" aria-hidden="true" />
          <span>{model.connectionLabel}</span>
        </span>
        <WebMcpStatus model={webMcp} actions={webMcpActions} />
        {webMcpActions.onOpenCompanion ? (
          <button
            type="button"
            className="ss-button ss-button--primary ss-product-header__agent"
            onClick={webMcpActions.onOpenCompanion}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2v20M2 12h20M5 5l14 14M19 5 5 19" />
            </svg>
            <span>Open with agent</span>
          </button>
        ) : null}
        {onResetWorkspace ? (
          <button
            type="button"
            className="ss-icon-button ss-product-header__reset"
            onClick={onResetWorkspace}
            aria-label="Start a fresh workspace while preserving this room's history"
            title="Start fresh workspace"
          >
            <span aria-hidden="true">↺</span>
          </button>
        ) : null}
      </div>

      <dl className="ss-revision-belt" aria-label="Authoritative room revisions">
        <div>
          <dt>World</dt>
          <dd>W{model.revisions.worldRevision}</dd>
        </div>
        <div>
          <dt>Plan</dt>
          <dd>P{model.revisions.planRevision}</dd>
        </div>
        <div className="ss-revision-belt__status" data-tone={model.revisions.statusTone}>
          <dt>Status</dt>
          <dd>{model.revisions.statusLabel}</dd>
        </div>
        <div className="ss-revision-belt__updated">
          <dt>Synced</dt>
          <dd>{model.revisions.updatedLabel}</dd>
        </div>
      </dl>
    </header>
  );
}
