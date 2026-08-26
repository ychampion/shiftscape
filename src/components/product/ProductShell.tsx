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

export function ProductShell({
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
  const shellClassName = className ? `ss-product-shell ${className}` : "ss-product-shell";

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
      <GuideStrip model={guide} />

      <main className="ss-product-grid" id="site-workspace">
        <section className="ss-site-stage" aria-label="Live spatial site and rehearsal controls">
          <div className="ss-site-stage__canvas" id="spatial-workspace">
            {canvas}
            {staleProposal ? <StaleProposalNotice model={staleProposal} /> : null}
          </div>
          <TimelineControls model={timeline} />
          <MetricComparisonStrip model={metrics} />
        </section>

        <DecisionRail model={decision} />

        <div className="ss-product-grid__decision-controls">
          <ConstraintEditor model={constraints} />
          <ApprovalPanel approval={approval} exactUndo={exactUndo} />
        </div>
      </main>

      <BriefingDrawer model={briefingDrawer} />
      <InspectorDrawer model={inspectorDrawer} />
      <ProductLiveRegion message={liveMessage} />
    </div>
  );
}
