import type {
  FieldQuestion,
  PlanApproval,
  ProposalRecord,
  RehearsalArtifact,
  RobustnessArtifact,
  ReviewRequest,
  RoomContext,
  RoomResult,
  ShiftBriefing,
  SiteRoomState,
  UndoReceipt,
  WorldRevisionRecord,
} from "../src/room/contracts.js";
import type {
  CompiledSiteRoute,
  MovementGraphNode,
  PointMm,
  ProposalUncertainty,
  SimulationEvent,
  SimulationMetrics,
  SiteWorld,
  WorldChange,
  WorldEvent,
} from "../src/spatial/index.js";
import {
  distanceMm,
  inspectMovementGraphEdge,
  pointInPolygon,
  polygonCentroid,
} from "../src/spatial/index.js";
import { groupHazardEpisodes, type HazardEpisode } from "../src/spatial/hazard-episodes.js";
import type { SiteJsonValue, SiteToolResult } from "../src/webmcp/site-contracts.js";
import { SITE_TOOL_OUTPUT_BUDGET_CHARS } from "../src/webmcp/site-contracts.js";
import type {
  SiteContextHead,
  SiteFullContext,
  SiteRoomContextSource,
  SiteRoomStateSource,
} from "../src/api/site-contracts.js";
import type {
  AskFieldQuestionBody,
  CreatePourProposalBody,
  HumanAnswerFieldQuestionBody,
  HumanApprovePlanBody,
  HumanExactUndoBody,
  HumanLockedWorldEventBody,
  FocusRehearsalEventQuery,
  InspectMovementGraphQuery,
  ReadShiftBriefingQuery,
  RequestPlanReviewBody,
  RevisePourProposalBody,
  RunPourRehearsalBody,
  RunRobustnessRehearsalBody,
  SitePageContext,
  UndoAgentChangeBody,
} from "./site-room-schemas.js";

export interface PourMovementDecision {
  readonly truckId: string;
  readonly edgeIds: readonly string[];
  readonly scheduledArrivalSecond: number;
}

export interface ProposalUncertaintyDecision {
  readonly targetId: string;
  readonly summary: string;
  readonly confidence: "low" | "medium" | "high";
}

export interface CreateProposalCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly title: string;
  readonly reason: string;
  readonly movements: readonly PourMovementDecision[];
  readonly rationale: readonly string[];
  readonly uncertainties: readonly ProposalUncertaintyDecision[];
}

export type ProposalChangeDecision =
  | Readonly<{ kind: "schedule_truck"; movement: PourMovementDecision }>
  | Readonly<{ kind: "reschedule_truck"; truckId: string; scheduledArrivalSecond: number }>
  | Readonly<{ kind: "reroute_truck"; truckId: string; edgeIds: readonly string[] }>
  | Readonly<{ kind: "remove_truck"; truckId: string }>;

export interface ReviseProposalCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly proposalId: string;
  readonly expectedProposalRevision: number;
  readonly reason: string;
  readonly changes: readonly ProposalChangeDecision[];
}

export interface RunRehearsalCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly target: "baseline" | "candidate";
  readonly proposalId?: string;
  readonly expectedProposalRevision?: number;
}

export interface RunRobustnessCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly proposalId: string;
  readonly expectedProposalRevision: number;
  readonly profile: "operational-v1";
}

export interface AskFieldQuestionCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly questionKind: "ground_condition" | "gate_availability";
  readonly targetId: string;
  readonly question: string;
}

export interface AnswerFieldQuestionCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly questionId: string;
  readonly answer:
    | {
        readonly kind: "ground_condition";
        readonly condition:
          "paved" | "compacted" | "firm" | "gravel" | "soft" | "waterlogged" | "unstable";
        readonly vehicleAccess: "open" | "closed";
        readonly note: string;
      }
    | {
        readonly kind: "gate_availability";
        readonly state: "open" | "closed";
        readonly note: string;
      };
}

export interface RequestReviewCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly proposalId: string;
  readonly expectedProposalRevision: number;
  readonly rehearsalId: string;
  readonly note: string;
}

export interface ReadBriefingCommand {
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly format: "structured" | "text";
}

export interface UndoAgentChangeCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly proposalId: string;
  readonly targetActivityId: string;
  readonly reason: string;
}

export interface ApplyHumanWorldEventCommand {
  readonly operationId: string;
  readonly expectedPlanRevision: number;
  readonly event: WorldEvent;
}

export interface GrantApprovalCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly requestId: string;
  readonly note: string;
}

export interface HumanUndoCommand {
  readonly operationId: string;
  readonly expectedWorldRevision: number;
  readonly expectedPlanRevision: number;
  readonly targetActivityId: string;
  readonly reason: string;
}

/**
 * Narrow application seam for binding transport handlers to SiteRoomEngine.
 * The transport maps naming and serialisation only; the implementation retains
 * all authority, reference, freshness, simulation, approval, and undo policy.
 */
export interface SiteRoomCommandPort {
  getContext(actorId: string): RoomResult<RoomContext>;
  createProposal(command: unknown): Promise<RoomResult<ProposalRecord>>;
  reviseProposal(command: unknown): Promise<RoomResult<ProposalRecord>>;
  runRehearsal(command: unknown): Promise<RoomResult<RehearsalArtifact>>;
  runRobustness(command: unknown): Promise<RoomResult<RobustnessArtifact>>;
  askFieldQuestion(command: unknown): Promise<RoomResult<FieldQuestion>>;
  answerFieldQuestion(command: unknown): Promise<RoomResult<FieldQuestion>>;
  applyWorldEvent(command: unknown): Promise<RoomResult<WorldRevisionRecord>>;
  requestReview(command: unknown): Promise<RoomResult<ReviewRequest>>;
  grantApproval(command: unknown): Promise<RoomResult<PlanApproval>>;
  generateBriefing(command: unknown): Promise<RoomResult<ShiftBriefing>>;
  undoLatest(command: unknown): Promise<RoomResult<UndoReceipt>>;
  exportState(): SiteRoomState;
}

function mapMovement(movement: CreatePourProposalBody["movements"][number]): PourMovementDecision {
  return {
    truckId: movement.truck_id,
    edgeIds: movement.edge_ids,
    scheduledArrivalSecond: movement.scheduled_arrival_second,
  };
}

export function mapCreateProposal(body: CreatePourProposalBody): CreateProposalCommand {
  return {
    operationId: body.operation_id,
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    title: body.title,
    reason: body.reason,
    movements: body.movements.map(mapMovement),
    rationale: body.rationale,
    uncertainties: body.uncertainties.map((uncertainty) => ({
      targetId: uncertainty.target_id,
      summary: uncertainty.summary,
      confidence: uncertainty.confidence,
    })),
  };
}

export function mapReviseProposal(body: RevisePourProposalBody): ReviseProposalCommand {
  return {
    operationId: body.operation_id,
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    proposalId: body.proposal_id,
    expectedProposalRevision: body.expected_proposal_revision,
    reason: body.reason,
    changes: body.changes.map((change): ProposalChangeDecision => {
      switch (change.kind) {
        case "schedule_truck":
          return { kind: change.kind, movement: mapMovement(change.movement) };
        case "reschedule_truck":
          return {
            kind: change.kind,
            truckId: change.truck_id,
            scheduledArrivalSecond: change.scheduled_arrival_second,
          };
        case "reroute_truck":
          return { kind: change.kind, truckId: change.truck_id, edgeIds: change.edge_ids };
        case "remove_truck":
          return { kind: change.kind, truckId: change.truck_id };
      }
    }),
  };
}

export function mapRunRehearsal(body: RunPourRehearsalBody): RunRehearsalCommand {
  return {
    operationId: body.operation_id,
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    target: body.target,
    ...(body.proposal_id === undefined ? {} : { proposalId: body.proposal_id }),
    ...(body.expected_proposal_revision === undefined
      ? {}
      : { expectedProposalRevision: body.expected_proposal_revision }),
  };
}

export function mapRunRobustness(body: RunRobustnessRehearsalBody): RunRobustnessCommand {
  return {
    operationId: body.operation_id,
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    proposalId: body.proposal_id,
    expectedProposalRevision: body.expected_proposal_revision,
    profile: body.profile,
  };
}

export function mapAskFieldQuestion(
  context: RoomContext,
  body: AskFieldQuestionBody,
): RoomResult<AskFieldQuestionCommand> {
  if (body.expected_world_revision !== context.world.revision) {
    return {
      ok: false,
      error: {
        code: "revision_conflict",
        resource: "world",
        expected: body.expected_world_revision,
        actual: context.world.revision,
      },
    };
  }
  if (body.expected_plan_revision !== context.plan.revision) {
    return {
      ok: false,
      error: {
        code: "revision_conflict",
        resource: "plan",
        expected: body.expected_plan_revision,
        actual: context.plan.revision,
      },
    };
  }
  const targetId = resolveFieldQuestionTarget(context, body);
  if (targetId === undefined) {
    return {
      ok: false,
      error: {
        code: "validation_failed",
        issues: [
          {
            path: ["page_context", body.target_ref],
            message: `${body.target_ref} does not resolve to one current server-owned ${
              body.question_kind === "ground_condition" ? "ground region" : "gate"
            }.`,
          },
        ],
      },
    };
  }
  return {
    ok: true,
    value: {
      operationId: body.operation_id,
      expectedWorldRevision: body.expected_world_revision,
      expectedPlanRevision: body.expected_plan_revision,
      questionKind: body.question_kind,
      targetId,
      question: body.question,
    },
  };
}

export function mapAnswerFieldQuestion(
  body: HumanAnswerFieldQuestionBody,
): AnswerFieldQuestionCommand {
  return {
    operationId: body.operation_id,
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    questionId: body.question_id,
    answer:
      body.answer.kind === "ground_condition"
        ? {
            kind: body.answer.kind,
            condition: body.answer.condition,
            vehicleAccess: body.answer.vehicle_access,
            note: body.answer.note,
          }
        : {
            kind: body.answer.kind,
            state: body.answer.state,
            note: body.answer.note,
          },
  };
}

export function mapRequestReview(body: RequestPlanReviewBody): RequestReviewCommand {
  return {
    operationId: body.operation_id,
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    proposalId: body.proposal_id,
    expectedProposalRevision: body.expected_proposal_revision,
    rehearsalId: body.rehearsal_id,
    note: body.note ?? "",
  };
}

export function mapReadBriefing(body: ReadShiftBriefingQuery): ReadBriefingCommand {
  return {
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    format: body.format ?? "structured",
  };
}

export function mapUndoAgentChange(body: UndoAgentChangeBody): UndoAgentChangeCommand {
  return {
    operationId: body.operation_id,
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    proposalId: body.proposal_id,
    targetActivityId: body.target_change_id,
    reason: body.reason,
  };
}

async function operationDigest(operationId: string): Promise<string> {
  const bytes = new TextEncoder().encode(operationId);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function mapHumanWorldEvent(
  body: HumanLockedWorldEventBody,
  actorId: string,
  occurredAt: string,
): Promise<ApplyHumanWorldEventCommand> {
  const digest = await operationDigest(body.operation_id);
  const eventId = `world-event-${digest}`;
  const constraintId = `constraint-${digest}`;
  let summary: string;
  let change: WorldChange;

  switch (body.edit.kind) {
    case "set_gate_state":
      summary = body.edit.reason;
      change = {
        kind: "set_gate_state",
        constraintId,
        gateId: body.edit.gate_id,
        state: body.edit.state,
      };
      break;
    case "keep_sidewalk_open":
      summary = body.edit.reason;
      change = {
        kind: "lock_zone_access",
        constraintId,
        zoneId: body.edit.zone_id,
        access: "open",
        prohibitedFor: "vehicles",
      };
      break;
    case "move_barrier":
      summary = body.edit.reason;
      change = {
        kind: "move_barrier",
        constraintId,
        barrierId: body.edit.barrier_id,
        path: {
          id: `barrier-path-${digest}`,
          points: body.edit.path.points,
        },
      };
      break;
    case "add_no_truck_note":
      summary = body.edit.reason;
      change = {
        kind: "add_no_truck_note",
        constraintId,
        noteId: `site-note-${digest}`,
        text: body.edit.text,
        position: body.edit.position_mm,
        area: {
          id: `no-truck-${digest}`,
          points: body.edit.area.points,
        },
      };
      break;
  }

  return {
    operationId: body.operation_id,
    expectedPlanRevision: body.expected_plan_revision,
    event: {
      id: eventId,
      expectedWorldRevision: body.expected_world_revision,
      actorId,
      occurredAt,
      summary,
      changes: [change],
    },
  };
}

export function mapGrantApproval(body: HumanApprovePlanBody): GrantApprovalCommand {
  return {
    operationId: body.operation_id,
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    requestId: body.request_id,
    note: body.note ?? "",
  };
}

export function mapHumanUndo(body: HumanExactUndoBody): HumanUndoCommand {
  return {
    operationId: body.operation_id,
    expectedWorldRevision: body.expected_world_revision,
    expectedPlanRevision: body.expected_plan_revision,
    targetActivityId: body.target_activity_id,
    reason: body.reason,
  };
}

function snakeKey(key: string): string {
  return key.replace(/([A-Z])/g, "_$1").toLowerCase();
}

export function toSiteWireValue(value: unknown): SiteJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(toSiteWireValue);
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .map(([key, child]) => [snakeKey(key), toSiteWireValue(child)]),
    );
  }
  throw new TypeError(`Value of type ${typeof value} is not JSON serialisable.`);
}

function wireObject(value: object): { readonly [key: string]: SiteJsonValue } {
  const converted = toSiteWireValue(value);
  if (converted !== null && !Array.isArray(converted) && typeof converted === "object") {
    return converted as { readonly [key: string]: SiteJsonValue };
  }
  throw new TypeError("Expected a JSON object projection.");
}

function asSiteToolResult(value: Record<string, SiteJsonValue>): SiteToolResult {
  if (
    typeof value.ok !== "boolean" ||
    typeof value.status !== "string" ||
    typeof value.summary !== "string"
  ) {
    throw new TypeError("Site tool projection requires ok, status, and summary fields.");
  }
  return value as SiteToolResult;
}

export function projectSiteContextHead(context: SiteRoomContextSource): SiteContextHead {
  const freshness = context.proposalFreshness;
  return {
    site_digest: context.siteDigest,
    world_revision: context.world.revision,
    plan_revision: context.plan.revision,
    plan_world_revision: context.plan.worldRevision,
    ...(context.activeProposal === undefined
      ? {}
      : { proposal_revision: context.activeProposal.proposal.plan.revision }),
    proposal_fresh: freshness?.fresh ?? context.plan.worldRevision === context.world.revision,
    approved: context.currentApproval !== undefined,
  };
}

export function projectFullSiteContext(
  context: SiteRoomContextSource,
  state?: SiteRoomStateSource,
): SiteFullContext {
  const head = projectSiteContextHead(context);
  const latestBriefing = [...(state?.briefings ?? [])]
    .reverse()
    .find(
      (briefing) =>
        briefing.worldRevision === context.world.revision &&
        briefing.planRevision === context.plan.revision,
    );
  return {
    ...head,
    world: wireObject(context.world) as SiteFullContext["world"],
    plan: wireObject(context.plan) as SiteFullContext["plan"],
    ...(context.activeProposal === undefined
      ? {}
      : {
          active_proposal: wireObject(context.activeProposal) as NonNullable<
            SiteFullContext["active_proposal"]
          >,
        }),
    ...(context.proposalFreshness === undefined
      ? {}
      : {
          proposal_freshness: wireObject(context.proposalFreshness) as NonNullable<
            SiteFullContext["proposal_freshness"]
          >,
        }),
    ...(context.latestRehearsal === undefined
      ? {}
      : {
          latest_rehearsal: wireObject(context.latestRehearsal) as NonNullable<
            SiteFullContext["latest_rehearsal"]
          >,
        }),
    ...(context.baselinePlan === undefined
      ? {}
      : {
          baseline_plan: wireObject(context.baselinePlan) as NonNullable<
            SiteFullContext["baseline_plan"]
          >,
        }),
    ...(context.baselineRehearsal === undefined
      ? {}
      : {
          baseline_rehearsal: wireObject(context.baselineRehearsal) as NonNullable<
            SiteFullContext["baseline_rehearsal"]
          >,
        }),
    ...(context.candidateRehearsal === undefined
      ? {}
      : {
          candidate_rehearsal: wireObject(context.candidateRehearsal) as NonNullable<
            SiteFullContext["candidate_rehearsal"]
          >,
        }),
    ...(context.currentRobustness === undefined
      ? {}
      : {
          current_robustness: wireObject(context.currentRobustness) as NonNullable<
            SiteFullContext["current_robustness"]
          >,
        }),
    field_questions: context.fieldQuestions.map(
      (question) => wireObject(question) as SiteFullContext["field_questions"][number],
    ),
    ...(context.pendingFieldQuestion === undefined
      ? {}
      : {
          pending_field_question: wireObject(context.pendingFieldQuestion) as NonNullable<
            SiteFullContext["pending_field_question"]
          >,
        }),
    ...(context.currentReviewRequest === undefined
      ? {}
      : {
          current_review_request: wireObject(context.currentReviewRequest) as NonNullable<
            SiteFullContext["current_review_request"]
          >,
        }),
    ...(context.currentApproval === undefined
      ? {}
      : {
          current_approval: wireObject(context.currentApproval) as NonNullable<
            SiteFullContext["current_approval"]
          >,
        }),
    ...(context.latestReversibleChange === undefined
      ? {}
      : {
          latest_reversible_change: wireObject(context.latestReversibleChange) as NonNullable<
            SiteFullContext["latest_reversible_change"]
          >,
        }),
    ...(latestBriefing === undefined
      ? {}
      : {
          latest_briefing: wireObject(latestBriefing) as NonNullable<
            SiteFullContext["latest_briefing"]
          >,
        }),
    locked_constraint_count: context.lockedConstraintCount,
    activity: (state?.activity ?? []).map(
      (entry) => wireObject(entry) as SiteFullContext["activity"][number],
    ),
  };
}

function compactUncertainty(uncertainty: ProposalUncertainty): SiteJsonValue {
  return {
    id: uncertainty.id,
    target_id: uncertainty.targetId,
    message: uncertainty.message,
    confidence: uncertainty.confidence,
    position_mm: toSiteWireValue(uncertainty.position),
  };
}

function compactFieldQuestion(question: FieldQuestion): { readonly [key: string]: SiteJsonValue } {
  return {
    id: question.id,
    kind: question.kind,
    status: question.status,
    question: question.question,
    target_id: question.targetId,
    target_name: question.targetName,
    position_mm: toSiteWireValue(question.position),
    allowed_answers: toSiteWireValue(question.allowedAnswers),
    world_revision: question.worldRevision,
    plan_revision: question.planRevision,
    ...(question.answer === undefined
      ? {}
      : {
          answer: {
            kind: question.answer.value.kind,
            world_revision: question.answer.worldRevision,
            world_event_id: question.answer.worldEventId,
            ...(question.answer.value.kind === "ground_condition"
              ? {
                  condition: question.answer.value.condition,
                  vehicle_access: question.answer.value.vehicleAccess,
                }
              : { state: question.answer.value.state }),
          },
        }),
  };
}

export function projectCompactRobustnessEvidence(artifact: RobustnessArtifact): {
  readonly [key: string]: SiteJsonValue;
} {
  const report = artifact.report;
  const worst = report.worstScenario;
  return {
    id: artifact.id,
    proposal_id: artifact.proposalId,
    profile: report.profile,
    robust: report.robust,
    nominal_passed: report.nominalSummary.passed,
    passed_scenario_count: report.passedScenarioCount,
    scenario_count: report.scenarioCount,
    worst_scenario: {
      id: worst.id,
      label: worst.label,
      passed: worst.passed,
      failure_codes: worst.failureCodes,
      hazard_episode_count: worst.hazardEpisodeCount,
      critical_hazard_episode_count: worst.criticalHazardEpisodeCount,
      metrics: {
        blockage_seconds: worst.metrics.blockageDurationSeconds,
        queue_seconds: worst.metrics.totalQueueSeconds,
        worker_proximity_events: worst.metrics.workerVehicleProximityEvents,
        crane_violations: worst.metrics.craneZoneViolations,
        vehicle_overlap_events: worst.metrics.vehicleOverlapEvents,
        completed_trucks: worst.metrics.completedTruckCount,
        delivered_cubic_yards: worst.metrics.deliveredConcreteVolumeCubicYards,
      },
    },
  };
}

function compactEvent(event: SimulationEvent): SiteJsonValue {
  return {
    id: event.id,
    kind: event.kind,
    severity: event.severity,
    start_second: event.startSecond,
    duration_seconds: event.durationSeconds,
    focus: toSiteWireValue(event.focus),
  };
}

function compactMetrics(metrics: RehearsalArtifact["report"]["metrics"]): SiteJsonValue {
  return {
    conflicts: metrics.conflictCount,
    critical_conflicts: metrics.criticalConflictCount,
    blocking_conflicts: metrics.blockingConflictCount,
    blockage_seconds: metrics.blockageDurationSeconds,
    reversing: metrics.reversingCount,
    queue_seconds: metrics.totalQueueSeconds,
    gate_queue_seconds: metrics.totalGateQueueSeconds,
    service_queue_seconds: metrics.totalServiceQueueSeconds,
    maximum_queue_length: metrics.maximumQueueLength,
    worker_proximity_events: metrics.workerVehicleProximityEvents,
    crane_violations: metrics.craneZoneViolations,
    vehicle_overlap_events: metrics.vehicleOverlapEvents,
    average_turnaround_seconds: metrics.averageTruckTurnaroundSeconds,
    pour_idle_seconds: metrics.pourIdleSeconds,
    last_unload_complete_second: metrics.lastUnloadCompleteSecond,
    completed_trucks: metrics.completedTruckCount,
    delivered_cubic_yards: metrics.deliveredConcreteVolumeCubicYards,
  };
}

function compactMetricDelta(
  baseline: SimulationMetrics,
  candidate: SimulationMetrics,
): SiteJsonValue {
  return {
    conflicts: candidate.conflictCount - baseline.conflictCount,
    critical_conflicts: candidate.criticalConflictCount - baseline.criticalConflictCount,
    blockage_seconds: candidate.blockageDurationSeconds - baseline.blockageDurationSeconds,
    reversing: candidate.reversingCount - baseline.reversingCount,
    queue_seconds: candidate.totalQueueSeconds - baseline.totalQueueSeconds,
    worker_proximity_events:
      candidate.workerVehicleProximityEvents - baseline.workerVehicleProximityEvents,
    crane_violations: candidate.craneZoneViolations - baseline.craneZoneViolations,
    vehicle_overlap_events: candidate.vehicleOverlapEvents - baseline.vehicleOverlapEvents,
    average_turnaround_seconds:
      candidate.averageTruckTurnaroundSeconds - baseline.averageTruckTurnaroundSeconds,
  };
}

function contextSection(
  context: RoomContext,
  state: SiteRoomState | undefined,
  section: string,
): SiteJsonValue {
  const world = context.world.snapshot;
  switch (section) {
    case "activity":
      return (state?.activity.slice(-4) ?? []).map((entry) => ({
        id: entry.id,
        type: entry.type,
        summary: entry.summary,
        world_revision: entry.worldRevision,
        plan_revision: entry.planRevision,
      }));
    case "constraints":
      return world.lockedConstraints.slice(0, 12).map((constraint) => toSiteWireValue(constraint));
    case "plan":
      return {
        id: context.plan.snapshot.id,
        title: context.plan.snapshot.title,
        composed_routes: context.plan.snapshot.composedRoutes.slice(0, 8).map((route) => ({
          id: route.id,
          name: route.name,
          edge_ids: route.edgeIds,
          entry_gate_id: route.entryGateId,
          exit_gate_id: route.exitGateId,
        })),
        movements: context.plan.snapshot.movements.slice(0, 24).map((movement) => ({
          truck_id: movement.truckId,
          route_id: movement.routeId,
          scheduled_arrival_second: movement.scheduledArrivalSecond,
          service_dwell_seconds: movement.serviceDwellSeconds,
        })),
      };
    case "proposal": {
      const record = context.activeProposal;
      if (record === undefined) return null;
      return {
        id: record.proposal.id,
        title: record.proposal.title,
        base_world_revision: record.proposal.baseWorldRevision,
        base_plan_revision: record.proposal.basePlanRevision,
        proposal_revision: record.proposal.plan.revision,
        affected_object_ids: record.proposal.affectedObjectIds.slice(0, 16),
        uncertainties: record.proposal.uncertainties.slice(0, 6).map(compactUncertainty),
        freshness:
          context.proposalFreshness === undefined
            ? null
            : toSiteWireValue(context.proposalFreshness),
      };
    }
    case "rehearsals": {
      const rehearsal =
        context.candidateRehearsal ?? context.baselineRehearsal ?? context.latestRehearsal;
      if (rehearsal === undefined) {
        return context.currentRobustness === undefined
          ? null
          : { robustness: projectCompactRobustnessEvidence(context.currentRobustness) };
      }
      const baseline = context.baselineRehearsal;
      return {
        id: rehearsal.id,
        proposal_id: rehearsal.proposalId ?? null,
        metrics: compactMetrics(rehearsal.report.metrics),
        ...(baseline === undefined || baseline.id === rehearsal.id
          ? {}
          : {
              vs_baseline: compactMetricDelta(baseline.report.metrics, rehearsal.report.metrics),
            }),
        events: rehearsal.report.events.slice(0, 1).map(compactEvent),
        ...(context.currentRobustness === undefined
          ? {}
          : { robustness: projectCompactRobustnessEvidence(context.currentRobustness) }),
      };
    }
    case "routes":
      return world.routes.slice(0, 16).map((route) => ({
        id: route.id,
        name: route.name,
        entry_gate_id: route.entryGateId,
        exit_gate_id: route.exitGateId,
        nominal_speed_mm_per_second: route.nominalSpeedMmPerSecond,
        reversing_segment_indexes: route.reverseSegmentIndexes,
        points_mm: route.points.map((point) => [point.x, point.z]),
      }));
    case "world":
      return {
        id: world.id,
        name: world.name,
        pour_requirement: toSiteWireValue(world.pourRequirement),
        gates: world.gates.map((gate) => ({ id: gate.id, name: gate.name, state: gate.state })),
        zones: world.zones.map((zone) => ({
          id: zone.id,
          name: zone.name,
          kind: zone.kind,
          access: zone.access,
          ...(zone.heightMm === undefined ? {} : { height_mm: zone.heightMm }),
        })),
        barriers: world.barriers.map((barrier) => ({
          id: barrier.id,
          name: barrier.name,
          movable: barrier.movable,
        })),
        crane_id: world.crane.id,
        truck_ids: world.trucks.map((truck) => truck.id),
        crew_ids: world.crews.map((crew) => crew.crewId),
        note_ids: world.notes.map((note) => note.id),
      };
    default:
      return null;
  }
}

function currentRoutes(context: RoomContext) {
  return [...context.world.snapshot.routes, ...context.plan.snapshot.composedRoutes];
}

function currentEvents(context: RoomContext): readonly SimulationEvent[] {
  const rehearsals = [
    context.candidateRehearsal,
    context.baselineRehearsal,
    context.latestRehearsal,
  ].filter((artifact): artifact is RehearsalArtifact => artifact !== undefined);
  const events = new Map<string, SimulationEvent>();
  for (const rehearsal of rehearsals) {
    for (const event of rehearsal.report.events) events.set(event.id, event);
  }
  return [...events.values()];
}

function currentHazardEpisodes(context: RoomContext): readonly HazardEpisode[] {
  const rehearsals = [
    context.candidateRehearsal,
    context.baselineRehearsal,
    context.latestRehearsal,
  ].filter((artifact): artifact is RehearsalArtifact => artifact !== undefined);
  const episodes = new Map<string, HazardEpisode>();
  for (const rehearsal of rehearsals) {
    for (const episode of groupHazardEpisodes(rehearsal.report.events)) {
      episodes.set(episode.id, episode);
    }
  }
  return [...episodes.values()];
}

function polygonAreaTwice(points: readonly PointMm[]): number {
  return Math.abs(
    points.reduce((sum, point, index) => {
      const next = points[(index + 1) % points.length] as PointMm;
      return sum + point.x * next.z - next.x * point.z;
    }, 0),
  );
}

function groundRegionAtPoint(context: RoomContext, point: PointMm): string | undefined {
  const containing = context.world.snapshot.movementGraph.groundRegions
    .filter((region) => pointInPolygon(point, region.polygon))
    .sort(
      (left, right) =>
        polygonAreaTwice(left.polygon.points) - polygonAreaTwice(right.polygon.points) ||
        left.id.localeCompare(right.id),
    );
  return containing[0]?.id;
}

function directGateIdsForTarget(context: RoomContext, targetId: string): readonly string[] {
  const world = context.world.snapshot;
  if (world.gates.some((gate) => gate.id === targetId)) return [targetId];
  const node = world.movementGraph.nodes.find((candidate) => candidate.id === targetId);
  if (node?.gateId !== undefined) return [node.gateId];
  const route = currentRoutes(context).find((candidate) => candidate.id === targetId);
  if (route !== undefined) return [...new Set([route.entryGateId, route.exitGateId])];
  const movement = context.plan.snapshot.movements.find(
    (candidate) => candidate.truckId === targetId,
  );
  if (movement === undefined) return [];
  const movementRoute = currentRoutes(context).find(
    (candidate) => candidate.id === movement.routeId,
  );
  return movementRoute === undefined
    ? []
    : [...new Set([movementRoute.entryGateId, movementRoute.exitGateId])];
}

function conflictTarget(
  context: RoomContext,
  conflictId: string,
): { readonly entityIds: readonly string[]; readonly focus: PointMm } | undefined {
  const event = currentEvents(context).find((candidate) => candidate.id === conflictId);
  if (event !== undefined) return { entityIds: event.entityIds, focus: event.focus };
  const episode = currentHazardEpisodes(context).find((candidate) => candidate.id === conflictId);
  return episode === undefined ? undefined : { entityIds: episode.entityIds, focus: episode.focus };
}

/**
 * Resolves deictic page state into one canonical field-question target. The
 * model never supplies the resulting gate/ground ID or any coordinates.
 */
export function resolveFieldQuestionTarget(
  context: RoomContext,
  input: Pick<AskFieldQuestionBody, "page_context" | "question_kind" | "target_ref">,
): string | undefined {
  const world = context.world.snapshot;
  if (input.target_ref === "selected_ground_region") {
    if (input.question_kind !== "ground_condition") return undefined;
    const targetId = input.page_context.selected_ground_region_id;
    return targetId !== undefined &&
      world.movementGraph.groundRegions.some((region) => region.id === targetId)
      ? targetId
      : undefined;
  }

  if (input.target_ref === "focused_conflict") {
    const conflictId = input.page_context.focused_conflict_id;
    if (conflictId === undefined) return undefined;
    const conflict = conflictTarget(context, conflictId);
    if (conflict === undefined) return undefined;
    if (input.question_kind === "ground_condition") {
      return groundRegionAtPoint(context, conflict.focus);
    }
    const gateIds = [
      ...new Set(
        conflict.entityIds.flatMap((entityId) => directGateIdsForTarget(context, entityId)),
      ),
    ];
    return gateIds.length === 1 ? gateIds[0] : undefined;
  }

  const selectedId = input.page_context.selection?.id;
  if (selectedId === undefined) return undefined;
  if (input.question_kind === "gate_availability") {
    const gateIds = [...new Set(directGateIdsForTarget(context, selectedId))];
    return gateIds.length === 1 ? gateIds[0] : undefined;
  }
  const exactRegion = world.movementGraph.groundRegions.find(
    (candidate) => candidate.id === selectedId,
  );
  if (exactRegion !== undefined) return exactRegion.id;
  const point = canonicalTargetPoint(context, selectedId);
  return point === undefined ? undefined : groundRegionAtPoint(context, point);
}

function constraintPoint(world: SiteWorld, constraintId: string): PointMm | undefined {
  const constraint = world.lockedConstraints.find((candidate) => candidate.id === constraintId);
  if (constraint === undefined) return undefined;
  switch (constraint.kind) {
    case "gate_state":
      return world.gates.find((gate) => gate.id === constraint.gateId)?.position;
    case "zone_access": {
      const zone = world.zones.find((candidate) => candidate.id === constraint.zoneId);
      return zone === undefined ? undefined : polygonCentroid(zone.polygon);
    }
    case "barrier_position":
      return constraint.requiredPath.points[0];
    case "no_truck_area":
      return polygonCentroid(constraint.area);
    case "ground_condition": {
      const region = world.movementGraph.groundRegions.find(
        (candidate) => candidate.id === constraint.groundRegionId,
      );
      return region === undefined ? undefined : polygonCentroid(region.polygon);
    }
  }
}

function canonicalTargetPoint(context: RoomContext, targetId: string): PointMm | undefined {
  const world = context.world.snapshot;
  if (world.id === targetId) return polygonCentroid(world.bounds);
  const node = world.movementGraph.nodes.find((candidate) => candidate.id === targetId);
  if (node !== undefined) return node.point;
  const edge = world.movementGraph.edges.find((candidate) => candidate.id === targetId);
  if (edge !== undefined) {
    return world.movementGraph.nodes.find((candidate) => candidate.id === edge.fromNodeId)?.point;
  }
  const region = world.movementGraph.groundRegions.find((candidate) => candidate.id === targetId);
  if (region !== undefined) return polygonCentroid(region.polygon);
  const gate = world.gates.find((candidate) => candidate.id === targetId);
  if (gate !== undefined) return gate.position;
  const route = currentRoutes(context).find((candidate) => candidate.id === targetId);
  if (route !== undefined) return route.points[0];
  const zone = world.zones.find((candidate) => candidate.id === targetId);
  if (zone !== undefined) return polygonCentroid(zone.polygon);
  const barrier = world.barriers.find((candidate) => candidate.id === targetId);
  if (barrier !== undefined) return barrier.path.points[0];
  if (world.crane.id === targetId) return world.crane.centre;
  const crew = world.crews.find(
    (candidate) => candidate.id === targetId || candidate.crewId === targetId,
  );
  if (crew !== undefined) return crew.path.points[0];
  const movement = context.plan.snapshot.movements.find(
    (candidate) => candidate.truckId === targetId,
  );
  if (movement !== undefined) {
    return currentRoutes(context).find((route) => route.id === movement.routeId)?.points[0];
  }
  const note = world.notes.find((candidate) => candidate.id === targetId);
  if (note !== undefined) return note.position;
  const event = currentEvents(context).find((candidate) => candidate.id === targetId);
  if (event !== undefined) return event.focus;
  const episode = currentHazardEpisodes(context).find((candidate) => candidate.id === targetId);
  if (episode !== undefined) return episode.focus;
  return constraintPoint(world, targetId);
}

function nearestGraphNodeIds(
  world: SiteWorld,
  points: readonly PointMm[],
  maximum = 4,
): readonly string[] {
  const ranked = world.movementGraph.nodes
    .map((node) => ({
      id: node.id,
      distance: Math.min(...points.map((point) => distanceMm(node.point, point))),
    }))
    .sort((left, right) => left.distance - right.distance || left.id.localeCompare(right.id));
  return ranked.slice(0, maximum).map((entry) => entry.id);
}

function graphNodeIdsForTarget(context: RoomContext, targetId: string): readonly string[] {
  const world = context.world.snapshot;
  const graph = world.movementGraph;
  const node = graph.nodes.find((candidate) => candidate.id === targetId);
  if (node !== undefined) return [node.id];
  const edge = graph.edges.find((candidate) => candidate.id === targetId);
  if (edge !== undefined) return [edge.fromNodeId, edge.toNodeId];
  const region = graph.groundRegions.find((candidate) => candidate.id === targetId);
  if (region !== undefined) {
    const contained = graph.nodes
      .filter((candidate) => pointInPolygon(candidate.point, region.polygon))
      .map((candidate) => candidate.id);
    return contained.length > 0
      ? contained.slice(0, 4)
      : nearestGraphNodeIds(world, [polygonCentroid(region.polygon)], 1);
  }
  const route = currentRoutes(context).find((candidate) => candidate.id === targetId);
  if (route !== undefined && "edgeIds" in route) {
    const edgeIds = (route as CompiledSiteRoute).edgeIds;
    return [
      ...new Set(
        edgeIds.flatMap((edgeId) => {
          const graphEdge = graph.edges.find((candidate) => candidate.id === edgeId);
          return graphEdge === undefined ? [] : [graphEdge.fromNodeId, graphEdge.toNodeId];
        }),
      ),
    ].slice(0, 4);
  }
  const event = currentEvents(context).find((candidate) => candidate.id === targetId);
  if (event !== undefined) {
    const entityNodes = event.entityIds.flatMap((entityId) =>
      graphNodeIdsForTarget(context, entityId),
    );
    return [...new Set([...entityNodes, ...nearestGraphNodeIds(world, [event.focus], 1)])].slice(
      0,
      4,
    );
  }
  const episode = currentHazardEpisodes(context).find((candidate) => candidate.id === targetId);
  if (episode !== undefined) {
    const entityNodes = episode.entityIds.flatMap((entityId) =>
      graphNodeIdsForTarget(context, entityId),
    );
    return [...new Set([...entityNodes, ...nearestGraphNodeIds(world, [episode.focus], 1)])].slice(
      0,
      4,
    );
  }
  const point = canonicalTargetPoint(context, targetId);
  return point === undefined ? [] : nearestGraphNodeIds(world, [point], 1);
}

function compactPageContext(context: RoomContext, page: SitePageContext): SiteJsonValue {
  const selectionPoint =
    page.selection === undefined ? undefined : canonicalTargetPoint(context, page.selection.id);
  const groundKnown =
    page.selected_ground_region_id === undefined
      ? undefined
      : context.world.snapshot.movementGraph.groundRegions.some(
          (region) => region.id === page.selected_ground_region_id,
        );
  const conflictKnown =
    page.focused_conflict_id === undefined
      ? undefined
      : currentEvents(context).some((event) => event.id === page.focused_conflict_id) ||
        currentHazardEpisodes(context).some((episode) => episode.id === page.focused_conflict_id);
  return {
    timeline_second: page.timeline_second,
    visible_layer: page.visible_layer,
    ...(page.selection === undefined
      ? {}
      : {
          selection: {
            id: page.selection.id,
            kind: page.selection.kind,
            recognized: selectionPoint !== undefined,
          },
        }),
    ...(page.selected_ground_region_id === undefined
      ? {}
      : {
          selected_ground_region: {
            id: page.selected_ground_region_id,
            recognized: groundKnown ?? false,
          },
        }),
    ...(page.focused_conflict_id === undefined
      ? {}
      : {
          focused_conflict: {
            id: page.focused_conflict_id,
            recognized: conflictKnown ?? false,
          },
        }),
  };
}

function exactObjectProjection(context: RoomContext, objectId: string): SiteJsonValue | undefined {
  const world = context.world.snapshot;
  if (world.id === objectId) {
    return {
      kind: "site",
      name: world.name,
      bounds_mm: world.bounds.points.map((point) => [point.x, point.z]),
    };
  }
  const gate = world.gates.find((candidate) => candidate.id === objectId);
  if (gate !== undefined) {
    return {
      kind: "gate",
      name: gate.name,
      state: gate.state,
      position_mm: toSiteWireValue(gate.position),
      width_mm: gate.widthMm,
      entry_headway_seconds: gate.entryHeadwaySeconds,
    };
  }
  const route = currentRoutes(context).find((candidate) => candidate.id === objectId);
  if (route !== undefined) {
    return {
      kind: "route",
      name: route.name,
      entry_gate_id: route.entryGateId,
      exit_gate_id: route.exitGateId,
      nominal_speed_mm_per_second: route.nominalSpeedMmPerSecond,
      reversing_segment_indexes: route.reverseSegmentIndexes,
      points_mm: route.points.map((point) => toSiteWireValue(point)),
      ...("edgeIds" in route ? { edge_ids: toSiteWireValue(route.edgeIds) } : {}),
    };
  }
  const zone = world.zones.find((candidate) => candidate.id === objectId);
  if (zone !== undefined) {
    return {
      kind: "zone",
      name: zone.name,
      zone_kind: zone.kind,
      access: zone.access,
      polygon_mm: zone.polygon.points.map((point) => toSiteWireValue(point)),
      ...(zone.heightMm === undefined ? {} : { height_mm: zone.heightMm }),
    };
  }
  const barrier = world.barriers.find((candidate) => candidate.id === objectId);
  if (barrier !== undefined) {
    return {
      kind: "barrier",
      name: barrier.name,
      movable: barrier.movable,
      clearance_mm: barrier.clearanceMm,
      path_mm: barrier.path.points.map((point) => toSiteWireValue(point)),
    };
  }
  if (world.crane.id === objectId) {
    return {
      kind: "crane",
      name: world.crane.name,
      centre_mm: toSiteWireValue(world.crane.centre),
      exclusion_radius_mm: world.crane.exclusionRadiusMm,
    };
  }
  const crew = world.crews.find(
    (candidate) => candidate.id === objectId || candidate.crewId === objectId,
  );
  if (crew !== undefined) {
    return {
      kind: "crew_path",
      id: crew.id,
      crew_id: crew.crewId,
      name: crew.name,
      path_mm: crew.path.points.map((point) => toSiteWireValue(point)),
      active_windows: toSiteWireValue(crew.activeWindows),
      walking_speed_mm_per_second: crew.walkingSpeedMmPerSecond,
      member_count: crew.memberCount,
    };
  }
  const truck = world.trucks.find((candidate) => candidate.id === objectId);
  if (truck !== undefined) {
    return {
      kind: "concrete_truck",
      label: truck.label,
      capacity_cubic_yards: truck.capacityCubicYards,
      arrival_window: toSiteWireValue(truck.arrivalWindow),
    };
  }
  const note = world.notes.find((candidate) => candidate.id === objectId);
  if (note !== undefined) {
    return {
      kind: "spatial_note",
      text: note.text,
      position_mm: toSiteWireValue(note.position),
      severity: note.severity,
      source_event_id: note.sourceEventId,
    };
  }
  const groundRegion = world.movementGraph.groundRegions.find(
    (candidate) => candidate.id === objectId,
  );
  if (groundRegion !== undefined) {
    return {
      kind: "ground_region",
      name: groundRegion.name,
      condition: groundRegion.condition,
      vehicle_access: groundRegion.vehicleAccess,
      polygon_mm: groundRegion.polygon.points.map((point) => toSiteWireValue(point)),
    };
  }
  const graphNode = world.movementGraph.nodes.find((candidate) => candidate.id === objectId);
  if (graphNode !== undefined) {
    return {
      kind: "movement_graph_node",
      name: graphNode.name,
      node_kind: graphNode.kind,
      point_mm: toSiteWireValue(graphNode.point),
      ...(graphNode.gateId === undefined ? {} : { gate_id: graphNode.gateId }),
    };
  }
  const graphEdge = world.movementGraph.edges.find((candidate) => candidate.id === objectId);
  if (graphEdge !== undefined) {
    return {
      kind: "movement_graph_edge",
      name: graphEdge.name,
      from_node_id: graphEdge.fromNodeId,
      to_node_id: graphEdge.toNodeId,
      width_mm: graphEdge.widthMm,
      nominal_speed_mm_per_second: graphEdge.nominalSpeedMmPerSecond,
      traversal: graphEdge.traversal,
    };
  }
  const lockedConstraint = world.lockedConstraints.find((candidate) => candidate.id === objectId);
  if (lockedConstraint !== undefined) {
    return {
      kind: "locked_constraint",
      constraint: toSiteWireValue(lockedConstraint),
    };
  }
  const rehearsalEvent = currentEvents(context).find((candidate) => candidate.id === objectId);
  if (rehearsalEvent !== undefined) {
    return {
      kind: "rehearsal_event",
      event_kind: rehearsalEvent.kind,
      severity: rehearsalEvent.severity,
      start_second: rehearsalEvent.startSecond,
      duration_seconds: rehearsalEvent.durationSeconds,
      entity_ids: rehearsalEvent.entityIds,
      focus_mm: toSiteWireValue(rehearsalEvent.focus),
    };
  }
  const hazardEpisode = currentHazardEpisodes(context).find(
    (candidate) => candidate.id === objectId,
  );
  if (hazardEpisode !== undefined) {
    return {
      kind: "hazard_episode",
      episode_kind: hazardEpisode.kind,
      severity: hazardEpisode.severity,
      start_second: hazardEpisode.startSecond,
      span_seconds: hazardEpisode.spanSeconds,
      exposure_seconds: hazardEpisode.exposureSeconds,
      entity_ids: hazardEpisode.entityIds,
      raw_event_ids: hazardEpisode.memberEventIds,
      focus_mm: toSiteWireValue(hazardEpisode.focus),
    };
  }
  if (context.currentRobustness?.id === objectId) {
    return {
      kind: "robustness_evidence",
      ...projectCompactRobustnessEvidence(context.currentRobustness),
    };
  }
  const fieldQuestion = context.fieldQuestions.find((candidate) => candidate.id === objectId);
  if (fieldQuestion !== undefined) {
    return { kind: "field_question", ...compactFieldQuestion(fieldQuestion) };
  }
  return undefined;
}

export function projectCompactSiteState(
  context: RoomContext,
  include: readonly string[],
  state?: SiteRoomState,
  objectIds: readonly string[] = [],
  pageContext?: SitePageContext,
): SiteToolResult {
  const head = projectSiteContextHead(context);
  const latestFieldQuestion = context.fieldQuestions.at(-1);
  const result: Record<string, SiteJsonValue> = {
    ok: true,
    status: "site_state_ready",
    summary: `${context.world.snapshot.name} is at W${head.world_revision}/P${head.plan_revision}.`,
    ...wireObject(head),
    ...(pageContext === undefined
      ? {}
      : { page_context: compactPageContext(context, pageContext) }),
    ...(latestFieldQuestion === undefined
      ? {}
      : { latest_field_question: compactFieldQuestion(latestFieldQuestion) }),
    ...(context.latestReversibleChange === undefined
      ? {}
      : {
          latest_reversible_change: {
            activity_id: context.latestReversibleChange.activityId,
            kind: context.latestReversibleChange.kind,
            label: context.latestReversibleChange.label,
            from_revision: context.latestReversibleChange.fromRevision,
            to_revision: context.latestReversibleChange.toRevision,
            actor_id: context.latestReversibleChange.actor.id,
            actor_kind: context.latestReversibleChange.actor.kind,
            agent_undo_allowed: context.latestReversibleChange.agentUndoAllowed,
          },
        }),
  };
  const uniqueObjectIds = [...new Set(objectIds)];
  const projectedObjects = uniqueObjectIds.flatMap((objectId) => {
    const projection = exactObjectProjection(context, objectId);
    return projection === undefined ? [] : [{ objectId, projection }];
  });
  const unknownObjectIds = uniqueObjectIds.filter(
    (objectId) => !projectedObjects.some((entry) => entry.objectId === objectId),
  );
  if (unknownObjectIds.length > 0) result.unknown_object_ids = unknownObjectIds;

  const objects: Record<string, SiteJsonValue> = {};
  const geometryReserve = include.length === 0 ? 0 : 220;
  for (const { objectId, projection } of projectedObjects) {
    const candidateObjects = { ...objects, [objectId]: projection };
    const candidateOmittedIds = projectedObjects
      .map((entry) => entry.objectId)
      .filter((candidateId) => !Object.hasOwn(candidateObjects, candidateId));
    const candidate = {
      ...result,
      objects: candidateObjects,
      ...(candidateOmittedIds.length === 0 ? {} : { omitted_object_ids: candidateOmittedIds }),
    };
    if (JSON.stringify(candidate).length <= SITE_TOOL_OUTPUT_BUDGET_CHARS - geometryReserve) {
      objects[objectId] = projection;
    }
  }
  const omittedObjectIds = projectedObjects
    .map((entry) => entry.objectId)
    .filter((objectId) => !Object.hasOwn(objects, objectId));
  if (uniqueObjectIds.length > 0) result.objects = objects;
  if (omittedObjectIds.length > 0) result.omitted_object_ids = omittedObjectIds;

  const requested = include.length === 0 && uniqueObjectIds.length === 0 ? ["world"] : [...include];
  const baseResult = { ...result };
  const omitted: string[] = [];
  const omissionReserve = requested.length === 1 ? 0 : 220;

  for (const section of requested) {
    const value = contextSection(context, state, section);
    const candidate = { ...result, [section]: value };
    if (JSON.stringify(candidate).length <= SITE_TOOL_OUTPUT_BUDGET_CHARS - omissionReserve) {
      result[section] = value;
    } else {
      omitted.push(section);
    }
  }
  if (omitted.length > 0) {
    result.omitted_sections = omitted;
    result.next_action = "Read each omitted context section separately.";
  }
  if (JSON.stringify(result).length > SITE_TOOL_OUTPUT_BUDGET_CHARS) {
    return asSiteToolResult({
      ...baseResult,
      omitted_sections: requested,
      next_action: "Read one context section at a time.",
    });
  }
  return asSiteToolResult(result);
}

function movementGraphFailure(
  context: RoomContext,
  status: "rejected" | "stale",
  errorCode: string,
  summary: string,
): SiteToolResult {
  return {
    ok: false,
    status,
    summary,
    error_code: errorCode,
    retryable: status === "stale",
    ...wireObject(projectSiteContextHead(context)),
  } as SiteToolResult;
}

function graphAnchorNodeIds(
  context: RoomContext,
  input: InspectMovementGraphQuery,
): readonly string[] {
  const graph = context.world.snapshot.movementGraph;
  if (input.node_id !== undefined) {
    return graph.nodes.some((node) => node.id === input.node_id) ? [input.node_id] : [];
  }
  switch (input.anchor) {
    case "entry_gates":
      return graph.nodes.filter((node) => node.kind === "gate").map((node) => node.id);
    case "service":
      return graph.nodes.filter((node) => node.kind === "service").map((node) => node.id);
    case "current_selection":
      return input.page_context?.selection === undefined
        ? []
        : graphNodeIdsForTarget(context, input.page_context.selection.id);
    case "selected_ground_region":
      return input.page_context?.selected_ground_region_id === undefined
        ? []
        : graphNodeIdsForTarget(context, input.page_context.selected_ground_region_id);
    case "focused_conflict":
      return input.page_context?.focused_conflict_id === undefined
        ? []
        : graphNodeIdsForTarget(context, input.page_context.focused_conflict_id);
  }
}

function graphNodeProjection(node: MovementGraphNode): SiteJsonValue {
  return {
    id: node.id,
    kind: node.kind,
    point_mm: [node.point.x, node.point.z],
    ...(node.gateId === undefined ? {} : { gate_id: node.gateId }),
  };
}

/**
 * Bounded, directed graph neighborhood for coordinate-free agent composition.
 * The projection exposes server-owned geometry but accepts only stable IDs.
 */
export function projectMovementGraph(
  context: RoomContext,
  input: InspectMovementGraphQuery,
): SiteToolResult {
  if (
    input.expected_world_revision !== context.world.revision ||
    input.expected_plan_revision !== context.plan.revision
  ) {
    return movementGraphFailure(
      context,
      "stale",
      "revision_conflict",
      `Graph read rejected: requested W${input.expected_world_revision}/P${input.expected_plan_revision}, live room is W${context.world.revision}/P${context.plan.revision}.`,
    );
  }
  const graph = context.world.snapshot.movementGraph;
  const anchorNodeIds = [...new Set(graphAnchorNodeIds(context, input))].sort().slice(0, 4);
  if (anchorNodeIds.length === 0) {
    const source = input.node_id ?? input.anchor;
    return movementGraphFailure(
      context,
      "rejected",
      "page_anchor_unresolved",
      `Movement-graph anchor ${source} does not resolve to a current server-owned location.`,
    );
  }
  const maximumHops = input.max_hops ?? 2;
  const traversedEdges: (typeof graph.edges)[number][] = [];
  const traversedEdgeIds = new Set<string>();
  let frontier = new Set(anchorNodeIds);
  const visitedNodeIds = new Set(anchorNodeIds);
  for (let depth = 0; depth < maximumHops; depth += 1) {
    const outgoing = graph.edges
      .filter((edge) => frontier.has(edge.fromNodeId))
      .sort((left, right) => {
        const leftReturnsToVisited = Number(visitedNodeIds.has(left.toNodeId));
        const rightReturnsToVisited = Number(visitedNodeIds.has(right.toNodeId));
        return leftReturnsToVisited - rightReturnsToVisited || left.id.localeCompare(right.id);
      });
    if (outgoing.length === 0) {
      frontier = new Set();
      break;
    }
    for (const edge of outgoing) {
      if (traversedEdgeIds.has(edge.id)) continue;
      traversedEdgeIds.add(edge.id);
      traversedEdges.push(edge);
    }
    frontier = new Set(
      outgoing.map((edge) => edge.toNodeId).filter((nodeId) => !visitedNodeIds.has(nodeId)),
    );
    for (const nodeId of frontier) visitedNodeIds.add(nodeId);
  }

  const head = wireObject(projectSiteContextHead(context));
  const includedNodes = new Map<string, MovementGraphNode>();
  for (const nodeId of anchorNodeIds) {
    const node = graph.nodes.find((candidate) => candidate.id === nodeId);
    if (node !== undefined) includedNodes.set(node.id, node);
  }
  const includedEdges: SiteJsonValue[] = [];
  const includedGraphEdges: (typeof graph.edges)[number][] = [];
  const omittedEdgeIds: string[] = [];
  let truncated = graph.edges.some((edge) => frontier.has(edge.fromNodeId));
  const build = (includePageContext = true): Record<string, SiteJsonValue> => {
    const continuationNodeIds = new Set(frontier);
    for (const edgeId of omittedEdgeIds) {
      const omittedEdge = graph.edges.find((edge) => edge.id === edgeId);
      if (omittedEdge !== undefined) continuationNodeIds.add(omittedEdge.fromNodeId);
    }
    return {
      ok: true,
      status: "movement_graph_ready",
      summary: `Directed movement graph from ${input.node_id ?? input.anchor} at W${context.world.revision}/P${context.plan.revision}.`,
      ...head,
      graph_id: graph.id,
      anchor_node_ids: anchorNodeIds,
      nodes: [...includedNodes.values()].map(graphNodeProjection),
      edges: includedEdges,
      frontier_node_ids: [...continuationNodeIds].sort().slice(0, 6),
      rules: {
        order: "Follow from_node_id to to_node_id.",
        exact_service_visits: 1,
        maximum_turn_degrees: graph.maximumTurnAngleDegrees,
        required_truck_width_mm: context.world.snapshot.settings.truckRadiusMm * 2,
      },
      ...(!includePageContext || input.page_context === undefined
        ? {}
        : { page_context: compactPageContext(context, input.page_context) }),
      ...(omittedEdgeIds.length === 0 ? {} : { omitted_edge_ids: omittedEdgeIds }),
      ...(truncated ? { truncated: true } : {}),
    };
  };

  for (const [edgeIndex, edge] of traversedEdges.entries()) {
    const from = graph.nodes.find((node) => node.id === edge.fromNodeId);
    const to = graph.nodes.find((node) => node.id === edge.toNodeId);
    if (from === undefined || to === undefined) continue;
    const previousNodes = new Map(includedNodes);
    includedNodes.set(from.id, from);
    includedNodes.set(to.id, to);
    const availability = inspectMovementGraphEdge(context.world.snapshot, edge.id);
    includedEdges.push({
      id: edge.id,
      from_node_id: edge.fromNodeId,
      to_node_id: edge.toNodeId,
      width_mm: edge.widthMm,
      nominal_speed_mm_per_second: edge.nominalSpeedMmPerSecond,
      traversal: edge.traversal,
      available: availability.available,
      blocked_reasons: availability.blockedReasons.map((reason) => ({
        code: reason.code,
        message: reason.message.slice(0, 180),
        ...(reason.subjectId === undefined ? {} : { subject_id: reason.subjectId }),
      })),
    });
    includedGraphEdges.push(edge);
    if (JSON.stringify(build(true)).length > SITE_TOOL_OUTPUT_BUDGET_CHARS - 80) {
      includedNodes.clear();
      for (const [id, node] of previousNodes) includedNodes.set(id, node);
      includedEdges.pop();
      includedGraphEdges.pop();
      omittedEdgeIds.push(...traversedEdges.slice(edgeIndex).map((candidate) => candidate.id));
      truncated = true;
      break;
    }
  }
  const rebuildIncludedNodes = () => {
    includedNodes.clear();
    for (const nodeId of anchorNodeIds) {
      const node = graph.nodes.find((candidate) => candidate.id === nodeId);
      if (node !== undefined) includedNodes.set(node.id, node);
    }
    for (const edge of includedGraphEdges) {
      const from = graph.nodes.find((node) => node.id === edge.fromNodeId);
      const to = graph.nodes.find((node) => node.id === edge.toNodeId);
      if (from !== undefined) includedNodes.set(from.id, from);
      if (to !== undefined) includedNodes.set(to.id, to);
    }
  };
  while (
    JSON.stringify(build(true)).length > SITE_TOOL_OUTPUT_BUDGET_CHARS &&
    includedGraphEdges.length > 0
  ) {
    const removed = includedGraphEdges.pop();
    includedEdges.pop();
    if (removed !== undefined && !omittedEdgeIds.includes(removed.id)) {
      omittedEdgeIds.unshift(removed.id);
    }
    truncated = true;
    rebuildIncludedNodes();
  }
  const result = build();
  if (JSON.stringify(result).length > SITE_TOOL_OUTPUT_BUDGET_CHARS) {
    delete result.page_context;
    result.page_context_omitted = true;
  }
  if (JSON.stringify(result).length > SITE_TOOL_OUTPUT_BUDGET_CHARS) {
    throw new RangeError("Movement graph projection exceeds the WebMCP output budget.");
  }
  return asSiteToolResult(result);
}

export interface CompactMutationProjection {
  readonly operationId: string;
  readonly status: string;
  readonly summary: string;
  readonly context: SiteRoomContextSource;
  readonly proposalId?: string;
  readonly proposalRevision?: number;
  readonly rehearsalId?: string;
  readonly robustnessId?: string;
  readonly reviewRequestId?: string;
  readonly approvalId?: string;
  readonly briefingId?: string;
  readonly affectedIds?: readonly string[];
  readonly nextAction?: string;
  readonly focus?: {
    readonly targetId: string;
    readonly pointMm?: PointMm;
  };
}

export function projectCompactMutation(input: CompactMutationProjection): SiteToolResult {
  const head = projectSiteContextHead(input.context);
  let result: Record<string, SiteJsonValue> = {
    ok: true,
    status: input.status,
    summary: input.summary.slice(0, 300),
    operation_id: input.operationId,
    ...wireObject(head),
    ...(input.proposalId === undefined ? {} : { proposal_id: input.proposalId }),
    ...(input.proposalRevision === undefined ? {} : { proposal_revision: input.proposalRevision }),
    ...(input.rehearsalId === undefined ? {} : { rehearsal_id: input.rehearsalId }),
    ...(input.robustnessId === undefined ? {} : { robustness_id: input.robustnessId }),
    ...(input.reviewRequestId === undefined ? {} : { review_request_id: input.reviewRequestId }),
    ...(input.approvalId === undefined ? {} : { approval_id: input.approvalId }),
    ...(input.briefingId === undefined ? {} : { briefing_id: input.briefingId }),
    ...(input.affectedIds === undefined ? {} : { affected_ids: input.affectedIds.slice(0, 12) }),
    ...(input.nextAction === undefined ? {} : { next_action: input.nextAction.slice(0, 240) }),
    ...(input.focus === undefined
      ? {}
      : {
          focus: {
            target_id: input.focus.targetId,
            ...(input.focus.pointMm === undefined
              ? {}
              : { point_mm: toSiteWireValue(input.focus.pointMm) }),
          },
        }),
  };
  if (JSON.stringify(result).length > SITE_TOOL_OUTPUT_BUDGET_CHARS) {
    const affectedCount = input.affectedIds?.length;
    const {
      affected_ids: ignoredAffectedIds,
      next_action: ignoredNextAction,
      ...essential
    } = result;
    void ignoredAffectedIds;
    void ignoredNextAction;
    result = {
      ...essential,
      ...(affectedCount === undefined ? {} : { affected_count: affectedCount }),
      ...(input.nextAction === undefined ? {} : { next_action: input.nextAction.slice(0, 120) }),
    };
  }
  if (JSON.stringify(result).length > SITE_TOOL_OUTPUT_BUDGET_CHARS) {
    result.summary = input.summary.slice(0, 120);
  }
  if (JSON.stringify(result).length > SITE_TOOL_OUTPUT_BUDGET_CHARS) {
    throw new RangeError("Essential site mutation result exceeds the WebMCP output budget.");
  }
  return asSiteToolResult(result);
}

function compactFocusFailure(
  context: RoomContext,
  status: "rejected" | "stale",
  errorCode: string,
  summary: string,
): SiteToolResult {
  return {
    ok: false,
    status,
    summary,
    error_code: errorCode,
    retryable: status === "stale",
    ...wireObject(projectSiteContextHead(context)),
  } as SiteToolResult;
}

/**
 * Validates a focus target against a current persisted rehearsal without
 * writing room state. Only the success branch returns trusted camera geometry.
 */
export function projectFocusRehearsalEvent(
  context: RoomContext,
  input: FocusRehearsalEventQuery,
): SiteToolResult {
  if (
    input.expected_world_revision !== context.world.revision ||
    input.expected_plan_revision !== context.plan.revision
  ) {
    return compactFocusFailure(
      context,
      "stale",
      "revision_conflict",
      `Focus rejected: requested W${input.expected_world_revision}/P${input.expected_plan_revision}, live room is W${context.world.revision}/P${context.plan.revision}.`,
    );
  }
  const rehearsals = [
    context.baselineRehearsal,
    context.candidateRehearsal,
    context.latestRehearsal,
  ].filter((artifact): artifact is RehearsalArtifact => artifact !== undefined);
  const rehearsal = rehearsals.find((artifact) => artifact.id === input.rehearsal_id);
  if (rehearsal === undefined) {
    return compactFocusFailure(
      context,
      "rejected",
      "rehearsal_not_found",
      `Focus rejected: rehearsal ${input.rehearsal_id} is not current in this room.`,
    );
  }
  const event = rehearsal.report.events.find((candidate) => candidate.id === input.event_id);
  if (event === undefined) {
    return compactFocusFailure(
      context,
      "rejected",
      "event_not_found",
      `Focus rejected: event ${input.event_id} is not part of ${rehearsal.id}.`,
    );
  }
  const result: SiteToolResult = {
    ok: true,
    status: "event_ready",
    summary: `${event.kind} at ${event.startSecond}s is current and ready to focus.`,
    ...wireObject(projectSiteContextHead(context)),
    rehearsal_id: rehearsal.id,
    event_id: event.id,
    event_kind: event.kind,
    start_second: event.startSecond,
    duration_seconds: event.durationSeconds,
    focus: {
      target_id: event.id,
      point_mm: toSiteWireValue(event.focus),
    },
  };
  if (JSON.stringify(result).length > SITE_TOOL_OUTPUT_BUDGET_CHARS) {
    throw new RangeError("Focus projection exceeds the WebMCP output budget.");
  }
  return result;
}
