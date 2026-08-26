import type {
  PlanApproval,
  ProposalRecord,
  RehearsalArtifact,
  ReviewRequest,
  RoomContext,
  RoomResult,
  ShiftBriefing,
  SiteRoomState,
  UndoReceipt,
  WorldRevisionRecord,
} from "../src/room/contracts.js";
import type {
  PointMm,
  ProposalUncertainty,
  SimulationEvent,
  SimulationMetrics,
  SiteWorld,
  WorldChange,
  WorldEvent,
} from "../src/spatial/index.js";
import type { SiteJsonValue, SiteToolResult } from "../src/webmcp/site-contracts.js";
import { SITE_TOOL_OUTPUT_BUDGET_CHARS } from "../src/webmcp/site-contracts.js";
import type {
  SiteContextHead,
  SiteFullContext,
  SiteRoomContextSource,
  SiteRoomStateSource,
} from "../src/api/site-contracts.js";
import type {
  CreatePourProposalBody,
  HumanApprovePlanBody,
  HumanExactUndoBody,
  HumanLockedWorldEventBody,
  FocusRehearsalEventQuery,
  ReadShiftBriefingQuery,
  RequestPlanReviewBody,
  RevisePourProposalBody,
  RunPourRehearsalBody,
  UndoAgentChangeBody,
} from "./site-room-schemas.js";

export interface PourMovementDecision {
  readonly truckId: string;
  readonly routeId: string;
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
  | Readonly<{ kind: "reroute_truck"; truckId: string; routeId: string }>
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
    routeId: movement.route_id,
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
          return { kind: change.kind, truckId: change.truck_id, routeId: change.route_id };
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
      if (rehearsal === undefined) return null;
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
      };
    }
    case "routes":
      return world.routes.slice(0, 16).map((route) => ({
        id: route.id,
        name: route.name,
        entry_gate_id: route.entryGateId,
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

function exactObjectProjection(world: SiteWorld, objectId: string): SiteJsonValue | undefined {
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
  const route = world.routes.find((candidate) => candidate.id === objectId);
  if (route !== undefined) {
    return {
      kind: "route",
      name: route.name,
      entry_gate_id: route.entryGateId,
      nominal_speed_mm_per_second: route.nominalSpeedMmPerSecond,
      reversing_segment_indexes: route.reverseSegmentIndexes,
      points_mm: route.points.map((point) => toSiteWireValue(point)),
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
  return undefined;
}

export function projectCompactSiteState(
  context: RoomContext,
  include: readonly string[],
  state?: SiteRoomState,
  objectIds: readonly string[] = [],
): SiteToolResult {
  const head = projectSiteContextHead(context);
  const result: Record<string, SiteJsonValue> = {
    ok: true,
    status: "site_state_ready",
    summary: `${context.world.snapshot.name} is at W${head.world_revision}/P${head.plan_revision}.`,
    ...wireObject(head),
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
    const projection = exactObjectProjection(context.world.snapshot, objectId);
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

export interface CompactMutationProjection {
  readonly operationId: string;
  readonly status: string;
  readonly summary: string;
  readonly context: SiteRoomContextSource;
  readonly proposalId?: string;
  readonly proposalRevision?: number;
  readonly rehearsalId?: string;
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
