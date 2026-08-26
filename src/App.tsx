import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { isShiftApiFailure, isShiftApiResponse } from "./api/contracts";
import type {
  RoomContext,
  ShiftActivityEntry,
  ShiftApprovedBriefing,
  ShiftApiFailure,
  ShiftApprovalRequest,
  ShiftConflict,
  ShiftPlanTask,
  ShiftProtectedTaskObligation,
} from "./api/contracts";
import { HumanShiftApiClient, ShiftApiClient } from "./api/shift-api-client";
import {
  createOperationId,
  formatClockTime,
  formatShiftTime,
  reconcileDockClosure,
  requiredBaseline,
  resolveCapabilityRoom,
  resolveInitialBlocker,
} from "./ui/room-runtime";
import { registerShiftTools, SHIFT_TOOL_NAMES } from "./webmcp/register-shift-tools";

type WorkspaceView = "rehearsal" | "briefing" | "activity";
type ConnectionState = "connecting" | "reconnecting" | "realtime" | "offline";
type WebMcpState = "unsupported" | "registering" | "ready" | "failed";

interface StaleReviewIntent {
  readonly request_id: string;
  readonly plan_digest: string;
}

interface BriefingFailureState {
  readonly fingerprint: string;
  readonly failure: ShiftApiFailure;
}

const fullContextSections = ["activity", "assumptions", "gates", "plan", "world"] as const;
const views: readonly { readonly id: WorkspaceView; readonly label: string }[] = [
  { id: "rehearsal", label: "Rehearsal" },
  { id: "briefing", label: "Briefing" },
  { id: "activity", label: "Activity" },
];

function asFailure(code: string, message: string): ShiftApiFailure {
  return { ok: false, error: { code, message } };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The room request did not complete.";
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && !Array.isArray(value) && typeof value === "object";
}

function parseBriefing(value: unknown): ShiftApprovedBriefing | undefined {
  if (!isRecord(value) || value.ok !== true || !isRecord(value.result)) return undefined;
  const result = value.result;
  if (
    typeof result.title !== "string" ||
    !isRecord(result.fingerprint) ||
    typeof result.shift_window !== "string" ||
    typeof result.objective !== "string" ||
    !Array.isArray(result.assignments) ||
    !result.assignments.every(
      (item) => isRecord(item) && typeof item.task_id === "string" && typeof item.text === "string",
    ) ||
    !Array.isArray(result.verified_assumptions) ||
    !result.verified_assumptions.every((item) => typeof item === "string") ||
    typeof result.approval !== "string" ||
    typeof result.rendered_text !== "string" ||
    typeof result.fingerprint.world_revision !== "number" ||
    typeof result.fingerprint.plan_revision !== "number" ||
    typeof result.fingerprint.plan_digest !== "string"
  ) {
    return undefined;
  }
  return result as unknown as ShiftApprovedBriefing;
}

function noteField(note: string): { readonly note?: string } {
  const trimmed = note.trim().slice(0, 500);
  return trimmed.length === 0 ? {} : { note: trimmed };
}

function statusLabel(status: RoomContext["assessment"]["status"]): string {
  switch (status) {
    case "blocked":
      return "Blocked";
    case "rehearsal_required":
      return "Rehearsal required";
    case "ready":
      return "Ready for human review";
    case "approved":
      return "Approved planning aid";
    case "stale":
      return "Plan stale";
  }
}

function humanSupervisorName(context: RoomContext): string {
  const verifiedBy = context.assumptions?.find((assumption) => assumption.status === "verified")
    ?.verification.verified_by.name;
  const completedBy = context.plan?.snapshot.checkpoints.find(
    (checkpoint) => checkpoint.status === "completed",
  )?.completed_by.name;
  return context.approval?.approved_by.name ?? verifiedBy ?? completedBy ?? "Human supervisor";
}

function humanizeIdentifier(value: string): string {
  const words = value.replace(/[-_]+/g, " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

function obligationLabel(obligation: ShiftProtectedTaskObligation): string {
  if (obligation.reasons.includes("safety")) return "Safety-critical baseline";
  if (obligation.reasons.includes("demand")) return "Demand commitment";
  return "Required prerequisite";
}

function StatusBadge({ context }: { readonly context: RoomContext }) {
  return (
    <span className={`status-badge status-badge--${context.assessment.status}`}>
      <span aria-hidden="true">
        {context.assessment.status === "approved" || context.assessment.status === "ready"
          ? "✓"
          : context.assessment.status === "stale" || context.assessment.status === "blocked"
            ? "!"
            : "◇"}
      </span>
      {statusLabel(context.assessment.status)}
    </span>
  );
}

function ActionButton({
  children,
  pending,
  action,
  disabled = false,
  tone = "primary",
  buttonRef,
}: {
  readonly children: ReactNode;
  readonly pending: string | null;
  readonly action: () => void;
  readonly disabled?: boolean;
  readonly tone?: "primary" | "secondary" | "danger" | "quiet";
  readonly buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button
      type="button"
      className={`button button--${tone}`}
      onClick={action}
      disabled={disabled || pending !== null}
      ref={buttonRef}
    >
      {children}
    </button>
  );
}

function Header({
  view,
  setView,
  connection,
  reset,
  pending,
}: {
  readonly view: WorkspaceView;
  readonly setView: (view: WorkspaceView) => void;
  readonly connection: ConnectionState;
  readonly reset: () => void;
  readonly pending: string | null;
}) {
  return (
    <header className="site-header">
      <a className="brand" href="#workspace-main" aria-label="Shiftscape workspace home">
        <span className="brand-mark" aria-hidden="true">
          <span />
        </span>
        <span className="wordmark">Shiftscape</span>
      </a>

      <nav className="view-navigation" aria-label="Workspace views">
        <ul>
          {views.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                aria-current={view === item.id ? "page" : undefined}
                onClick={() => setView(item.id)}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <div className="header-actions">
        <span className={`connection connection--${connection}`} role="status">
          <span aria-hidden="true" />
          {connection === "realtime"
            ? "Realtime"
            : connection === "reconnecting"
              ? "Reconnecting"
              : connection === "connecting"
                ? "Connecting"
                : "Offline"}
        </span>
        <button
          type="button"
          className="button button--quiet button--compact"
          onClick={reset}
          disabled={pending !== null}
          aria-label="Reset scenario"
        >
          Reset
        </button>
      </div>
    </header>
  );
}

function ContextHeader({ context }: { readonly context: RoomContext }) {
  const world = context.world?.snapshot;
  const shift = world?.shift;
  return (
    <section className="context-header" aria-labelledby="shift-title">
      <div>
        <p className="eyebrow">Live capability room · {shift?.site_name ?? context.room_id}</p>
        <h1 id="shift-title">{shift?.site_name ?? "Shift room"}</h1>
        <p className="context-header__subtitle">
          {shift?.name ?? "Authoritative shift context"}
          {shift ? (
            <>
              {" "}
              <span aria-hidden="true">·</span> {formatShiftTime(shift.start_at, shift.timezone)}–
              {formatClockTime(shift.end_at, shift.timezone)}
            </>
          ) : null}
        </p>
      </div>

      <dl className="revision-strip">
        <div>
          <dt>World</dt>
          <dd>W{context.world_revision}</dd>
        </div>
        <div>
          <dt>Plan</dt>
          <dd>P{context.plan_revision}</dd>
        </div>
        <div>
          <dt>Plan based on</dt>
          <dd>W{context.plan_world_revision}</dd>
        </div>
      </dl>

      <StatusBadge context={context} />
    </section>
  );
}

function FacilityStatus({ context }: { readonly context: RoomContext }) {
  const preferredOrder = ["dock-2", "dock-3", "dock-5", "sorter-bay"];
  const zones = [...(context.world?.snapshot.shift.zones ?? [])]
    .filter((zone) => preferredOrder.includes(zone.id))
    .sort((left, right) => preferredOrder.indexOf(left.id) - preferredOrder.indexOf(right.id));
  if (zones.length === 0) return null;

  return (
    <section className="facility-strip" aria-labelledby="facility-status-title">
      <div className="facility-strip__heading">
        <p className="eyebrow">Authoritative facility state</p>
        <h2 id="facility-status-title">Live operating points</h2>
      </div>
      <ul>
        {zones.map((zone) => (
          <li
            className={zone.closed || !zone.reachable ? "facility-point--closed" : ""}
            key={zone.id}
          >
            <span aria-hidden="true" />
            <div>
              <strong>{zone.name}</strong>
              <small>
                {zone.closed ? "Closed" : "Open"} · {zone.reachable ? "reachable" : "unreachable"}
              </small>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ConflictList({ conflicts }: { readonly conflicts: readonly ShiftConflict[] }) {
  if (conflicts.length === 0) {
    return <p className="empty-state">No blocking conflicts at this exact fingerprint.</p>;
  }
  return (
    <ul className="conflict-list">
      {conflicts.map((conflict) => (
        <li key={conflict.id}>
          <span className="conflict-list__mark" aria-hidden="true">
            !
          </span>
          <div>
            <p>{conflict.message}</p>
            <small>{conflict.code.replaceAll("_", " ")}</small>
          </div>
        </li>
      ))}
    </ul>
  );
}

function StaleApprovalGate({
  context,
  error,
  gateRef,
  onReconcile,
  pending,
}: {
  readonly context: RoomContext;
  readonly error: ShiftApiFailure;
  readonly gateRef: RefObject<HTMLElement | null>;
  readonly onReconcile: () => void;
  readonly pending: string | null;
}) {
  const planWorld =
    typeof error.error.plan_world_revision === "number"
      ? error.error.plan_world_revision
      : context.plan_world_revision;
  const currentWorld =
    typeof error.error.current_world_revision === "number"
      ? error.error.current_world_revision
      : context.world_revision;
  const dock3 = context.world?.snapshot.shift.zones.find((zone) => zone.id === "dock-3");
  const dock3Tasks =
    context.plan?.snapshot.tasks
      .filter((task) => task.zone_id === "dock-3")
      .map((task) => task.title) ?? [];

  return (
    <section className="stale-gate" aria-labelledby="stale-gate-title" ref={gateRef} tabIndex={-1}>
      <p className="gate-kicker">Revision safety gate</p>
      <div>
        <h2 id="stale-gate-title">Approval rejected</h2>
        <p className="stale-gate__result">No approval was recorded.</p>
      </div>
      <p>
        The approval route rechecked the plan before writing. Plan P{context.plan_revision} is based
        on world W{planWorld}; the room is now at W{currentWorld}.
      </p>
      <div className="drift-comparison" aria-labelledby="drift-title">
        <h3 id="drift-title">Dock 3 plan versus current condition</h3>
        <dl>
          <div>
            <dt>Stale plan still assigns</dt>
            <dd>{dock3Tasks.length > 0 ? dock3Tasks.join("; ") : "Dock 3 work"}</dd>
          </div>
          <div>
            <dt>Current Dock 3 condition</dt>
            <dd>
              {dock3?.closed ? "Closed" : "Open"} · {dock3?.reachable ? "reachable" : "unreachable"}
            </dd>
          </div>
        </dl>
      </div>
      <dl className="gate-proof">
        <div>
          <dt>Server error</dt>
          <dd>{error.error.code}</dd>
        </div>
        <div>
          <dt>Approval artifact</dt>
          <dd>{context.approval?.id ?? "None"}</dd>
        </div>
        <div>
          <dt>Decision state</dt>
          <dd>Unchanged</dd>
        </div>
      </dl>
      <ActionButton action={onReconcile} pending={pending} tone="danger">
        Reconcile the plan to Dock 5
      </ActionButton>
    </section>
  );
}

function TaskList({ context }: { readonly context: RoomContext }) {
  const tasks = context.plan?.snapshot.tasks ?? [];
  const people = new Map(
    context.world?.snapshot.shift.people.map((person) => [person.id, person]) ?? [],
  );
  const assets = new Map(
    context.world?.snapshot.shift.assets.map((asset) => [asset.id, asset]) ?? [],
  );
  const zones = new Map(context.world?.snapshot.shift.zones.map((zone) => [zone.id, zone]) ?? []);
  const taskTitles = new Map(tasks.map((task) => [task.id, task.title]));
  const checkpointLabels = new Map(
    context.plan?.snapshot.checkpoints.map((checkpoint) => [checkpoint.id, checkpoint.label]) ?? [],
  );
  const obligations = new Map(
    context.protected_task_obligations?.map((obligation) => [obligation.task_id, obligation]) ?? [],
  );
  const timeZone = context.world?.snapshot.shift.timezone;

  return (
    <ol className="task-list">
      {tasks.map((task: ShiftPlanTask) => {
        const durationMinutes = Math.round(
          (Date.parse(task.end_at) - Date.parse(task.start_at)) / 60_000,
        );
        const obligation = obligations.get(task.id);
        const assignedPeople = task.assignee_ids.flatMap((id) => {
          const person = people.get(id);
          return person ? [person] : [];
        });
        const assignedAssets = task.asset_ids.flatMap((id) => {
          const asset = assets.get(id);
          return asset ? [asset] : [];
        });
        const zone = task.zone_id ? zones.get(task.zone_id) : undefined;
        const allowedZoneNames =
          obligation?.allowed_zone_ids.map((id) => zones.get(id)?.name ?? humanizeIdentifier(id)) ??
          [];
        const zoneAllowed =
          !task.zone_id ||
          (obligation?.allowed_zone_ids.length ?? 0) === 0 ||
          obligation?.allowed_zone_ids.includes(task.zone_id);
        const missingOperatorSkills =
          obligation?.required_skills.filter(
            (skill) => !assignedPeople.some((person) => person.skills.includes(skill)),
          ) ?? [];
        const requiredAssetCounts = new Map<string, number>();
        const assignedAssetCounts = new Map<string, number>();
        for (const kind of obligation?.required_asset_kinds ?? []) {
          requiredAssetCounts.set(kind, (requiredAssetCounts.get(kind) ?? 0) + 1);
        }
        for (const asset of assignedAssets) {
          assignedAssetCounts.set(asset.kind, (assignedAssetCounts.get(asset.kind) ?? 0) + 1);
        }
        const missingAssetKinds = [...requiredAssetCounts].filter(
          ([kind, count]) => (assignedAssetCounts.get(kind) ?? 0) < count,
        );
        const requirementSummary = obligation
          ? [
              `Requires at least ${obligation.minimum_duration_minutes} min — ${durationMinutes >= obligation.minimum_duration_minutes ? "met" : "unmet"}: ${durationMinutes} min scheduled`,
              ...(obligation.minimum_quantity === undefined
                ? []
                : [
                    `Requires at least ${obligation.minimum_quantity} demand units — ${(task.quantity ?? 0) >= obligation.minimum_quantity ? "met" : "unmet"}: ${task.quantity ?? 0} assigned`,
                  ]),
              ...(obligation.requires_assignee
                ? [
                    assignedPeople.length > 0 && missingOperatorSkills.length === 0
                      ? `Requires a qualified operator — met: ${assignedPeople.map((person) => person.name).join(", ")}`
                      : `Requires a qualified operator — unmet${missingOperatorSkills.length > 0 ? `: missing ${missingOperatorSkills.map(humanizeIdentifier).join(", ")}` : ": none assigned"}`,
                  ]
                : []),
              ...(obligation.requires_zone
                ? [
                    !zone
                      ? "Requires a reachable operating zone — unmet: none assigned"
                      : zone.closed
                        ? `Requires a reachable operating zone — unmet: ${zone.name} is closed`
                        : !zone.reachable
                          ? `Requires a reachable operating zone — unmet: ${zone.name} is unreachable`
                          : !zoneAllowed
                            ? `Requires an approved operating zone — unmet: ${zone.name} is outside ${allowedZoneNames.join(", ")}`
                            : `Requires a reachable approved operating zone — met: ${zone.name} is open and reachable`,
                  ]
                : []),
              ...(obligation.colocated_with_task_ids.length === 0
                ? []
                : obligation.colocated_with_task_ids.map((taskId) => {
                    const colocatedTask = tasks.find((candidate) => candidate.id === taskId);
                    const sameZone =
                      task.zone_id !== undefined && task.zone_id === colocatedTask?.zone_id;
                    return `Requires same-zone handoff with ${taskTitles.get(taskId) ?? humanizeIdentifier(taskId)} — ${sameZone ? "met" : "unmet"}: ${sameZone ? zones.get(task.zone_id ?? "")?.name : "zones differ"}`;
                  })),
              ...(obligation.required_asset_kinds.length === 0
                ? []
                : [
                    `Requires equipment ${[...requiredAssetCounts]
                      .map(
                        ([kind, count]) =>
                          `${humanizeIdentifier(kind)}${count > 1 ? ` ×${count}` : ""}`,
                      )
                      .join(
                        ", ",
                      )} — ${missingAssetKinds.length === 0 ? "met" : "unmet"}: ${assignedAssets.map((asset) => asset.name).join(", ") || "none assigned"}`,
                  ]),
              ...(obligation.required_skills.length === 0
                ? []
                : [
                    `Requires task skills ${obligation.required_skills.map(humanizeIdentifier).join(", ")} — ${obligation.required_skills.every((skill) => task.required_skills.includes(skill)) ? "met" : "unmet"}`,
                  ]),
              ...(obligation.required_checkpoint_ids.length === 0
                ? []
                : [
                    `Requires checkpoint ${obligation.required_checkpoint_ids
                      .map((id) => checkpointLabels.get(id) ?? humanizeIdentifier(id))
                      .join(
                        ", ",
                      )} — ${obligation.required_checkpoint_ids.every((id) => task.required_checkpoint_ids.includes(id)) ? "met" : "unmet"}`,
                  ]),
              ...(obligation.depends_on_task_ids.length === 0
                ? []
                : [
                    `Requires prior task ${obligation.depends_on_task_ids
                      .map((id) => taskTitles.get(id) ?? humanizeIdentifier(id))
                      .join(
                        ", ",
                      )} — ${obligation.depends_on_task_ids.every((id) => task.depends_on_task_ids.includes(id)) ? "met" : "unmet"}`,
                  ]),
            ]
          : [];
        const unmetRequirements = requirementSummary.filter((requirement) =>
          requirement.includes("— unmet"),
        );
        const metRequirements = requirementSummary.filter((requirement) =>
          requirement.includes("— met"),
        );
        return (
          <li key={task.id}>
            <time>{formatClockTime(task.start_at, timeZone)}</time>
            <div>
              <h3>{task.title}</h3>
              <p>
                {task.assignee_ids.map((id) => people.get(id)?.name ?? id).join(", ") ||
                  "Unassigned"}
                {" · "}
                {task.asset_ids.map((id) => assets.get(id)?.name ?? id).join(", ") || "No asset"}
                {" · "}
                {task.zone_id ? (zones.get(task.zone_id)?.name ?? task.zone_id) : "No zone"}
              </p>
              {obligation ? (
                <div className="task-safeguards">
                  <p className="task-safeguards__summary">
                    <strong>{obligationLabel(obligation)}</strong>
                    <span>Server-protected baseline work</span>
                  </p>
                  <p
                    className={`task-safeguards__status${unmetRequirements.length > 0 ? " task-safeguards__status--unmet" : ""}`}
                  >
                    {unmetRequirements.length > 0
                      ? `${unmetRequirements.length} protected ${unmetRequirements.length === 1 ? "requirement" : "requirements"} currently unmet`
                      : `All ${metRequirements.length} protected requirements currently met`}
                  </p>
                  {unmetRequirements.length > 0 ? (
                    <ul className="task-safeguards__requirements">
                      {unmetRequirements.map((requirement) => (
                        <li key={requirement}>{requirement}</li>
                      ))}
                    </ul>
                  ) : null}
                  <details className="task-contract">
                    <summary>Audit contract for {task.title}</summary>
                    <p>
                      Task {task.id} · scheduled {durationMinutes} min · immutable label “
                      {obligation.baseline_title}”
                      {obligation.required_asset_kinds.length > 0
                        ? ` · asset kinds ${obligation.required_asset_kinds.join(", ")}`
                        : ""}
                      {obligation.allowed_zone_ids.length > 0
                        ? ` · allowed zone ids ${obligation.allowed_zone_ids.join(", ")}`
                        : ""}
                      {obligation.colocated_with_task_ids.length > 0
                        ? ` · colocated task ids ${obligation.colocated_with_task_ids.join(", ")}`
                        : ""}
                      {obligation.required_skills.length > 0
                        ? ` · skill ids ${obligation.required_skills.join(", ")}`
                        : ""}
                      {obligation.required_checkpoint_ids.length > 0
                        ? ` · checkpoint ids ${obligation.required_checkpoint_ids.join(", ")}`
                        : ""}
                      {obligation.depends_on_task_ids.length > 0
                        ? ` · dependency ids ${obligation.depends_on_task_ids.join(", ")}`
                        : ""}
                    </p>
                    {metRequirements.length > 0 ? (
                      <div className="task-contract__satisfied">
                        <strong>Satisfied current requirements</strong>
                        <ul>
                          {metRequirements.map((requirement) => (
                            <li key={requirement}>{requirement}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </details>
                </div>
              ) : (
                <p className="task-contract task-contract--draft">
                  <strong>Additional draft task</strong> · {durationMinutes} min scheduled · task{" "}
                  {task.id}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function RehearsalArtifactView({ context }: { readonly context: RoomContext }) {
  const artifact = context.latest_rehearsal_artifact;
  if (!artifact) {
    return (
      <div className="empty-panel">
        <p className="eyebrow">Required baseline</p>
        <h3>No rehearsal artifact yet</h3>
        <p>Run the exact server policy to record blockers against this plan fingerprint.</p>
      </div>
    );
  }

  const exactCurrentFingerprint =
    artifact.world_revision === context.world_revision &&
    artifact.plan_revision === context.plan_revision;
  const fingerprintBlockers = exactCurrentFingerprint
    ? context.assessment.conflicts
    : artifact.global_blockers;

  return (
    <div className="artifact" data-testid="rehearsal-artifact">
      <div className="artifact__header">
        <div>
          <p className="eyebrow">Server rehearsal artifact</p>
          <h3>{artifact.scenario.name}</h3>
        </div>
        <span>{artifact.baseline_eligible ? "Required baseline" : "What-if only"}</span>
      </div>
      <dl className="metric-grid">
        <div>
          <dt>Completed</dt>
          <dd>{artifact.metrics.completed_tasks}</dd>
        </div>
        <div>
          <dt>Blocked</dt>
          <dd>{artifact.metrics.blocked_tasks}</dd>
        </div>
        <div>
          <dt>Late min.</dt>
          <dd>{artifact.metrics.late_minutes}</dd>
        </div>
        <div>
          <dt>Fingerprint</dt>
          <dd>
            W{artifact.world_revision} / P{artifact.plan_revision}
          </dd>
        </div>
      </dl>
      <div className="artifact__blockers">
        <p className="eyebrow">
          {exactCurrentFingerprint ? "Fingerprint-bound blockers" : "Global artifact blockers"}
        </p>
        <ConflictList conflicts={fingerprintBlockers} />
      </div>
      <p className="provenance-line">
        Policy {artifact.rehearsal_policy_id} v{artifact.rehearsal_policy_version} · seed{" "}
        {artifact.seed}
        {" · "}artifact {artifact.id}
      </p>
    </div>
  );
}

function ReversibleChange({
  context,
  pending,
  undo,
}: {
  readonly context: RoomContext;
  readonly pending: string | null;
  readonly undo: () => void;
}) {
  const change = context.latest_reversible_change;
  const supervisorName = humanSupervisorName(context);
  return (
    <section className="reversible-card" aria-labelledby="reversible-title">
      <div>
        <p className="eyebrow">Append-only recovery</p>
        <h3 id="reversible-title">Latest reversible plan change</h3>
      </div>
      {change ? (
        <>
          <p>{change.label}</p>
          <p className="muted">
            P{change.from_revision} → P{change.to_revision} · activity {change.activity_id}
          </p>
          <ActionButton action={undo} pending={pending} tone="secondary">
            {supervisorName}: undo latest change
          </ActionButton>
        </>
      ) : (
        <p className="empty-state">No reversible plan change is available.</p>
      )}
    </section>
  );
}

function RehearsalView({
  context,
  pending,
  actionError,
  staleIntent,
  note,
  setNote,
  runBaseline,
  resolveForklift,
  verifyKit,
  requestReview,
  closeDock,
  attemptStaleApproval,
  reconcile,
  grantApproval,
  undo,
  rehearsalButtonRef,
  gateRef,
}: {
  readonly context: RoomContext;
  readonly pending: string | null;
  readonly actionError: ShiftApiFailure | null;
  readonly staleIntent: StaleReviewIntent | null;
  readonly note: string;
  readonly setNote: (note: string) => void;
  readonly runBaseline: () => void;
  readonly resolveForklift: () => void;
  readonly verifyKit: () => void;
  readonly requestReview: () => void;
  readonly closeDock: () => void;
  readonly attemptStaleApproval: () => void;
  readonly reconcile: () => void;
  readonly grantApproval: () => void;
  readonly undo: () => void;
  readonly rehearsalButtonRef: RefObject<HTMLButtonElement | null>;
  readonly gateRef: RefObject<HTMLElement | null>;
}) {
  const stageDock3 = context.plan?.snapshot.tasks.find((task) => task.id === "stage-dock-3");
  const kit = context.assumptions?.find(
    (assumption) => assumption.id === "replacement-kit-on-site",
  );
  const dock3 = context.world?.snapshot.shift.zones.find((zone) => zone.id === "dock-3");
  const initialForkliftBlocker = stageDock3?.asset_ids.includes("forklift-7") ?? false;
  const kitUnverified = kit?.status === "unverified";
  const staleFailure = actionError?.error.code === "plan_stale" ? actionError : null;
  const shift = context.world?.snapshot.shift;
  const supervisorName = humanSupervisorName(context);
  const sorterName = shift?.assets.find((asset) => asset.kind === "sorter")?.name ?? "Sorter asset";
  const demand = shift?.demands.find((item) => item.id === "outbound-48");
  const outboundZones = shift?.zones
    .filter((zone) => ["dock-2", "dock-3", "dock-5"].includes(zone.id))
    .map((zone) => zone.name)
    .join(", ");

  return (
    <>
      {staleFailure ? (
        <StaleApprovalGate
          context={context}
          error={staleFailure}
          gateRef={gateRef}
          onReconcile={reconcile}
          pending={pending}
        />
      ) : null}

      <div className="workspace-grid">
        <aside className="control-rail" aria-labelledby="controls-heading">
          <section className="panel control-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Decision gates</p>
                <h2 id="controls-heading">Decision controls</h2>
              </div>
              <span className="step-counter">Exact revisions required</span>
            </div>

            <div className="control-step">
              <span className="control-step__number">01</span>
              <div>
                <h3>Run the required server baseline</h3>
                <p className="actor-context">
                  <span className="actor-badge actor-badge--room">Room</span>
                  Deterministic server rehearsal
                </p>
                <p>Records current blockers; it does not dispatch or approve work.</p>
                <ActionButton
                  action={runBaseline}
                  pending={pending}
                  tone="secondary"
                  disabled={context.assessment.status === "stale"}
                  buttonRef={rehearsalButtonRef}
                >
                  {pending === "baseline" ? "Running baseline…" : "Run required baseline"}
                </ActionButton>
              </div>
            </div>

            <div className="control-step">
              <span className="control-step__number">02</span>
              <div>
                <h3>Resolve human-owned blockers</h3>
                <p className="actor-context">
                  <span className="actor-badge actor-badge--human">Human</span>
                  Operator-only verification and assignment
                </p>
                <p>
                  Forklift 7:{" "}
                  {initialForkliftBlocker ? "double-booked" : "resolved with Forklift 9"}
                  <br />
                  Replacement kit: {kitUnverified ? "unverified" : "verified by Dana Cole"}
                </p>
                <div className="button-stack">
                  <ActionButton
                    action={resolveForklift}
                    pending={pending}
                    disabled={!initialForkliftBlocker || context.assessment.status === "stale"}
                  >
                    {supervisorName}: assign Forklift 9
                  </ActionButton>
                  <ActionButton
                    action={verifyKit}
                    pending={pending}
                    disabled={!kitUnverified || context.assessment.status === "stale"}
                    tone="secondary"
                  >
                    {supervisorName}: verify replacement kit
                  </ActionButton>
                </div>
              </div>
            </div>

            <div className="control-step">
              <span className="control-step__number">03</span>
              <div>
                <h3>Request and record human review</h3>
                <p>Route the exact current fingerprint without blurring who may decide.</p>
                <label htmlFor="approval-note">
                  Review note (optional, 500 characters maximum)
                </label>
                <textarea
                  id="approval-note"
                  value={note}
                  maxLength={500}
                  rows={3}
                  onChange={(event) => setNote(event.currentTarget.value)}
                  placeholder="Bounded note carried through the review flow"
                />
                <p className="character-count">{note.length}/500</p>
                {context.approval_request && context.assessment.status === "ready" ? (
                  <dl className="preapproval-proof" aria-label="Exact approval review fingerprint">
                    <div>
                      <dt>Exact fingerprint</dt>
                      <dd>
                        W{context.approval_request.world_revision} / P
                        {context.approval_request.plan_revision}
                      </dd>
                    </div>
                    <div>
                      <dt>Full plan digest</dt>
                      <dd className="digest">
                        <code>{context.approval_request.plan_digest}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Eligible rehearsal</dt>
                      <dd>{context.approval_request.rehearsal_artifact_id}</dd>
                    </div>
                    <div>
                      <dt>Review request</dt>
                      <dd>{context.approval_request.id}</dd>
                    </div>
                  </dl>
                ) : null}
                <div className="actor-action-groups">
                  {context.assessment.status === "ready" && !context.approval_request ? (
                    <section className="actor-action-group" aria-label="Agent review request">
                      <p className="actor-context">
                        <span className="actor-badge actor-badge--agent">Agent</span>
                        May request review, never approve it
                      </p>
                      <div className="button-stack">
                        <ActionButton action={requestReview} pending={pending}>
                          Simulate agent review request
                        </ActionButton>
                      </div>
                    </section>
                  ) : null}
                  {(context.approval_request && context.assessment.status === "ready") ||
                  (context.assessment.status === "stale" && staleIntent && !staleFailure) ? (
                    <section className="actor-action-group" aria-label="Human review decisions">
                      <p className="actor-context">
                        <span className="actor-badge actor-badge--human">Human</span>
                        Operator-only world changes and decisions
                      </p>
                      <div className="button-stack">
                        {context.approval_request && dock3 && !dock3.closed ? (
                          <ActionButton action={closeDock} pending={pending} tone="danger">
                            Demo operator change: close Dock 3
                          </ActionButton>
                        ) : null}
                        {context.assessment.status === "stale" && staleIntent && !staleFailure ? (
                          <ActionButton
                            action={attemptStaleApproval}
                            pending={pending}
                            tone="danger"
                          >
                            {supervisorName}: attempt prior review approval
                          </ActionButton>
                        ) : null}
                        {context.approval_request && context.assessment.status === "ready" ? (
                          <ActionButton action={grantApproval} pending={pending}>
                            {supervisorName}: approve planning aid
                          </ActionButton>
                        ) : null}
                      </div>
                    </section>
                  ) : null}
                </div>
              </div>
            </div>
          </section>

          <section className="panel blocker-panel" aria-labelledby="blockers-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Current assessment</p>
                <h2 id="blockers-heading">Blocking evidence</h2>
              </div>
              <span>{context.assessment.conflicts.length}</span>
            </div>
            <ConflictList conflicts={context.assessment.conflicts} />
          </section>
        </aside>

        <section className="panel plan-panel" aria-labelledby="plan-heading">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Authoritative plan P{context.plan_revision}</p>
              <h2 id="plan-heading">{context.plan?.snapshot.title ?? "Shift plan unavailable"}</h2>
            </div>
            <span className="fingerprint">{context.plan_digest.slice(0, 10)}…</span>
          </div>
          <p className="objective">{context.plan?.snapshot.objective}</p>
          <div className="scenario-facts">
            <div>
              <strong>{supervisorName}</strong>
              <span>Human shift supervisor</span>
            </div>
            <div>
              <strong>{sorterName}</strong>
              <span>Replacement work</span>
            </div>
            <div>
              <strong>{demand ? `${demand.quantity} pallets` : "Outbound demand"}</strong>
              <span>{outboundZones ? `Outbound via ${outboundZones}` : "Outbound routing"}</span>
            </div>
          </div>
          <TaskList context={context} />
        </section>
      </div>

      <section className="panel evidence-panel" aria-labelledby="evidence-heading">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Bounded rehearsal</p>
            <h2 id="evidence-heading">Evidence before human review</h2>
          </div>
        </div>
        <RehearsalArtifactView context={context} />
      </section>

      <ReversibleChange context={context} pending={pending} undo={undo} />
    </>
  );
}

function BriefingView({
  context,
  briefing,
  briefingError,
  briefingRef,
}: {
  readonly context: RoomContext;
  readonly briefing: ShiftApprovedBriefing | null;
  readonly briefingError: ShiftApiFailure | null;
  readonly briefingRef: RefObject<HTMLElement | null>;
}) {
  const supervisorName = humanSupervisorName(context);
  if (!context.approval) {
    return (
      <section
        className="locked-briefing"
        aria-labelledby="briefing-title"
        ref={briefingRef}
        tabIndex={-1}
      >
        <p className="eyebrow">Approval-gated output</p>
        <h2 id="briefing-title">Approved briefing unavailable</h2>
        <p>
          A current accepted baseline and {supervisorName}’s explicit approval are required before
          the server will release a briefing.
        </p>
        <p className="safety-copy">
          Shiftscape drafts and rehearses plans. It does not dispatch people, move assets, or
          actuate equipment.
        </p>
      </section>
    );
  }

  const obligations = new Map(
    context.protected_task_obligations?.map((obligation) => [obligation.task_id, obligation]) ?? [],
  );
  return (
    <article
      className="approved-briefing"
      aria-labelledby="briefing-title"
      ref={briefingRef}
      tabIndex={-1}
    >
      <header>
        <p className="eyebrow">Server-approved briefing</p>
        <h2 id="briefing-title">{briefing?.title ?? context.plan?.snapshot.title}</h2>
        <p className="approval-banner">Approved planning / rehearsal aid only</p>
        <p>No dispatch or equipment actuation is authorized by this artifact.</p>
        <p className="briefing-fingerprint">
          Approved by {context.approval.approved_by.name} · W{context.approval.world_revision} / P
          {context.approval.plan_revision}
        </p>
      </header>

      {briefingError ? (
        <p className="inline-error" role="alert">
          The approval exists, but the briefing endpoint returned {briefingError.error.code}.
        </p>
      ) : briefing ? (
        <>
          <section className="briefing-section">
            <h3>Objective</h3>
            <p>{briefing.objective}</p>
          </section>
          <section className="briefing-section">
            <h3>Shift window</h3>
            <p>{briefing.shift_window}</p>
          </section>
          <section className="briefing-section">
            <h3>Assignments</h3>
            <ul className="briefing-assignments">
              {briefing.assignments.map((assignment) => {
                const obligation = obligations.get(assignment.task_id);
                return (
                  <li key={assignment.task_id}>
                    <span>{assignment.text}</span>
                    {obligation ? (
                      <span className="assignment-protection">
                        {obligationLabel(obligation)} · server-protected
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
          <section className="briefing-section">
            <h3>Verified assumptions</h3>
            <ul>
              {briefing.verified_assumptions.map((assumption) => (
                <li key={assumption}>{assumption}</li>
              ))}
            </ul>
          </section>
        </>
      ) : (
        <p role="status">Loading the approved server briefing…</p>
      )}

      <details className="audit-proof">
        <summary>
          Audit proof · W{context.approval.world_revision} / P{context.approval.plan_revision}
        </summary>
        <dl className="approval-proof">
          <div>
            <dt>Approved by</dt>
            <dd>{context.approval.approved_by.name}</dd>
          </div>
          <div>
            <dt>Approved at</dt>
            <dd>{formatShiftTime(context.approval.approved_at)}</dd>
          </div>
          <div>
            <dt>Fingerprint</dt>
            <dd>
              W{context.approval.world_revision} / P{context.approval.plan_revision}
            </dd>
          </div>
          <div>
            <dt>Plan digest</dt>
            <dd className="digest">{context.approval.plan_digest}</dd>
          </div>
          <div>
            <dt>Rehearsal</dt>
            <dd>{context.approval.rehearsal_artifact_id}</dd>
          </div>
          <div>
            <dt>Approval artifact</dt>
            <dd>{context.approval.id}</dd>
          </div>
        </dl>
        {briefing ? <p className="provenance-line">{briefing.approval}</p> : null}
      </details>
    </article>
  );
}

function ActivityItem({ entry }: { readonly entry: ShiftActivityEntry }) {
  return (
    <li className="activity-item">
      <div className="activity-item__sequence">{String(entry.sequence).padStart(2, "0")}</div>
      <div>
        <div className="activity-item__heading">
          <h3>{entry.type.replaceAll("_", " ")}</h3>
          <time dateTime={entry.occurred_at}>{formatShiftTime(entry.occurred_at)}</time>
        </div>
        <p>{entry.summary}</p>
        <p className="muted">
          {entry.actor.name} · W{entry.world_revision}
          {entry.plan_revision ? ` / P${entry.plan_revision}` : ""}
          {entry.compensates_activity_id ? ` · compensates ${entry.compensates_activity_id}` : ""}
        </p>
      </div>
    </li>
  );
}

function ActivityView({
  context,
  roomId,
  webMcp,
  copyRoom,
  copied,
}: {
  readonly context: RoomContext;
  readonly roomId: string;
  readonly webMcp: WebMcpState;
  readonly copyRoom: () => void;
  readonly copied: boolean;
}) {
  const activity = [...(context.activity ?? [])].reverse();
  return (
    <div className="activity-layout">
      <section className="panel" aria-labelledby="activity-title">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Durable server ledger</p>
            <h2 id="activity-title">Room activity</h2>
          </div>
          <span>{activity.length} recent entries</span>
        </div>
        <ol className="activity-list">
          {activity.map((entry) => (
            <ActivityItem entry={entry} key={entry.id} />
          ))}
        </ol>
      </section>

      <aside className="room-card" aria-labelledby="room-title">
        <p className="eyebrow">Capability boundary</p>
        <h2 id="room-title">Share this room carefully</h2>
        <code>{roomId}</code>
        <p>
          The URL is a secret-like room boundary: anyone holding it can reach this room’s surface.
          It is not identity authentication or cryptographic proof of personhood.
        </p>
        <p>
          Human-labeled routes separate the operator tool surface from the agent tool surface; that
          boundary does not identify the person holding the browser.
        </p>
        <button type="button" className="button button--secondary" onClick={copyRoom}>
          {copied ? "Room link copied" : "Copy room link"}
        </button>
        <dl className="room-capabilities">
          <div>
            <dt>Browser agent tools</dt>
            <dd>
              {webMcp === "ready"
                ? `${SHIFT_TOOL_NAMES.length} registered`
                : webMcp === "unsupported"
                  ? "Not supported here"
                  : webMcp === "failed"
                    ? "Registration failed"
                    : "Registering"}
            </dd>
          </div>
          <div>
            <dt>Authority</dt>
            <dd>Plan and rehearsal only</dd>
          </div>
        </dl>
      </aside>
    </div>
  );
}

export function App() {
  const [roomId] = useState(() => resolveCapabilityRoom(window.location, window.localStorage));
  const api = useMemo(() => new ShiftApiClient({ roomId }), [roomId]);
  const humanApi = useMemo(() => new HumanShiftApiClient({ roomId }), [roomId]);
  const [context, setContext] = useState<RoomContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ShiftApiFailure | null>(null);
  const [actionError, setActionError] = useState<ShiftApiFailure | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [view, setView] = useState<WorkspaceView>("rehearsal");
  const [note, setNote] = useState("");
  const [announcement, setAnnouncement] = useState("Loading authoritative shift context.");
  const [connection, setConnection] = useState<ConnectionState>(
    navigator.onLine ? "connecting" : "offline",
  );
  const [webMcp, setWebMcp] = useState<WebMcpState>(() =>
    document.modelContext && typeof document.modelContext.registerTool === "function"
      ? "registering"
      : "unsupported",
  );
  const [staleIntent, setStaleIntent] = useState<StaleReviewIntent | null>(null);
  const [briefing, setBriefing] = useState<ShiftApprovedBriefing | null>(null);
  const [briefingError, setBriefingError] = useState<BriefingFailureState | null>(null);
  const [copied, setCopied] = useState(false);
  const actionController = useRef<AbortController | null>(null);
  const contextRequestSequence = useRef(0);
  const gateRef = useRef<HTMLElement | null>(null);
  const rehearsalButtonRef = useRef<HTMLButtonElement | null>(null);
  const briefingRef = useRef<HTMLElement | null>(null);

  const readContext = useCallback(
    async (signal: AbortSignal, initial = false) => {
      const requestSequence = ++contextRequestSequence.current;
      const isLatestRequest = () => requestSequence === contextRequestSequence.current;
      try {
        const response = await api.readContext({ include: fullContextSections }, { signal });
        if (!isLatestRequest()) return;
        if (response.ok) {
          setContext(response);
          setLoadError(null);
          if (response.assessment.status !== "stale") {
            setActionError((currentError) =>
              currentError?.error.code === "plan_stale" ? null : currentError,
            );
          }
          if (initial) setAnnouncement("Authoritative shift context loaded.");
        } else {
          setLoadError(response);
        }
      } catch (error) {
        if (isLatestRequest() && !isAbort(error)) {
          setLoadError(asFailure("network_error", errorMessage(error)));
        }
      } finally {
        if (isLatestRequest()) setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void readContext(controller.signal, true), 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [readContext]);

  useEffect(() => {
    const registration = registerShiftTools(api);
    void registration.ready.then(
      () => {
        if (registration.supported && !registration.signal.aborted) setWebMcp("ready");
      },
      () => setWebMcp("failed"),
    );
    return () => registration.dispose();
  }, [api]);

  useEffect(() => {
    let socket: WebSocket | undefined;
    let retryTimer: number | undefined;
    let stopped = false;
    let connectedOnce = false;

    const connect = () => {
      if (stopped || !navigator.onLine) {
        setConnection("offline");
        return;
      }
      setConnection(connectedOnce ? "reconnecting" : "connecting");
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(
        `${protocol}//${window.location.host}/api/rooms/${encodeURIComponent(roomId)}/stream`,
      );
      socket.addEventListener("open", () => {
        connectedOnce = true;
        setConnection("realtime");
      });
      socket.addEventListener("message", (event) => {
        try {
          const message = JSON.parse(String(event.data)) as unknown;
          if (isRecord(message) && message.type === "room_changed") {
            const controller = new AbortController();
            void readContext(controller.signal);
          }
        } catch {
          // Ignore malformed push messages; the next valid room change will refresh context.
        }
      });
      socket.addEventListener("close", () => {
        if (stopped || !navigator.onLine) return;
        setConnection("reconnecting");
        retryTimer = window.setTimeout(connect, 900);
      });
      socket.addEventListener("error", () => socket?.close());
    };

    const online = () => connect();
    const offline = () => {
      setConnection("offline");
      socket?.close();
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    connect();

    return () => {
      stopped = true;
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      socket?.close();
    };
  }, [readContext, roomId]);

  useEffect(() => () => actionController.current?.abort(), []);

  useEffect(() => {
    if (actionError?.error.code !== "plan_stale") return;
    window.requestAnimationFrame(() => gateRef.current?.focus());
  }, [actionError]);

  const approvedArtifactId = context?.approval?.id;
  const approvedWorldRevision = context?.approval?.world_revision;
  const approvedPlanRevision = context?.approval?.plan_revision;
  const approvedPlanDigest = context?.approval?.plan_digest;
  const approvedFingerprint =
    approvedArtifactId !== undefined &&
    approvedWorldRevision !== undefined &&
    approvedPlanRevision !== undefined &&
    approvedPlanDigest !== undefined
      ? `${approvedArtifactId}:${approvedWorldRevision}:${approvedPlanRevision}:${approvedPlanDigest}`
      : null;

  useEffect(() => {
    if (view !== "briefing" || approvedArtifactId === undefined) return;
    window.requestAnimationFrame(() => briefingRef.current?.focus());
  }, [approvedArtifactId, view]);

  useEffect(() => {
    if (
      approvedFingerprint === null ||
      approvedArtifactId === undefined ||
      approvedWorldRevision === undefined ||
      approvedPlanRevision === undefined ||
      approvedPlanDigest === undefined
    ) {
      return;
    }

    const controller = new AbortController();
    let active = true;
    void api
      .readApprovedBriefing(
        {
          expected_world_revision: approvedWorldRevision,
          expected_plan_revision: approvedPlanRevision,
          format: "structured",
        },
        { signal: controller.signal },
      )
      .then((response) => {
        if (!active) return;
        if (isShiftApiFailure(response)) {
          setBriefingError({ fingerprint: approvedFingerprint, failure: response });
          return;
        }
        const parsed = parseBriefing(response);
        if (parsed) {
          setBriefing(parsed);
          setBriefingError(null);
        } else {
          setBriefingError({
            fingerprint: approvedFingerprint,
            failure: asFailure("invalid_server_response", "Invalid briefing payload."),
          });
        }
      })
      .catch((error: unknown) => {
        if (active && !isAbort(error)) {
          setBriefingError({
            fingerprint: approvedFingerprint,
            failure: asFailure("network_error", errorMessage(error)),
          });
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [
    api,
    approvedArtifactId,
    approvedFingerprint,
    approvedPlanDigest,
    approvedPlanRevision,
    approvedWorldRevision,
  ]);

  const mutate = useCallback(
    async (
      action: string,
      description: string,
      request: (signal: AbortSignal) => Promise<unknown>,
    ): Promise<boolean> => {
      actionController.current?.abort();
      const controller = new AbortController();
      actionController.current = controller;
      const requestSequence = ++contextRequestSequence.current;
      const isCurrentAction = () =>
        actionController.current === controller && !controller.signal.aborted;
      setPending(action);
      setActionError(null);
      try {
        const response = await request(controller.signal);
        if (!isCurrentAction()) return false;
        if (isShiftApiFailure(response)) {
          setActionError(response);
          setAnnouncement(
            response.error.code === "plan_stale"
              ? "Approval rejected. No approval was recorded."
              : `${description} failed: ${response.error.code}.`,
          );
          const refreshController = new AbortController();
          await readContext(refreshController.signal);
          return false;
        }
        if (!isShiftApiResponse(response) || !response.ok) {
          const failure = asFailure("invalid_server_response", "Missing mutation context.");
          setActionError(failure);
          setAnnouncement(`${description} failed: invalid server response.`);
          return false;
        }
        if (requestSequence === contextRequestSequence.current) {
          setContext(response.context);
        }
        setLoadError(null);
        setAnnouncement(`${description} complete.`);
        return true;
      } catch (error) {
        if (!isAbort(error)) {
          const failure = asFailure("network_error", errorMessage(error));
          setActionError(failure);
          setAnnouncement(`${description} failed while the room was unreachable.`);
        }
        return false;
      } finally {
        if (actionController.current === controller) {
          actionController.current = null;
          setPending(null);
        }
      }
    },
    [readContext],
  );

  const runBaseline = () => {
    if (!context) return;
    void mutate("baseline", "Required baseline rehearsal", (signal) =>
      api.runShiftSimulation(requiredBaseline(context), { signal }),
    );
  };

  const resolveForklift = () => {
    if (!context) return;
    void mutate("forklift", "Forklift 9 plan replacement", (signal) =>
      humanApi.replacePlan(resolveInitialBlocker(context), { signal }),
    );
  };

  const verifyKit = () => {
    if (!context) return;
    void mutate("verify-kit", "Replacement-kit verification", (signal) =>
      humanApi.verifyAssumption(
        {
          operation_id: createOperationId("verify-kit"),
          expected_world_revision: context.world_revision,
          expected_plan_revision: context.plan_revision,
          assumption_id: "replacement-kit-on-site",
          evidence: "Dana Cole inspected the sealed B-17 replacement kit in the maintenance cage.",
        },
        { signal },
      ),
    );
  };

  const requestReview = () => {
    if (!context) return;
    void mutate("request-review", "Agent request for human review", (signal) =>
      api.requestShiftApproval(
        {
          operation_id: createOperationId("request-review"),
          expected_world_revision: context.world_revision,
          expected_plan_revision: context.plan_revision,
          plan_digest: context.plan_digest,
          ...noteField(note),
        },
        { signal },
      ),
    );
  };

  const closeDock = () => {
    if (!context?.approval_request) return;
    const authoritativeRequest: StaleReviewIntent = {
      request_id: context.approval_request.id,
      plan_digest: context.approval_request.plan_digest,
    };
    void mutate("close-dock", "Dock 3 closure", (signal) =>
      humanApi.closeDock3(
        {
          operation_id: createOperationId("close-dock-3"),
          expected_world_revision: context.world_revision,
          expected_plan_revision: context.plan_revision,
        },
        { signal },
      ),
    ).then((succeeded) => {
      if (succeeded) setStaleIntent(authoritativeRequest);
    });
  };

  const attemptStaleApproval = () => {
    if (!context || !staleIntent) return;
    void mutate("stale-approval", "Prior review approval", (signal) =>
      humanApi.grantApproval(
        {
          operation_id: createOperationId("stale-approval"),
          expected_world_revision: context.world_revision,
          expected_plan_revision: context.plan_revision,
          request_id: staleIntent.request_id,
          plan_digest: staleIntent.plan_digest,
          ...noteField(note),
        },
        { signal },
      ),
    );
  };

  const reconcile = () => {
    if (!context) return;
    void mutate("reconcile", "Dock 5 reconciliation", (signal) =>
      humanApi.replacePlan(reconcileDockClosure(context), { signal }),
    ).then((succeeded) => {
      if (!succeeded) return;
      setStaleIntent(null);
      setView("rehearsal");
      window.requestAnimationFrame(() => rehearsalButtonRef.current?.focus());
    });
  };

  const grantApproval = () => {
    if (!context?.approval_request) return;
    const request: ShiftApprovalRequest = context.approval_request;
    void mutate("grant-approval", "Dana Cole approval", (signal) =>
      humanApi.grantApproval(
        {
          operation_id: createOperationId("grant-approval"),
          expected_world_revision: context.world_revision,
          expected_plan_revision: context.plan_revision,
          request_id: request.id,
          plan_digest: request.plan_digest,
          ...noteField(note),
        },
        { signal },
      ),
    ).then((succeeded) => {
      if (!succeeded) return;
      setView("briefing");
    });
  };

  const undo = () => {
    if (!context?.latest_reversible_change) return;
    void mutate("undo", "Compensating plan revision", (signal) =>
      humanApi.undoLastPlanChange(
        {
          operation_id: createOperationId("undo-plan"),
          expected_world_revision: context.world_revision,
          expected_plan_revision: context.plan_revision,
          target_change_id: context.latest_reversible_change?.activity_id ?? "",
          reason: "Dana Cole restored the prior plan as a new append-only revision.",
        },
        { signal },
      ),
    );
  };

  const reset = () => {
    if (!context) return;
    void mutate("reset", "Cedar Point scenario reset", (signal) =>
      humanApi.reset(
        {
          operation_id: createOperationId("reset-room"),
          expected_world_revision: context.world_revision,
          expected_plan_revision: context.plan_revision,
        },
        { signal },
      ),
    ).then((succeeded) => {
      if (!succeeded) return;
      setStaleIntent(null);
      setBriefing(null);
      setNote("");
      setView("rehearsal");
    });
  };

  const copyRoom = () => {
    void navigator.clipboard.writeText(window.location.href).then(
      () => {
        setCopied(true);
        setAnnouncement("Capability room link copied.");
        window.setTimeout(() => setCopied(false), 2_000);
      },
      () => setAnnouncement("The room link could not be copied in this browser."),
    );
  };

  const retry = () => {
    const controller = new AbortController();
    setLoading(true);
    void readContext(controller.signal, true);
  };

  const currentBriefing =
    context?.approval &&
    briefing?.fingerprint.world_revision === context.world_revision &&
    briefing.fingerprint.plan_revision === context.plan_revision &&
    briefing.fingerprint.plan_digest === context.plan_digest
      ? briefing
      : null;
  const currentBriefingError =
    approvedFingerprint !== null && briefingError?.fingerprint === approvedFingerprint
      ? briefingError.failure
      : null;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#workspace-main">
        Skip to shift workspace
      </a>
      <Header
        view={view}
        setView={setView}
        connection={connection}
        reset={reset}
        pending={pending}
      />
      <p className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>

      <main id="workspace-main" tabIndex={-1} aria-busy={loading}>
        {loading && !context ? (
          <section className="loading-state" aria-labelledby="loading-title">
            <span className="loading-mark" aria-hidden="true" />
            <p className="eyebrow">Capability room {roomId}</p>
            <h1 id="loading-title">Loading authoritative shift context</h1>
            <p>Connecting the room, decision gates, activity ledger, and browser agent tools.</p>
          </section>
        ) : !context ? (
          <section className="error-state" role="alert">
            <p className="eyebrow">Room unavailable</p>
            <h1>The authoritative context could not be loaded</h1>
            <p>
              {typeof loadError?.error.message === "string"
                ? loadError.error.message
                : (loadError?.error.code ?? "Unknown room error")}
            </p>
            <button type="button" className="button button--primary" onClick={retry}>
              Retry room connection
            </button>
          </section>
        ) : (
          <>
            <ContextHeader context={context} />
            <FacilityStatus context={context} />

            {actionError && actionError.error.code !== "plan_stale" ? (
              <section className="inline-error" role="alert">
                <strong>{actionError.error.code.replaceAll("_", " ")}</strong>
                <span>
                  {String(actionError.error.message ?? "The server rejected this action.")}
                </span>
              </section>
            ) : null}

            {view === "rehearsal" ? (
              <RehearsalView
                context={context}
                pending={pending}
                actionError={actionError}
                staleIntent={staleIntent}
                note={note}
                setNote={setNote}
                runBaseline={runBaseline}
                resolveForklift={resolveForklift}
                verifyKit={verifyKit}
                requestReview={requestReview}
                closeDock={closeDock}
                attemptStaleApproval={attemptStaleApproval}
                reconcile={reconcile}
                grantApproval={grantApproval}
                undo={undo}
                rehearsalButtonRef={rehearsalButtonRef}
                gateRef={gateRef}
              />
            ) : view === "briefing" ? (
              <BriefingView
                context={context}
                briefing={currentBriefing}
                briefingError={currentBriefingError}
                briefingRef={briefingRef}
              />
            ) : (
              <ActivityView
                context={context}
                roomId={roomId}
                webMcp={webMcp}
                copyRoom={copyRoom}
                copied={copied}
              />
            )}
          </>
        )}
      </main>

      <footer>
        <span>Shiftscape · revision-safe shift planning</span>
        <span>Revision-safe planning and rehearsal · never operational actuation.</span>
      </footer>
    </div>
  );
}
