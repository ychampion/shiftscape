import { useEffect, useRef, useState } from "react";

import { ApprovalPanel, ConstraintEditor } from "./DecisionControls";
import { BriefingDrawer, GuideStrip, InspectorDrawer, ProductLiveRegion } from "./ProductDrawers";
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
  guide,
  liveMessage,
  canvas,
  staleProposal,
  onResetWorkspace,
  className,
}: ProductShellProps) {
  const agentCompanion = workspaceRole === "agent";
  const shellClassName = className ? `ss-product-shell ${className}` : "ss-product-shell";
  const hasStaleProposal = staleProposal !== undefined;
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
  }));
  const railView = railSelection.phase === railPhase ? railSelection.view : preferredView;
  const railRef = useRef<HTMLElement>(null);
  const setRailView = (view: ContextRailView) => {
    setRailSelection({
      phase: railPhase,
      view,
    });
  };

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    if (typeof rail.scrollTo === "function") rail.scrollTo({ top: 0, behavior: "auto" });
    else rail.scrollTop = 0;
  }, [railPhase, railView]);

  const navigateGuide = (controlId: string) => {
    const constraintControlIds = [
      constraints.gateB.id,
      constraints.publicSidewalk.id,
      constraints.barrier.id,
      constraints.spatialNote.id,
    ];

    if (constraintControlIds.includes(controlId)) {
      setRailView("constraints");
    } else if (controlId === "ss-approval-title") {
      setRailView("approval");
    } else {
      setRailView("decision");
    }

    window.requestAnimationFrame(() => {
      const target = document.getElementById(controlId);
      target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      if (target instanceof HTMLButtonElement || target instanceof HTMLInputElement) target.focus();
    });
  };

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
      {agentCompanion ? (
        <div className="ss-companion-banner" role="status">
          <span className="ss-status-dot" aria-hidden="true" />
          <strong>Agent companion</strong>
          <span>Bounded WebMCP access · shared live site · no human approval authority</span>
        </div>
      ) : (
        <GuideStrip model={guide} onNavigate={navigateGuide} />
      )}

      <main className="ss-product-grid" id="site-workspace">
        <section
          className="ss-site-stage__canvas"
          id="spatial-workspace"
          aria-label="Live spatial construction site"
        >
          {canvas}
          {staleProposal ? <StaleProposalNotice model={staleProposal} /> : null}
        </section>

        <aside ref={railRef} className="ss-context-rail" aria-label="Current planning controls">
          {agentCompanion ? null : (
            <div className="ss-context-rail__tabs" role="group" aria-label="Planning control view">
              <button
                type="button"
                id="ss-context-tab-decision"
                aria-controls="ss-context-panel-decision"
                aria-pressed={railView === "decision"}
                onClick={() => setRailView("decision")}
              >
                Decision
              </button>
              <button
                type="button"
                id="ss-context-tab-constraints"
                aria-controls="ss-context-panel-constraints"
                aria-pressed={railView === "constraints"}
                onClick={() => setRailView("constraints")}
              >
                Site reality
              </button>
              <button
                type="button"
                id="ss-context-tab-approval"
                aria-controls="ss-context-panel-approval"
                aria-pressed={railView === "approval"}
                onClick={() => setRailView("approval")}
              >
                Approval
              </button>
            </div>
          )}

          <div
            id="ss-context-panel-decision"
            className="ss-context-rail__panel"
            role="region"
            aria-labelledby="ss-context-tab-decision"
            hidden={!agentCompanion && railView !== "decision"}
          >
            <DecisionRail model={decision} />
          </div>
          {agentCompanion ? null : (
            <>
              <div
                id="ss-context-panel-constraints"
                className="ss-context-rail__panel"
                role="region"
                aria-labelledby="ss-context-tab-constraints"
                hidden={railView !== "constraints"}
              >
                <ConstraintEditor model={constraints} />
              </div>
              <div
                id="ss-context-panel-approval"
                className="ss-context-rail__panel"
                role="region"
                aria-labelledby="ss-context-tab-approval"
                hidden={railView !== "approval"}
              >
                <ApprovalPanel approval={approval} exactUndo={exactUndo} />
              </div>
            </>
          )}
        </aside>

        <TimelineControls model={timeline} />
        <MetricComparisonStrip model={metrics} />
      </main>

      <BriefingDrawer model={briefingDrawer} />
      <InspectorDrawer model={inspectorDrawer} />
      <ProductLiveRegion message={liveMessage} />
    </div>
  );
}
