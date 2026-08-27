import { DurableObject } from "cloudflare:workers";
import { type ZodType, z } from "zod";

import type {
  ProposalRecord,
  RoomAuthorityPolicy,
  RoomContext,
  RoomFailure,
  RoomResult,
  SiteRoomStateStamp,
} from "../src/room/contracts.js";
import { SiteRoomEngine } from "../src/room/engine.js";
import { sha256Hex } from "../src/room/immutability.js";
import { createRiversideWorld, riversideBaselinePlan } from "../src/site/index.js";
import {
  compileRoute,
  deriveServiceDwellSeconds,
  distanceMm,
  groupHazardEpisodes,
  polygonCentroid,
  type CompiledSiteRoute,
  type PointMm,
  type ProposalUncertainty,
  type RouteCompositionInput,
  type SiteRoute,
  type SiteWorld,
  type TruckMovementPlan,
} from "../src/spatial/index.js";
import type { SiteJsonValue, SiteToolResult } from "../src/webmcp/site-contracts.js";
import {
  SITE_STREAM_ROLE_HEADER,
  type SiteRoomInvocation,
  type SiteStreamRole,
} from "./site-contracts.js";
import {
  mapAnswerFieldQuestion,
  mapAskFieldQuestion,
  mapCreateProposal,
  mapGrantApproval,
  mapHumanUndo,
  mapHumanWorldEvent,
  mapReadBriefing,
  mapReviseProposal,
  mapRunRehearsal,
  mapRunRobustness,
  mapRequestReview,
  mapUndoAgentChange,
  projectCompactMutation,
  projectCompactRobustnessEvidence,
  projectCompactSiteState,
  projectFocusRehearsalEvent,
  projectFullSiteContext,
  projectMovementGraph,
  projectSiteContextHead,
  toSiteWireValue,
  type CreateProposalCommand,
  type ProposalChangeDecision,
  type ReviseProposalCommand,
} from "./site-domain-adapter.js";
import {
  AskFieldQuestionBodySchema,
  CreatePourProposalBodySchema,
  FocusRehearsalEventQuerySchema,
  HumanClaimBodySchema,
  HumanApprovePlanBodySchema,
  HumanAnswerFieldQuestionBodySchema,
  HumanExactUndoBodySchema,
  HumanLockedWorldEventBodySchema,
  InspectMovementGraphQuerySchema,
  ReadShiftBriefingQuerySchema,
  ReadSiteStateQuerySchema,
  RequestPlanReviewBodySchema,
  RevisePourProposalBodySchema,
  RunPourRehearsalBodySchema,
  RunRobustnessRehearsalBodySchema,
  SiteOperationIdSchema,
  SiteHumanCapabilitySchema,
  SiteRoomIdSchema,
  UndoAgentChangeBodySchema,
  type CreatePourProposalBody,
  type ReadShiftBriefingQuery,
  type RevisePourProposalBody,
} from "./site-room-schemas.js";

const HUMAN_ACTOR_ID = "superintendent-maya-chen";
const AGENT_ACTOR_ID = "codex-planning-agent";
const SYSTEM_ACTOR_ID = "room-system";
export const MAX_SITE_ROOM_OPERATIONS = 512;
export const MAX_AGENT_SITE_ROOM_OPERATIONS = 384;
export const MAX_HUMAN_SITE_ROOM_OPERATIONS = 128;
export const MAX_TRANSIENT_SITE_ROOM_OPERATIONS = 128;
export const MAX_REJECTED_SITE_ROOM_OPERATIONS = MAX_TRANSIENT_SITE_ROOM_OPERATIONS;
export const MAX_SITE_ROOM_STREAMS = 8;
export const MAX_AGENT_SITE_ROOM_STREAMS = 6;

export function siteRoomStreamCapacityReached(
  activeStreams: number,
  requestedRole: SiteStreamRole = "agent",
  activeAgentStreams = activeStreams,
): boolean {
  return (
    activeStreams >= MAX_SITE_ROOM_STREAMS ||
    (requestedRole === "agent" && activeAgentStreams >= MAX_AGENT_SITE_ROOM_STREAMS)
  );
}

interface SiteRoomStreamAttachment {
  readonly roomId: string;
  readonly role: SiteStreamRole;
}

function siteRoomStreamRole(webSocket: WebSocket): SiteStreamRole {
  try {
    const attachment = webSocket.deserializeAttachment() as unknown;
    return attachment !== null &&
      typeof attachment === "object" &&
      Reflect.get(attachment, "role") === "human"
      ? "human"
      : "agent";
  } catch {
    return "agent";
  }
}
const MAX_SITE_ROOM_ACTIVITY = 512;
const MAX_SITE_ROOM_WORLD_REVISIONS = 96;
const MAX_SITE_ROOM_PLAN_REVISIONS = 192;
const MAX_SITE_ROOM_PROPOSALS = 128;
const MAX_SITE_ROOM_REHEARSALS = 128;
const MAX_SITE_ROOM_DECISIONS = 96;
const MAX_AGENT_SITE_ROOM_ACTIVITY = 384;
const MAX_AGENT_SITE_ROOM_PLAN_REVISIONS = 128;
export const MAX_AGENT_SITE_ROOM_PROPOSALS = 96;
export const MAX_SITE_ROOM_ROBUSTNESS_ARTIFACTS = 12;
export const MAX_AGENT_SITE_ROOM_ROBUSTNESS_ARTIFACTS = 12;
export const MAX_SITE_ROOM_FIELD_QUESTIONS = 128;
export const MAX_AGENT_SITE_ROOM_FIELD_QUESTIONS = 96;
const MAX_AGENT_SITE_ROOM_REHEARSALS = 96;
const MAX_AGENT_SITE_ROOM_REVIEW_REQUESTS = 64;

export function siteRoomStateExceedsCapacity(stamp: SiteRoomStateStamp): boolean {
  return (
    stamp.activityCount > MAX_SITE_ROOM_ACTIVITY ||
    stamp.worldHistoryLength > MAX_SITE_ROOM_WORLD_REVISIONS ||
    stamp.planHistoryLength > MAX_SITE_ROOM_PLAN_REVISIONS ||
    stamp.proposalCount > MAX_SITE_ROOM_PROPOSALS ||
    stamp.rehearsalCount > MAX_SITE_ROOM_REHEARSALS ||
    stamp.robustnessCount > MAX_SITE_ROOM_ROBUSTNESS_ARTIFACTS ||
    stamp.fieldQuestionCount > MAX_SITE_ROOM_FIELD_QUESTIONS ||
    stamp.reviewRequestCount > MAX_SITE_ROOM_DECISIONS ||
    stamp.approvalCount > MAX_SITE_ROOM_DECISIONS ||
    stamp.briefingCount > MAX_SITE_ROOM_DECISIONS
  );
}

export function siteRoomStateExceedsMutationCapacity(
  stamp: SiteRoomStateStamp,
  route: SiteRoomInvocation["route"],
): boolean {
  if (siteRoomStateExceedsCapacity(stamp)) return true;
  if (route.startsWith("human_")) return false;
  return (
    stamp.activityCount > MAX_AGENT_SITE_ROOM_ACTIVITY ||
    stamp.planHistoryLength > MAX_AGENT_SITE_ROOM_PLAN_REVISIONS ||
    stamp.proposalCount > MAX_AGENT_SITE_ROOM_PROPOSALS ||
    stamp.rehearsalCount > MAX_AGENT_SITE_ROOM_REHEARSALS ||
    stamp.robustnessCount > MAX_AGENT_SITE_ROOM_ROBUSTNESS_ARTIFACTS ||
    stamp.fieldQuestionCount > MAX_AGENT_SITE_ROOM_FIELD_QUESTIONS ||
    stamp.reviewRequestCount > MAX_AGENT_SITE_ROOM_REVIEW_REQUESTS
  );
}

export const riversideRoomAuthorityPolicy: RoomAuthorityPolicy = Object.freeze({
  id: "riverside-room-authority",
  version: 1,
  actors: Object.freeze([
    Object.freeze({ id: HUMAN_ACTOR_ID, name: "Maya Chen", kind: "human" as const }),
    Object.freeze({
      id: AGENT_ACTOR_ID,
      name: "Codex planning agent",
      kind: "agent" as const,
    }),
    Object.freeze({ id: SYSTEM_ACTOR_ID, name: "Shiftscape room", kind: "system" as const }),
  ]),
});

type SiteWireObject = { readonly [key: string]: SiteJsonValue };

export interface SiteRoomRpcResponse {
  readonly status: number;
  readonly body: SiteWireObject;
}

interface StoredOperationRow {
  readonly [key: string]: SqlStorageValue;
  readonly payload_hash: string;
  readonly response_status: number;
  readonly response_json: string;
}

interface StoredStateRow {
  readonly [key: string]: SqlStorageValue;
  readonly state_json: string;
}

interface StoredRoomRow {
  readonly [key: string]: SqlStorageValue;
  readonly room_id: string;
  readonly human_capability_hash: string | null;
  readonly validated_state_digest?: string | null;
}

interface MutationMetadata {
  readonly occurredAt: string;
  readonly payloadHash: string;
}

class SiteRoomIntegrityError extends Error {}

interface MutationProjection {
  readonly status: string;
  readonly summary: string;
  readonly proposalId?: string;
  readonly proposalRevision?: number;
  readonly rehearsalId?: string;
  readonly robustnessId?: string;
  readonly reviewRequestId?: string;
  readonly approvalId?: string;
  readonly briefingId?: string;
  readonly affectedIds?: readonly string[];
  readonly nextAction?: string;
  readonly details?: SiteWireObject;
  readonly focus?: {
    readonly targetId: string;
    readonly pointMm?: PointMm;
  };
}

function success<T>(value: T): RoomResult<T> {
  return { ok: true, value };
}

function failure(error: RoomFailure): RoomResult<never> {
  return { ok: false, error };
}

function wireObject(value: object): SiteWireObject {
  const converted = toSiteWireValue(value);
  if (converted !== null && !Array.isArray(converted) && typeof converted === "object") {
    return converted as SiteWireObject;
  }
  throw new TypeError("Expected a JSON object projection.");
}

function parseStoredBody(serialized: string): SiteWireObject {
  const parsed: unknown = JSON.parse(serialized);
  if (parsed === null || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new Error("Stored site-room response is not a JSON object.");
  }
  return wireObject(parsed);
}

function operationIdFrom(input: unknown): string | undefined {
  if (input === null || Array.isArray(input) || typeof input !== "object") return undefined;
  const parsed = SiteOperationIdSchema.safeParse(Reflect.get(input, "operation_id"));
  return parsed.success ? parsed.data : undefined;
}

function zodIssues(error: z.ZodError): SiteJsonValue {
  return error.issues.slice(0, 4).map((issue) => ({
    path: issue.path.map(String),
    message: issue.message.slice(0, 160),
  }));
}

function statusForFailure(error: RoomFailure): number {
  switch (error.code) {
    case "validation_failed":
      return 400;
    case "not_found":
      return 404;
    case "actor_not_authorized":
    case "human_world_edit_required":
    case "agent_proposal_required":
    case "human_approval_required":
    case "undo_not_permitted":
      return 403;
    case "rehearsal_required":
    case "approval_required":
      return 428;
    case "robustness_required":
      return error.reason === "stale" ? 409 : 428;
    case "invalid_operation":
      return 422;
    case "revision_conflict":
    case "plan_stale":
    case "review_request_stale":
    case "already_approved":
    case "no_reversible_change":
    case "target_change_mismatch":
      return 409;
  }
}

function summaryForFailure(error: RoomFailure): string {
  switch (error.code) {
    case "validation_failed":
      return "The request was rejected because one or more fields are invalid.";
    case "revision_conflict":
      return `The request targeted ${error.resource} revision ${error.expected}, but the live room is at ${error.actual}.`;
    case "plan_stale":
      return `The proposal was built on W${error.planWorldRevision}, while the live site is W${error.currentWorldRevision}. Read the site again and revise it.`;
    case "not_found":
      return `${error.resource} ${error.id} is not present in the live room.`;
    case "invalid_operation":
      return error.message;
    case "actor_not_authorized":
      return "The server-owned actor is not authorized for this operation.";
    case "human_world_edit_required":
      return "Only the superintendent can change physical site state.";
    case "agent_proposal_required":
      return "Only the planning agent can create or revise a ghost proposal.";
    case "human_approval_required":
      return "Only the superintendent can approve a rehearsed shift plan.";
    case "rehearsal_required":
      return error.reason === "missing"
        ? "Run the current candidate rehearsal before requesting review."
        : "The current rehearsal does not meet the review gate.";
    case "robustness_required":
      return error.reason === "missing"
        ? "Run the current bounded robustness rehearsal before requesting review."
        : error.reason === "stale"
          ? "The robustness evidence is stale; reread the live world and rehearse it again."
          : "The candidate did not pass the bounded robustness gate.";
    case "review_request_stale":
      return `Review request ${error.requestId} no longer matches the live world and plan.`;
    case "approval_required":
      return "A current human approval is required before the shift briefing is available.";
    case "already_approved":
      return `The exact plan is already approved as ${error.approvalId}.`;
    case "no_reversible_change":
      return "There is no uncompensated room change to undo.";
    case "target_change_mismatch":
      return `Undo rejected: ${error.latestReversibleActivityId} is the latest reversible change.`;
    case "undo_not_permitted":
      return error.reason;
  }
}

function isStaleFailure(error: RoomFailure): boolean {
  return (
    error.code === "revision_conflict" ||
    error.code === "plan_stale" ||
    (error.code === "robustness_required" && error.reason === "stale") ||
    error.code === "review_request_stale"
  );
}

function routeDistanceToVertex(route: SiteRoute, vertexIndex: number): number {
  let distance = 0;
  for (let index = 0; index < vertexIndex; index += 1) {
    const start = route.points[index];
    const end = route.points[index + 1];
    if (start !== undefined && end !== undefined) distance += distanceMm(start, end);
  }
  return distance;
}

function serviceDistanceForRoute(world: SiteWorld, route: SiteRoute): number {
  const pourZone = world.zones.find((zone) => zone.id === world.pourRequirement.zoneId);
  if (pourZone === undefined) throw new Error("The canonical pour zone is missing.");
  const servicePoint = polygonCentroid(pourZone.polygon);
  let nearestIndex = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;
  route.points.forEach((point, index) => {
    const distance = distanceMm(point, servicePoint);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestIndex = index;
    }
  });
  return routeDistanceToVertex(route, nearestIndex);
}

function serviceDwellSecondsForTruck(world: SiteWorld, truckId: string): number {
  const truck = world.trucks.find((candidate) => candidate.id === truckId);
  if (truck === undefined) throw new Error(`Canonical truck ${truckId} is missing.`);
  if (world.pourRequirement.dischargeCapacity !== 1) {
    throw new Error("Canonical pour discharge capacity is invalid.");
  }
  return deriveServiceDwellSeconds(world, truck);
}

function targetPoint(world: SiteWorld, targetId: string): PointMm | undefined {
  const graphNode = world.movementGraph.nodes.find((candidate) => candidate.id === targetId);
  if (graphNode !== undefined) return graphNode.point;
  const graphEdge = world.movementGraph.edges.find((candidate) => candidate.id === targetId);
  if (graphEdge !== undefined) {
    return world.movementGraph.nodes.find((candidate) => candidate.id === graphEdge.fromNodeId)
      ?.point;
  }
  const groundRegion = world.movementGraph.groundRegions.find(
    (candidate) => candidate.id === targetId,
  );
  if (groundRegion !== undefined) return polygonCentroid(groundRegion.polygon);
  const gate = world.gates.find((candidate) => candidate.id === targetId);
  if (gate !== undefined) return gate.position;
  const route = world.routes.find((candidate) => candidate.id === targetId);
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
  const note = world.notes.find((candidate) => candidate.id === targetId);
  return note?.position;
}

interface DraftMovement {
  readonly truckId: string;
  readonly scheduledArrivalSecond: number;
  readonly edgeIds?: readonly string[];
  readonly issuedRouteId?: string;
}

interface MaterializedPlan {
  readonly movements: readonly TruckMovementPlan[];
  readonly routeCompositions: readonly RouteCompositionInput[];
  readonly composedRoutes: readonly CompiledSiteRoute[];
}

function routeCompositionName(world: SiteWorld, edgeIds: readonly string[]): string {
  const firstEdge = world.movementGraph.edges.find((edge) => edge.id === edgeIds[0]);
  const lastEdge = world.movementGraph.edges.find((edge) => edge.id === edgeIds.at(-1));
  const firstNode = world.movementGraph.nodes.find((node) => node.id === firstEdge?.fromNodeId);
  const lastNode = world.movementGraph.nodes.find((node) => node.id === lastEdge?.toNodeId);
  const firstGate = world.gates.find((gate) => gate.id === firstNode?.gateId)?.name;
  const lastGate = world.gates.find((gate) => gate.id === lastNode?.gateId)?.name;
  if (firstGate !== undefined && lastGate !== undefined) {
    return firstGate === lastGate
      ? `${firstGate} composed circulation`
      : `${firstGate} to ${lastGate} composed circulation`;
  }
  return "Server-compiled site circulation";
}

function materializePlan(
  world: SiteWorld,
  drafts: readonly DraftMovement[],
  identity: string,
): RoomResult<MaterializedPlan> {
  const compositions: RouteCompositionInput[] = [];
  const composedRoutes: CompiledSiteRoute[] = [];
  const routesByEdges = new Map<string, CompiledSiteRoute>();
  const movements: TruckMovementPlan[] = [];
  for (const [index, draft] of drafts.entries()) {
    if (!world.trucks.some((truck) => truck.id === draft.truckId)) {
      return failure({ code: "not_found", resource: "truck", id: draft.truckId });
    }
    let route: SiteRoute;
    let serviceAtDistanceMm: number;
    if (draft.edgeIds !== undefined) {
      const key = JSON.stringify(draft.edgeIds);
      const existing = routesByEdges.get(key);
      if (existing !== undefined) {
        route = existing;
        serviceAtDistanceMm = existing.serviceAtDistanceMm;
      } else {
        const composition: RouteCompositionInput = {
          id: `route-composed-${identity}-${compositions.length + 1}`,
          name: routeCompositionName(world, draft.edgeIds),
          edgeIds: draft.edgeIds,
        };
        let compiled: CompiledSiteRoute;
        try {
          compiled = compileRoute(world, composition);
        } catch (error) {
          return failure({
            code: "validation_failed",
            issues: [
              {
                path: ["movements", index, "edge_ids"],
                message: error instanceof Error ? error.message : "Route compilation failed.",
              },
            ],
          });
        }
        compositions.push(composition);
        composedRoutes.push(compiled);
        routesByEdges.set(key, compiled);
        route = compiled;
        serviceAtDistanceMm = compiled.serviceAtDistanceMm;
      }
    } else {
      const issuedRoute = world.routes.find((candidate) => candidate.id === draft.issuedRouteId);
      if (issuedRoute === undefined) {
        return failure({
          code: "not_found",
          resource: "route",
          id: draft.issuedRouteId ?? "missing-issued-route",
        });
      }
      route = issuedRoute;
      serviceAtDistanceMm = serviceDistanceForRoute(world, issuedRoute);
    }
    movements.push({
      id: `movement-${identity}-${draft.truckId}`,
      truckId: draft.truckId,
      routeId: route.id,
      scheduledArrivalSecond: draft.scheduledArrivalSecond,
      serviceAtDistanceMm,
      serviceDwellSeconds: serviceDwellSecondsForTruck(world, draft.truckId),
    });
  }
  return success({ movements, routeCompositions: compositions, composedRoutes });
}

function affectedObjects(
  world: SiteWorld,
  movements: readonly TruckMovementPlan[],
  composedRoutes: readonly CompiledSiteRoute[] = [],
): string[] {
  const ids = new Set<string>([world.pourRequirement.zoneId]);
  const routes = [...world.routes, ...composedRoutes];
  for (const movement of movements) {
    ids.add(movement.truckId);
    ids.add(movement.routeId);
    const route = routes.find((candidate) => candidate.id === movement.routeId);
    if (route !== undefined) {
      ids.add(route.entryGateId);
      ids.add(route.exitGateId);
    }
  }
  return [...ids];
}

function uncertaintiesFromInput(
  world: SiteWorld,
  input: CreatePourProposalBody["uncertainties"],
  identity: string,
): RoomResult<readonly ProposalUncertainty[]> {
  const uncertainties: ProposalUncertainty[] = [];
  for (const [index, uncertainty] of input.entries()) {
    const position = targetPoint(world, uncertainty.target_id);
    if (position === undefined) {
      return failure({
        code: "not_found",
        resource: "uncertainty_target",
        id: uncertainty.target_id,
      });
    }
    uncertainties.push({
      id: `uncertainty-${identity}-${index + 1}`,
      targetId: uncertainty.target_id,
      message: uncertainty.summary,
      position,
      confidence: uncertainty.confidence,
    });
  }
  return success(uncertainties);
}

function createProposalEngineCommand(
  engine: SiteRoomEngine,
  body: CreatePourProposalBody,
  mapped: CreateProposalCommand,
  metadata: MutationMetadata,
): RoomResult<Record<string, unknown>> {
  const identity = metadata.payloadHash.slice(0, 16);
  const materialized = materializePlan(
    engine.world.snapshot,
    mapped.movements.map((movement) => ({
      truckId: movement.truckId,
      scheduledArrivalSecond: movement.scheduledArrivalSecond,
      edgeIds: movement.edgeIds,
    })),
    identity,
  );
  if (!materialized.ok) return materialized;
  const uncertainties = uncertaintiesFromInput(engine.world.snapshot, body.uncertainties, identity);
  if (!uncertainties.ok) return uncertainties;
  return success({
    actorId: AGENT_ACTOR_ID,
    expectedWorldRevision: mapped.expectedWorldRevision,
    expectedPlanRevision: mapped.expectedPlanRevision,
    occurredAt: metadata.occurredAt,
    proposalId: `proposal-${identity}`,
    title: mapped.title,
    plan: {
      id: `plan-${identity}`,
      title: mapped.title,
      routeCompositions: materialized.value.routeCompositions,
      movements: materialized.value.movements,
    },
    rationale: [mapped.reason, ...mapped.rationale],
    affectedObjectIds: affectedObjects(
      engine.world.snapshot,
      materialized.value.movements,
      materialized.value.composedRoutes,
    ),
    uncertainties: uncertainties.value,
  });
}

function findMovement(
  movements: readonly DraftMovement[],
  truckId: string,
): DraftMovement | undefined {
  return movements.find((movement) => movement.truckId === truckId);
}

function applyProposalChange(
  movements: readonly DraftMovement[],
  change: ProposalChangeDecision,
): RoomResult<readonly DraftMovement[]> {
  const next = [...movements];
  switch (change.kind) {
    case "schedule_truck": {
      if (findMovement(next, change.movement.truckId) !== undefined) {
        return failure({
          code: "invalid_operation",
          message: `${change.movement.truckId} is already scheduled.`,
        });
      }
      next.push({
        truckId: change.movement.truckId,
        scheduledArrivalSecond: change.movement.scheduledArrivalSecond,
        edgeIds: change.movement.edgeIds,
      });
      return success(next);
    }
    case "remove_truck": {
      if (findMovement(next, change.truckId) === undefined) {
        return failure({ code: "not_found", resource: "truck_movement", id: change.truckId });
      }
      return success(next.filter((movement) => movement.truckId !== change.truckId));
    }
    case "reschedule_truck":
    case "reroute_truck": {
      const current = findMovement(next, change.truckId);
      if (current === undefined) {
        return failure({ code: "not_found", resource: "truck_movement", id: change.truckId });
      }
      let replacement: DraftMovement;
      if (change.kind === "reschedule_truck") {
        replacement = { ...current, scheduledArrivalSecond: change.scheduledArrivalSecond };
      } else {
        replacement = {
          truckId: current.truckId,
          scheduledArrivalSecond: current.scheduledArrivalSecond,
          edgeIds: change.edgeIds,
        };
      }
      return success(
        next.map((movement) => (movement.truckId === change.truckId ? replacement : movement)),
      );
    }
  }
}

function reviseProposalEngineCommand(
  engine: SiteRoomEngine,
  body: RevisePourProposalBody,
  mapped: ReviseProposalCommand,
  metadata: MutationMetadata,
): RoomResult<Record<string, unknown>> {
  const context = engine.getContext(AGENT_ACTOR_ID);
  if (!context.ok) return context;
  const active = context.value.activeProposal;
  if (active === undefined || active.proposal.id !== mapped.proposalId) {
    return failure({ code: "not_found", resource: "proposal", id: mapped.proposalId });
  }
  if (active.proposal.plan.revision !== mapped.expectedProposalRevision) {
    return failure({
      code: "revision_conflict",
      resource: "plan",
      expected: mapped.expectedProposalRevision,
      actual: active.proposal.plan.revision,
    });
  }
  const identity = metadata.payloadHash.slice(0, 16);
  const composedById = new Map(
    active.proposal.plan.composedRoutes.map((route) => [route.id, route] as const),
  );
  let drafts: readonly DraftMovement[] = active.proposal.plan.movements.map((movement) => {
    const composed = composedById.get(movement.routeId);
    return {
      truckId: movement.truckId,
      scheduledArrivalSecond: movement.scheduledArrivalSecond,
      ...(composed === undefined
        ? { issuedRouteId: movement.routeId }
        : { edgeIds: composed.edgeIds }),
    };
  });
  for (const change of mapped.changes) {
    const applied = applyProposalChange(drafts, change);
    if (!applied.ok) return applied;
    drafts = applied.value;
  }
  const materialized = materializePlan(engine.world.snapshot, drafts, identity);
  if (!materialized.ok) return materialized;
  const movements = materialized.value.movements;
  const routeNames = [
    ...new Set(
      movements
        .map((movement) =>
          [...engine.world.snapshot.routes, ...materialized.value.composedRoutes].find(
            (route) => route.id === movement.routeId,
          ),
        )
        .filter((route) => route !== undefined)
        .map((route) => route.name),
    ),
  ];
  const title =
    routeNames.length === 1
      ? `${routeNames[0]?.replace(/\s+loop$/iu, "") ?? "Recovered pour"} sequence`
      : "Revised concrete-pour sequence";
  const affectedObjectIds = affectedObjects(
    engine.world.snapshot,
    movements,
    materialized.value.composedRoutes,
  );
  const carriedUncertainties = active.proposal.uncertainties
    .filter((uncertainty) => affectedObjectIds.includes(uncertainty.targetId))
    .map((uncertainty, index) => ({
      ...uncertainty,
      id: `uncertainty-${identity}-${index + 1}`,
    }));
  return success({
    actorId: AGENT_ACTOR_ID,
    expectedWorldRevision: mapped.expectedWorldRevision,
    expectedPlanRevision: mapped.expectedPlanRevision,
    occurredAt: metadata.occurredAt,
    proposalId: `proposal-${identity}`,
    title,
    plan: {
      id: `plan-${identity}`,
      title,
      routeCompositions: materialized.value.routeCompositions,
      movements,
    },
    rationale: [
      body.reason,
      `All ${movements.length} mixers now use ${routeNames.join(" and ")}.`,
      `Rebuilt from live W${mapped.expectedWorldRevision} while retaining every human-locked constraint.`,
    ],
    affectedObjectIds,
    uncertainties: carriedUncertainties,
  });
}

function activeProposalExact(
  engine: SiteRoomEngine,
  proposalId: string,
  proposalRevision: number,
): RoomResult<ProposalRecord> {
  const context = engine.getContext(AGENT_ACTOR_ID);
  if (!context.ok) return context;
  const active = context.value.activeProposal;
  if (active === undefined || active.proposal.id !== proposalId) {
    return failure({ code: "not_found", resource: "proposal", id: proposalId });
  }
  if (active.proposal.plan.revision !== proposalRevision) {
    return failure({
      code: "revision_conflict",
      resource: "plan",
      expected: proposalRevision,
      actual: active.proposal.plan.revision,
    });
  }
  return success(active);
}

function currentContext(engine: SiteRoomEngine, actorId = SYSTEM_ACTOR_ID): RoomContext {
  const context = engine.getContext(actorId);
  if (!context.ok) throw new Error(`Server authority context failed: ${context.error.code}`);
  return context.value;
}

export class SiteRoom extends DurableObject<Env> {
  #tail: Promise<void> = Promise.resolve();
  #cachedEngine:
    | {
        readonly stateJson: string;
        readonly engine: SiteRoomEngine;
      }
    | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private schemaReady(): boolean {
    return (
      this.ctx.storage.sql
        .exec<{ readonly name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'site_room_metadata'",
        )
        .toArray().length === 1
    );
  }

  private migrateSchema(): void {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS _sql_schema_migrations (
          id INTEGER PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `);
      const current = this.ctx.storage.sql
        .exec<{ readonly version: number }>(
          "SELECT COALESCE(MAX(id), 0) AS version FROM _sql_schema_migrations",
        )
        .one().version;
      if (current < 1) {
        this.ctx.storage.sql.exec(`
        CREATE TABLE site_room_metadata (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          room_id TEXT NOT NULL
        );
        CREATE TABLE site_room_state (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          state_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE site_room_operations (
          operation_id TEXT PRIMARY KEY,
          route TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          response_status INTEGER NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO _sql_schema_migrations (id, applied_at) VALUES (1, datetime('now'));
      `);
      }
      if (current < 2) {
        this.ctx.storage.sql.exec(`
          ALTER TABLE site_room_metadata ADD COLUMN human_capability_hash TEXT;
          INSERT INTO _sql_schema_migrations (id, applied_at) VALUES (2, datetime('now'));
        `);
      }
      if (current < 3) {
        this.ctx.storage.sql.exec(`
          ALTER TABLE site_room_operations
            ADD COLUMN state_changed INTEGER NOT NULL DEFAULT 0 CHECK (state_changed IN (0, 1));
          UPDATE site_room_operations SET state_changed = 1;
          INSERT INTO _sql_schema_migrations (id, applied_at) VALUES (3, datetime('now'));
        `);
      }
      if (current < 4) {
        this.ctx.storage.sql.exec(`
          ALTER TABLE site_room_metadata ADD COLUMN validated_state_digest TEXT;
          INSERT INTO _sql_schema_migrations (id, applied_at) VALUES (4, datetime('now'));
        `);
      }
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.#tail.then(operation, operation);
    this.#tail = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  private bindRoomId(roomId: string): void {
    const stored = this.ctx.storage.sql
      .exec<StoredRoomRow>("SELECT room_id FROM site_room_metadata WHERE singleton = 1")
      .toArray()[0];
    if (stored === undefined) {
      this.ctx.storage.sql.exec(
        "INSERT INTO site_room_metadata (singleton, room_id) VALUES (1, ?)",
        roomId,
      );
      return;
    }
    if (stored.room_id !== roomId) {
      throw new Error("Durable Object room identity does not match its persisted binding.");
    }
  }

  private roomProvisioned(roomId: string): boolean {
    if (!this.schemaReady()) return false;
    const stored = this.ctx.storage.sql
      .exec<StoredRoomRow>(
        "SELECT room_id, human_capability_hash FROM site_room_metadata WHERE singleton = 1",
      )
      .toArray()[0];
    if (stored === undefined) return false;
    if (stored.room_id !== roomId) {
      throw new Error("Durable Object room identity does not match its persisted binding.");
    }
    return stored.human_capability_hash !== null;
  }

  private roomNotProvisionedFailure(): SiteRoomRpcResponse {
    return {
      status: 409,
      body: {
        ok: false,
        status: "rejected",
        summary:
          "This workspace has not been opened by a superintendent browser. Open Shiftscape in the room before using its site tools.",
        error_code: "room_not_provisioned",
        retryable: true,
        http_status: 409,
      },
    };
  }

  private capabilityFailure(): SiteRoomRpcResponse {
    return {
      status: 403,
      body: {
        ok: false,
        status: "rejected",
        summary: "A valid superintendent capability is required for this room action.",
        error_code: "human_capability_required",
        retryable: false,
        http_status: 403,
      },
    };
  }

  private agentQuestionOnlyFailure(): SiteRoomRpcResponse {
    return {
      status: 403,
      body: {
        ok: false,
        status: "rejected",
        summary:
          "Field questions must be asked through the bounded agent tool; superintendent authority may only answer them.",
        error_code: "agent_tool_required",
        retryable: false,
        http_status: 403,
      },
    };
  }

  private async capabilityDigest(capability: string | undefined): Promise<string | undefined> {
    const parsed = SiteHumanCapabilitySchema.safeParse(capability);
    return parsed.success ? sha256Hex(parsed.data) : undefined;
  }

  private storedHumanCapabilityHash(): string | null {
    return this.ctx.storage.sql
      .exec<StoredRoomRow>(
        "SELECT room_id, human_capability_hash FROM site_room_metadata WHERE singleton = 1",
      )
      .one().human_capability_hash;
  }

  private sameDigest(left: string, right: string): boolean {
    if (left.length !== right.length) return false;
    let difference = 0;
    for (let index = 0; index < left.length; index += 1) {
      difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
    }
    return difference === 0;
  }

  private async claimHumanCapability(capability: string | undefined): Promise<SiteRoomRpcResponse> {
    const digest = await this.capabilityDigest(capability);
    if (digest === undefined) return this.capabilityFailure();
    const stored = this.storedHumanCapabilityHash();
    if (stored === null) {
      this.ctx.storage.sql.exec(
        "UPDATE site_room_metadata SET human_capability_hash = ? WHERE singleton = 1",
        digest,
      );
    } else if (!this.sameDigest(stored, digest)) {
      return this.capabilityFailure();
    }
    const engine = await this.loadEngine();
    return {
      status: 200,
      body: wireObject({
        ok: true,
        status: "human_access_ready",
        summary: "This browser holds the superintendent capability for the site room.",
        ...projectSiteContextHead(currentContext(engine, HUMAN_ACTOR_ID)),
      }),
    };
  }

  private async hasHumanCapability(capability: string | undefined): Promise<boolean> {
    const [digest, stored] = await Promise.all([
      this.capabilityDigest(capability),
      Promise.resolve(this.storedHumanCapabilityHash()),
    ]);
    return digest !== undefined && stored !== null && this.sameDigest(stored, digest);
  }

  private persistState(stateJson: string, occurredAt: string, stateDigest: string): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO site_room_state (singleton, state_json, updated_at)
       VALUES (1, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`,
      stateJson,
      occurredAt,
    );
    this.ctx.storage.sql.exec(
      "UPDATE site_room_metadata SET validated_state_digest = ? WHERE singleton = 1",
      stateDigest,
    );
  }

  private stateCheckpointDigest(stateJson: string): Promise<string> {
    return sha256Hex({
      kind: "shiftscape-site-room-state-checkpoint-v1",
      stateJson,
    });
  }

  private storedStateCheckpointDigest(): string | null {
    return (
      this.ctx.storage.sql
        .exec<StoredRoomRow>(
          "SELECT room_id, human_capability_hash, validated_state_digest FROM site_room_metadata WHERE singleton = 1",
        )
        .one().validated_state_digest ?? null
    );
  }

  private readOperation(operationId: string): StoredOperationRow | undefined {
    return this.ctx.storage.sql
      .exec<StoredOperationRow>(
        `SELECT payload_hash, response_status, response_json
         FROM site_room_operations WHERE operation_id = ?`,
        operationId,
      )
      .toArray()[0];
  }

  private insertOperation(
    operationId: string,
    route: string,
    payloadHash: string,
    response: SiteRoomRpcResponse,
    occurredAt: string,
    stateChanged = false,
  ): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO site_room_operations
       (operation_id, route, payload_hash, response_status, response_json, created_at, state_changed)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      operationId,
      route,
      payloadHash,
      response.status,
      JSON.stringify(response.body),
      occurredAt,
      stateChanged ? 1 : 0,
    );
    if (!stateChanged) this.pruneTransientOperations();
  }

  private pruneTransientOperations(): void {
    const transientCount = this.ctx.storage.sql
      .exec<{ readonly count: number }>(
        `SELECT COUNT(*) AS count
         FROM site_room_operations
         WHERE state_changed = 0`,
      )
      .one().count;
    const excess = transientCount - MAX_TRANSIENT_SITE_ROOM_OPERATIONS;
    if (excess <= 0) return;
    this.ctx.storage.sql.exec(
      `DELETE FROM site_room_operations
       WHERE rowid IN (
         SELECT rowid
         FROM site_room_operations
         WHERE state_changed = 0
         ORDER BY created_at ASC, rowid ASC
         LIMIT ?
       )`,
      excess,
    );
  }

  private operationCount(scope: "all" | "agent" | "human" = "all"): number {
    const routeFilter =
      scope === "human"
        ? " AND route LIKE 'human_%'"
        : scope === "agent"
          ? " AND route NOT LIKE 'human_%'"
          : "";
    return this.ctx.storage.sql
      .exec<{ readonly count: number }>(
        `SELECT COUNT(*) AS count
         FROM site_room_operations
         WHERE state_changed = 1${routeFilter}`,
      )
      .one().count;
  }

  private operationCapacityReached(route: SiteRoomInvocation["route"]): boolean {
    if (this.operationCount() >= MAX_SITE_ROOM_OPERATIONS) return true;
    const humanRoute = route.startsWith("human_");
    return humanRoute
      ? this.operationCount("human") >= MAX_HUMAN_SITE_ROOM_OPERATIONS
      : this.operationCount("agent") >= MAX_AGENT_SITE_ROOM_OPERATIONS;
  }

  private capacityFailure(operationId: string, head?: SiteWireObject): SiteRoomRpcResponse {
    return {
      status: 429,
      body: {
        ok: false,
        status: "rejected",
        summary:
          "This site room reached its bounded planning history. Start a fresh workspace to continue without rewriting this audit trail.",
        error_code: "room_capacity_reached",
        retryable: false,
        http_status: 429,
        operation_id: operationId,
        ...(head === undefined ? {} : head),
      },
    };
  }

  private async createSeedEngine(occurredAt: string): Promise<SiteRoomEngine> {
    const created = await SiteRoomEngine.create({
      authorityPolicy: riversideRoomAuthorityPolicy,
      actorId: SYSTEM_ACTOR_ID,
      occurredAt,
      world: createRiversideWorld(),
      plan: riversideBaselinePlan,
    });
    if (!created.ok) throw new Error(`Canonical Riverside seed failed: ${created.error.code}`);
    return created.value;
  }

  private async loadEngine(): Promise<SiteRoomEngine> {
    const row = this.ctx.storage.sql
      .exec<StoredStateRow>("SELECT state_json FROM site_room_state WHERE singleton = 1")
      .toArray()[0];
    if (row === undefined) {
      const occurredAt = new Date().toISOString();
      const engine = await this.createSeedEngine(occurredAt);
      const stateJson = JSON.stringify(engine.exportState());
      const stateDigest = await this.stateCheckpointDigest(stateJson);
      this.ctx.storage.transactionSync(() => {
        this.persistState(stateJson, occurredAt, stateDigest);
      });
      this.#cachedEngine = { stateJson, engine };
      return engine;
    }
    if (this.#cachedEngine?.stateJson === row.state_json) return this.#cachedEngine.engine;
    const stateDigest = await this.stateCheckpointDigest(row.state_json);
    const storedCheckpoint = this.storedStateCheckpointDigest();
    if (storedCheckpoint === null || storedCheckpoint !== stateDigest) {
      throw new SiteRoomIntegrityError(
        storedCheckpoint === null
          ? "Persisted Riverside room has no trusted state checkpoint."
          : "Persisted Riverside room does not match its trusted state checkpoint.",
      );
    }
    const hydrated = await SiteRoomEngine.hydrate(
      JSON.parse(row.state_json) as unknown,
      riversideRoomAuthorityPolicy,
      { evidenceVerification: "digest" },
    );
    if (!hydrated.ok) {
      throw new SiteRoomIntegrityError(
        `Persisted Riverside room failed hydration: ${hydrated.error.code}`,
      );
    }
    this.#cachedEngine = { stateJson: row.state_json, engine: hydrated.value };
    return hydrated.value;
  }

  private failureResponse(
    error: RoomFailure,
    engine?: SiteRoomEngine,
    operationId?: string,
  ): SiteRoomRpcResponse {
    const status = statusForFailure(error);
    const body: Record<string, SiteJsonValue> = {
      ok: false,
      status: isStaleFailure(error) ? "stale" : "rejected",
      summary: summaryForFailure(error),
      error_code: error.code,
      retryable: isStaleFailure(error),
      http_status: status,
      ...(operationId === undefined ? {} : { operation_id: operationId }),
      ...(engine === undefined ? {} : wireObject(projectSiteContextHead(currentContext(engine)))),
    };
    if (error.code === "validation_failed") {
      body.issues = error.issues.map((issue) => ({
        path: issue.path.map(String),
        message: issue.message,
      }));
    }
    if (error.code === "plan_stale") body.stale_reasons = [...error.reasons];
    let projected = wireObject(body);
    if (JSON.stringify(projected).length > 1_500) {
      const { issues: ignoredIssues, stale_reasons: ignoredReasons, ...essential } = projected;
      void ignoredIssues;
      void ignoredReasons;
      projected = { ...essential, details_omitted: true };
    }
    return { status, body: projected };
  }

  private schemaFailure(error: z.ZodError, operationId?: string): SiteRoomRpcResponse {
    return {
      status: 400,
      body: {
        ok: false,
        status: "rejected",
        summary: "The request was rejected because one or more fields are invalid.",
        error_code: "validation_failed",
        retryable: false,
        http_status: 400,
        ...(operationId === undefined ? {} : { operation_id: operationId }),
        issues: zodIssues(error),
      },
    };
  }

  private replayOrConflict(
    operationId: string,
    payloadHash: string,
  ): SiteRoomRpcResponse | undefined {
    const stored = this.readOperation(operationId);
    if (stored === undefined) return undefined;
    if (stored.payload_hash === payloadHash) {
      return {
        status: stored.response_status,
        body: parseStoredBody(stored.response_json),
      };
    }
    return {
      status: 409,
      body: {
        ok: false,
        status: "rejected",
        summary: "The operation_id was already used for a different site-room request.",
        error_code: "idempotency_conflict",
        retryable: false,
        http_status: 409,
        operation_id: operationId,
      },
    };
  }

  private async executeMutation<T>(
    invocation: SiteRoomInvocation,
    schema: ZodType<T>,
    mutate: (
      engine: SiteRoomEngine,
      input: T,
      metadata: MutationMetadata,
    ) => Promise<RoomResult<MutationProjection>>,
  ): Promise<SiteRoomRpcResponse> {
    const operationId = operationIdFrom(invocation.body);
    const parsed = schema.safeParse(invocation.body);
    if (operationId === undefined) {
      return this.schemaFailure(
        parsed.success
          ? new z.ZodError([
              {
                code: "custom",
                path: ["operation_id"],
                message: "A valid operation_id is required.",
              },
            ])
          : parsed.error,
      );
    }
    const payloadHash = await sha256Hex({ route: invocation.route, body: invocation.body });
    const replay = this.replayOrConflict(operationId, payloadHash);
    if (replay !== undefined) return replay;
    if (!parsed.success) return this.schemaFailure(parsed.error, operationId);
    if (this.operationCapacityReached(invocation.route)) {
      return this.capacityFailure(operationId);
    }

    const loadedEngine = await this.loadEngine();
    const detached = await SiteRoomEngine.hydrate(
      loadedEngine.exportState(),
      riversideRoomAuthorityPolicy,
      { evidenceVerification: "digest" },
    );
    if (!detached.ok) {
      throw new Error(`Riverside mutation snapshot failed hydration: ${detached.error.code}`);
    }
    // Mutations run on a detached engine so an exception before SQLite commit can
    // never leak an uncommitted in-memory revision through the room cache.
    const engine = detached.value;
    const beforeHead = wireObject(projectSiteContextHead(currentContext(engine)));
    const beforeState = JSON.stringify(engine.exportState());
    const occurredAt = new Date().toISOString();
    const result = await mutate(engine, parsed.data, { occurredAt, payloadHash });
    if (!result.ok) {
      if (JSON.stringify(engine.exportState()) !== beforeState) this.#cachedEngine = undefined;
      const response = this.failureResponse(result.error, engine, operationId);
      this.ctx.storage.transactionSync(() => {
        this.insertOperation(operationId, invocation.route, payloadHash, response, occurredAt);
      });
      return response;
    }

    if (siteRoomStateExceedsMutationCapacity(engine.stateStamp, invocation.route)) {
      if (JSON.stringify(engine.exportState()) !== beforeState) this.#cachedEngine = undefined;
      const response = this.capacityFailure(operationId, beforeHead);
      this.ctx.storage.transactionSync(() => {
        this.insertOperation(operationId, invocation.route, payloadHash, response, occurredAt);
      });
      return response;
    }

    const state = engine.exportState();
    const stateChanged = JSON.stringify(state) !== beforeState;
    let validatedEngine = engine;
    if (stateChanged) {
      const validated = await SiteRoomEngine.hydrate(state, riversideRoomAuthorityPolicy, {
        evidenceVerification: "digest",
      });
      if (!validated.ok) {
        this.#cachedEngine = undefined;
        console.error(
          JSON.stringify({
            event: "invalid_site_state_transition_rejected",
            error_code: validated.error.code,
          }),
        );
        const response: SiteRoomRpcResponse = {
          status: 500,
          body: {
            ok: false,
            status: "error",
            summary: "The room refused an invalid state transition before persistence.",
            error_code: "internal_state_invalid",
            retryable: true,
            http_status: 500,
            operation_id: operationId,
          },
        };
        this.ctx.storage.transactionSync(() => {
          this.insertOperation(operationId, invocation.route, payloadHash, response, occurredAt);
        });
        return response;
      }
      validatedEngine = validated.value;
    }

    const projection = result.value;
    const compact = wireObject(
      projectCompactMutation({
        operationId,
        status: projection.status,
        summary: projection.summary,
        context: currentContext(engine),
        ...(projection.proposalId === undefined ? {} : { proposalId: projection.proposalId }),
        ...(projection.proposalRevision === undefined
          ? {}
          : { proposalRevision: projection.proposalRevision }),
        ...(projection.rehearsalId === undefined ? {} : { rehearsalId: projection.rehearsalId }),
        ...(projection.robustnessId === undefined ? {} : { robustnessId: projection.robustnessId }),
        ...(projection.reviewRequestId === undefined
          ? {}
          : { reviewRequestId: projection.reviewRequestId }),
        ...(projection.approvalId === undefined ? {} : { approvalId: projection.approvalId }),
        ...(projection.briefingId === undefined ? {} : { briefingId: projection.briefingId }),
        ...(projection.affectedIds === undefined ? {} : { affectedIds: projection.affectedIds }),
        ...(projection.nextAction === undefined ? {} : { nextAction: projection.nextAction }),
        ...(projection.focus === undefined ? {} : { focus: projection.focus }),
      }),
    );
    let responseBody: SiteWireObject = {
      ...compact,
      ...(projection.details ?? {}),
    };
    if (JSON.stringify(responseBody).length > 1_500) {
      const {
        affected_ids: ignoredAffectedIds,
        next_action: ignoredNextAction,
        ...essential
      } = responseBody;
      void ignoredAffectedIds;
      void ignoredNextAction;
      responseBody = essential;
    }
    if (JSON.stringify(responseBody).length > 1_500) {
      throw new RangeError("Site-room mutation response exceeds the WebMCP output budget.");
    }
    const response: SiteRoomRpcResponse = {
      status: 200,
      body: responseBody,
    };

    const stateJson = stateChanged ? JSON.stringify(state) : undefined;
    const stateDigest =
      stateJson === undefined ? undefined : await this.stateCheckpointDigest(stateJson);
    try {
      this.ctx.storage.transactionSync(() => {
        if (stateJson !== undefined && stateDigest !== undefined) {
          this.persistState(stateJson, occurredAt, stateDigest);
        }
        this.insertOperation(
          operationId,
          invocation.route,
          payloadHash,
          response,
          occurredAt,
          stateChanged,
        );
      });
    } catch (error) {
      if (stateChanged) this.#cachedEngine = undefined;
      throw error;
    }
    if (stateChanged) {
      if (stateJson === undefined) throw new Error("Committed site state omitted its cache key.");
      this.#cachedEngine = { stateJson, engine: validatedEngine };
      this.broadcastChange(validatedEngine, operationId);
    }
    return response;
  }

  private async readCompactContext(input: unknown): Promise<SiteRoomRpcResponse> {
    const parsed = ReadSiteStateQuerySchema.safeParse(input);
    if (!parsed.success) return this.schemaFailure(parsed.error);
    const engine = await this.loadEngine();
    const context = currentContext(engine, AGENT_ACTOR_ID);
    const head = projectSiteContextHead(context);
    const hasRequestedProjection =
      (parsed.data.include?.length ?? 0) > 0 ||
      (parsed.data.object_ids?.length ?? 0) > 0 ||
      parsed.data.page_context !== undefined;
    if (
      !hasRequestedProjection &&
      parsed.data.known_world_revision === head.world_revision &&
      parsed.data.known_plan_revision === head.plan_revision
    ) {
      return {
        status: 200,
        body: wireObject({
          ok: true,
          status: "unchanged",
          summary: `${context.world.snapshot.name} remains at W${head.world_revision}/P${head.plan_revision}.`,
          ...head,
        }),
      };
    }
    return {
      status: 200,
      body: wireObject(
        projectCompactSiteState(
          context,
          parsed.data.include ?? [],
          engine.exportState(),
          parsed.data.object_ids ?? [],
          parsed.data.page_context,
        ),
      ),
    };
  }

  private async inspectMovementGraph(input: unknown): Promise<SiteRoomRpcResponse> {
    const parsed = InspectMovementGraphQuerySchema.safeParse(input);
    if (!parsed.success) return this.schemaFailure(parsed.error);
    const engine = await this.loadEngine();
    const result = projectMovementGraph(currentContext(engine, AGENT_ACTOR_ID), parsed.data);
    return {
      status: result.ok ? 200 : result.status === "stale" ? 409 : 404,
      body: wireObject(result),
    };
  }

  private async readFullContext(input: unknown): Promise<SiteRoomRpcResponse> {
    const parsed = ReadSiteStateQuerySchema.safeParse(input);
    if (!parsed.success) return this.schemaFailure(parsed.error);
    const engine = await this.loadEngine();
    return {
      status: 200,
      body: wireObject({
        ok: true,
        context: projectFullSiteContext(
          currentContext(engine, HUMAN_ACTOR_ID),
          engine.exportState(),
        ),
      }),
    };
  }

  private async readAgentVisualContext(input: unknown): Promise<SiteRoomRpcResponse> {
    const parsed = ReadSiteStateQuerySchema.safeParse(input);
    if (!parsed.success) return this.schemaFailure(parsed.error);
    const engine = await this.loadEngine();
    return {
      status: 200,
      body: wireObject({
        ok: true,
        context: projectFullSiteContext(currentContext(engine, AGENT_ACTOR_ID)),
      }),
    };
  }

  private async focusEvent(input: unknown): Promise<SiteRoomRpcResponse> {
    const parsed = FocusRehearsalEventQuerySchema.safeParse(input);
    if (!parsed.success) return this.schemaFailure(parsed.error);
    const engine = await this.loadEngine();
    const result = projectFocusRehearsalEvent(currentContext(engine, AGENT_ACTOR_ID), parsed.data);
    return {
      status: result.ok ? 200 : result.status === "stale" ? 409 : 404,
      body: wireObject(result),
    };
  }

  private async readBriefing(input: unknown): Promise<SiteRoomRpcResponse> {
    const parsed = ReadShiftBriefingQuerySchema.safeParse(input);
    if (!parsed.success) return this.schemaFailure(parsed.error);
    const command = mapReadBriefing(parsed.data as ReadShiftBriefingQuery);
    const engine = await this.loadEngine();
    if (command.expectedWorldRevision !== engine.world.revision) {
      return this.failureResponse(
        {
          code: "revision_conflict",
          resource: "world",
          expected: command.expectedWorldRevision,
          actual: engine.world.revision,
        },
        engine,
      );
    }
    if (command.expectedPlanRevision !== engine.plan.revision) {
      return this.failureResponse(
        {
          code: "revision_conflict",
          resource: "plan",
          expected: command.expectedPlanRevision,
          actual: engine.plan.revision,
        },
        engine,
      );
    }
    const state = engine.exportState();
    const briefing = [...state.briefings]
      .reverse()
      .find(
        (candidate) =>
          candidate.worldRevision === engine.world.revision &&
          candidate.planRevision === engine.plan.revision &&
          state.approvals.some(
            (approval) =>
              approval.id === candidate.approvalId &&
              approval.worldRevision === candidate.worldRevision &&
              approval.planRevision === candidate.planRevision &&
              approval.proposalId === candidate.proposalId &&
              approval.proposalRecordDigest === candidate.proposalRecordDigest &&
              approval.fingerprint === candidate.fingerprint,
          ),
      );
    if (briefing === undefined) {
      return this.failureResponse({ code: "approval_required" }, engine);
    }
    const context = currentContext(engine, AGENT_ACTOR_ID);
    const result: SiteToolResult = {
      ok: true,
      status: "briefing_ready",
      summary: `Approved shift briefing ${briefing.id} is ready for W${briefing.worldRevision}/P${briefing.planRevision}.`,
      ...wireObject(projectSiteContextHead(context)),
      briefing_id: briefing.id,
      approval_id: briefing.approvalId,
      ...(command.format === "text"
        ? { text: briefing.lines.join("\n") }
        : { lines: briefing.lines }),
    };
    if (JSON.stringify(result).length > 1_500) {
      return {
        status: 200,
        body: wireObject({
          ...result,
          ...(command.format === "text"
            ? { text: briefing.lines.slice(0, 4).join("\n") }
            : { lines: briefing.lines.slice(0, 4) }),
          truncated: true,
        }),
      };
    }
    return { status: 200, body: wireObject(result) };
  }

  private broadcastChange(engine: SiteRoomEngine, operationId: string): void {
    const message = JSON.stringify({
      type: "room_changed",
      world_revision: engine.world.revision,
      plan_revision: engine.plan.revision,
      operation_id: operationId,
    });
    for (const webSocket of this.ctx.getWebSockets()) {
      try {
        webSocket.send(message);
      } catch {
        try {
          webSocket.close(1011, "Unable to deliver the committed room update.");
        } catch {
          // The runtime may already have detached the failed stream.
        }
      }
    }
  }

  private integrityFailure(error: unknown): SiteRoomRpcResponse | undefined {
    if (!(error instanceof SiteRoomIntegrityError)) return undefined;
    console.error(
      JSON.stringify({
        event: "persisted_site_room_integrity_failure",
        message: error.message,
      }),
    );
    return {
      status: 500,
      body: {
        ok: false,
        status: "error",
        summary: "The room refused persisted evidence that failed deterministic verification.",
        error_code: "internal_state_invalid",
        retryable: false,
        http_status: 500,
      },
    };
  }

  async invoke(invocation: SiteRoomInvocation): Promise<SiteRoomRpcResponse> {
    const queued = this.enqueue(async () => {
      try {
        const roomId = SiteRoomIdSchema.safeParse(invocation.roomId);
        if (!roomId.success) return this.schemaFailure(roomId.error);
        if (invocation.route === "human_claim") {
          const body = HumanClaimBodySchema.safeParse(invocation.body);
          if (!body.success) return this.schemaFailure(body.error);
          this.migrateSchema();
          this.bindRoomId(roomId.data);
          return this.claimHumanCapability(invocation.humanCapability);
        }
        if (this.schemaReady()) this.migrateSchema();
        if (!this.roomProvisioned(roomId.data)) return this.roomNotProvisionedFailure();
        if (invocation.route === "ask_field_question" && invocation.humanCapability !== undefined) {
          return this.agentQuestionOnlyFailure();
        }
        const requiresHumanCapability =
          invocation.route === "read_full_site_context" || invocation.route.startsWith("human_");
        if (
          requiresHumanCapability &&
          !(await this.hasHumanCapability(invocation.humanCapability))
        ) {
          return this.capabilityFailure();
        }
        switch (invocation.route) {
          case "read_site_state":
            return this.readCompactContext(invocation.body);
          case "read_full_site_context":
            return this.readFullContext(invocation.body);
          case "read_agent_visual_context":
            return this.readAgentVisualContext(invocation.body);
          case "inspect_movement_graph":
            return this.inspectMovementGraph(invocation.body);
          case "focus_rehearsal_event":
            return this.focusEvent(invocation.body);
          case "read_shift_briefing":
            return this.readBriefing(invocation.body);
          case "create_pour_proposal":
            return this.executeMutation(
              invocation,
              CreatePourProposalBodySchema,
              async (engine, body, metadata) => {
                const command = createProposalEngineCommand(
                  engine,
                  body,
                  mapCreateProposal(body),
                  metadata,
                );
                if (!command.ok) return command;
                const created = await engine.createProposal(command.value);
                if (!created.ok) return created;
                return success({
                  status: "proposal_created",
                  summary: `Created non-destructive ghost proposal ${created.value.proposal.id} as P${created.value.proposal.plan.revision} on W${created.value.proposal.baseWorldRevision}.`,
                  proposalId: created.value.proposal.id,
                  proposalRevision: created.value.proposal.plan.revision,
                  affectedIds: created.value.proposal.affectedObjectIds,
                  nextAction: "Run the candidate rehearsal before requesting human review.",
                });
              },
            );
          case "revise_pour_proposal":
            return this.executeMutation(
              invocation,
              RevisePourProposalBodySchema,
              async (engine, body, metadata) => {
                const command = reviseProposalEngineCommand(
                  engine,
                  body,
                  mapReviseProposal(body),
                  metadata,
                );
                if (!command.ok) return command;
                const revised = await engine.reviseProposal(command.value);
                if (!revised.ok) return revised;
                return success({
                  status: "proposal_revised",
                  summary: `Rebuilt the ghost proposal from live W${revised.value.proposal.baseWorldRevision} as P${revised.value.proposal.plan.revision}.`,
                  proposalId: revised.value.proposal.id,
                  proposalRevision: revised.value.proposal.plan.revision,
                  affectedIds: revised.value.proposal.affectedObjectIds,
                  nextAction: "Run the recovered candidate rehearsal against the live constraints.",
                });
              },
            );
          case "run_pour_rehearsal":
            return this.executeMutation(
              invocation,
              RunPourRehearsalBodySchema,
              async (engine, body, metadata) => {
                const mapped = mapRunRehearsal(body);
                if (mapped.target === "candidate") {
                  if (
                    mapped.proposalId === undefined ||
                    mapped.expectedProposalRevision === undefined
                  ) {
                    return failure({
                      code: "invalid_operation",
                      message: "Candidate rehearsal requires an exact proposal fingerprint.",
                    });
                  }
                  const exact = activeProposalExact(
                    engine,
                    mapped.proposalId,
                    mapped.expectedProposalRevision,
                  );
                  if (!exact.ok) return exact;
                }
                const rehearsed = await engine.runRehearsal({
                  actorId: AGENT_ACTOR_ID,
                  expectedWorldRevision: mapped.expectedWorldRevision,
                  expectedPlanRevision: mapped.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                  target: mapped.target,
                });
                if (!rehearsed.ok) return rehearsed;
                const metrics = rehearsed.value.report.metrics;
                const baselineMetrics = currentContext(engine, AGENT_ACTOR_ID).baselineRehearsal
                  ?.report.metrics;
                const focusEvent =
                  rehearsed.value.report.events.find((event) => event.severity === "critical") ??
                  rehearsed.value.report.events[0];
                return success({
                  status: "rehearsal_ready",
                  summary: `${mapped.target === "baseline" ? "Baseline" : "Candidate"} rehearsal recorded ${metrics.conflictCount} conflicts, ${metrics.blockageDurationSeconds}s protected-access blockage, and ${metrics.totalQueueSeconds}s queue time.`,
                  rehearsalId: rehearsed.value.id,
                  affectedIds: rehearsed.value.report.events.map((event) => event.id),
                  nextAction:
                    mapped.target === "candidate" && metrics.criticalConflictCount === 0
                      ? "Request human review if the protected-access and delivery gates also pass."
                      : "Inspect and focus the blocking events before revising the plan.",
                  ...(focusEvent === undefined
                    ? {}
                    : { focus: { targetId: focusEvent.id, pointMm: focusEvent.focus } }),
                  details: {
                    metrics: {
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
                      minimum_worker_clearance_mm: metrics.minimumWorkerVehicleClearanceMm,
                      crane_violations: metrics.craneZoneViolations,
                      vehicle_overlap_events: metrics.vehicleOverlapEvents,
                      minimum_vehicle_clearance_mm: metrics.minimumVehicleClearanceMm,
                      average_turnaround_seconds: metrics.averageTruckTurnaroundSeconds,
                      pour_idle_seconds: metrics.pourIdleSeconds,
                      first_unload_start_second: metrics.firstUnloadStartSecond,
                      last_unload_complete_second: metrics.lastUnloadCompleteSecond,
                      completed_trucks: metrics.completedTruckCount,
                      delivered_cubic_yards: metrics.deliveredConcreteVolumeCubicYards,
                    },
                    ...(mapped.target !== "candidate" || baselineMetrics === undefined
                      ? {}
                      : {
                          baseline_delta: {
                            conflicts: metrics.conflictCount - baselineMetrics.conflictCount,
                            critical_conflicts:
                              metrics.criticalConflictCount - baselineMetrics.criticalConflictCount,
                            blocking_conflicts:
                              metrics.blockingConflictCount - baselineMetrics.blockingConflictCount,
                            blockage_seconds:
                              metrics.blockageDurationSeconds -
                              baselineMetrics.blockageDurationSeconds,
                            reversing: metrics.reversingCount - baselineMetrics.reversingCount,
                            queue_seconds:
                              metrics.totalQueueSeconds - baselineMetrics.totalQueueSeconds,
                            service_queue_seconds:
                              metrics.totalServiceQueueSeconds -
                              baselineMetrics.totalServiceQueueSeconds,
                            worker_proximity_events:
                              metrics.workerVehicleProximityEvents -
                              baselineMetrics.workerVehicleProximityEvents,
                            crane_violations:
                              metrics.craneZoneViolations - baselineMetrics.craneZoneViolations,
                            vehicle_overlap_events:
                              metrics.vehicleOverlapEvents - baselineMetrics.vehicleOverlapEvents,
                            average_turnaround_seconds:
                              metrics.averageTruckTurnaroundSeconds -
                              baselineMetrics.averageTruckTurnaroundSeconds,
                            pour_idle_seconds:
                              metrics.pourIdleSeconds - baselineMetrics.pourIdleSeconds,
                          },
                        }),
                  },
                });
              },
            );
          case "run_robustness_rehearsal":
            return this.executeMutation(
              invocation,
              RunRobustnessRehearsalBodySchema,
              async (engine, body, metadata) => {
                const mapped = mapRunRobustness(body);
                const exact = activeProposalExact(
                  engine,
                  mapped.proposalId,
                  mapped.expectedProposalRevision,
                );
                if (!exact.ok) return exact;
                const rehearsed = await engine.runRobustness({
                  actorId: AGENT_ACTOR_ID,
                  expectedWorldRevision: mapped.expectedWorldRevision,
                  expectedPlanRevision: mapped.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                  profile: mapped.profile,
                });
                if (!rehearsed.ok) return rehearsed;
                const report = rehearsed.value.report;
                const episodes = groupHazardEpisodes(report.worstCaseReport.events);
                const focusEpisode =
                  episodes.find((episode) => episode.severity === "critical") ?? episodes[0];
                return success({
                  status: "robustness_ready",
                  summary: `${report.profile} recorded ${report.passedScenarioCount}/${report.scenarioCount} perturbed conditions passing; nominal ${report.nominalSummary.passed ? "passed" : "failed"}.`,
                  proposalId: rehearsed.value.proposalId,
                  proposalRevision: rehearsed.value.planRevision,
                  robustnessId: rehearsed.value.id,
                  affectedIds: [rehearsed.value.id, report.worstScenario.id],
                  nextAction: report.robust
                    ? "Request superintendent review after confirming the exact nominal candidate rehearsal is recorded."
                    : "Inspect the worst condition and revise the candidate before requesting review.",
                  ...(focusEpisode === undefined
                    ? {}
                    : {
                        focus: {
                          targetId: focusEpisode.entityIds[0] ?? rehearsed.value.id,
                          pointMm: focusEpisode.focus,
                        },
                      }),
                  details: {
                    robustness: projectCompactRobustnessEvidence(rehearsed.value),
                  },
                });
              },
            );
          case "ask_field_question":
            return this.executeMutation(
              invocation,
              AskFieldQuestionBodySchema,
              async (engine, body, metadata) => {
                const mapped = mapAskFieldQuestion(currentContext(engine, AGENT_ACTOR_ID), body);
                if (!mapped.ok) return mapped;
                const asked = await engine.askFieldQuestion({
                  actorId: AGENT_ACTOR_ID,
                  expectedWorldRevision: mapped.value.expectedWorldRevision,
                  expectedPlanRevision: mapped.value.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                  questionKind: mapped.value.questionKind,
                  targetId: mapped.value.targetId,
                  question: mapped.value.question,
                });
                if (!asked.ok) return asked;
                return success({
                  status: "field_question_asked",
                  summary: `Asked the superintendent to confirm ${asked.value.targetName} at exact W${asked.value.worldRevision}/P${asked.value.planRevision}.`,
                  affectedIds: [asked.value.id, asked.value.targetId],
                  nextAction:
                    "Wait for the superintendent's typed answer; the agent cannot answer or commit field truth.",
                  focus: { targetId: asked.value.targetId, pointMm: asked.value.position },
                  details: {
                    field_question: {
                      id: asked.value.id,
                      kind: asked.value.kind,
                      target_id: asked.value.targetId,
                      target_name: asked.value.targetName,
                      status: asked.value.status,
                      allowed_answers: toSiteWireValue(asked.value.allowedAnswers),
                    },
                  },
                });
              },
            );
          case "request_plan_review":
            return this.executeMutation(
              invocation,
              RequestPlanReviewBodySchema,
              async (engine, body, metadata) => {
                const mapped = mapRequestReview(body);
                const exact = activeProposalExact(
                  engine,
                  mapped.proposalId,
                  mapped.expectedProposalRevision,
                );
                if (!exact.ok) return exact;
                const candidate = currentContext(engine, AGENT_ACTOR_ID).candidateRehearsal;
                if (candidate === undefined) {
                  return failure({ code: "rehearsal_required", reason: "missing" });
                }
                if (candidate.id !== mapped.rehearsalId) {
                  return failure({
                    code: "not_found",
                    resource: "current_rehearsal",
                    id: mapped.rehearsalId,
                  });
                }
                const requested = await engine.requestReview({
                  actorId: AGENT_ACTOR_ID,
                  expectedWorldRevision: mapped.expectedWorldRevision,
                  expectedPlanRevision: mapped.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                  note: mapped.note,
                });
                if (!requested.ok) return requested;
                return success({
                  status: "review_requested",
                  summary: `Requested superintendent review for exact W${requested.value.worldRevision}/P${requested.value.planRevision}.`,
                  proposalId: exact.value.proposal.id,
                  proposalRevision: exact.value.proposal.plan.revision,
                  rehearsalId: requested.value.rehearsalArtifactId,
                  reviewRequestId: requested.value.id,
                  nextAction: "The superintendent must review and approve this exact fingerprint.",
                });
              },
            );
          case "undo_agent_change":
            return this.executeMutation(
              invocation,
              UndoAgentChangeBodySchema,
              async (engine, body, metadata) => {
                const mapped = mapUndoAgentChange(body);
                const context = currentContext(engine, AGENT_ACTOR_ID);
                if (context.activeProposal?.proposal.id !== mapped.proposalId) {
                  return failure({
                    code: "not_found",
                    resource: "proposal",
                    id: mapped.proposalId,
                  });
                }
                const undone = await engine.undoLatest({
                  actorId: AGENT_ACTOR_ID,
                  expectedWorldRevision: mapped.expectedWorldRevision,
                  expectedPlanRevision: mapped.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                  targetActivityId: mapped.targetActivityId,
                  reason: mapped.reason,
                });
                if (!undone.ok) return undone;
                return success({
                  status: "agent_change_undone",
                  summary: `Compensated ${undone.value.compensatedActivityId} exactly as P${undone.value.restoredAsRevision}.`,
                  affectedIds: [undone.value.compensatedActivityId],
                  nextAction: "Read the live state before making another proposal.",
                });
              },
            );
          case "human_locked_world_event":
            return this.executeMutation(
              invocation,
              HumanLockedWorldEventBodySchema,
              async (engine, body, metadata) => {
                const mapped = await mapHumanWorldEvent(body, HUMAN_ACTOR_ID, metadata.occurredAt);
                const changed = await engine.applyWorldEvent({
                  actorId: HUMAN_ACTOR_ID,
                  expectedWorldRevision: mapped.event.expectedWorldRevision,
                  expectedPlanRevision: mapped.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                  eventId: mapped.event.id,
                  summary: mapped.event.summary,
                  changes: mapped.event.changes,
                });
                if (!changed.ok) return changed;
                return success({
                  status: "world_changed",
                  summary: `${changed.value.reason} Live state is now W${changed.value.revision}; P${engine.plan.revision} must be rechecked.`,
                  ...(changed.value.sourceEvent === undefined
                    ? {}
                    : {
                        affectedIds: changed.value.sourceEvent.changes.map(
                          (change) => change.constraintId,
                        ),
                      }),
                  nextAction:
                    "The agent must read W again and rebuild its proposal before rehearsal.",
                });
              },
            );
          case "human_answer_field_question":
            return this.executeMutation(
              invocation,
              HumanAnswerFieldQuestionBodySchema,
              async (engine, body, metadata) => {
                const mapped = mapAnswerFieldQuestion(body);
                const answered = await engine.answerFieldQuestion({
                  actorId: HUMAN_ACTOR_ID,
                  expectedWorldRevision: mapped.expectedWorldRevision,
                  expectedPlanRevision: mapped.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                  questionId: mapped.questionId,
                  answer: mapped.answer,
                });
                if (!answered.ok) return answered;
                const answer = answered.value.answer;
                if (answer === undefined) {
                  throw new Error("The committed field answer did not include its world evidence.");
                }
                return success({
                  status: "field_truth_locked",
                  summary: `Locked superintendent field truth for ${answered.value.targetName}; live state advanced to W${answer.worldRevision}.`,
                  affectedIds: [
                    answered.value.id,
                    answered.value.targetId,
                    `constraint-${answered.value.id}`,
                  ],
                  nextAction:
                    "The agent must reread the new world, compose a fresh route, and rehearse again.",
                  focus: { targetId: answered.value.targetId, pointMm: answered.value.position },
                  details: {
                    field_question: {
                      id: answered.value.id,
                      kind: answered.value.kind,
                      target_id: answered.value.targetId,
                      target_name: answered.value.targetName,
                      status: answered.value.status,
                      answer_world_revision: answer.worldRevision,
                      world_event_id: answer.worldEventId,
                    },
                  },
                });
              },
            );
          case "human_approve_plan":
            return this.executeMutation(
              invocation,
              HumanApprovePlanBodySchema,
              async (engine, body, metadata) => {
                const mapped = mapGrantApproval(body);
                const approved = await engine.grantApproval({
                  actorId: HUMAN_ACTOR_ID,
                  expectedWorldRevision: mapped.expectedWorldRevision,
                  expectedPlanRevision: mapped.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                  requestId: mapped.requestId,
                  note: mapped.note,
                });
                if (!approved.ok) return approved;
                const briefing = await engine.generateBriefing({
                  actorId: HUMAN_ACTOR_ID,
                  expectedWorldRevision: mapped.expectedWorldRevision,
                  expectedPlanRevision: mapped.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                });
                if (!briefing.ok) {
                  throw new Error(
                    `Approved plan could not generate its briefing: ${briefing.error.code}`,
                  );
                }
                return success({
                  status: "plan_approved",
                  summary: `Maya Chen approved exact W${approved.value.worldRevision}/P${approved.value.planRevision}; briefing ${briefing.value.id} is ready.`,
                  approvalId: approved.value.id,
                  briefingId: briefing.value.id,
                  rehearsalId: approved.value.rehearsalArtifactId,
                  nextAction:
                    "Open the shift briefing or use exact undo if field conditions change.",
                });
              },
            );
          case "human_exact_undo":
            return this.executeMutation(
              invocation,
              HumanExactUndoBodySchema,
              async (engine, body, metadata) => {
                const mapped = mapHumanUndo(body);
                const undone = await engine.undoLatest({
                  actorId: HUMAN_ACTOR_ID,
                  expectedWorldRevision: mapped.expectedWorldRevision,
                  expectedPlanRevision: mapped.expectedPlanRevision,
                  occurredAt: metadata.occurredAt,
                  targetActivityId: mapped.targetActivityId,
                  reason: mapped.reason,
                });
                if (!undone.ok) return undone;
                return success({
                  status: "change_undone",
                  summary: `Restored ${undone.value.kind} revision ${undone.value.restoredFromRevision} exactly as revision ${undone.value.restoredAsRevision}.`,
                  affectedIds: [undone.value.compensatedActivityId],
                  nextAction:
                    "Read the live room because the revision changed during compensation.",
                });
              },
            );
        }
      } catch (error) {
        const failure = this.integrityFailure(error);
        if (failure !== undefined) return failure;
        throw error;
      }
    });
    try {
      return await queued;
    } catch (error) {
      const failure = this.integrityFailure(error);
      if (failure !== undefined) return failure;
      throw error;
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const match = /^\/api\/site-rooms\/([^/]+)\/stream$/.exec(url.pathname);
    if (
      match === null ||
      request.method !== "GET" ||
      request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
    ) {
      return new Response("Not found", { status: 404 });
    }
    let roomId: string;
    try {
      roomId = decodeURIComponent(match[1] ?? "");
    } catch {
      return new Response("Not found", { status: 404 });
    }
    const parsed = SiteRoomIdSchema.safeParse(roomId);
    if (!parsed.success) return new Response("Not found", { status: 404 });
    return this.enqueue(async () => {
      if (!this.roomProvisioned(parsed.data)) {
        return new Response("Open this workspace in Shiftscape before connecting to its stream.", {
          status: 409,
        });
      }
      const requestedRole: SiteStreamRole =
        request.headers.get(SITE_STREAM_ROLE_HEADER) === "human" ? "human" : "agent";
      const activeStreams = this.ctx.getWebSockets();
      const activeAgentStreams = activeStreams.filter(
        (webSocket) => siteRoomStreamRole(webSocket) === "agent",
      ).length;
      if (siteRoomStreamCapacityReached(activeStreams.length, requestedRole, activeAgentStreams)) {
        return new Response("This workspace already has the maximum number of live views.", {
          status: 429,
          headers: { "Retry-After": "30" },
        });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      if (client === undefined || server === undefined) {
        return new Response("WebSocket initialization failed", { status: 500 });
      }
      const attachment: SiteRoomStreamAttachment = { roomId: parsed.data, role: requestedRole };
      server.serializeAttachment(attachment);
      this.ctx.acceptWebSocket(server);
      const responseHeaders = new Headers();
      const requestedProtocol = request.headers.get("Sec-WebSocket-Protocol");
      if (requestedRole === "human" && requestedProtocol !== null) {
        responseHeaders.set("Sec-WebSocket-Protocol", requestedProtocol);
      }
      return new Response(null, { status: 101, webSocket: client, headers: responseHeaders });
    });
  }

  webSocketMessage(webSocket: WebSocket): void {
    webSocket.close(1008, "The site-room stream is server-to-client only.");
  }

  webSocketClose(...reportedClose: [WebSocket, number, string]): void {
    void reportedClose;
    // The hibernation callback reports a socket that has already closed. In particular,
    // peer disconnects can report reserved code 1006, which must never be sent in a close
    // frame. Cleanup is owned by the runtime, so there is nothing to echo back here.
  }
}
