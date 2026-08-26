import { DurableObject } from "cloudflare:workers";
import { type ZodType, z } from "zod";

import type {
  ProposalRecord,
  RoomAuthorityPolicy,
  RoomContext,
  RoomFailure,
  RoomResult,
  SiteRoomState,
  SiteRoomStateStamp,
} from "../src/room/contracts.js";
import { SiteRoomEngine } from "../src/room/engine.js";
import { sha256Hex } from "../src/room/immutability.js";
import { createRiversideWorld, riversideBaselinePlan } from "../src/site/index.js";
import {
  deriveServiceDwellSeconds,
  distanceMm,
  polygonCentroid,
  type PointMm,
  type ProposalUncertainty,
  type SiteRoute,
  type SiteWorld,
  type TruckMovementPlan,
} from "../src/spatial/index.js";
import type { SiteJsonValue, SiteToolResult } from "../src/webmcp/site-contracts.js";
import type { SiteRoomInvocation } from "./site-contracts.js";
import {
  mapCreateProposal,
  mapGrantApproval,
  mapHumanUndo,
  mapHumanWorldEvent,
  mapReadBriefing,
  mapReviseProposal,
  mapRunRehearsal,
  mapRequestReview,
  mapUndoAgentChange,
  projectCompactMutation,
  projectCompactSiteState,
  projectFocusRehearsalEvent,
  projectFullSiteContext,
  projectSiteContextHead,
  toSiteWireValue,
  type CreateProposalCommand,
  type PourMovementDecision,
  type ProposalChangeDecision,
  type ReviseProposalCommand,
} from "./site-domain-adapter.js";
import {
  CreatePourProposalBodySchema,
  FocusRehearsalEventQuerySchema,
  HumanClaimBodySchema,
  HumanApprovePlanBodySchema,
  HumanExactUndoBodySchema,
  HumanLockedWorldEventBodySchema,
  ReadShiftBriefingQuerySchema,
  ReadSiteStateQuerySchema,
  RequestPlanReviewBodySchema,
  RevisePourProposalBodySchema,
  RunPourRehearsalBodySchema,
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
const MAX_SITE_ROOM_ACTIVITY = 512;
const MAX_SITE_ROOM_WORLD_REVISIONS = 96;
const MAX_SITE_ROOM_PLAN_REVISIONS = 192;
const MAX_SITE_ROOM_PROPOSALS = 128;
const MAX_SITE_ROOM_REHEARSALS = 128;
const MAX_SITE_ROOM_DECISIONS = 96;
const MAX_AGENT_SITE_ROOM_ACTIVITY = 384;
const MAX_AGENT_SITE_ROOM_PLAN_REVISIONS = 128;
export const MAX_AGENT_SITE_ROOM_PROPOSALS = 96;
const MAX_AGENT_SITE_ROOM_REHEARSALS = 96;
const MAX_AGENT_SITE_ROOM_REVIEW_REQUESTS = 64;

export function siteRoomStateExceedsCapacity(stamp: SiteRoomStateStamp): boolean {
  return (
    stamp.activityCount > MAX_SITE_ROOM_ACTIVITY ||
    stamp.worldHistoryLength > MAX_SITE_ROOM_WORLD_REVISIONS ||
    stamp.planHistoryLength > MAX_SITE_ROOM_PLAN_REVISIONS ||
    stamp.proposalCount > MAX_SITE_ROOM_PROPOSALS ||
    stamp.rehearsalCount > MAX_SITE_ROOM_REHEARSALS ||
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
}

interface MutationMetadata {
  readonly occurredAt: string;
  readonly payloadHash: string;
}

interface MutationProjection {
  readonly status: string;
  readonly summary: string;
  readonly proposalId?: string;
  readonly proposalRevision?: number;
  readonly rehearsalId?: string;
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

function movementFromDecision(
  world: SiteWorld,
  decision: PourMovementDecision,
  identity: string,
): RoomResult<TruckMovementPlan> {
  if (!world.trucks.some((truck) => truck.id === decision.truckId)) {
    return failure({ code: "not_found", resource: "truck", id: decision.truckId });
  }
  const route = world.routes.find((candidate) => candidate.id === decision.routeId);
  if (route === undefined) {
    return failure({ code: "not_found", resource: "route", id: decision.routeId });
  }
  return success({
    id: `movement-${identity}-${decision.truckId}`,
    truckId: decision.truckId,
    routeId: decision.routeId,
    scheduledArrivalSecond: decision.scheduledArrivalSecond,
    serviceAtDistanceMm: serviceDistanceForRoute(world, route),
    serviceDwellSeconds: serviceDwellSecondsForTruck(world, decision.truckId),
  });
}

function affectedObjects(world: SiteWorld, movements: readonly TruckMovementPlan[]): string[] {
  const ids = new Set<string>([world.pourRequirement.zoneId]);
  for (const movement of movements) {
    ids.add(movement.truckId);
    ids.add(movement.routeId);
    const route = world.routes.find((candidate) => candidate.id === movement.routeId);
    if (route !== undefined) ids.add(route.entryGateId);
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
  const movements: TruckMovementPlan[] = [];
  for (const movement of mapped.movements) {
    const prepared = movementFromDecision(engine.world.snapshot, movement, identity);
    if (!prepared.ok) return prepared;
    movements.push(prepared.value);
  }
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
      movements,
    },
    rationale: [mapped.reason, ...mapped.rationale],
    affectedObjectIds: affectedObjects(engine.world.snapshot, movements),
    uncertainties: uncertainties.value,
  });
}

function findMovement(
  movements: readonly TruckMovementPlan[],
  truckId: string,
): TruckMovementPlan | undefined {
  return movements.find((movement) => movement.truckId === truckId);
}

function applyProposalChange(
  world: SiteWorld,
  movements: readonly TruckMovementPlan[],
  change: ProposalChangeDecision,
  identity: string,
): RoomResult<readonly TruckMovementPlan[]> {
  const next = [...movements];
  switch (change.kind) {
    case "schedule_truck": {
      if (findMovement(next, change.movement.truckId) !== undefined) {
        return failure({
          code: "invalid_operation",
          message: `${change.movement.truckId} is already scheduled.`,
        });
      }
      const movement = movementFromDecision(world, change.movement, identity);
      if (!movement.ok) return movement;
      next.push(movement.value);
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
      let replacement: TruckMovementPlan;
      if (change.kind === "reschedule_truck") {
        replacement = { ...current, scheduledArrivalSecond: change.scheduledArrivalSecond };
      } else {
        const route = world.routes.find((candidate) => candidate.id === change.routeId);
        if (route === undefined) {
          return failure({ code: "not_found", resource: "route", id: change.routeId });
        }
        replacement = {
          ...current,
          routeId: route.id,
          serviceAtDistanceMm: serviceDistanceForRoute(world, route),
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
  let movements: readonly TruckMovementPlan[] = active.proposal.plan.movements.map((movement) => ({
    ...movement,
    id: `movement-${identity}-${movement.truckId}`,
  }));
  for (const change of mapped.changes) {
    const applied = applyProposalChange(engine.world.snapshot, movements, change, identity);
    if (!applied.ok) return applied;
    movements = applied.value;
  }
  const routeNames = [
    ...new Set(
      movements
        .map((movement) =>
          engine.world.snapshot.routes.find((route) => route.id === movement.routeId),
        )
        .filter((route) => route !== undefined)
        .map((route) => route.name),
    ),
  ];
  const title =
    routeNames.length === 1
      ? `${routeNames[0]?.replace(/\s+loop$/iu, "") ?? "Recovered pour"} sequence`
      : "Revised concrete-pour sequence";
  const affectedObjectIds = affectedObjects(engine.world.snapshot, movements);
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

  private persistState(state: SiteRoomState, occurredAt: string): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO site_room_state (singleton, state_json, updated_at)
       VALUES (1, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`,
      JSON.stringify(state),
      occurredAt,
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
  ): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO site_room_operations
       (operation_id, route, payload_hash, response_status, response_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      operationId,
      route,
      payloadHash,
      response.status,
      JSON.stringify(response.body),
      occurredAt,
    );
  }

  private operationCount(scope: "all" | "agent" | "human" = "all"): number {
    const where =
      scope === "human"
        ? " WHERE route LIKE 'human_%'"
        : scope === "agent"
          ? " WHERE route NOT LIKE 'human_%'"
          : "";
    return this.ctx.storage.sql
      .exec<{ readonly count: number }>(
        `SELECT COUNT(*) AS count FROM site_room_operations${where}`,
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
      this.ctx.storage.transactionSync(() => this.persistState(engine.exportState(), occurredAt));
      return engine;
    }
    const hydrated = await SiteRoomEngine.hydrate(
      JSON.parse(row.state_json) as unknown,
      riversideRoomAuthorityPolicy,
    );
    if (!hydrated.ok) {
      throw new Error(`Persisted Riverside room failed hydration: ${hydrated.error.code}`);
    }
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

    const engine = await this.loadEngine();
    const beforeHead = wireObject(projectSiteContextHead(currentContext(engine)));
    const beforeState = JSON.stringify(engine.exportState());
    const occurredAt = new Date().toISOString();
    const result = await mutate(engine, parsed.data, { occurredAt, payloadHash });
    if (!result.ok) {
      const response = this.failureResponse(result.error, engine, operationId);
      this.ctx.storage.transactionSync(() => {
        this.insertOperation(operationId, invocation.route, payloadHash, response, occurredAt);
      });
      return response;
    }

    if (siteRoomStateExceedsMutationCapacity(engine.stateStamp, invocation.route)) {
      const response = this.capacityFailure(operationId, beforeHead);
      this.ctx.storage.transactionSync(() => {
        this.insertOperation(operationId, invocation.route, payloadHash, response, occurredAt);
      });
      return response;
    }

    const state = engine.exportState();
    const stateChanged = JSON.stringify(state) !== beforeState;
    if (stateChanged) {
      const validated = await SiteRoomEngine.hydrate(state, riversideRoomAuthorityPolicy);
      if (!validated.ok) {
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

    this.ctx.storage.transactionSync(() => {
      if (stateChanged) this.persistState(state, occurredAt);
      this.insertOperation(operationId, invocation.route, payloadHash, response, occurredAt);
    });
    if (stateChanged) this.broadcastChange(engine, operationId);
    return response;
  }

  private async readCompactContext(input: unknown): Promise<SiteRoomRpcResponse> {
    const parsed = ReadSiteStateQuerySchema.safeParse(input);
    if (!parsed.success) return this.schemaFailure(parsed.error);
    const engine = await this.loadEngine();
    const context = currentContext(engine, AGENT_ACTOR_ID);
    const head = projectSiteContextHead(context);
    const hasRequestedProjection =
      (parsed.data.include?.length ?? 0) > 0 || (parsed.data.object_ids?.length ?? 0) > 0;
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
        ),
      ),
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
    const briefing = [...engine.exportState().briefings]
      .reverse()
      .find(
        (candidate) =>
          candidate.worldRevision === engine.world.revision &&
          candidate.planRevision === engine.plan.revision,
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
        webSocket.close(1011, "Unable to deliver the committed room update.");
      }
    }
  }

  async invoke(invocation: SiteRoomInvocation): Promise<SiteRoomRpcResponse> {
    return this.enqueue(async () => {
      const roomId = SiteRoomIdSchema.safeParse(invocation.roomId);
      if (!roomId.success) return this.schemaFailure(roomId.error);
      if (invocation.route === "human_claim") {
        const body = HumanClaimBodySchema.safeParse(invocation.body);
        if (!body.success) return this.schemaFailure(body.error);
        this.migrateSchema();
        this.bindRoomId(roomId.data);
        return this.claimHumanCapability(invocation.humanCapability);
      }
      if (!this.roomProvisioned(roomId.data)) return this.roomNotProvisionedFailure();
      const requiresHumanCapability =
        invocation.route === "read_full_site_context" || invocation.route.startsWith("human_");
      if (requiresHumanCapability && !(await this.hasHumanCapability(invocation.humanCapability))) {
        return this.capabilityFailure();
      }
      switch (invocation.route) {
        case "read_site_state":
          return this.readCompactContext(invocation.body);
        case "read_full_site_context":
          return this.readFullContext(invocation.body);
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
                return failure({ code: "not_found", resource: "proposal", id: mapped.proposalId });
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
                nextAction: "Open the shift briefing or use exact undo if field conditions change.",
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
                nextAction: "Read the live room because the revision changed during compensation.",
              });
            },
          );
      }
    });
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
    const provisioned = await this.enqueue(async () => this.roomProvisioned(parsed.data));
    if (!provisioned) {
      return new Response("Open this workspace in Shiftscape before connecting to its stream.", {
        status: 409,
      });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    if (client === undefined || server === undefined) {
      return new Response("WebSocket initialization failed", { status: 500 });
    }
    server.serializeAttachment({ roomId: parsed.data });
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(webSocket: WebSocket): void {
    webSocket.close(1008, "The site-room stream is server-to-client only.");
  }

  webSocketClose(webSocket: WebSocket, code: number, reason: string): void {
    webSocket.close(code, reason);
  }
}
