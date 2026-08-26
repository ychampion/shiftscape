import type { ZodType } from "zod";

import { detectConflicts } from "./conflicts.js";
import { canonicalJson, deepFreeze, sha256Hex, stableHash32 } from "./immutability.js";
import { findProtectedPlanObligationViolations } from "./protected-obligations.js";
import type { ProtectedPlanObligationViolation } from "./protected-obligations.js";
import {
  ApplyWorldEventCommandSchema,
  AttachAssumptionEvidenceCommandSchema,
  ApprovalArtifactSchema,
  ApprovalRequestSchema,
  AuthorityPolicySchema,
  BriefingCommandSchema,
  BriefingSchema,
  CompleteCheckpointCommandSchema,
  EngineSeedSchema,
  EngineStateSchema,
  findDirectPlanLifecycleViolations,
  GrantApprovalCommandSchema,
  MAX_ASSUMPTION_EVIDENCE,
  RehearsalArtifactSchema,
  RehearseCommandSchema,
  ReplacePlanCommandSchema,
  RequestApprovalCommandSchema,
  UndoLatestCommandSchema,
  VerifyAssumptionCommandSchema,
} from "./schemas.js";
import type {
  ActivityEntry,
  Actor,
  AuthorityPolicy,
  ApprovalArtifact,
  ApprovalRequest,
  ApplyWorldEventCommand,
  Assumption,
  AttachAssumptionEvidenceCommand,
  Briefing,
  BriefingCommand,
  Checkpoint,
  CompleteCheckpointCommand,
  Conflict,
  DeepReadonly,
  EngineSeed,
  EngineState,
  EngineStateInput,
  GrantApprovalCommand,
  LifecycleSubject,
  PlanRevision,
  PlanSnapshot,
  PlanLifecycleViolation,
  RehearsalArtifact,
  RehearsalPolicy,
  RehearsalResult,
  RehearseCommand,
  ReplacePlanCommand,
  RequestApprovalCommand,
  UndoLatestCommand,
  VerifyAssumptionCommand,
  WorldEvent,
  WorldRevision,
  WorldSnapshot,
} from "./schemas.js";

export type ValidationIssue = DeepReadonly<{
  path: readonly (string | number)[];
  message: string;
}>;

export type DomainFailure =
  | DeepReadonly<{ code: "validation_failed"; issues: readonly ValidationIssue[] }>
  | DeepReadonly<{
      code: "revision_conflict";
      resource: "world" | "plan";
      expected: number;
      actual: number;
    }>
  | DeepReadonly<{ code: "plan_stale"; planWorldRevision: number; currentWorldRevision: number }>
  | DeepReadonly<{ code: "not_found"; resource: string; id: string }>
  | DeepReadonly<{ code: "invalid_operation"; message: string }>
  | DeepReadonly<{
      code: "protected_obligation_violation";
      violations: readonly ProtectedPlanObligationViolation[];
    }>
  | DeepReadonly<{
      code: "plan_lifecycle_violation";
      violations: readonly PlanLifecycleViolation[];
    }>
  | DeepReadonly<{
      code: "actor_not_authorized";
      actorId: string;
      actorKind: Actor["kind"];
    }>
  | DeepReadonly<{ code: "human_verification_required"; actorKind: Actor["kind"] }>
  | DeepReadonly<{ code: "human_approval_required"; actorKind: Actor["kind"] }>
  | DeepReadonly<{ code: "plan_not_ready"; conflicts: readonly Conflict[] }>
  | DeepReadonly<{
      code: "rehearsal_required";
      worldRevision: number;
      planRevision: number;
      reason: "missing" | "rejected";
    }>
  | DeepReadonly<{ code: "approval_request_stale"; requestId: string }>
  | DeepReadonly<{ code: "approval_required" }>
  | DeepReadonly<{ code: "already_approved"; approvalId: string }>
  | DeepReadonly<{ code: "no_reversible_change" }>
  | DeepReadonly<{
      code: "undo_not_permitted";
      actorKind: "agent" | "system";
      targetChangeId: string;
    }>
  | DeepReadonly<{
      code: "target_change_mismatch";
      targetChangeId: string;
      latestReversibleChangeId: string;
    }>;

export type DomainResult<T> =
  Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: DomainFailure }>;

export type PlanAssessment = DeepReadonly<{
  status: "stale" | "blocked" | "rehearsal_required" | "ready" | "approved";
  worldRevision: number;
  planRevision: number;
  planWorldRevision: number;
  conflicts: readonly Conflict[];
  rehearsalFailureReason?: "missing" | "rejected";
  rehearsal?: RehearsalArtifact;
  approval?: ApprovalArtifact;
}>;

export type EngineStateStamp = DeepReadonly<{
  worldRevision: number;
  planRevision: number;
  worldHistoryLength: number;
  planHistoryLength: number;
  ledgerLength: number;
  rehearsalCount: number;
  approvalRequestCount: number;
  approvalCount: number;
}>;

export type UndoResult = DeepReadonly<{
  activityId: string;
  label: string;
  kind: "plan";
  restoredAsRevision: number;
}>;

export type ReversiblePlanChange = DeepReadonly<{
  activityId: string;
  label: string;
  fromRevision: number;
  toRevision: number;
  agentUndoAllowed: boolean;
}>;

function success<T>(value: T): DomainResult<T> {
  return Object.freeze({ ok: true as const, value });
}

function failure(error: DomainFailure): DomainResult<never> {
  return Object.freeze({ ok: false as const, error: deepFreeze(error) });
}

function parseBoundary<T>(schema: ZodType<T>, input: unknown): DomainResult<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    return failure({
      code: "validation_failed",
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map((segment) =>
          typeof segment === "symbol" ? (segment.description ?? "") : segment,
        ),
        message: issue.message,
      })),
    });
  }

  return success(result.data);
}

function nextActivityId(sequence: number): string {
  return `activity-${sequence}`;
}

function planDigestPayload(plan: PlanRevision): unknown {
  return {
    worldRevision: plan.worldRevision,
    planRevision: plan.revision,
    snapshot: plan.snapshot,
  };
}

export function digestPlanRevision(plan: PlanRevision): Promise<string> {
  return sha256Hex(planDigestPayload(plan));
}

type RehearsalDigestSource = Pick<
  RehearsalArtifact,
  | "worldRevision"
  | "planRevision"
  | "scenario"
  | "seed"
  | "actor"
  | "occurredAt"
  | "rehearsalPolicyId"
  | "rehearsalPolicyVersion"
  | "baselineEligible"
  | "metrics"
  | "trace"
  | "globalBlockers"
>;

export function digestRehearsalArtifact(
  world: WorldRevision,
  plan: PlanRevision,
  artifact: RehearsalDigestSource,
): Promise<string> {
  return sha256Hex({
    world,
    plan,
    worldRevision: artifact.worldRevision,
    planRevision: artifact.planRevision,
    scenario: artifact.scenario,
    seed: artifact.seed,
    actor: artifact.actor,
    occurredAt: artifact.occurredAt,
    rehearsalPolicyId: artifact.rehearsalPolicyId,
    rehearsalPolicyVersion: artifact.rehearsalPolicyVersion,
    baselineEligible: artifact.baselineEligible,
    metrics: artifact.metrics,
    trace: artifact.trace,
    globalBlockers: artifact.globalBlockers,
  });
}

export function isAcceptedRehearsal(artifact: RehearsalArtifact): boolean {
  return (
    artifact.metrics.blockingConflicts === 0 &&
    artifact.metrics.blockedTasks === 0 &&
    artifact.metrics.deadlineBreaches === 0 &&
    artifact.globalBlockers.length === 0
  );
}

function minutesFrom(shiftStart: string, timestamp: string): number {
  return Math.round((Date.parse(timestamp) - Date.parse(shiftStart)) / 60_000);
}

function truncateText(value: string, maximum: number): string {
  return value.length <= maximum ? value : `${value.slice(0, maximum - 1)}…`;
}

export function formatBriefingTimestamp(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "shortOffset",
  }).format(new Date(value));
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function applyEvent(snapshot: WorldSnapshot, event: WorldEvent): DomainResult<WorldSnapshot> {
  const shift = snapshot.shift;

  switch (event.type) {
    case "zone_status_changed": {
      const zone = shift.zones.find((candidate) => candidate.id === event.zoneId);
      if (!zone) return failure({ code: "not_found", resource: "zone", id: event.zoneId });
      if (zone.closed === event.closed && zone.reachable === event.reachable) {
        return failure({ code: "invalid_operation", message: "Zone status is unchanged." });
      }

      return success(
        deepFreeze({
          ...snapshot,
          shift: {
            ...shift,
            zones: shift.zones.map((candidate) =>
              candidate.id === event.zoneId
                ? { ...candidate, closed: event.closed, reachable: event.reachable }
                : candidate,
            ),
          },
        }),
      );
    }
    case "zone_capacity_changed": {
      const zone = shift.zones.find((candidate) => candidate.id === event.zoneId);
      if (!zone) return failure({ code: "not_found", resource: "zone", id: event.zoneId });
      if (zone.capacity === event.capacity) {
        return failure({ code: "invalid_operation", message: "Zone capacity is unchanged." });
      }

      return success(
        deepFreeze({
          ...snapshot,
          shift: {
            ...shift,
            zones: shift.zones.map((candidate) =>
              candidate.id === event.zoneId
                ? { ...candidate, capacity: event.capacity }
                : candidate,
            ),
          },
        }),
      );
    }
    case "person_availability_changed": {
      const person = shift.people.find((candidate) => candidate.id === event.personId);
      if (!person) return failure({ code: "not_found", resource: "person", id: event.personId });

      return success(
        deepFreeze({
          ...snapshot,
          shift: {
            ...shift,
            people: shift.people.map((candidate) =>
              candidate.id === event.personId
                ? { ...candidate, availability: event.availability }
                : candidate,
            ),
          },
        }),
      );
    }
    case "asset_availability_changed": {
      const asset = shift.assets.find((candidate) => candidate.id === event.assetId);
      if (!asset) return failure({ code: "not_found", resource: "asset", id: event.assetId });

      return success(
        deepFreeze({
          ...snapshot,
          shift: {
            ...shift,
            assets: shift.assets.map((candidate) =>
              candidate.id === event.assetId
                ? { ...candidate, availability: event.availability }
                : candidate,
            ),
          },
        }),
      );
    }
  }
}

export class ShiftEngine {
  readonly #authorityPolicy: AuthorityPolicy;
  readonly #rehearsalPolicy: RehearsalPolicy;
  readonly #worldHistory: WorldRevision[];
  readonly #planHistory: PlanRevision[];
  readonly #activityLedger: ActivityEntry[];
  readonly #rehearsalHistory: RehearsalArtifact[];
  readonly #approvalRequests: ApprovalRequest[];
  readonly #approvals: ApprovalArtifact[];

  private constructor(source: EngineSeed | EngineStateInput) {
    if ("version" in source) {
      this.#authorityPolicy = deepFreeze(source.authorityPolicy);
      this.#rehearsalPolicy = deepFreeze(source.rehearsalPolicy);
      this.#worldHistory = source.worldHistory.map((revision) => deepFreeze(revision));
      this.#planHistory = source.planHistory.map((revision) => deepFreeze(revision));
      this.#activityLedger = source.activityLedger.map((entry) => deepFreeze(entry));
      this.#rehearsalHistory = source.rehearsalHistory.map((artifact) => deepFreeze(artifact));
      this.#approvalRequests = source.approvalRequests.map((request) => deepFreeze(request));
      this.#approvals = source.approvals.map((approval) => deepFreeze(approval));
      return;
    }

    const seed = source;
    this.#authorityPolicy = deepFreeze(seed.authorityPolicy);
    this.#rehearsalPolicy = deepFreeze(seed.rehearsalPolicy);
    const world = deepFreeze({
      revision: 1,
      snapshot: seed.world,
      createdAt: seed.occurredAt,
      createdBy: seed.actor,
      reason: "Initial shift world",
    });
    const plan = deepFreeze({
      revision: 1,
      worldRevision: 1,
      snapshot: seed.plan,
      createdAt: seed.occurredAt,
      createdBy: seed.actor,
      reason: "Initial shift plan",
    });
    const activity = deepFreeze({
      id: nextActivityId(1),
      sequence: 1,
      occurredAt: seed.occurredAt,
      actor: seed.actor,
      type: "engine_initialized" as const,
      summary: `Initialized ${seed.world.shift.name} with plan "${seed.plan.title}".`,
      worldRevision: 1,
      planRevision: 1,
    });

    this.#worldHistory = [world];
    this.#planHistory = [plan];
    this.#activityLedger = [activity];
    this.#rehearsalHistory = [];
    this.#approvalRequests = [];
    this.#approvals = [];
  }

  static create(input: unknown): DomainResult<ShiftEngine> {
    const parsed = parseBoundary(EngineSeedSchema, input);
    return parsed.ok ? success(new ShiftEngine(parsed.value)) : parsed;
  }

  static async hydrate(
    input: unknown,
    expectedAuthorityPolicyInput: unknown,
  ): Promise<DomainResult<ShiftEngine>> {
    const expectedAuthorityPolicy = parseBoundary(
      AuthorityPolicySchema,
      expectedAuthorityPolicyInput,
    );
    if (!expectedAuthorityPolicy.ok) return expectedAuthorityPolicy;
    const parsed = parseBoundary(EngineStateSchema, input);
    if (!parsed.ok) return parsed;
    if (
      canonicalJson(parsed.value.authorityPolicy) !== canonicalJson(expectedAuthorityPolicy.value)
    ) {
      return failure({
        code: "validation_failed",
        issues: [
          {
            path: ["authorityPolicy"],
            message: "Persisted authority policy does not match the server-owned policy.",
          },
        ],
      });
    }

    const worldsByRevision = new Map(
      parsed.value.worldHistory.map((world) => [world.revision, world]),
    );
    const plansByRevision = new Map(parsed.value.planHistory.map((plan) => [plan.revision, plan]));
    const rehearsalDigestChecks = await Promise.all(
      parsed.value.rehearsalHistory.map(async (artifact) => {
        const world = worldsByRevision.get(artifact.worldRevision);
        const plan = plansByRevision.get(artifact.planRevision);
        return world && plan
          ? (await digestRehearsalArtifact(world, plan, artifact)) === artifact.resultDigest
          : false;
      }),
    );
    const invalidRehearsalIndex = rehearsalDigestChecks.findIndex((matches) => !matches);
    if (invalidRehearsalIndex >= 0) {
      return failure({
        code: "validation_failed",
        issues: [
          {
            path: ["rehearsalHistory", invalidRehearsalIndex, "resultDigest"],
            message: "Rehearsal digest does not match its persisted artifact and fingerprint.",
          },
        ],
      });
    }
    const digestChecks = await Promise.all(
      parsed.value.approvalRequests.map(async (request) => {
        const plan = plansByRevision.get(request.planRevision);
        return plan ? (await digestPlanRevision(plan)) === request.planDigest : false;
      }),
    );
    const invalidIndex = digestChecks.findIndex((matches) => !matches);
    if (invalidIndex >= 0) {
      return failure({
        code: "validation_failed",
        issues: [
          {
            path: ["approvalRequests", invalidIndex, "planDigest"],
            message: "Approval request digest does not match its persisted plan revision.",
          },
        ],
      });
    }

    return success(new ShiftEngine(parsed.value));
  }

  get world(): WorldRevision {
    return this.#worldHistory[this.#worldHistory.length - 1] as WorldRevision;
  }

  get plan(): PlanRevision {
    return this.#planHistory[this.#planHistory.length - 1] as PlanRevision;
  }

  get rehearsalPolicy(): RehearsalPolicy {
    return this.#rehearsalPolicy;
  }

  get authorityPolicy(): AuthorityPolicy {
    return this.#authorityPolicy;
  }

  get worldHistory(): readonly WorldRevision[] {
    return deepFreeze([...this.#worldHistory]);
  }

  get planHistory(): readonly PlanRevision[] {
    return deepFreeze([...this.#planHistory]);
  }

  get activityLedger(): readonly ActivityEntry[] {
    return deepFreeze([...this.#activityLedger]);
  }

  get rehearsalHistory(): readonly RehearsalArtifact[] {
    return deepFreeze([...this.#rehearsalHistory]);
  }

  get approvalRequests(): readonly ApprovalRequest[] {
    return deepFreeze([...this.#approvalRequests]);
  }

  get approvals(): readonly ApprovalArtifact[] {
    return deepFreeze([...this.#approvals]);
  }

  exportState(): EngineState {
    return deepFreeze({
      version: 3 as const,
      authorityPolicy: this.#authorityPolicy,
      rehearsalPolicy: this.#rehearsalPolicy,
      worldHistory: [...this.#worldHistory],
      planHistory: [...this.#planHistory],
      activityLedger: [...this.#activityLedger],
      rehearsalHistory: [...this.#rehearsalHistory],
      approvalRequests: [...this.#approvalRequests],
      approvals: [...this.#approvals],
    });
  }

  get stateStamp(): EngineStateStamp {
    return deepFreeze({
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
      worldHistoryLength: this.#worldHistory.length,
      planHistoryLength: this.#planHistory.length,
      ledgerLength: this.#activityLedger.length,
      rehearsalCount: this.#rehearsalHistory.length,
      approvalRequestCount: this.#approvalRequests.length,
      approvalCount: this.#approvals.length,
    });
  }

  getLatestReversiblePlanChange(): ReversiblePlanChange | undefined {
    const compensated = new Set(
      this.#activityLedger.flatMap((entry) =>
        entry.compensatesActivityId ? [entry.compensatesActivityId] : [],
      ),
    );
    const entry = [...this.#activityLedger]
      .reverse()
      .find(
        (candidate) =>
          candidate.reversibleChange?.kind === "plan" && !compensated.has(candidate.id),
      );
    if (!entry?.reversibleChange) return undefined;

    return deepFreeze({
      activityId: entry.id,
      label: entry.reversibleChange.label,
      fromRevision: entry.reversibleChange.fromRevision,
      toRevision: entry.reversibleChange.toRevision,
      agentUndoAllowed: entry.type === "plan_revised" && entry.actor.kind === "agent",
    });
  }

  private guardRevisions(
    expectedWorldRevision: number,
    expectedPlanRevision?: number,
  ): DomainFailure | undefined {
    if (expectedWorldRevision !== this.world.revision) {
      return deepFreeze({
        code: "revision_conflict",
        resource: "world",
        expected: expectedWorldRevision,
        actual: this.world.revision,
      });
    }
    if (expectedPlanRevision !== undefined && expectedPlanRevision !== this.plan.revision) {
      return deepFreeze({
        code: "revision_conflict",
        resource: "plan",
        expected: expectedPlanRevision,
        actual: this.plan.revision,
      });
    }

    return undefined;
  }

  private guardFreshPlan(): DomainFailure | undefined {
    if (this.plan.worldRevision !== this.world.revision) {
      return deepFreeze({
        code: "plan_stale",
        planWorldRevision: this.plan.worldRevision,
        currentWorldRevision: this.world.revision,
      });
    }

    return undefined;
  }

  private guardAuthorizedActor(actor: Actor): DomainFailure | undefined {
    const authorized = this.#authorityPolicy.actors.find((candidate) => candidate.id === actor.id);
    if (!authorized || authorized.name !== actor.name || authorized.kind !== actor.kind) {
      return deepFreeze({
        code: "actor_not_authorized",
        actorId: actor.id,
        actorKind: actor.kind,
      });
    }

    return undefined;
  }

  private currentAcceptedBaselineRehearsal(): DomainResult<RehearsalArtifact> {
    const currentBaseline = this.#rehearsalHistory.filter(
      (artifact) =>
        artifact.worldRevision === this.world.revision &&
        artifact.planRevision === this.plan.revision &&
        artifact.rehearsalPolicyId === this.#rehearsalPolicy.id &&
        artifact.rehearsalPolicyVersion === this.#rehearsalPolicy.version &&
        artifact.baselineEligible,
    );
    const accepted = [...currentBaseline].reverse().find(isAcceptedRehearsal);
    return accepted
      ? success(accepted)
      : failure({
          code: "rehearsal_required",
          worldRevision: this.world.revision,
          planRevision: this.plan.revision,
          reason: currentBaseline.length > 0 ? "rejected" : "missing",
        });
  }

  private makeActivity(values: Omit<ActivityEntry, "id" | "sequence">): ActivityEntry {
    const sequence = this.#activityLedger.length + 1;
    return deepFreeze({ ...values, id: nextActivityId(sequence), sequence }) as ActivityEntry;
  }

  assessPlan(): PlanAssessment {
    const conflicts = detectConflicts(this.world, this.plan);
    if (this.plan.worldRevision !== this.world.revision) {
      return deepFreeze({
        status: "stale" as const,
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        planWorldRevision: this.plan.worldRevision,
        conflicts,
      });
    }
    if (conflicts.length > 0) {
      return deepFreeze({
        status: "blocked" as const,
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        planWorldRevision: this.plan.worldRevision,
        conflicts,
      });
    }

    const rehearsal = this.currentAcceptedBaselineRehearsal();
    if (!rehearsal.ok) {
      const reason =
        rehearsal.error.code === "rehearsal_required" ? rehearsal.error.reason : "missing";
      return deepFreeze({
        status: "rehearsal_required" as const,
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        planWorldRevision: this.plan.worldRevision,
        conflicts,
        rehearsalFailureReason: reason,
      });
    }

    const approval = [...this.#approvals]
      .reverse()
      .find(
        (candidate) =>
          candidate.worldRevision === this.world.revision &&
          candidate.planRevision === this.plan.revision,
      );
    const approvalRehearsal = approval
      ? this.#rehearsalHistory.find((candidate) => candidate.id === approval.rehearsalArtifactId)
      : undefined;

    return approval
      ? deepFreeze({
          status: "approved" as const,
          worldRevision: this.world.revision,
          planRevision: this.plan.revision,
          planWorldRevision: this.plan.worldRevision,
          conflicts,
          rehearsal: approvalRehearsal ?? rehearsal.value,
          approval,
        })
      : deepFreeze({
          status: "ready" as const,
          worldRevision: this.world.revision,
          planRevision: this.plan.revision,
          planWorldRevision: this.plan.worldRevision,
          conflicts,
          rehearsal: rehearsal.value,
        });
  }

  applyWorldEvent(input: unknown): DomainResult<WorldRevision> {
    const parsed = parseBoundary(ApplyWorldEventCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: ApplyWorldEventCommand = parsed.value;
    const unauthorized = this.guardAuthorizedActor(command.actor);
    if (unauthorized) return failure(unauthorized);
    const stale = this.guardRevisions(command.expectedWorldRevision);
    if (stale) return failure(stale);

    const updated = applyEvent(this.world.snapshot, command.event);
    if (!updated.ok) return updated;

    const before = this.world.revision;
    const revision = before + 1;
    const next = deepFreeze({
      revision,
      snapshot: updated.value,
      createdAt: command.occurredAt,
      createdBy: command.actor,
      reason: command.event.reason,
    });
    const activity = this.makeActivity({
      occurredAt: command.occurredAt,
      actor: command.actor,
      type: "world_changed",
      summary: `${command.event.reason} Active plan ${this.plan.revision} is now stale.`,
      worldRevision: revision,
      planRevision: this.plan.revision,
    });

    this.#worldHistory.push(next);
    this.#activityLedger.push(activity);
    return success(next);
  }

  replacePlan(input: unknown): DomainResult<PlanRevision> {
    const parsed = parseBoundary(ReplacePlanCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: ReplacePlanCommand = parsed.value;
    const unauthorized = this.guardAuthorizedActor(command.actor);
    if (unauthorized) return failure(unauthorized);
    const stale = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (stale) return failure(stale);

    const baseline = this.#planHistory[0]?.snapshot;
    if (!baseline) {
      return failure({ code: "invalid_operation", message: "Initial plan baseline is missing." });
    }
    const protectedViolations = findProtectedPlanObligationViolations(
      baseline,
      command.plan,
      this.world.snapshot,
    );
    if (protectedViolations.length > 0) {
      return failure({
        code: "protected_obligation_violation",
        violations: protectedViolations,
      });
    }
    const lifecycleViolations = findDirectPlanLifecycleViolations(this.plan.snapshot, command.plan);
    if (lifecycleViolations.length > 0) {
      return failure({
        code: "plan_lifecycle_violation",
        violations: lifecycleViolations,
      });
    }

    const before = this.plan.revision;
    const revision = before + 1;
    const next = deepFreeze({
      revision,
      worldRevision: this.world.revision,
      snapshot: command.plan,
      createdAt: command.occurredAt,
      createdBy: command.actor,
      reason: command.reason,
    });
    const activity = this.makeActivity({
      occurredAt: command.occurredAt,
      actor: command.actor,
      type: "plan_revised",
      summary: command.reason,
      worldRevision: this.world.revision,
      planRevision: revision,
      reversibleChange: {
        kind: "plan",
        fromRevision: before,
        toRevision: revision,
        label: command.reason,
      },
    });

    this.#planHistory.push(next);
    this.#activityLedger.push(activity);
    return success(next);
  }

  attachAssumptionEvidence(input: unknown): DomainResult<PlanRevision> {
    const parsed = parseBoundary(AttachAssumptionEvidenceCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: AttachAssumptionEvidenceCommand = parsed.value;
    const unauthorized = this.guardAuthorizedActor(command.actor);
    if (unauthorized) return failure(unauthorized);
    const stale = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (stale) return failure(stale);
    const stalePlan = this.guardFreshPlan();
    if (stalePlan) return failure(stalePlan);

    const target = this.plan.snapshot.assumptions.find(
      (assumption) => assumption.id === command.assumptionId,
    );
    if (!target) {
      return failure({ code: "not_found", resource: "assumption", id: command.assumptionId });
    }
    if (target.evidence.some((item) => item.id === command.evidence.id)) {
      return failure({
        code: "invalid_operation",
        message: `Assumption evidence ${command.evidence.id} already exists.`,
      });
    }
    if (target.evidence.length >= MAX_ASSUMPTION_EVIDENCE) {
      return failure({
        code: "invalid_operation",
        message: `An assumption may retain at most ${MAX_ASSUMPTION_EVIDENCE} evidence items.`,
      });
    }

    const assumptions = this.plan.snapshot.assumptions.map((assumption): Assumption =>
      assumption.id === command.assumptionId
        ? deepFreeze({
            id: assumption.id,
            text: assumption.text,
            critical: assumption.critical,
            status: "unverified" as const,
            evidence: [
              ...assumption.evidence,
              {
                ...command.evidence,
                attachedAt: command.occurredAt,
                attachedBy: command.actor,
              },
            ],
          })
        : assumption,
    );

    return this.commitPlanMutation(
      command,
      { ...this.plan.snapshot, assumptions },
      "assumption_evidence_attached",
      {
        kind: "assumption_evidence",
        assumptionId: command.assumptionId,
        evidenceId: command.evidence.id,
      },
      `Attached evidence to assumption: ${target.text}`,
    );
  }

  verifyAssumption(input: unknown): DomainResult<PlanRevision> {
    const parsed = parseBoundary(VerifyAssumptionCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: VerifyAssumptionCommand = parsed.value;
    const unauthorized = this.guardAuthorizedActor(command.actor);
    if (unauthorized) return failure(unauthorized);
    const stale = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (stale) return failure(stale);
    const stalePlan = this.guardFreshPlan();
    if (stalePlan) return failure(stalePlan);
    if (command.actor.kind !== "human") {
      return failure({
        code: "human_verification_required",
        actorKind: command.actor.kind,
      });
    }

    const target = this.plan.snapshot.assumptions.find(
      (assumption) => assumption.id === command.assumptionId,
    );
    if (!target) {
      return failure({ code: "not_found", resource: "assumption", id: command.assumptionId });
    }
    if (target.status === "verified") {
      return failure({ code: "invalid_operation", message: "Assumption is already verified." });
    }

    const assumptions = this.plan.snapshot.assumptions.map((assumption): Assumption =>
      assumption.id === command.assumptionId
        ? deepFreeze({
            id: assumption.id,
            text: assumption.text,
            critical: assumption.critical,
            status: "verified" as const,
            evidence: assumption.evidence,
            verification: {
              verifiedAt: command.occurredAt,
              verifiedBy: { ...command.actor, kind: "human" as const },
              evidence: command.evidence,
            },
          })
        : assumption,
    );

    return this.commitPlanMutation(
      command,
      { ...this.plan.snapshot, assumptions },
      "assumption_verified",
      { kind: "assumption_verification", assumptionId: command.assumptionId },
      `Verified assumption: ${target.text}`,
    );
  }

  completeCheckpoint(input: unknown): DomainResult<PlanRevision> {
    const parsed = parseBoundary(CompleteCheckpointCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: CompleteCheckpointCommand = parsed.value;
    const unauthorized = this.guardAuthorizedActor(command.actor);
    if (unauthorized) return failure(unauthorized);
    const stale = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (stale) return failure(stale);
    const stalePlan = this.guardFreshPlan();
    if (stalePlan) return failure(stalePlan);
    if (command.actor.kind !== "human") {
      return failure({
        code: "human_verification_required",
        actorKind: command.actor.kind,
      });
    }

    const target = this.plan.snapshot.checkpoints.find(
      (checkpoint) => checkpoint.id === command.checkpointId,
    );
    if (!target) {
      return failure({ code: "not_found", resource: "checkpoint", id: command.checkpointId });
    }
    if (target.status === "completed") {
      return failure({ code: "invalid_operation", message: "Checkpoint is already completed." });
    }

    const checkpoints = this.plan.snapshot.checkpoints.map((checkpoint): Checkpoint =>
      checkpoint.id === command.checkpointId
        ? deepFreeze({
            id: checkpoint.id,
            label: checkpoint.label,
            status: "completed" as const,
            completedAt: command.occurredAt,
            completedBy: { ...command.actor, kind: "human" as const },
            evidence: command.evidence,
          })
        : checkpoint,
    );

    return this.commitPlanMutation(
      command,
      { ...this.plan.snapshot, checkpoints },
      "checkpoint_completed",
      { kind: "checkpoint_completion", checkpointId: command.checkpointId },
      `Completed checkpoint: ${target.label}`,
    );
  }

  private commitPlanMutation(
    command: Pick<VerifyAssumptionCommand, "actor" | "occurredAt">,
    snapshot: PlanSnapshot,
    type: "assumption_evidence_attached" | "assumption_verified" | "checkpoint_completed",
    lifecycleSubject: LifecycleSubject,
    summary: string,
  ): DomainResult<PlanRevision> {
    const before = this.plan.revision;
    const revision = before + 1;
    const revisionLabel = truncateText(summary, 240);
    const next = deepFreeze({
      revision,
      worldRevision: this.world.revision,
      snapshot,
      createdAt: command.occurredAt,
      createdBy: command.actor,
      reason: revisionLabel,
    });
    const activity = this.makeActivity({
      occurredAt: command.occurredAt,
      actor: command.actor,
      type,
      summary: truncateText(summary, 400),
      worldRevision: this.world.revision,
      planRevision: revision,
      lifecycleSubject,
      reversibleChange: {
        kind: "plan",
        fromRevision: before,
        toRevision: revision,
        label: revisionLabel,
      },
    });

    this.#planHistory.push(next);
    this.#activityLedger.push(activity);
    return success(next);
  }

  async requestApproval(input: unknown): Promise<DomainResult<ApprovalRequest>> {
    const parsed = parseBoundary(RequestApprovalCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: RequestApprovalCommand = parsed.value;
    const unauthorized = this.guardAuthorizedActor(command.actor);
    if (unauthorized) return failure(unauthorized);
    const stale = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (stale) return failure(stale);
    const stalePlan = this.guardFreshPlan();
    if (stalePlan) return failure(stalePlan);
    const conflicts = detectConflicts(this.world, this.plan);
    if (conflicts.length > 0) return failure({ code: "plan_not_ready", conflicts });
    const rehearsal = this.currentAcceptedBaselineRehearsal();
    if (!rehearsal.ok) return rehearsal;

    const digest = await digestPlanRevision(this.plan);
    const changed = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (changed) return failure(changed);
    const changedPlan = this.guardFreshPlan();
    if (changedPlan) return failure(changedPlan);

    const request = ApprovalRequestSchema.parse({
      id: `approval-request-${this.#approvalRequests.length + 1}`,
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
      planDigest: digest,
      rehearsalArtifactId: rehearsal.value.id,
      requestedAt: command.occurredAt,
      requestedBy: command.actor,
      note: command.note,
    }) as ApprovalRequest;
    deepFreeze(request);
    const activity = this.makeActivity({
      occurredAt: command.occurredAt,
      actor: command.actor,
      type: "approval_requested",
      summary: `Requested approval for world ${request.worldRevision}, plan ${request.planRevision}.`,
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
    });

    this.#approvalRequests.push(request);
    this.#activityLedger.push(activity);
    return success(request);
  }

  async grantApproval(input: unknown): Promise<DomainResult<ApprovalArtifact>> {
    const parsed = parseBoundary(GrantApprovalCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: GrantApprovalCommand = parsed.value;
    const unauthorized = this.guardAuthorizedActor(command.actor);
    if (unauthorized) return failure(unauthorized);
    const stale = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (stale) return failure(stale);
    if (command.actor.kind !== "human") {
      return failure({ code: "human_approval_required", actorKind: command.actor.kind });
    }
    const stalePlan = this.guardFreshPlan();
    if (stalePlan) return failure(stalePlan);

    const request = this.#approvalRequests.find((candidate) => candidate.id === command.requestId);
    if (!request) {
      return failure({ code: "not_found", resource: "approval_request", id: command.requestId });
    }
    if (
      request.worldRevision !== this.world.revision ||
      request.planRevision !== this.plan.revision
    ) {
      return failure({ code: "approval_request_stale", requestId: request.id });
    }
    const existing = this.#approvals.find((candidate) => candidate.requestId === request.id);
    if (existing) return failure({ code: "already_approved", approvalId: existing.id });
    const conflicts = detectConflicts(this.world, this.plan);
    if (conflicts.length > 0) return failure({ code: "plan_not_ready", conflicts });
    const rehearsal = this.#rehearsalHistory.find(
      (candidate) => candidate.id === request.rehearsalArtifactId,
    );
    if (
      !rehearsal ||
      rehearsal.worldRevision !== this.world.revision ||
      rehearsal.planRevision !== this.plan.revision ||
      rehearsal.rehearsalPolicyId !== this.#rehearsalPolicy.id ||
      rehearsal.rehearsalPolicyVersion !== this.#rehearsalPolicy.version ||
      !rehearsal.baselineEligible ||
      !isAcceptedRehearsal(rehearsal)
    ) {
      return failure({
        code: "rehearsal_required",
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        reason: rehearsal ? "rejected" : "missing",
      });
    }

    const digest = await digestPlanRevision(this.plan);
    const changed = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (changed) return failure(changed);
    const changedPlan = this.guardFreshPlan();
    if (changedPlan) return failure(changedPlan);
    if (request.planDigest !== digest) {
      return failure({ code: "approval_request_stale", requestId: request.id });
    }
    const nowExisting = this.#approvals.find((candidate) => candidate.requestId === request.id);
    if (nowExisting) return failure({ code: "already_approved", approvalId: nowExisting.id });

    const approval = ApprovalArtifactSchema.parse({
      id: `approval-${this.#approvals.length + 1}`,
      requestId: request.id,
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
      planDigest: digest,
      rehearsalArtifactId: request.rehearsalArtifactId,
      approvedAt: command.occurredAt,
      approvedBy: { ...command.actor, kind: "human" as const },
      note: command.note,
    }) as ApprovalArtifact;
    deepFreeze(approval);
    const activity = this.makeActivity({
      occurredAt: command.occurredAt,
      actor: command.actor,
      type: "plan_approved",
      summary: `Approved exact world ${approval.worldRevision}, plan ${approval.planRevision}.`,
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
    });

    this.#approvals.push(approval);
    this.#activityLedger.push(activity);
    return success(approval);
  }

  async rehearse(input: unknown): Promise<DomainResult<RehearsalResult>> {
    const parsed = parseBoundary(RehearseCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: RehearseCommand = parsed.value;
    const unauthorized = this.guardAuthorizedActor(command.actor);
    if (unauthorized) return failure(unauthorized);
    const stale = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (stale) return failure(stale);
    const stalePlan = this.guardFreshPlan();
    if (stalePlan) return failure(stalePlan);
    if (this.#rehearsalHistory.length >= 10_000) {
      return failure({
        code: "invalid_operation",
        message: "Rehearsal history has reached its persisted limit.",
      });
    }

    const world = this.world;
    const plan = this.plan;
    const conflicts = detectConflicts(world, plan);
    const random = createRandom(
      stableHash32({
        world,
        plan,
        scenario: command.scenario,
        seed: command.seed,
      }) ^ command.seed,
    );
    const shiftStart = world.snapshot.shift.startAt;
    const tasks = [...plan.snapshot.tasks].sort(
      (left, right) =>
        Date.parse(left.startAt) - Date.parse(right.startAt) || left.id.localeCompare(right.id),
    );
    const taskDelays = new Map<string, number>();
    const zoneClosures = new Map<string, number>();
    for (const disruption of command.scenario.disruptions) {
      if (disruption.type === "task_delay") {
        taskDelays.set(
          disruption.taskId,
          (taskDelays.get(disruption.taskId) ?? 0) + disruption.delayMinutes,
        );
      } else {
        zoneClosures.set(
          disruption.zoneId,
          Math.min(zoneClosures.get(disruption.zoneId) ?? disruption.atMinute, disruption.atMinute),
        );
      }
    }

    const staticBlockersByTask = new Map<string, Set<string>>();
    for (const item of conflicts) {
      for (const taskId of item.taskIds) {
        const blockers = staticBlockersByTask.get(taskId) ?? new Set<string>();
        blockers.add(`conflict:${item.code}`);
        staticBlockersByTask.set(taskId, blockers);
      }
    }
    let propagated = true;
    while (propagated) {
      propagated = false;
      for (const task of tasks) {
        for (const dependencyId of task.dependsOnTaskIds) {
          if (!staticBlockersByTask.has(dependencyId)) continue;
          const blockers = staticBlockersByTask.get(task.id) ?? new Set<string>();
          const sizeBefore = blockers.size;
          blockers.add(`blocked_dependency:${dependencyId}`);
          staticBlockersByTask.set(task.id, blockers);
          if (blockers.size > sizeBefore) propagated = true;
        }
      }
    }

    const endByTask = new Map<string, number>();
    const statusByTask = new Map<string, "completed" | "blocked">();
    let completedTasks = 0;
    let blockedTasks = 0;
    let lateMinutes = 0;
    let deadlineBreaches = 0;
    const trace = tasks.map((task) => {
      const plannedStart = minutesFrom(shiftStart, task.startAt);
      const plannedEnd = minutesFrom(shiftStart, task.endAt);
      const duration = plannedEnd - plannedStart;
      const dependencyEnd = task.dependsOnTaskIds.reduce(
        (latest, dependencyId) => Math.max(latest, endByTask.get(dependencyId) ?? plannedStart),
        plannedStart,
      );
      const disruptionDelay = taskDelays.get(task.id) ?? 0;
      const deterministicVariance = Math.floor(random() * 3);
      const startMinute = Math.max(
        plannedStart + disruptionDelay + deterministicVariance,
        dependencyEnd,
      );
      const blockingReasons = new Set(staticBlockersByTask.get(task.id) ?? []);
      for (const dependencyId of task.dependsOnTaskIds) {
        if (statusByTask.get(dependencyId) === "blocked") {
          blockingReasons.add(`blocked_dependency:${dependencyId}`);
        }
      }
      if (task.zoneId) {
        const closureMinute = zoneClosures.get(task.zoneId);
        if (closureMinute !== undefined && startMinute + duration > closureMinute) {
          blockingReasons.add(`scenario_zone_closure:${task.zoneId}`);
        }
      }
      const blockers = [...blockingReasons].sort();
      const blocked = blockers.length > 0;
      const endMinute = blocked ? startMinute : startMinute + duration;
      endByTask.set(task.id, endMinute);
      statusByTask.set(task.id, blocked ? "blocked" : "completed");

      if (blocked) {
        blockedTasks += 1;
      } else {
        completedTasks += 1;
        lateMinutes += Math.max(0, endMinute - plannedEnd);
        if (task.demandId) {
          const demand = world.snapshot.shift.demands.find(
            (candidate) => candidate.id === task.demandId,
          );
          if (demand && endMinute > minutesFrom(shiftStart, demand.deadline)) {
            deadlineBreaches += 1;
          }
        }
      }

      return {
        taskId: task.id,
        status: blocked ? ("blocked" as const) : ("completed" as const),
        startMinute,
        endMinute,
        blockers,
        note: blocked
          ? truncateText(`Blocked: ${blockers.join(", ")}.`, 300)
          : `Completed with ${disruptionDelay + deterministicVariance} minute(s) of modeled delay.`,
      };
    });
    const globalBlockers = conflicts.filter((item) => item.taskIds.length === 0);
    const baselineEligible =
      command.seed === this.#rehearsalPolicy.seed &&
      canonicalJson(command.scenario) === canonicalJson(this.#rehearsalPolicy.scenario);
    const digestSource: RehearsalDigestSource = {
      worldRevision: world.revision,
      planRevision: plan.revision,
      scenario: command.scenario,
      seed: command.seed,
      actor: command.actor,
      occurredAt: command.occurredAt,
      rehearsalPolicyId: this.#rehearsalPolicy.id,
      rehearsalPolicyVersion: this.#rehearsalPolicy.version,
      baselineEligible,
      metrics: {
        taskCount: tasks.length,
        completedTasks,
        blockedTasks,
        lateMinutes,
        deadlineBreaches,
        blockingConflicts: conflicts.length,
      },
      trace,
      globalBlockers,
    };
    const resultDigest = await digestRehearsalArtifact(world, plan, digestSource);
    const changed = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (changed) return failure(changed);
    const changedPlan = this.guardFreshPlan();
    if (changedPlan) return failure(changedPlan);
    if (this.#rehearsalHistory.length >= 10_000) {
      return failure({
        code: "invalid_operation",
        message: "Rehearsal history has reached its persisted limit.",
      });
    }

    const result = RehearsalArtifactSchema.parse({
      id: `rehearsal-artifact-${this.#rehearsalHistory.length + 1}`,
      runId: `rehearsal-${resultDigest}`,
      resultDigest,
      ...digestSource,
    }) as RehearsalArtifact;
    deepFreeze(result);
    const activity = this.makeActivity({
      occurredAt: command.occurredAt,
      actor: command.actor,
      type: "rehearsal_recorded",
      summary: `${baselineEligible ? "Baseline" : "What-if"} rehearsal ${result.id} recorded for world ${world.revision}, plan ${plan.revision}.`,
      worldRevision: world.revision,
      planRevision: plan.revision,
      rehearsalArtifactId: result.id,
    });

    this.#rehearsalHistory.push(result);
    this.#activityLedger.push(activity);
    return success(result);
  }

  async generateBriefing(input: unknown): Promise<DomainResult<Briefing>> {
    const parsed = parseBoundary(BriefingCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: BriefingCommand = parsed.value;
    const stale = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (stale) return failure(stale);
    const stalePlan = this.guardFreshPlan();
    if (stalePlan) return failure(stalePlan);
    const conflicts = detectConflicts(this.world, this.plan);
    if (conflicts.length > 0) return failure({ code: "plan_not_ready", conflicts });

    const approval = [...this.#approvals]
      .reverse()
      .find(
        (candidate) =>
          candidate.worldRevision === this.world.revision &&
          candidate.planRevision === this.plan.revision,
      );
    if (!approval) return failure({ code: "approval_required" });
    const rehearsal = this.#rehearsalHistory.find(
      (candidate) => candidate.id === approval.rehearsalArtifactId,
    );
    if (!rehearsal || !isAcceptedRehearsal(rehearsal) || !rehearsal.baselineEligible) {
      return failure({ code: "approval_required" });
    }

    const digest = await digestPlanRevision(this.plan);
    const changed = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (changed) return failure(changed);
    if (approval.planDigest !== digest) return failure({ code: "approval_required" });

    const shift = this.world.snapshot.shift;
    const people = new Map(
      this.world.snapshot.shift.people.map((person) => [person.id, person.name]),
    );
    const assets = new Map(this.world.snapshot.shift.assets.map((asset) => [asset.id, asset.name]));
    const zones = new Map(this.world.snapshot.shift.zones.map((zone) => [zone.id, zone.name]));
    const sortedTasks = [...this.plan.snapshot.tasks].sort(
      (left, right) =>
        Date.parse(left.startAt) - Date.parse(right.startAt) || left.id.localeCompare(right.id),
    );
    const assignments = sortedTasks.map((task) => {
      const personNames =
        task.assigneeIds.map((id) => people.get(id) ?? id).join(", ") || "unassigned";
      const assetNames = task.assetIds.map((id) => assets.get(id) ?? id).join(", ") || "no asset";
      const zoneName = task.zoneId ? (zones.get(task.zoneId) ?? task.zoneId) : "no zone";
      return {
        taskId: task.id,
        text: truncateText(
          `${formatBriefingTimestamp(task.startAt, shift.timezone)}–${formatBriefingTimestamp(task.endAt, shift.timezone)}: ${task.title}; ${personNames}; ${assetNames}; ${zoneName}.`,
          500,
        ),
      };
    });
    const verifiedAssumptions = this.plan.snapshot.assumptions
      .filter((assumption) => assumption.status === "verified")
      .map((assumption) =>
        truncateText(
          `${assumption.text} — verified by ${assumption.verification.verifiedBy.name}: ${assumption.verification.evidence}`,
          500,
        ),
      )
      .sort();
    const title = `${shift.siteName} — ${this.plan.snapshot.title}`;
    const shiftWindow = `${formatBriefingTimestamp(shift.startAt, shift.timezone)}–${formatBriefingTimestamp(shift.endAt, shift.timezone)} (${shift.timezone})`;
    const objective = this.plan.snapshot.objective;
    const approvalText = `Approved by ${approval.approvedBy.name} at ${approval.approvedAt} after ${rehearsal.id} under policy ${rehearsal.rehearsalPolicyId} v${rehearsal.rehearsalPolicyVersion}.`;
    const renderedText = [
      title,
      `Shift: ${shiftWindow}`,
      `Objective: ${objective}`,
      "Assignments:",
      ...assignments.map((assignment) => `- ${assignment.text}`),
      "Verified assumptions:",
      ...(verifiedAssumptions.length > 0
        ? verifiedAssumptions.map((assumption) => `- ${assumption}`)
        : ["- None recorded."]),
      approvalText,
      `Fingerprint: world ${this.world.revision}, plan ${this.plan.revision}, sha256 ${digest}`,
    ].join("\n");
    const briefing = BriefingSchema.parse({
      title,
      fingerprint: {
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        planDigest: digest,
      },
      shiftWindow,
      objective,
      assignments,
      verifiedAssumptions,
      approval: approvalText,
      renderedText,
    }) as Briefing;

    return success(deepFreeze(briefing));
  }

  undoLatest(input: unknown): DomainResult<UndoResult> {
    const parsed = parseBoundary(UndoLatestCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command: UndoLatestCommand = parsed.value;
    const unauthorized = this.guardAuthorizedActor(command.actor);
    if (unauthorized) return failure(unauthorized);
    const stale = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (stale) return failure(stale);
    const stalePlan = this.guardFreshPlan();
    if (stalePlan) return failure(stalePlan);

    const compensated = new Set(
      this.#activityLedger.flatMap((entry) =>
        entry.compensatesActivityId ? [entry.compensatesActivityId] : [],
      ),
    );
    const target = [...this.#activityLedger]
      .reverse()
      .find((entry) => entry.reversibleChange?.kind === "plan" && !compensated.has(entry.id));
    if (!target?.reversibleChange) return failure({ code: "no_reversible_change" });
    if (target.id !== command.targetChangeId) {
      return failure({
        code: "target_change_mismatch",
        targetChangeId: command.targetChangeId,
        latestReversibleChangeId: target.id,
      });
    }
    if (command.actor.kind === "system") {
      return failure({
        code: "undo_not_permitted",
        actorKind: "system",
        targetChangeId: target.id,
      });
    }
    if (
      command.actor.kind === "agent" &&
      (target.type !== "plan_revised" ||
        target.actor.kind !== "agent" ||
        target.actor.id !== command.actor.id)
    ) {
      return failure({
        code: "undo_not_permitted",
        actorKind: "agent",
        targetChangeId: target.id,
      });
    }

    const change = target.reversibleChange;
    const source = this.#planHistory.find((revision) => revision.revision === change.fromRevision);
    if (!source) {
      return failure({
        code: "invalid_operation",
        message: `Plan revision ${change.fromRevision} is unavailable for compensation.`,
      });
    }
    const before = this.plan.revision;
    const revision = before + 1;
    const undoLabel = truncateText(`Undo: ${change.label}`, 240);
    const next = deepFreeze({
      revision,
      worldRevision: this.world.revision,
      snapshot: source.snapshot,
      createdAt: command.occurredAt,
      createdBy: command.actor,
      reason: undoLabel,
    });
    const activity = this.makeActivity({
      occurredAt: command.occurredAt,
      actor: command.actor,
      type: "undo_applied",
      summary: truncateText(
        `Undid "${change.label}" by restoring plan content as revision ${revision}.`,
        400,
      ),
      worldRevision: this.world.revision,
      planRevision: revision,
      reversibleChange: {
        kind: "plan",
        fromRevision: before,
        toRevision: revision,
        label: undoLabel,
      },
      compensatesActivityId: target.id,
    });

    this.#planHistory.push(next);
    this.#activityLedger.push(activity);
    return success({
      activityId: target.id,
      label: change.label,
      kind: "plan",
      restoredAsRevision: revision,
    });
  }
}
