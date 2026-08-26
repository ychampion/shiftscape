import type { JsonValue } from "../webmcp/contracts.js";

export interface ShiftActor {
  readonly id: string;
  readonly name: string;
  readonly kind: "human" | "agent" | "system";
}

export interface ShiftTimeWindow {
  readonly start_at: string;
  readonly end_at: string;
}

export interface ShiftPerson {
  readonly id: string;
  readonly name: string;
  readonly skills: readonly string[];
  readonly availability: readonly ShiftTimeWindow[];
}

export interface ShiftAsset {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly availability: readonly ShiftTimeWindow[];
}

export interface ShiftZone {
  readonly id: string;
  readonly name: string;
  readonly capacity: number;
  readonly closed: boolean;
  readonly reachable: boolean;
}

export interface ShiftDemand {
  readonly id: string;
  readonly description: string;
  readonly quantity: number;
  readonly destination_zone_id: string;
  readonly deadline: string;
}

export interface ShiftWorldSnapshot {
  readonly shift: {
    readonly id: string;
    readonly name: string;
    readonly site_name: string;
    readonly timezone: string;
    readonly start_at: string;
    readonly end_at: string;
    readonly people: readonly ShiftPerson[];
    readonly assets: readonly ShiftAsset[];
    readonly zones: readonly ShiftZone[];
    readonly demands: readonly ShiftDemand[];
  };
  readonly operational_notes: readonly string[];
}

export interface ShiftWorldRevision {
  readonly revision: number;
  readonly snapshot: ShiftWorldSnapshot;
  readonly created_at: string;
  readonly created_by: ShiftActor;
  readonly reason: string;
}

export interface ShiftAssumptionEvidence {
  readonly id: string;
  readonly summary: string;
  readonly source_uri?: string;
  readonly attached_at: string;
  readonly attached_by: ShiftActor;
}

export interface ShiftAssumptionVerification {
  readonly verified_at: string;
  readonly verified_by: ShiftActor & { readonly kind: "human" };
  readonly evidence: string;
}

interface ShiftAssumptionBase {
  readonly id: string;
  readonly text: string;
  readonly critical: boolean;
  readonly evidence: readonly ShiftAssumptionEvidence[];
}

export type ShiftAssumption =
  | (ShiftAssumptionBase & { readonly status: "unverified" })
  | (ShiftAssumptionBase & {
      readonly status: "verified";
      readonly verification: ShiftAssumptionVerification;
    });

export type ShiftCheckpoint =
  | {
      readonly id: string;
      readonly label: string;
      readonly status: "pending";
    }
  | {
      readonly id: string;
      readonly label: string;
      readonly status: "completed";
      readonly completed_at: string;
      readonly completed_by: ShiftActor & { readonly kind: "human" };
      readonly evidence: string;
    };

export interface ShiftPlanTask {
  readonly id: string;
  readonly title: string;
  readonly start_at: string;
  readonly end_at: string;
  readonly zone_id?: string;
  readonly assignee_ids: readonly string[];
  readonly asset_ids: readonly string[];
  readonly required_skills: readonly string[];
  readonly required_checkpoint_ids: readonly string[];
  readonly depends_on_task_ids: readonly string[];
  readonly demand_id?: string;
  readonly quantity?: number;
}

export interface ShiftPlanSnapshot {
  readonly id: string;
  readonly title: string;
  readonly objective: string;
  readonly tasks: readonly ShiftPlanTask[];
  readonly assumptions: readonly ShiftAssumption[];
  readonly checkpoints: readonly ShiftCheckpoint[];
}

export interface ShiftPlanRevision {
  readonly revision: number;
  readonly world_revision: number;
  readonly snapshot: ShiftPlanSnapshot;
  readonly created_at: string;
  readonly created_by: ShiftActor;
  readonly reason: string;
}

export type ShiftConflictCode =
  | "duplicate_person_booking"
  | "duplicate_asset_booking"
  | "closed_zone"
  | "unreachable_zone"
  | "zone_capacity_exceeded"
  | "dependency_timing"
  | "missing_required_skill"
  | "missing_required_checkpoint"
  | "deadline_breach"
  | "demand_under_allocated"
  | "demand_over_allocated"
  | "unverified_critical_assumption"
  | "invalid_reference"
  | "person_unavailable"
  | "asset_unavailable";

export interface ShiftConflict {
  readonly id: string;
  readonly code: ShiftConflictCode;
  readonly severity: "blocking";
  readonly message: string;
  readonly task_ids: readonly string[];
  readonly resource_ids: readonly string[];
}

export type ShiftSimulationDisruption =
  | {
      readonly type: "task_delay";
      readonly task_id: string;
      readonly delay_minutes: number;
    }
  | {
      readonly type: "zone_closure";
      readonly zone_id: string;
      readonly at_minute: number;
    };

export interface ShiftSimulationScenario {
  readonly id: string;
  readonly name: string;
  readonly disruptions: readonly ShiftSimulationDisruption[];
}

export interface RehearsalPolicy {
  readonly id: string;
  readonly version: number;
  readonly scenario: ShiftSimulationScenario;
  readonly seed: number;
}

export interface RehearsalMetrics {
  readonly task_count: number;
  readonly completed_tasks: number;
  readonly blocked_tasks: number;
  readonly late_minutes: number;
  readonly deadline_breaches: number;
  readonly blocking_conflicts: number;
}

export interface RehearsalTraceEntry {
  readonly task_id: string;
  readonly status: "completed" | "blocked";
  readonly start_minute: number;
  readonly end_minute: number;
  readonly blockers: readonly string[];
  readonly note: string;
}

export interface RehearsalArtifact {
  readonly id: string;
  readonly run_id: string;
  readonly result_digest: string;
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly scenario: ShiftSimulationScenario;
  readonly seed: number;
  readonly actor: ShiftActor;
  readonly occurred_at: string;
  readonly rehearsal_policy_id: string;
  readonly rehearsal_policy_version: number;
  readonly baseline_eligible: boolean;
  readonly metrics: RehearsalMetrics;
  readonly trace: readonly RehearsalTraceEntry[];
  readonly global_blockers: readonly ShiftConflict[];
}

export interface ShiftApprovalRequest {
  readonly id: string;
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly plan_digest: string;
  readonly rehearsal_artifact_id: string;
  readonly requested_at: string;
  readonly requested_by: ShiftActor;
  readonly note: string;
}

export interface ShiftApprovalArtifact {
  readonly id: string;
  readonly request_id: string;
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly plan_digest: string;
  readonly rehearsal_artifact_id: string;
  readonly approved_at: string;
  readonly approved_by: ShiftActor & { readonly kind: "human" };
  readonly note: string;
}

export interface ShiftReversibleChange {
  readonly kind: "plan";
  readonly from_revision: number;
  readonly to_revision: number;
  readonly label: string;
}

export type ShiftLifecycleSubject =
  | {
      readonly kind: "assumption_evidence";
      readonly assumption_id: string;
      readonly evidence_id: string;
    }
  | {
      readonly kind: "assumption_verification";
      readonly assumption_id: string;
    }
  | {
      readonly kind: "checkpoint_completion";
      readonly checkpoint_id: string;
    };

export interface ShiftLatestReversibleChange {
  readonly activity_id: string;
  readonly label: string;
  readonly from_revision: number;
  readonly to_revision: number;
  readonly agent_undo_allowed: boolean;
}

export interface ShiftUndoResult {
  readonly activity_id: string;
  readonly label: string;
  readonly kind: "plan";
  readonly restored_as_revision: number;
}

export interface RoomResetResult {
  readonly reset: true;
}

export type ShiftActivityType =
  | "engine_initialized"
  | "world_changed"
  | "plan_revised"
  | "assumption_evidence_attached"
  | "assumption_verified"
  | "checkpoint_completed"
  | "rehearsal_recorded"
  | "approval_requested"
  | "plan_approved"
  | "undo_applied";

export interface ShiftActivityEntry {
  readonly id: string;
  readonly sequence: number;
  readonly occurred_at: string;
  readonly actor: ShiftActor;
  readonly type: ShiftActivityType;
  readonly summary: string;
  readonly world_revision: number;
  readonly plan_revision?: number;
  readonly rehearsal_artifact_id?: string;
  readonly reversible_change?: ShiftReversibleChange;
  readonly compensates_activity_id?: string;
  readonly lifecycle_subject?: ShiftLifecycleSubject;
}

export interface ShiftPlanAssessment {
  readonly status: "stale" | "blocked" | "rehearsal_required" | "ready" | "approved";
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly plan_world_revision: number;
  readonly conflicts: readonly ShiftConflict[];
  readonly rehearsal_failure_reason?: "missing" | "rejected";
  readonly rehearsal?: RehearsalArtifact;
  readonly approval?: ShiftApprovalArtifact;
}

export interface ShiftProtectedTaskObligation {
  readonly task_id: string;
  readonly baseline_title: string;
  readonly reasons: readonly ("safety" | "demand" | "dependency")[];
  readonly minimum_duration_minutes: number;
  readonly minimum_quantity?: number;
  readonly allowed_zone_ids: readonly string[];
  readonly colocated_with_task_ids: readonly string[];
  readonly required_asset_kinds: readonly string[];
  readonly required_skills: readonly string[];
  readonly required_checkpoint_ids: readonly string[];
  readonly depends_on_task_ids: readonly string[];
  readonly requires_zone: boolean;
  readonly requires_assignee: boolean;
}

export interface ShiftBriefingAssignment {
  readonly task_id: string;
  readonly text: string;
}

export interface ShiftApprovedBriefing {
  readonly title: string;
  readonly fingerprint: {
    readonly world_revision: number;
    readonly plan_revision: number;
    readonly plan_digest: string;
  };
  readonly shift_window: string;
  readonly objective: string;
  readonly assignments: readonly ShiftBriefingAssignment[];
  readonly verified_assumptions: readonly string[];
  readonly approval: string;
  readonly rendered_text: string;
}

export interface RoomContextHead {
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly plan_world_revision: number;
  readonly assessment_status: ShiftPlanAssessment["status"];
}

export interface RoomContext {
  readonly ok: true;
  readonly room_id: string;
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly plan_world_revision: number;
  readonly plan_digest: string;
  readonly assessment: ShiftPlanAssessment;
  readonly rehearsal_policy: RehearsalPolicy;
  readonly world?: ShiftWorldRevision;
  readonly world_unchanged?: true;
  readonly plan?: ShiftPlanRevision;
  readonly protected_task_obligations?: readonly ShiftProtectedTaskObligation[];
  readonly assumptions?: readonly ShiftAssumption[];
  readonly latest_reversible_change?: ShiftLatestReversibleChange;
  readonly latest_rehearsal_artifact?: RehearsalArtifact;
  readonly approval_request?: ShiftApprovalRequest;
  readonly approval?: ShiftApprovalArtifact;
  readonly activity?: readonly ShiftActivityEntry[];
}

export interface ShiftApiErrorBody {
  readonly code: string;
  readonly [key: string]: JsonValue;
}

export interface ShiftApiFailure {
  readonly ok: false;
  readonly operation_id?: string;
  readonly error: ShiftApiErrorBody;
  readonly context?: RoomContextHead;
}

export interface ShiftApiSuccess<TResult> {
  readonly ok: true;
  readonly operation_id: string;
  readonly result: TResult;
  readonly context: RoomContext;
}

export type ShiftApiResponse<TResult> = ShiftApiSuccess<TResult> | ShiftApiFailure;
export type RoomContextResponse = RoomContext | ShiftApiFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && !Array.isArray(value) && typeof value === "object";
}

function isPositiveRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function isShiftApiFailure(value: unknown): value is ShiftApiFailure {
  if (!isRecord(value) || value.ok !== false || !isRecord(value.error)) return false;
  return typeof value.error.code === "string";
}

export function isRoomContext(value: unknown): value is RoomContext {
  if (!isRecord(value) || value.ok !== true) return false;
  if (
    typeof value.room_id !== "string" ||
    !isPositiveRevision(value.world_revision) ||
    !isPositiveRevision(value.plan_revision) ||
    !isPositiveRevision(value.plan_world_revision) ||
    typeof value.plan_digest !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.plan_digest) ||
    !isRecord(value.assessment) ||
    !isRecord(value.rehearsal_policy)
  ) {
    return false;
  }

  return (
    typeof value.assessment.status === "string" &&
    Array.isArray(value.assessment.conflicts) &&
    typeof value.rehearsal_policy.id === "string" &&
    isPositiveRevision(value.rehearsal_policy.version) &&
    isRecord(value.rehearsal_policy.scenario) &&
    typeof value.rehearsal_policy.seed === "number"
  );
}

export function isRoomContextResponse(value: unknown): value is RoomContextResponse {
  return isRoomContext(value) || isShiftApiFailure(value);
}

export function isShiftApiResponse<TResult = unknown>(
  value: unknown,
): value is ShiftApiResponse<TResult> {
  if (isShiftApiFailure(value)) return true;
  return (
    isRecord(value) &&
    value.ok === true &&
    typeof value.operation_id === "string" &&
    "result" in value &&
    isRoomContext(value.context)
  );
}

export class ShiftApiResponseError extends Error {
  readonly failure: ShiftApiFailure;

  constructor(failure: ShiftApiFailure) {
    super(`Shift API request failed: ${failure.error.code}`);
    this.name = "ShiftApiResponseError";
    this.failure = failure;
  }
}

export function unwrapShiftApiResponse<TResult>(response: ShiftApiResponse<TResult>): TResult {
  if (!response.ok) throw new ShiftApiResponseError(response);
  return response.result;
}

export function unwrapRoomContext(response: RoomContextResponse): RoomContext {
  if (!response.ok) throw new ShiftApiResponseError(response);
  return response;
}
