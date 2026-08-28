import { useEffect, useRef, useState } from "react";

import { ApprovalPanel, ConstraintEditor } from "./DecisionControls";
import { BriefingDrawer, InspectorDrawer, ProductLiveRegion } from "./ProductDrawers";
import { SiteHeader } from "./SiteHeader";
import {
  DecisionRail,
  MetricComparisonStrip,
  StaleProposalNotice,
  TimelineControls,
} from "./WorkspaceControls";
import type { ProductShellProps } from "./types";

import "../../styles/product-shell.css";

type ContextRailView = "decision" | "constraints" | "approval";

interface ContextRailSelection {
  readonly phase: string;
  readonly view: ContextRailView;
  readonly open: boolean;
}

function RailIcon({ name }: { readonly name: "decision" | "site" | "approval" | "tools" }) {
  if (name === "site") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m3 6.5 6-3 6 3 6-3v14l-6 3-6-3-6 3zM9 3.5v14M15 6.5v14" />
      </svg>
    );
  }

  if (name === "approval") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 3.5h12a2 2 0 0 1 2 2v15H4v-15a2 2 0 0 1 2-2Z" />
        <path d="m8 12 2.5 2.5L16 9" />
      </svg>
    );
  }

  if (name === "tools") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 18.5V10m6 8.5v-13m6 13v-7m4 7H2" />
        <path d="M2.5 6.5 8 9l5-5 8 4" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 5.5h16v13H4z" />
      <path d="M8 14.5 11 11l2.5 2 3.5-4" />
    </svg>
  );
}

function DecisionSpotlight({
  model,
  onOpen,
}: {
  readonly model: ProductShellProps["decision"];
  readonly onOpen: () => void;
}) {
  return (
    <article className="ss-decision-spotlight" data-tone={model.outcomeTone}>
      <span className="ss-kicker">Live decision</span>
      <h2>{model.outcomeLabel}</h2>
      <p>{model.outcomeSummary}</p>
      <button type="button" className="ss-decision-spotlight__open" onClick={onOpen}>
        View decision evidence <span aria-hidden="true">→</span>
      </button>
    </article>
  );
}

function preferredRailView({
  stale,
  approvalState,
  placingNote,
  fieldQuestion,
}: {
  readonly stale: boolean;
  readonly approvalState: ProductShellProps["approval"]["state"];
  readonly placingNote: boolean;
  readonly fieldQuestion: boolean;
}): ContextRailView {
  if (fieldQuestion) return "constraints";
  if (stale) return "decision";
  if (placingNote) return "constraints";
  if (approvalState === "ready" || approvalState === "approving" || approvalState === "approved") {
    return "approval";
  }
  return "decision";
}

export function ProductShell({
  workspaceRole = "human",
  header,
  webMcp,
  webMcpActions,
  decision,
  metrics,
  timeline,
  constraints,
  approval,
  exactUndo,
  briefingDrawer,
  inspectorDrawer,
  liveMessage,
  canvas,
  staleProposal,
  onResetWorkspace,
  className,
}: ProductShellProps) {
  const agentCompanion = workspaceRole === "agent";
  const shellClassName = className ? `ss-product-shell ${className}` : "ss-product-shell";
  const hasStaleProposal = staleProposal !== undefined;
  const agentActivity = decision.signals.find(
    (signal) => signal.id === "agent-activity" && signal.value !== "No current tool effect",
  );
  const contextNeedsAttention =
    constraints.spatialNote.isPlacing ||
    constraints.fieldQuestion !== undefined ||
    approval.state === "ready" ||
    approval.state === "approving" ||
    approval.state === "approved";
  const railPhase = `${header.revisions.worldRevision}:${header.revisions.planRevision}:${hasStaleProposal}:${constraints.spatialNote.isPlacing}:${constraints.fieldQuestion?.id ?? "none"}:${approval.state}`;
  const preferredView = preferredRailView({
    stale: hasStaleProposal,
    approvalState: approval.state,
    placingNote: constraints.spatialNote.isPlacing,
    fieldQuestion: constraints.fieldQuestion !== undefined,
  });
  const [railSelection, setRailSelection] = useState<ContextRailSelection>(() => ({
    phase: railPhase,
    view: preferredView,
    open: constraints.fieldQuestion !== undefined || (contextNeedsAttention && !hasStaleProposal),
  }));
  const railView = railSelection.phase === railPhase ? railSelection.view : preferredView;
  const railOpen =
    railSelection.phase === railPhase
      ? railSelection.open
      : constraints.fieldQuestion !== undefined || (contextNeedsAttention && !hasStaleProposal);
  const railRef = useRef<HTMLElement>(null);
  const setRailView = (view: ContextRailView) => {
    setRailSelection({
      phase: railPhase,
      view,
      open: true,
    });
  };

  const closeRail = () => {
    setRailSelection({
      phase: railPhase,
      view: railView,
      open: false,
    });
  };

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    if (typeof rail.scrollTo === "function") rail.scrollTo({ top: 0, behavior: "auto" });
    else rail.scrollTop = 0;
  }, [railPhase, railView]);

  return (
    <div className={shellClassName}>
      <a className="ss-skip-link" href="#site-workspace">
        Skip to live site workspace
      </a>
      <SiteHeader
        model={header}
        webMcp={webMcp}
        webMcpActions={webMcpActions}
        {...(onResetWorkspace ? { onResetWorkspace } : {})}
      />
      <nav className="ss-workspace-nav" aria-label="Workspace sections">
        <a
          className="ss-workspace-nav__mark"
          href="#site-workspace"
          aria-label="Shiftscape site workspace"
        >
          <img src="/shiftscape-mark.svg" alt="" width="22" height="29" />
        </a>
        <div className="ss-context-rail__tabs" role="group" aria-label="Planning control view">
          <button
            type="button"
            id="ss-context-tab-decision"
            aria-controls="ss-context-panel-decision"
            aria-pressed={railOpen && railView === "decision"}
            onClick={() => setRailView("decision")}
            title="Decision"
          >
            <RailIcon name="decision" />
            <span className="ss-visually-hidden">Decision</span>
          </button>
          {agentCompanion ? null : (
            <>
              <button
                type="button"
                id="ss-context-tab-constraints"
                aria-controls="ss-context-panel-constraints"
                aria-pressed={railOpen && railView === "constraints"}
                onClick={() => setRailView("constraints")}
                title="Site reality"
              >
                <RailIcon name="site" />
                <span className="ss-visually-hidden">Site reality</span>
              </button>
              <button
                type="button"
                id="ss-context-tab-approval"
                aria-controls="ss-context-panel-approval"
                aria-pressed={railOpen && railView === "approval"}
                onClick={() => setRailView("approval")}
                title="Approval"
              >
                <RailIcon name="approval" />
                <span className="ss-visually-hidden">Approval</span>
              </button>
            </>
          )}
        </div>
        <button
          type="button"
          className="ss-workspace-nav__tool"
          onClick={webMcpActions.onOpenInspector}
          aria-label="Open tool inspector"
          title="Tool activity"
        >
          <RailIcon name="tools" />
        </button>
      </nav>
      {agentCompanion ? (
        <div className="ss-companion-banner" role="status">
          <span className="ss-status-dot" aria-hidden="true" />
          <strong>Agent companion</strong>
          <span>Bounded WebMCP access · shared live site · no human approval authority</span>
        </div>
      ) : null}

      <main
        className="ss-product-grid"
        id="site-workspace"
        data-panel-open={railOpen}
        data-panel-view={railView}
        data-stale={hasStaleProposal}
      >
        <section
          className="ss-site-stage__canvas"
          id="spatial-workspace"
          aria-label="Live spatial construction site"
        >
          {canvas}
          {agentActivity ? (
            <div
              className="ss-agent-activity"
              data-tone={agentActivity.tone}
              aria-label="Latest WebMCP page effect"
            >
              <span className="ss-status-dot" aria-hidden="true" />
              <span>Agent</span>
              <strong title={agentActivity.value}>{agentActivity.value}</strong>
            </div>
          ) : null}
          {staleProposal ? <StaleProposalNotice model={staleProposal} /> : null}
          {!staleProposal && !railOpen ? (
            <DecisionSpotlight model={decision} onOpen={() => setRailView("decision")} />
          ) : null}
        </section>

        <aside
          ref={railRef}
          className="ss-context-rail"
          aria-label="Current planning controls"
          data-open={railOpen}
        >
          {railOpen ? (
            <div className="ss-context-rail__heading">
              <span>
                {railView === "decision"
                  ? "Decision evidence"
                  : railView === "constraints"
                    ? "Site reality"
                    : "Human review"}
              </span>
              <button
                type="button"
                className="ss-icon-button"
                onClick={closeRail}
                aria-label="Close planning panel"
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
          ) : null}

          <div
            id="ss-context-panel-decision"
            className="ss-context-rail__panel"
            role="region"
            aria-labelledby="ss-context-tab-decision"
            hidden={!railOpen || (!agentCompanion && railView !== "decision")}
          >
            <DecisionRail model={decision} showAction={false} />
          </div>
          {agentCompanion ? null : (
            <>
              <div
                id="ss-context-panel-constraints"
                className="ss-context-rail__panel"
                role="region"
                aria-labelledby="ss-context-tab-constraints"
                hidden={!railOpen || railView !== "constraints"}
              >
                <ConstraintEditor model={constraints} />
              </div>
              <div
                id="ss-context-panel-approval"
                className="ss-context-rail__panel"
                role="region"
                aria-labelledby="ss-context-tab-approval"
                hidden={!railOpen || railView !== "approval"}
              >
                <ApprovalPanel approval={approval} exactUndo={exactUndo} />
              </div>
            </>
          )}
        </aside>

        <TimelineControls
          model={timeline}
          {...(hasStaleProposal || (railOpen && railView === "approval")
            ? {}
            : { action: decision.nextAction })}
        />
        <MetricComparisonStrip model={metrics} />
      </main>

      <BriefingDrawer model={briefingDrawer} />
      <InspectorDrawer model={inspectorDrawer} />
      <ProductLiveRegion message={liveMessage} />
    </div>
  );
}
