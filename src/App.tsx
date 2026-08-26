import { useEffect, useReducer, useRef } from "react";
import type { Dispatch, RefObject } from "react";

import {
  canAttemptApproval,
  createInitialViewModel,
  isPlanStale,
  shiftscapeUiReducer,
  timelineFor,
  workspaceStatus,
} from "./ui/shiftscape-view-model";
import type {
  ShiftscapeUiAction,
  ShiftscapeViewModel,
  TimelineEntry,
  WorkspaceView,
} from "./ui/shiftscape-view-model";

const workspaceViews: { id: WorkspaceView; label: string }[] = [
  { id: "rehearsal", label: "Rehearsal" },
  { id: "briefing", label: "Briefing" },
  { id: "activity", label: "Activity" },
];

type StatusTone = "neutral" | "agent" | "ready" | "stale" | "approved";

function StatusMark({ label, tone }: { label: string; tone: StatusTone }) {
  const glyph: Record<StatusTone, string> = {
    neutral: "○",
    agent: "◇",
    ready: "✓",
    stale: "!",
    approved: "✓",
  };

  return (
    <span className={`status-mark status-mark--${tone}`}>
      <span aria-hidden="true">{glyph[tone]}</span>
      <span>{label}</span>
    </span>
  );
}

function Header({
  currentView,
  dispatch,
}: {
  currentView: WorkspaceView;
  dispatch: Dispatch<ShiftscapeUiAction>;
}) {
  return (
    <header className="site-header">
      <a className="brand" href="#workspace-main" aria-label="Shiftscape workspace home">
        <span className="logo-slot" aria-hidden="true" />
        <span className="wordmark">Shiftscape</span>
      </a>

      <nav className="view-navigation" aria-label="Workspace views">
        <ul>
          {workspaceViews.map((view) => (
            <li key={view.id}>
              <button
                type="button"
                className="view-navigation__button"
                aria-current={currentView === view.id ? "page" : undefined}
                onClick={() => dispatch({ type: "set-view", view: view.id })}
              >
                {view.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <button
        type="button"
        className="button button--quiet reset-button"
        onClick={() => dispatch({ type: "reset" })}
      >
        <span aria-hidden="true">↺</span>
        Reset scenario
      </button>
    </header>
  );
}

function ContextBar({ model }: { model: ShiftscapeViewModel }) {
  const status = workspaceStatus(model);
  const stale = isPlanStale(model);
  const tone: StatusTone =
    status === "Stale"
      ? "stale"
      : status === "Approved"
        ? "approved"
        : status === "Ready"
          ? "ready"
          : "neutral";

  return (
    <section className="context-bar" aria-labelledby="shift-title">
      <div className="context-bar__identity">
        <p className="eyebrow">Live shift workspace</p>
        <h1 id="shift-title">{model.shift.facility}</h1>
        <p>
          {model.shift.label} <span aria-hidden="true">·</span> {model.shift.date}{" "}
          <span aria-hidden="true">·</span> {model.shift.window}
        </p>
      </div>

      <dl className="context-facts">
        <div>
          <dt>Plan</dt>
          <dd>{model.plan.revision}</dd>
        </div>
        <div>
          <dt>Conditions</dt>
          <dd>
            {model.conditions.currentSnapshot}
            {stale ? <span className="context-facts__mismatch"> mismatch</span> : null}
          </dd>
        </div>
        <div>
          <dt>Shift lead</dt>
          <dd>{model.shift.lead}</dd>
        </div>
      </dl>

      <StatusMark label={status} tone={tone} />
    </section>
  );
}

function StaleApprovalGate({
  model,
  dispatch,
  gateRef,
}: {
  model: ShiftscapeViewModel;
  dispatch: Dispatch<ShiftscapeUiAction>;
  gateRef: RefObject<HTMLElement | null>;
}) {
  if (model.approval.status !== "rejected-stale") {
    return null;
  }

  return (
    <section className="stale-gate" aria-labelledby="stale-gate-title" ref={gateRef} tabIndex={-1}>
      <div className="stale-gate__header">
        <p className="gate-kicker">
          <span aria-hidden="true">! </span>
          Revision safety gate
        </p>
        <div>
          <h2 id="stale-gate-title">Approval rejected</h2>
          <p className="stale-gate__result">No approval was recorded.</p>
        </div>
        <p>
          Plan {model.plan.revision} was rehearsed against Snapshot {model.plan.basedOnSnapshot},
          but current operations are Snapshot {model.conditions.currentSnapshot}.
        </p>
      </div>

      <div className="condition-comparison" aria-labelledby="comparison-title">
        <div className="condition-comparison__heading">
          <p className="eyebrow">Condition comparison</p>
          <h3 id="comparison-title">Assumption versus current condition</h3>
        </div>

        <table>
          <caption className="visually-hidden">
            Plan R04 assumptions compared with current Snapshot S19 conditions
          </caption>
          <thead>
            <tr>
              <th scope="col">Operating point</th>
              <th scope="col">Plan R04 assumed</th>
              <th scope="col">Snapshot S19 reports</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Dock 3 access</th>
              <td>
                <span className="comparison-label">Plan assumption</span>
                Open through 02:00
              </td>
              <td>
                <span className="comparison-label">Current condition</span>
                Closed from 00:35
              </td>
            </tr>
            <tr>
              <th scope="row">Inbound capacity</th>
              <td>
                <span className="comparison-label">Plan assumption</span>
                Three active dock lanes
              </td>
              <td>
                <span className="comparison-label">Current condition</span>
                Two active dock lanes
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="stale-gate__action">
        <p>
          Reconciliation creates a new revision and keeps the approval note you already entered.
        </p>
        <button
          type="button"
          className="button button--oxide"
          onClick={() => dispatch({ type: "reconcile-plan" })}
        >
          Reconcile as Plan R05
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </section>
  );
}

type SpineState = "complete" | "current" | "pending" | "broken";

function PlanSpine({ model }: { model: ShiftscapeViewModel }) {
  const stale = isPlanStale(model);
  const stages: { label: string; meta: string; state: SpineState }[] = [
    {
      label: "Snapshot",
      meta: `${model.conditions.currentSnapshot} current`,
      state: "complete",
    },
    {
      label: "Plan",
      meta: stale
        ? `${model.plan.revision} linked to ${model.plan.basedOnSnapshot}`
        : `${model.plan.revision} linked`,
      state: stale ? "broken" : "complete",
    },
    {
      label: "Rehearsal",
      meta: stale
        ? "Evidence disconnected"
        : model.plan.rehearsal === "ready"
          ? "Ready"
          : model.plan.rehearsal === "conflict"
            ? "Conflict found"
            : "Required",
      state: stale
        ? "broken"
        : model.plan.rehearsal === "ready"
          ? "complete"
          : model.plan.rehearsal === "conflict"
            ? "current"
            : "pending",
    },
    {
      label: "Human approval",
      meta:
        model.approval.status === "approved"
          ? `Recorded · ${model.approval.approvedBy}`
          : model.approval.status === "rejected-stale"
            ? "Not recorded"
            : "Pending",
      state:
        model.approval.status === "approved"
          ? "complete"
          : model.approval.status === "rejected-stale"
            ? "broken"
            : "pending",
    },
  ];

  return (
    <section
      className={`plan-spine${stale ? " plan-spine--broken" : ""}`}
      aria-labelledby="spine-title"
    >
      <div className="plan-spine__heading">
        <div>
          <p className="eyebrow">Revision chain</p>
          <h2 id="spine-title">Plan spine</h2>
        </div>
        <p>Every approval must trace to current conditions and fresh rehearsal evidence.</p>
      </div>

      <ol className="spine-stages">
        {stages.map((stage, index) => (
          <li className="spine-stage" data-state={stage.state} key={stage.label}>
            <span className="spine-stage__index" aria-hidden="true">
              {stage.state === "complete" ? "✓" : stage.state === "broken" ? "×" : index + 1}
            </span>
            <strong>{stage.label}</strong>
            <span>{stage.meta}</span>
          </li>
        ))}
      </ol>

      {stale ? (
        <p className="spine-break-message">
          <span aria-hidden="true">× </span>
          Connection broken: Plan {model.plan.revision} still points to Snapshot{" "}
          {model.plan.basedOnSnapshot}, not current Snapshot {model.conditions.currentSnapshot}.
        </p>
      ) : null}
    </section>
  );
}

function ShiftBriefRail({ model }: { model: ShiftscapeViewModel }) {
  const dockClosed = model.conditions.dock3 === "closed";

  return (
    <aside className="shift-brief" aria-labelledby="brief-title">
      <div className="rail-heading">
        <p className="eyebrow">Operating frame</p>
        <h2 id="brief-title">Shift brief</h2>
      </div>

      <section aria-labelledby="intent-title">
        <h3 id="intent-title">Command intent</h3>
        <p>
          Clear priority produce before 01:30 while protecting freezer replenishment and the morning
          handoff.
        </p>
      </section>

      <section aria-labelledby="constraints-title">
        <h3 id="constraints-title">Fixed constraints</h3>
        <dl className="brief-facts">
          <div>
            <dt>Crew</dt>
            <dd>18 people</dd>
          </div>
          <div>
            <dt>Equipment</dt>
            <dd>4 forklifts</dd>
          </div>
          <div>
            <dt>Cold chain</dt>
            <dd>30 min max dwell</dd>
          </div>
          <div>
            <dt>Approval</dt>
            <dd>Human shift lead only</dd>
          </div>
        </dl>
      </section>

      <section
        className={`site-signal${dockClosed ? " site-signal--closed" : ""}`}
        aria-labelledby="signal-title"
      >
        <div className="site-signal__title">
          <span className="signal-icon" aria-hidden="true">
            {dockClosed ? "×" : "↯"}
          </span>
          <div>
            <p className="eyebrow">Live condition</p>
            <h3 id="signal-title">Dock 3</h3>
          </div>
        </div>
        <p>{dockClosed ? "Closed after restraint inspection" : "Open · restraint check pending"}</p>
        <p className="signal-source">
          {dockClosed ? "Snapshot S19 · received 00:35" : "Snapshot S18 · observed 21:41"}
        </p>
      </section>

      <section className="agent-boundary" aria-labelledby="agent-boundary-title">
        <StatusMark label="Agent-supported" tone="agent" />
        <h3 id="agent-boundary-title">Atlas prepares evidence</h3>
        <p>Atlas can compare, revise, and rehearse. It cannot record human approval.</p>
      </section>
    </aside>
  );
}

function TimelineItemView({ item }: { item: TimelineEntry }) {
  return (
    <li className={`timeline-item timeline-item--${item.state}`}>
      <time dateTime={`2026-08-26T${item.time}:00`}>{item.time}</time>
      <article>
        <div className="timeline-item__heading">
          <h3>
            {item.previousTitle ? (
              <>
                <span className="visually-hidden">Changed from </span>
                <del>{item.previousTitle}</del>
                <span className="redline-arrow" aria-hidden="true">
                  →
                </span>
                <span className="visually-hidden"> to </span>
                <ins>{item.title}</ins>
              </>
            ) : (
              item.title
            )}
          </h3>
          {item.state === "conflict" ? (
            <span className="timeline-state timeline-state--conflict">
              <span aria-hidden="true">!</span> Potential collision
            </span>
          ) : null}
          {item.state === "resolved" ? (
            <span className="timeline-state timeline-state--resolved">
              <span aria-hidden="true">✓</span> Reassigned
            </span>
          ) : null}
          {item.state === "redline" ? (
            <span className="timeline-state timeline-state--redline">
              <span aria-hidden="true">±</span> R05 redline
            </span>
          ) : null}
        </div>
        {item.previousDetail ? (
          <p className="redline-detail">
            <span className="visually-hidden">Changed from </span>
            <del>{item.previousDetail}</del>
            <span className="visually-hidden"> to </span>
            <ins>{item.detail}</ins>
          </p>
        ) : (
          <p>{item.detail}</p>
        )}
        <p className="timeline-owner">Owner · {item.owner}</p>
      </article>
    </li>
  );
}

function RehearsalResult({ model }: { model: ShiftscapeViewModel }) {
  const stale = isPlanStale(model);

  if (stale) {
    return (
      <div className="rehearsal-result rehearsal-result--stale">
        <StatusMark label="Evidence disconnected" tone="stale" />
        <h3>Rehearsal evidence is no longer approvable</h3>
        <p>The R04 result is retained for audit, but it does not describe Snapshot S19.</p>
      </div>
    );
  }

  if (model.plan.rehearsal === "conflict") {
    return (
      <div className="rehearsal-result rehearsal-result--conflict">
        <StatusMark label="1 blocking conflict" tone="stale" />
        <h3>Forklift 12 is double-booked at 22:30</h3>
        <p>Freezer replenishment overlaps outbound pallet staging by 35 minutes.</p>
      </div>
    );
  }

  if (model.plan.rehearsal === "ready") {
    return (
      <div className="rehearsal-result rehearsal-result--ready">
        <StatusMark label="Ready" tone="ready" />
        <h3>Rehearsal completed with zero blocking conflicts</h3>
        <p>Resource handoffs, dwell time, and task dependencies fit within the shift window.</p>
      </div>
    );
  }

  if (model.plan.forkliftConflictResolved) {
    return (
      <div className="rehearsal-result">
        <StatusMark label="Rehearsal required" tone="neutral" />
        <h3>The plan changed after conflict resolution</h3>
        <p>Prior rehearsal evidence was cleared. Run the current revision before approval.</p>
      </div>
    );
  }

  return (
    <div className="rehearsal-result">
      <StatusMark label="Known collision" tone="neutral" />
      <h3>Forklift 12 appears in two overlapping tasks</h3>
      <p>Run the rehearsal to confirm timing and expose the decision required.</p>
    </div>
  );
}

function DecisionQueue({
  model,
  dispatch,
}: {
  model: ShiftscapeViewModel;
  dispatch: Dispatch<ShiftscapeUiAction>;
}) {
  const stale = isPlanStale(model);
  const approvalAvailable = canAttemptApproval(model);
  const noteVisible = model.plan.forkliftConflictResolved;
  const approvalBlockedReason =
    model.plan.rehearsal !== "ready"
      ? "Run a clean rehearsal before approval becomes available."
      : model.conditions.dock3 === "open"
        ? "Process the queued Dock 3 operating update before signing the rehearsal."
        : "Approval is waiting for revision-safe evidence.";

  return (
    <aside className="decision-queue" aria-labelledby="decision-title">
      <div className="rail-heading">
        <p className="eyebrow">Human control point</p>
        <h2 id="decision-title">Decision queue</h2>
      </div>

      <div className="decision-count" aria-label="Open decisions">
        <strong>{model.approval.status === "approved" ? "0" : "1"}</strong>
        <span>
          {model.approval.status === "approved" ? "open decisions" : "decision requires attention"}
        </span>
      </div>

      {!model.plan.forkliftConflictResolved && model.plan.rehearsal === "not-run" ? (
        <section className="decision-card" aria-labelledby="run-title">
          <p className="decision-number">01</p>
          <h3 id="run-title">Verify the resource collision</h3>
          <p>Atlas will simulate timing and allocations. It will not change the plan.</p>
          <button
            type="button"
            className="button button--primary button--full"
            onClick={() => dispatch({ type: "run-rehearsal" })}
          >
            Run rehearsal
            <span aria-hidden="true">→</span>
          </button>
        </section>
      ) : null}

      {model.plan.rehearsal === "conflict" ? (
        <section className="decision-card decision-card--attention" aria-labelledby="resolve-title">
          <p className="decision-number">01</p>
          <h3 id="resolve-title">Choose a separate forklift</h3>
          <p>Forklift 07 is idle at 22:30 and meets the pallet capacity requirement.</p>
          <button
            type="button"
            className="button button--primary button--full"
            onClick={() => dispatch({ type: "resolve-forklift-conflict" })}
          >
            Resolve forklift conflict
            <span aria-hidden="true">→</span>
          </button>
        </section>
      ) : null}

      {model.plan.forkliftConflictResolved && model.plan.rehearsal === "not-run" ? (
        <section className="decision-card" aria-labelledby="rerun-title">
          <p className="decision-number">01</p>
          <h3 id="rerun-title">Refresh rehearsal evidence</h3>
          <p>
            {model.plan.revision === "R05"
              ? "R05 changes two dock movements and requires a fresh pass."
              : "The forklift assignment changed, so the earlier result cannot be reused."}
          </p>
          <button
            type="button"
            className="button button--primary button--full"
            onClick={() => dispatch({ type: "run-rehearsal" })}
          >
            {model.plan.revision === "R05" ? "Run revised rehearsal" : "Run rehearsal again"}
            <span aria-hidden="true">→</span>
          </button>
        </section>
      ) : null}

      {noteVisible && model.approval.status !== "approved" ? (
        <section className="approval-note" aria-labelledby="approval-note-title">
          <h3 id="approval-note-title">Approval note</h3>
          <label htmlFor="approval-note">Note for the operating record</label>
          <textarea
            id="approval-note"
            rows={4}
            value={model.approval.note}
            placeholder="Optional context for the shift team"
            onChange={(event) =>
              dispatch({ type: "set-approval-note", note: event.currentTarget.value })
            }
          />
          <p>Your note stays with the pending decision until a valid approval is recorded.</p>
        </section>
      ) : null}

      {model.plan.rehearsal === "ready" && model.conditions.dock3 === "open" ? (
        <section
          className="decision-card decision-card--signal"
          aria-labelledby="signal-decision-title"
        >
          <p className="decision-number">02</p>
          <h3 id="signal-decision-title">Process the queued site update</h3>
          <p>At 00:35, Cedar Point reports Dock 3 closed for a restraint inspection.</p>
          <button
            type="button"
            className="button button--secondary button--full"
            onClick={() => dispatch({ type: "trigger-dock-closure" })}
          >
            Trigger Dock 3 closure
            <span aria-hidden="true">↯</span>
          </button>
        </section>
      ) : null}

      {model.plan.rehearsal === "ready" &&
      model.approval.status !== "approved" &&
      model.approval.status !== "rejected-stale" ? (
        <section className="human-approval" aria-labelledby="human-approval-title">
          <h3 id="human-approval-title">Human approval</h3>
          <p>Atlas cannot take this action. Only Jordan Lee can sign the current evidence chain.</p>
          {!approvalAvailable ? (
            <p className="blocked-reason" id="approval-blocked-reason">
              <span aria-hidden="true">○ </span>
              {approvalBlockedReason}
            </p>
          ) : null}
          <button
            type="button"
            className="button button--primary button--full"
            disabled={!approvalAvailable}
            aria-describedby={!approvalAvailable ? "approval-blocked-reason" : undefined}
            onClick={() => dispatch({ type: "attempt-approval" })}
          >
            {stale ? "Attempt approval as Jordan Lee" : "Approve plan as Jordan Lee"}
            <span aria-hidden="true">→</span>
          </button>
        </section>
      ) : null}

      {model.approval.status === "rejected-stale" ? (
        <section
          className="decision-card decision-card--attention"
          aria-labelledby="reconcile-required-title"
        >
          <StatusMark label="Not recorded" tone="stale" />
          <h3 id="reconcile-required-title">Reconcile before trying again</h3>
          <p>The comparison and reconciliation action are in the revision safety gate above.</p>
        </section>
      ) : null}

      {model.approval.status === "approved" ? (
        <section className="approval-recorded" aria-labelledby="approval-recorded-title">
          <StatusMark label="Human approved" tone="approved" />
          <h3 id="approval-recorded-title">Plan R05 is cleared for operations</h3>
          <dl>
            <div>
              <dt>Approved by</dt>
              <dd>{model.approval.approvedBy}</dd>
            </div>
            <div>
              <dt>Recorded</dt>
              <dd>{model.approval.approvedAt}</dd>
            </div>
          </dl>
          <button
            type="button"
            className="button button--primary button--full"
            onClick={() => dispatch({ type: "set-view", view: "briefing" })}
          >
            Open operational briefing
            <span aria-hidden="true">→</span>
          </button>
        </section>
      ) : null}
    </aside>
  );
}

function RehearsalView({
  model,
  dispatch,
}: {
  model: ShiftscapeViewModel;
  dispatch: Dispatch<ShiftscapeUiAction>;
}) {
  return (
    <div className="workspace-layout">
      <ShiftBriefRail model={model} />

      <section className="rehearsal-canvas" aria-labelledby="canvas-title">
        <div className="canvas-heading">
          <div>
            <p className="eyebrow">Plan {model.plan.revision}</p>
            <h2 id="canvas-title">Shift timeline</h2>
          </div>
          <p>
            Based on Snapshot {model.plan.basedOnSnapshot} <span aria-hidden="true">·</span>{" "}
            {timelineFor(model).length} sequenced movements
          </p>
        </div>

        <RehearsalResult model={model} />

        <ol className="timeline" aria-label={`Plan ${model.plan.revision} shift timeline`}>
          {timelineFor(model).map((item) => (
            <TimelineItemView item={item} key={item.id} />
          ))}
        </ol>
      </section>

      <DecisionQueue model={model} dispatch={dispatch} />
    </div>
  );
}

function BriefingView({
  model,
  dispatch,
}: {
  model: ShiftscapeViewModel;
  dispatch: Dispatch<ShiftscapeUiAction>;
}) {
  if (model.approval.status !== "approved") {
    return (
      <section className="locked-view" aria-labelledby="locked-briefing-title">
        <span className="locked-view__symbol" aria-hidden="true">
          ○
        </span>
        <p className="eyebrow">Briefing unavailable</p>
        <h2 id="locked-briefing-title">A clean operational briefing requires human approval</h2>
        <p>Complete reconciliation, rerun the revised plan, and have Jordan Lee record approval.</p>
        <button
          type="button"
          className="button button--primary"
          onClick={() => dispatch({ type: "set-view", view: "rehearsal" })}
        >
          Return to rehearsal
        </button>
      </section>
    );
  }

  return (
    <article className="operational-briefing" aria-labelledby="briefing-title">
      <header className="briefing-header">
        <div>
          <p className="eyebrow">Approved operational briefing</p>
          <h2 id="briefing-title">{model.shift.facility} · Night shift</h2>
          <p>
            {model.shift.date} <span aria-hidden="true">·</span> {model.shift.window}
          </p>
        </div>
        <button
          type="button"
          className="button button--quiet print-button"
          onClick={() => window.print()}
        >
          <span aria-hidden="true">⇩</span>
          Print briefing
        </button>
      </header>

      <section className="briefing-certification" aria-labelledby="certification-title">
        <StatusMark label="Approved for operations" tone="approved" />
        <h3 id="certification-title">Revision chain certified</h3>
        <dl>
          <div>
            <dt>Conditions</dt>
            <dd>Snapshot S19</dd>
          </div>
          <div>
            <dt>Plan</dt>
            <dd>R05</dd>
          </div>
          <div>
            <dt>Rehearsal</dt>
            <dd>Ready · 00:41</dd>
          </div>
          <div>
            <dt>Human approval</dt>
            <dd>
              {model.approval.approvedBy} · {model.approval.approvedAt}
            </dd>
          </div>
        </dl>
      </section>

      <div className="briefing-columns">
        <section aria-labelledby="briefing-intent-title">
          <p className="eyebrow">01 · Command intent</p>
          <h3 id="briefing-intent-title">Move priority produce through Dock 2</h3>
          <p>
            Protect cold-chain dwell time while maintaining freezer replenishment and a clean
            morning handoff. Dock 3 remains out of service.
          </p>
        </section>

        <section aria-labelledby="briefing-watch-title">
          <p className="eyebrow">02 · Watch points</p>
          <h3 id="briefing-watch-title">Conditions to monitor</h3>
          <ul className="briefing-watch-list">
            <li>Keep the west apron clear until the 00:40 unload begins.</li>
            <li>Escalate if Dock 2 dwell exceeds 20 minutes.</li>
            <li>Do not return Dock 3 to service without a new snapshot.</li>
          </ul>
        </section>
      </div>

      <section className="briefing-timeline" aria-labelledby="briefing-timeline-title">
        <p className="eyebrow">03 · Run of shift</p>
        <h3 id="briefing-timeline-title">Approved sequence</h3>
        <ol>
          {timelineFor(model).map((item) => (
            <li key={item.id}>
              <time>{item.time}</time>
              <div>
                <strong>{item.title}</strong>
                <span>{item.detail}</span>
              </div>
              <span>{item.owner}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="briefing-note" aria-labelledby="briefing-note-title">
        <p className="eyebrow">Approval note</p>
        <h3 id="briefing-note-title">Operating record</h3>
        <blockquote>
          {model.approval.note || "No additional note was entered for this approval."}
        </blockquote>
        <p>
          Recorded by {model.approval.approvedBy} at {model.approval.approvedAt}.
        </p>
      </section>
    </article>
  );
}

function ActivityView({ model }: { model: ShiftscapeViewModel }) {
  return (
    <section className="activity-view" aria-labelledby="activity-title">
      <header>
        <div>
          <p className="eyebrow">Append-only record</p>
          <h2 id="activity-title">Shift activity</h2>
        </div>
        <p>People, agents, and site signals remain explicitly attributed.</p>
      </header>

      <ol className="activity-list">
        {model.activity.map((entry) => (
          <li key={entry.id} className={`activity-entry activity-entry--${entry.actorKind}`}>
            <time>{entry.time}</time>
            <div>
              <p className="activity-actor">
                <span className="activity-actor__mark" aria-hidden="true">
                  {entry.actorKind === "human"
                    ? "●"
                    : entry.actorKind === "agent"
                      ? "◇"
                      : entry.actorKind === "signal"
                        ? "↯"
                        : "□"}
                </span>
                {entry.actor}
              </p>
              <p>{entry.description}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function App() {
  const [model, dispatch] = useReducer(shiftscapeUiReducer, undefined, createInitialViewModel);
  const staleGateRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (model.approval.status === "rejected-stale") {
      staleGateRef.current?.focus();
    }
  }, [model.approval.status]);

  return (
    <>
      <a className="skip-link" href="#workspace-main">
        Skip to shift workspace
      </a>
      <div className="app-shell">
        <Header currentView={model.view} dispatch={dispatch} />

        <main id="workspace-main">
          <ContextBar model={model} />
          <StaleApprovalGate model={model} dispatch={dispatch} gateRef={staleGateRef} />

          <p className="visually-hidden" role="alert" aria-atomic="true">
            {model.announcement}
          </p>

          <PlanSpine model={model} />

          {model.view === "rehearsal" ? <RehearsalView model={model} dispatch={dispatch} /> : null}
          {model.view === "briefing" ? <BriefingView model={model} dispatch={dispatch} /> : null}
          {model.view === "activity" ? <ActivityView model={model} /> : null}
        </main>
      </div>
    </>
  );
}
