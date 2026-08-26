import type { ZodType } from "zod";

import {
  applyWorldEvent as applySpatialWorldEvent,
  checkProposalFreshness,
  deriveServiceDwellSeconds,
  polylineLengthMm,
  runSimulation,
  type PlanProposal,
  type ProposalFreshness,
  type ShiftPlan,
  type SiteWorld,
  type SimulationReport,
  type WorldEvent,
} from "../spatial/index.js";
import type {
  PlanApproval,
  PlanRevisionRecord,
  ProposalRecord,
  RehearsalArtifact,
  ReversibleRoomChange,
  ReviewRequest,
  RoomActivity,
  RoomActor,
  RoomAuthorityPolicy,
  RoomContext,
  RoomFailure,
  RoomResult,
  RoomValidationIssue,
  ShiftBriefing,
  SiteRoomSeed,
  SiteRoomState,
  SiteRoomStateStamp,
  UndoReceipt,
  WorldRevisionRecord,
} from "./contracts.js";
import { canonicalJson, deepFreeze, sha256Hex } from "./immutability.js";
import {
  ApplyHumanWorldEventCommandSchema,
  ApprovePlanCommandSchema,
  CreateProposalCommandSchema,
  GenerateBriefingCommandSchema,
  RequestReviewCommandSchema,
  RoomAuthorityPolicySchema,
  RunRehearsalCommandSchema,
  ShiftPlanSchema,
  SiteRoomSeedSchema,
  SiteRoomStateSchema,
  UndoCommandSchema,
} from "./schemas.js";

function success<T>(value: T): RoomResult<T> {
  return Object.freeze({ ok: true as const, value });
}

function failure(error: RoomFailure): RoomResult<never> {
  return Object.freeze({ ok: false as const, error: deepFreeze(error) });
}

function parseBoundary<T>(schema: ZodType<T>, input: unknown): RoomResult<T> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return success(parsed.data);
  return failure({
    code: "validation_failed",
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.map((part) => (typeof part === "symbol" ? (part.description ?? "") : part)),
      message: issue.message,
    })),
  });
}

function activityId(sequence: number): string {
  return `activity-${sequence}`;
}

function issue(path: readonly (string | number)[], message: string): RoomValidationIssue {
  return { path, message };
}

function siteDefinitionPayload(world: SiteWorld): unknown {
  return {
    id: world.id,
    name: world.name,
    bounds: world.bounds,
    gates: world.gates,
    routes: world.routes,
    zones: world.zones,
    barriers: world.barriers,
    crane: world.crane,
    crews: world.crews,
    trucks: world.trucks,
    pourRequirement: world.pourRequirement,
    settings: world.settings,
  };
}

function rehearsalDigestPayload(artifact: Omit<RehearsalArtifact, "resultDigest">): unknown {
  return artifact;
}

async function reviewFingerprint(
  siteDigest: string,
  world: WorldRevisionRecord,
  plan: PlanRevisionRecord,
  rehearsal: RehearsalArtifact,
): Promise<string> {
  return sha256Hex({
    siteDigest,
    worldRevision: world.revision,
    worldDigest: world.snapshotDigest,
    planRevision: plan.revision,
    planDigest: plan.snapshotDigest,
    rehearsalArtifactId: rehearsal.id,
    rehearsalDigest: rehearsal.resultDigest,
  });
}

function restampWorld(source: SiteWorld, revision: number, planRevision: number): SiteWorld {
  return { ...source, revision, planRevision };
}

function restampPlan(source: ShiftPlan, revision: number): ShiftPlan {
  return { ...source, revision };
}

function sameActor(policy: RoomAuthorityPolicy, actor: RoomActor): boolean {
  const expected = policy.actors.find((candidate) => candidate.id === actor.id);
  return expected !== undefined && canonicalJson(expected) === canonicalJson(actor);
}

function worldForPlan(world: SiteWorld, planRevision: number): SiteWorld {
  return world.planRevision === planRevision ? world : { ...world, planRevision };
}

function validatePlanAgainstWorld(
  plan: ShiftPlan,
  world: SiteWorld,
): readonly RoomValidationIssue[] {
  const issues: RoomValidationIssue[] = [];
  const routes = new Map(world.routes.map((route) => [route.id, route]));
  const trucks = new Map(world.trucks.map((truck) => [truck.id, truck]));
  const seenTrucks = new Set<string>();
  for (const [index, movement] of plan.movements.entries()) {
    const route = routes.get(movement.routeId);
    const truck = trucks.get(movement.truckId);
    if (truck === undefined) {
      issues.push(
        issue(
          ["plan", "movements", index, "truckId"],
          "Movement references an unknown site truck.",
        ),
      );
    }
    if (
      truck !== undefined &&
      movement.serviceDwellSeconds !== deriveServiceDwellSeconds(world, truck)
    ) {
      issues.push(
        issue(
          ["plan", "movements", index, "serviceDwellSeconds"],
          "Pump dwell is server-derived from the live pump rate and truck capacity.",
        ),
      );
    }
    if (seenTrucks.has(movement.truckId)) {
      issues.push(
        issue(["plan", "movements", index, "truckId"], "A truck may be scheduled only once."),
      );
    }
    seenTrucks.add(movement.truckId);
    if (route === undefined) {
      issues.push(
        issue(
          ["plan", "movements", index, "routeId"],
          "Movement references an unknown server-owned route.",
        ),
      );
    } else if (movement.serviceAtDistanceMm > polylineLengthMm(route)) {
      issues.push(
        issue(
          ["plan", "movements", index, "serviceAtDistanceMm"],
          "Service distance exceeds the selected route.",
        ),
      );
    }
    if (movement.scheduledArrivalSecond > world.settings.horizonSeconds) {
      issues.push(
        issue(
          ["plan", "movements", index, "scheduledArrivalSecond"],
          "Arrival falls outside the rehearsal horizon.",
        ),
      );
    }
  }
  for (const truck of world.trucks) {
    if (!seenTrucks.has(truck.id)) {
      issues.push(
        issue(
          ["plan", "movements"],
          `Plan must preserve ${truck.id}; all site trucks are required for the pour.`,
        ),
      );
    }
  }
  if (seenTrucks.size !== world.trucks.length) {
    issues.push(
      issue(
        ["plan", "movements"],
        "Plan truck set must exactly match the server-owned pour fleet.",
      ),
    );
  }
  return issues;
}

function isPassingRehearsal(report: SimulationReport, world: SiteWorld): boolean {
  return (
    report.metrics.criticalConflictCount === 0 &&
    report.metrics.blockageDurationSeconds === 0 &&
    report.metrics.emergencyAccessBlockageSeconds === 0 &&
    report.metrics.publicSidewalkBlockageSeconds === 0 &&
    report.metrics.vehicleOverlapEvents === 0 &&
    !report.events.some(
      (event) =>
        event.kind === "vehicle_vehicle_proximity" &&
        event.minimumClearanceMm !== undefined &&
        event.minimumClearanceMm < 0,
    ) &&
    report.metrics.workerVehicleProximityEvents === 0 &&
    report.metrics.craneZoneViolations === 0 &&
    report.metrics.completedTruckCount === world.trucks.length &&
    report.metrics.requiredConcreteVolumeCubicYards ===
      world.pourRequirement.requiredVolumeCubicYards &&
    report.metrics.deliveredConcreteVolumeCubicYards >=
      world.pourRequirement.requiredVolumeCubicYards &&
    report.metrics.concreteVolumeRequirementMet
  );
}

export class SiteRoomEngine {
  readonly #authorityPolicy: RoomAuthorityPolicy;
  readonly #siteDigest: string;
  readonly #worldHistory: WorldRevisionRecord[];
  readonly #planHistory: PlanRevisionRecord[];
  readonly #proposalHistory: ProposalRecord[];
  readonly #rehearsalHistory: RehearsalArtifact[];
  readonly #reviewRequests: ReviewRequest[];
  readonly #approvals: PlanApproval[];
  readonly #briefings: ShiftBriefing[];
  readonly #activity: RoomActivity[];

  private constructor(state: SiteRoomState) {
    this.#authorityPolicy = deepFreeze(state.authorityPolicy);
    this.#siteDigest = state.siteDigest;
    this.#worldHistory = state.worldHistory.map((record) => deepFreeze(record));
    this.#planHistory = state.planHistory.map((record) => deepFreeze(record));
    this.#proposalHistory = state.proposalHistory.map((record) => deepFreeze(record));
    this.#rehearsalHistory = state.rehearsalHistory.map((artifact) => deepFreeze(artifact));
    this.#reviewRequests = state.reviewRequests.map((request) => deepFreeze(request));
    this.#approvals = state.approvals.map((approval) => deepFreeze(approval));
    this.#briefings = state.briefings.map((briefing) => deepFreeze(briefing));
    this.#activity = state.activity.map((entry) => deepFreeze(entry));
  }

  static async create(input: unknown): Promise<RoomResult<SiteRoomEngine>> {
    const parsed = parseBoundary(SiteRoomSeedSchema, input);
    if (!parsed.ok) return parsed;
    const seed = parsed.value as SiteRoomSeed;
    const actor = seed.authorityPolicy.actors.find((candidate) => candidate.id === seed.actorId);
    if (actor === undefined)
      return failure({ code: "not_found", resource: "actor", id: seed.actorId });
    if (actor.kind !== "system")
      return failure({ code: "actor_not_authorized", actorId: actor.id, actorKind: actor.kind });
    if (seed.world.planRevision !== seed.plan.revision) {
      return failure({
        code: "validation_failed",
        issues: [issue(["world", "planRevision"], "Initial world and plan revision must match.")],
      });
    }
    const planIssues = validatePlanAgainstWorld(seed.plan, seed.world);
    if (planIssues.length > 0) return failure({ code: "validation_failed", issues: planIssues });
    const [siteDigest, worldDigest, planDigest] = await Promise.all([
      sha256Hex(siteDefinitionPayload(seed.world)),
      sha256Hex(seed.world),
      sha256Hex(seed.plan),
    ]);
    const worldRecord: WorldRevisionRecord = deepFreeze({
      revision: seed.world.revision,
      snapshot: seed.world,
      snapshotDigest: worldDigest,
      createdAt: seed.occurredAt,
      createdBy: actor,
      reason: "Initial Riverside site state",
    });
    const planRecord: PlanRevisionRecord = deepFreeze({
      revision: seed.plan.revision,
      worldRevision: seed.world.revision,
      snapshot: seed.plan,
      snapshotDigest: planDigest,
      createdAt: seed.occurredAt,
      createdBy: actor,
      reason: "Initial concrete-pour shift plan",
      kind: "baseline",
    });
    let baselineReport: SimulationReport;
    try {
      baselineReport = runSimulation(seed.world, seed.plan);
    } catch (error) {
      return failure({
        code: "invalid_operation",
        message: error instanceof Error ? error.message : "Initial baseline rehearsal failed.",
      });
    }
    const baselineSource: Omit<RehearsalArtifact, "resultDigest"> = {
      id: "rehearsal-1",
      occurredAt: seed.occurredAt,
      createdBy: actor,
      siteDigest,
      worldRevision: seed.world.revision,
      planRevision: seed.plan.revision,
      worldDigest,
      planDigest,
      report: baselineReport,
    };
    const baselineRehearsal: RehearsalArtifact = deepFreeze({
      ...baselineSource,
      resultDigest: await sha256Hex(rehearsalDigestPayload(baselineSource)),
    });
    const initializedActivity: RoomActivity = deepFreeze({
      id: activityId(1),
      sequence: 1,
      occurredAt: seed.occurredAt,
      actor,
      type: "room_initialized",
      summary: `Initialized ${seed.world.name} at W${seed.world.revision}/P${seed.plan.revision}.`,
      worldRevision: seed.world.revision,
      planRevision: seed.plan.revision,
    });
    const rehearsalActivity: RoomActivity = deepFreeze({
      id: activityId(2),
      sequence: 2,
      occurredAt: seed.occurredAt,
      actor,
      type: "rehearsal_recorded",
      summary: `Recorded deterministic opening baseline ${baselineRehearsal.id} for W${seed.world.revision}/P${seed.plan.revision}.`,
      worldRevision: seed.world.revision,
      planRevision: seed.plan.revision,
      rehearsalArtifactId: baselineRehearsal.id,
    });
    return success(
      new SiteRoomEngine({
        version: 1,
        authorityPolicy: seed.authorityPolicy,
        siteDigest,
        worldHistory: [worldRecord],
        planHistory: [planRecord],
        proposalHistory: [],
        rehearsalHistory: [baselineRehearsal],
        reviewRequests: [],
        approvals: [],
        briefings: [],
        activity: [initializedActivity, rehearsalActivity],
      }),
    );
  }

  static async hydrate(
    input: unknown,
    expectedAuthorityPolicyInput: unknown,
  ): Promise<RoomResult<SiteRoomEngine>> {
    const expectedPolicy = parseBoundary(RoomAuthorityPolicySchema, expectedAuthorityPolicyInput);
    if (!expectedPolicy.ok) return expectedPolicy;
    const parsed = parseBoundary(SiteRoomStateSchema, input);
    if (!parsed.ok) return parsed;
    const state = parsed.value as SiteRoomState;
    const issues = await SiteRoomEngine.validateHydratedState(
      state,
      expectedPolicy.value as RoomAuthorityPolicy,
    );
    return issues.length === 0
      ? success(new SiteRoomEngine(state))
      : failure({ code: "validation_failed", issues });
  }

  private static async validateHydratedState(
    state: SiteRoomState,
    expectedPolicy: RoomAuthorityPolicy,
  ): Promise<readonly RoomValidationIssue[]> {
    const issues: RoomValidationIssue[] = [];
    if (canonicalJson(state.authorityPolicy) !== canonicalJson(expectedPolicy)) {
      issues.push(
        issue(
          ["authorityPolicy"],
          "Persisted authority policy does not match the server-owned policy.",
        ),
      );
      return issues;
    }
    const initialWorld = state.worldHistory[0];
    const initialPlan = state.planHistory[0];
    if (initialWorld === undefined || initialPlan === undefined)
      return [issue([], "Room history is empty.")];
    if ((await sha256Hex(siteDefinitionPayload(initialWorld.snapshot))) !== state.siteDigest) {
      issues.push(
        issue(["siteDigest"], "Site definition digest does not match the initial world."),
      );
    }
    for (const [index, record] of state.worldHistory.entries()) {
      const expectedRevision = initialWorld.revision + index;
      if (record.revision !== expectedRevision || record.snapshot.revision !== expectedRevision) {
        issues.push(
          issue(
            ["worldHistory", index, "revision"],
            "World revisions must be contiguous and match their snapshots.",
          ),
        );
      }
      if (!sameActor(state.authorityPolicy, record.createdBy))
        issues.push(
          issue(["worldHistory", index, "createdBy"], "World actor is not server-authorized."),
        );
      if ((await sha256Hex(record.snapshot)) !== record.snapshotDigest)
        issues.push(
          issue(
            ["worldHistory", index, "snapshotDigest"],
            "World digest does not match its snapshot.",
          ),
        );
      if (index === 0) continue;
      const previous = state.worldHistory[index - 1];
      if (previous === undefined) continue;
      if (record.sourceEvent !== undefined) {
        if (record.createdBy.kind !== "human" || record.sourceEvent.actorId !== record.createdBy.id)
          issues.push(
            issue(
              ["worldHistory", index, "sourceEvent", "actorId"],
              "World events must retain the exact server-owned human actor.",
            ),
          );
        try {
          const replay = applySpatialWorldEvent(
            worldForPlan(previous.snapshot, record.snapshot.planRevision),
            record.sourceEvent,
          ).world;
          if (canonicalJson(replay) !== canonicalJson(record.snapshot))
            issues.push(
              issue(
                ["worldHistory", index, "snapshot"],
                "World event replay does not reproduce the persisted snapshot.",
              ),
            );
        } catch {
          issues.push(
            issue(
              ["worldHistory", index, "sourceEvent"],
              "Persisted world event cannot be replayed.",
            ),
          );
        }
      } else if (record.compensation !== undefined) {
        const source = state.worldHistory.find(
          (candidate) => candidate.revision === record.compensation?.restoredFromRevision,
        );
        if (
          source === undefined ||
          source.snapshotDigest !== record.compensation.restoredSnapshotDigest
        ) {
          issues.push(
            issue(
              ["worldHistory", index, "compensation"],
              "World compensation source is missing or has the wrong digest.",
            ),
          );
        } else if (
          canonicalJson(
            restampWorld(source.snapshot, record.revision, record.snapshot.planRevision),
          ) !== canonicalJson(record.snapshot)
        ) {
          issues.push(
            issue(
              ["worldHistory", index, "snapshot"],
              "World compensation is not an exact canonical restore.",
            ),
          );
        }
      } else {
        issues.push(
          issue(
            ["worldHistory", index],
            "Every appended world revision needs an event or compensation link.",
          ),
        );
      }
    }
    for (const [index, record] of state.planHistory.entries()) {
      const expectedRevision = initialPlan.revision + index;
      if (record.revision !== expectedRevision || record.snapshot.revision !== expectedRevision) {
        issues.push(
          issue(
            ["planHistory", index, "revision"],
            "Plan revisions must be contiguous and match their snapshots.",
          ),
        );
      }
      if (!sameActor(state.authorityPolicy, record.createdBy))
        issues.push(
          issue(["planHistory", index, "createdBy"], "Plan actor is not server-authorized."),
        );
      if ((await sha256Hex(record.snapshot)) !== record.snapshotDigest)
        issues.push(
          issue(
            ["planHistory", index, "snapshotDigest"],
            "Plan digest does not match its snapshot.",
          ),
        );
      const world = state.worldHistory.find(
        (candidate) => candidate.revision === record.worldRevision,
      );
      if (world === undefined)
        issues.push(
          issue(
            ["planHistory", index, "worldRevision"],
            "Plan references an unknown world revision.",
          ),
        );
      else
        issues.push(
          ...validatePlanAgainstWorld(record.snapshot, world.snapshot).map((item) => ({
            ...item,
            path: ["planHistory", index, ...item.path],
          })),
        );
      if (record.kind === "proposal") {
        const proposal = state.proposalHistory.find(
          (candidate) => candidate.proposal.id === record.proposalId,
        );
        if (
          proposal === undefined ||
          canonicalJson(proposal.proposal.plan) !== canonicalJson(record.snapshot)
        )
          issues.push(
            issue(
              ["planHistory", index, "proposalId"],
              "Proposal plan record is missing or mismatched.",
            ),
          );
        const previous = state.planHistory[index - 1];
        if (
          proposal !== undefined &&
          (previous === undefined ||
            proposal.proposal.basePlanRevision !== previous.revision ||
            proposal.proposal.baseWorldRevision !== record.worldRevision ||
            canonicalJson(proposal.createdBy) !== canonicalJson(record.createdBy))
        )
          issues.push(
            issue(
              ["planHistory", index],
              "Proposal history must append from the immediately preceding P and exact W.",
            ),
          );
      }
      if (record.kind === "compensation") {
        const source = state.planHistory.find(
          (candidate) => candidate.revision === record.compensation?.restoredFromRevision,
        );
        if (
          source === undefined ||
          source.snapshotDigest !== record.compensation?.restoredSnapshotDigest
        )
          issues.push(
            issue(
              ["planHistory", index, "compensation"],
              "Plan compensation source is missing or mismatched.",
            ),
          );
        else if (
          canonicalJson(restampPlan(source.snapshot, record.revision)) !==
          canonicalJson(record.snapshot)
        )
          issues.push(
            issue(
              ["planHistory", index, "snapshot"],
              "Plan compensation is not an exact canonical restore.",
            ),
          );
        const restoredProposal =
          record.proposalId === undefined
            ? undefined
            : state.proposalHistory.find(
                (candidate) => candidate.proposal.id === record.proposalId,
              );
        const previous = state.planHistory[index - 1];
        if (source?.proposalId === undefined && record.proposalId !== undefined) {
          issues.push(
            issue(
              ["planHistory", index, "proposalId"],
              "Baseline compensation cannot invent proposal lineage.",
            ),
          );
        } else if (source?.proposalId !== undefined) {
          const restoration = restoredProposal?.restoration;
          if (
            restoredProposal === undefined ||
            previous === undefined ||
            restoration?.sourceProposalId !== source.proposalId ||
            restoration.compensatesActivityId !== record.compensation?.compensatesActivityId ||
            restoredProposal.proposal.baseWorldRevision !== record.worldRevision ||
            restoredProposal.proposal.basePlanRevision !== previous.revision ||
            restoredProposal.parentPlanDigest !== previous.snapshotDigest ||
            restoredProposal.proposedPlanDigest !== record.snapshotDigest ||
            canonicalJson(restoredProposal.proposal.plan) !== canonicalJson(record.snapshot)
          ) {
            issues.push(
              issue(
                ["planHistory", index, "proposalId"],
                "Proposal compensation lineage is missing, mismatched, or untraceable.",
              ),
            );
          }
        }
      }
    }
    const proposalIds = new Set<string>();
    for (const [index, record] of state.proposalHistory.entries()) {
      if (proposalIds.has(record.proposal.id))
        issues.push(
          issue(["proposalHistory", index, "proposal", "id"], "Proposal IDs must be unique."),
        );
      proposalIds.add(record.proposal.id);
      if (record.createdBy.kind !== "agent" || !sameActor(state.authorityPolicy, record.createdBy))
        issues.push(
          issue(
            ["proposalHistory", index, "createdBy"],
            "Proposals must be created by the server-owned agent.",
          ),
        );
      const world = state.worldHistory.find(
        (candidate) => candidate.revision === record.proposal.baseWorldRevision,
      );
      const parent = state.planHistory.find(
        (candidate) => candidate.revision === record.proposal.basePlanRevision,
      );
      if (world === undefined || world.snapshotDigest !== record.worldDigest)
        issues.push(
          issue(
            ["proposalHistory", index, "worldDigest"],
            "Proposal world fingerprint is invalid.",
          ),
        );
      if (parent === undefined || parent.snapshotDigest !== record.parentPlanDigest)
        issues.push(
          issue(
            ["proposalHistory", index, "parentPlanDigest"],
            "Proposal parent-plan fingerprint is invalid.",
          ),
        );
      if ((await sha256Hex(record.proposal.plan)) !== record.proposedPlanDigest)
        issues.push(
          issue(
            ["proposalHistory", index, "proposedPlanDigest"],
            "Proposed-plan fingerprint is invalid.",
          ),
        );
    }
    for (const [index, artifact] of state.rehearsalHistory.entries()) {
      const world = state.worldHistory.find(
        (candidate) => candidate.revision === artifact.worldRevision,
      );
      const plan = state.planHistory.find(
        (candidate) => candidate.revision === artifact.planRevision,
      );
      if (world === undefined || plan === undefined) {
        issues.push(
          issue(["rehearsalHistory", index], "Rehearsal references missing world or plan history."),
        );
        continue;
      }
      if (!sameActor(state.authorityPolicy, artifact.createdBy))
        issues.push(
          issue(
            ["rehearsalHistory", index, "createdBy"],
            "Rehearsal actor is not server-authorized.",
          ),
        );
      if (
        artifact.siteDigest !== state.siteDigest ||
        artifact.worldDigest !== world.snapshotDigest ||
        artifact.planDigest !== plan.snapshotDigest
      )
        issues.push(
          issue(
            ["rehearsalHistory", index],
            "Rehearsal fingerprint does not bind the referenced site/world/plan.",
          ),
        );
      try {
        const expectedReport = runSimulation(
          worldForPlan(world.snapshot, plan.revision),
          plan.snapshot,
        );
        if (canonicalJson(expectedReport) !== canonicalJson(artifact.report))
          issues.push(
            issue(
              ["rehearsalHistory", index, "report"],
              "Persisted rehearsal is not the deterministic simulation result.",
            ),
          );
      } catch {
        issues.push(
          issue(["rehearsalHistory", index, "report"], "Persisted rehearsal cannot be reproduced."),
        );
      }
      if ((await sha256Hex({ ...artifact, resultDigest: undefined })) !== artifact.resultDigest)
        issues.push(
          issue(["rehearsalHistory", index, "resultDigest"], "Rehearsal digest is invalid."),
        );
    }
    for (const [index, request] of state.reviewRequests.entries()) {
      const world = state.worldHistory.find(
        (candidate) => candidate.revision === request.worldRevision,
      );
      const plan = state.planHistory.find(
        (candidate) => candidate.revision === request.planRevision,
      );
      const rehearsal = state.rehearsalHistory.find(
        (candidate) => candidate.id === request.rehearsalArtifactId,
      );
      if (
        world === undefined ||
        plan === undefined ||
        rehearsal === undefined ||
        (await reviewFingerprint(state.siteDigest, world, plan, rehearsal)) !== request.fingerprint
      )
        issues.push(
          issue(["reviewRequests", index, "fingerprint"], "Review request fingerprint is invalid."),
        );
      else if (
        request.requestedBy.kind !== "agent" ||
        !sameActor(state.authorityPolicy, request.requestedBy) ||
        !isPassingRehearsal(rehearsal.report, world.snapshot)
      )
        issues.push(
          issue(
            ["reviewRequests", index],
            "Review requests require the server-owned agent and a passing rehearsal.",
          ),
        );
    }
    for (const [index, approval] of state.approvals.entries()) {
      const request = state.reviewRequests.find((candidate) => candidate.id === approval.requestId);
      if (
        !sameActor(state.authorityPolicy, approval.approvedBy) ||
        approval.approvedBy.kind !== "human"
      )
        issues.push(
          issue(
            ["approvals", index, "approvedBy"],
            "Approval must retain the server-owned human actor.",
          ),
        );
      if (
        request === undefined ||
        request.fingerprint !== approval.fingerprint ||
        request.worldRevision !== approval.worldRevision ||
        request.planRevision !== approval.planRevision ||
        request.rehearsalArtifactId !== approval.rehearsalArtifactId
      )
        issues.push(
          issue(["approvals", index], "Approval does not bind the exact review request."),
        );
    }
    for (const [index, entry] of state.activity.entries()) {
      if (entry.sequence !== index + 1 || entry.id !== activityId(index + 1))
        issues.push(issue(["activity", index], "Activity sequence and ID must be contiguous."));
      if (!sameActor(state.authorityPolicy, entry.actor))
        issues.push(
          issue(["activity", index, "actor"], "Activity actor is not server-authorized."),
        );
    }
    for (const [index, briefing] of state.briefings.entries()) {
      const approval = state.approvals.find((candidate) => candidate.id === briefing.approvalId);
      if (
        approval === undefined ||
        approval.fingerprint !== briefing.fingerprint ||
        approval.rehearsalArtifactId !== briefing.rehearsalArtifactId
      )
        issues.push(
          issue(["briefings", index, "fingerprint"], "Briefing is not bound to its approval."),
        );
      if (!sameActor(state.authorityPolicy, briefing.generatedBy))
        issues.push(
          issue(["briefings", index, "generatedBy"], "Briefing actor is not server-authorized."),
        );
    }
    return issues;
  }

  get authorityPolicy(): RoomAuthorityPolicy {
    return this.#authorityPolicy;
  }

  get siteDigest(): string {
    return this.#siteDigest;
  }

  get world(): WorldRevisionRecord {
    return this.#worldHistory.at(-1) as WorldRevisionRecord;
  }

  get plan(): PlanRevisionRecord {
    return this.#planHistory.at(-1) as PlanRevisionRecord;
  }

  get stateStamp(): SiteRoomStateStamp {
    return deepFreeze({
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
      worldHistoryLength: this.#worldHistory.length,
      planHistoryLength: this.#planHistory.length,
      proposalCount: this.#proposalHistory.length,
      rehearsalCount: this.#rehearsalHistory.length,
      reviewRequestCount: this.#reviewRequests.length,
      approvalCount: this.#approvals.length,
      briefingCount: this.#briefings.length,
      activityCount: this.#activity.length,
    });
  }

  exportState(): SiteRoomState {
    return deepFreeze({
      version: 1,
      authorityPolicy: this.#authorityPolicy,
      siteDigest: this.#siteDigest,
      worldHistory: [...this.#worldHistory],
      planHistory: [...this.#planHistory],
      proposalHistory: [...this.#proposalHistory],
      rehearsalHistory: [...this.#rehearsalHistory],
      reviewRequests: [...this.#reviewRequests],
      approvals: [...this.#approvals],
      briefings: [...this.#briefings],
      activity: [...this.#activity],
    });
  }

  private actor(actorId: string): RoomResult<RoomActor> {
    const actor = this.#authorityPolicy.actors.find((candidate) => candidate.id === actorId);
    return actor === undefined
      ? failure({ code: "not_found", resource: "actor", id: actorId })
      : success(actor);
  }

  private guardRevisions(
    expectedWorldRevision: number,
    expectedPlanRevision: number,
  ): RoomFailure | undefined {
    if (expectedWorldRevision !== this.world.revision)
      return {
        code: "revision_conflict",
        resource: "world",
        expected: expectedWorldRevision,
        actual: this.world.revision,
      };
    if (expectedPlanRevision !== this.plan.revision)
      return {
        code: "revision_conflict",
        resource: "plan",
        expected: expectedPlanRevision,
        actual: this.plan.revision,
      };
    return undefined;
  }

  private currentProposalRecord(): ProposalRecord | undefined {
    return this.plan.proposalId === undefined
      ? undefined
      : this.#proposalHistory.find((record) => record.proposal.id === this.plan.proposalId);
  }

  proposalFreshness(proposalId: string): RoomResult<ProposalFreshness> {
    const record = this.#proposalHistory.find((candidate) => candidate.proposal.id === proposalId);
    if (record === undefined)
      return failure({ code: "not_found", resource: "proposal", id: proposalId });
    const spatial = checkProposalFreshness(
      worldForPlan(this.world.snapshot, record.proposal.basePlanRevision),
      record.proposal,
    );
    if (record.proposal.plan.revision === this.plan.revision) return success(spatial);
    return success({
      fresh: false,
      expectedWorldRevision: spatial.expectedWorldRevision,
      actualWorldRevision: spatial.actualWorldRevision,
      expectedPlanRevision: record.proposal.plan.revision,
      actualPlanRevision: this.plan.revision,
      reasons: [
        ...spatial.reasons,
        `Proposal P${record.proposal.plan.revision} was superseded by P${this.plan.revision}.`,
      ],
    });
  }

  getLatestReversibleChange(): ReversibleRoomChange | undefined {
    const compensated = new Set(
      this.#activity.flatMap((entry) =>
        entry.compensatesActivityId === undefined ? [] : [entry.compensatesActivityId],
      ),
    );
    const entry = [...this.#activity]
      .reverse()
      .find(
        (candidate) => candidate.reversibleChange !== undefined && !compensated.has(candidate.id),
      );
    if (entry?.reversibleChange === undefined) return undefined;
    return deepFreeze({
      activityId: entry.id,
      kind: entry.reversibleChange.kind,
      label: entry.reversibleChange.label,
      fromRevision: entry.reversibleChange.fromRevision,
      toRevision: entry.reversibleChange.toRevision,
      actor: entry.actor,
      agentUndoAllowed:
        entry.reversibleChange.kind === "plan" &&
        entry.type === "proposal_created" &&
        entry.actor.kind === "agent",
    });
  }

  getContext(actorId: string): RoomResult<RoomContext> {
    const actor = this.actor(actorId);
    if (!actor.ok) return actor;
    const activeProposal = this.currentProposalRecord();
    const freshness =
      activeProposal === undefined ? undefined : this.proposalFreshness(activeProposal.proposal.id);
    const baselinePlan = this.#planHistory[0] as PlanRevisionRecord;
    const baselineRehearsal = [...this.#rehearsalHistory]
      .reverse()
      .find((artifact) => artifact.planRevision === baselinePlan.revision);
    const candidateRehearsal =
      this.plan.kind === "baseline"
        ? undefined
        : [...this.#rehearsalHistory]
            .reverse()
            .find(
              (artifact) =>
                artifact.worldRevision === this.world.revision &&
                artifact.planRevision === this.plan.revision,
            );
    const currentReviewRequest = [...this.#reviewRequests]
      .reverse()
      .find(
        (request) =>
          request.worldRevision === this.world.revision &&
          request.planRevision === this.plan.revision,
      );
    const currentApproval = [...this.#approvals]
      .reverse()
      .find(
        (approval) =>
          approval.worldRevision === this.world.revision &&
          approval.planRevision === this.plan.revision,
      );
    const latestReversibleChange = this.getLatestReversibleChange();
    return success(
      deepFreeze({
        siteDigest: this.#siteDigest,
        world: this.world,
        plan: this.plan,
        baselinePlan,
        ...(activeProposal === undefined ? {} : { activeProposal }),
        ...(!freshness?.ok ? {} : { proposalFreshness: freshness.value }),
        ...(baselineRehearsal === undefined ? {} : { baselineRehearsal }),
        ...(candidateRehearsal === undefined
          ? {}
          : { candidateRehearsal, latestRehearsal: candidateRehearsal }),
        ...(currentReviewRequest === undefined ? {} : { currentReviewRequest }),
        ...(currentApproval === undefined ? {} : { currentApproval }),
        ...(latestReversibleChange === undefined ? {} : { latestReversibleChange }),
        lockedConstraintCount: this.world.snapshot.lockedConstraints.length,
      }),
    );
  }

  private async appendProposal(
    input: unknown,
    mustRevise: boolean,
  ): Promise<RoomResult<ProposalRecord>> {
    const parsed = parseBoundary(CreateProposalCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    if (actor.value.kind !== "agent")
      return failure({ code: "agent_proposal_required", actorKind: actor.value.kind });
    const activeProposal = this.currentProposalRecord();
    if (mustRevise && activeProposal === undefined)
      return failure({
        code: "invalid_operation",
        message: "No active proposal exists to revise.",
      });
    if (!mustRevise && activeProposal !== undefined)
      return failure({
        code: "invalid_operation",
        message: "Use reviseProposal while a proposal is active.",
      });
    if (this.#proposalHistory.some((record) => record.proposal.id === command.proposalId))
      return failure({
        code: "invalid_operation",
        message: `Proposal ${command.proposalId} already exists.`,
      });
    const nextRevision = this.plan.revision + 1;
    const plan = ShiftPlanSchema.parse({ ...command.plan, revision: nextRevision }) as ShiftPlan;
    const planIssues = validatePlanAgainstWorld(plan, this.world.snapshot);
    if (planIssues.length > 0) return failure({ code: "validation_failed", issues: planIssues });
    const proposal: PlanProposal = {
      id: command.proposalId,
      title: command.title,
      createdAt: command.occurredAt,
      baseWorldRevision: this.world.revision,
      basePlanRevision: this.plan.revision,
      plan,
      rationale: command.rationale,
      affectedObjectIds: command.affectedObjectIds,
      uncertainties: command.uncertainties,
    };
    const before = this.stateStamp;
    const proposedPlanDigest = await sha256Hex(plan);
    const afterAwait = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (afterAwait !== undefined) return failure(afterAwait);
    const record: ProposalRecord = deepFreeze({
      proposal,
      createdBy: actor.value,
      worldDigest: this.world.snapshotDigest,
      parentPlanDigest: this.plan.snapshotDigest,
      proposedPlanDigest,
    });
    const planRecord: PlanRevisionRecord = deepFreeze({
      revision: nextRevision,
      worldRevision: this.world.revision,
      snapshot: plan,
      snapshotDigest: proposedPlanDigest,
      createdAt: command.occurredAt,
      createdBy: actor.value,
      reason: mustRevise
        ? `Revised ghost proposal: ${command.title}`
        : `Created ghost proposal: ${command.title}`,
      kind: "proposal",
      proposalId: proposal.id,
    });
    const sequence = this.#activity.length + 1;
    const activity: RoomActivity = deepFreeze({
      id: activityId(sequence),
      sequence,
      occurredAt: command.occurredAt,
      actor: actor.value,
      type: "proposal_created",
      summary: `${mustRevise ? "Revised" : "Created"} non-destructive proposal ${proposal.id} as P${nextRevision} on W${this.world.revision}.`,
      worldRevision: this.world.revision,
      planRevision: nextRevision,
      proposalId: proposal.id,
      reversibleChange: {
        kind: "plan",
        fromRevision: before.planRevision,
        toRevision: nextRevision,
        label: command.title,
      },
    });
    this.#proposalHistory.push(record);
    this.#planHistory.push(planRecord);
    this.#activity.push(activity);
    return success(record);
  }

  createProposal(input: unknown): Promise<RoomResult<ProposalRecord>> {
    return this.appendProposal(input, false);
  }

  reviseProposal(input: unknown): Promise<RoomResult<ProposalRecord>> {
    return this.appendProposal(input, true);
  }

  async runRehearsal(input: unknown): Promise<RoomResult<RehearsalArtifact>> {
    const parsed = parseBoundary(RunRehearsalCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    if (actor.value.kind === "system")
      return failure({
        code: "actor_not_authorized",
        actorId: actor.value.id,
        actorKind: actor.value.kind,
      });
    const plan =
      command.target === "baseline" ? (this.#planHistory[0] as PlanRevisionRecord) : this.plan;
    let proposalId: string | undefined;
    if (command.target === "candidate") {
      if (plan.worldRevision !== this.world.revision) {
        const active = this.currentProposalRecord();
        const freshness =
          active === undefined ? undefined : this.proposalFreshness(active.proposal.id);
        return failure({
          code: "plan_stale",
          planWorldRevision: plan.worldRevision,
          currentWorldRevision: this.world.revision,
          ...(active === undefined ? {} : { proposalId: active.proposal.id }),
          reasons: freshness?.ok
            ? freshness.value.reasons
            : [`P${plan.revision} was created against W${plan.worldRevision}.`],
        });
      }
      proposalId = this.currentProposalRecord()?.proposal.id;
    }
    const existing = [...this.#rehearsalHistory]
      .reverse()
      .find(
        (artifact) =>
          artifact.worldRevision === this.world.revision &&
          artifact.planRevision === plan.revision &&
          artifact.proposalId === proposalId,
      );
    if (existing !== undefined) return success(existing);
    let report: SimulationReport;
    try {
      report = runSimulation(worldForPlan(this.world.snapshot, plan.revision), plan.snapshot);
    } catch (error) {
      return failure({
        code: "invalid_operation",
        message: error instanceof Error ? error.message : "Spatial rehearsal failed.",
      });
    }
    const artifactSource: Omit<RehearsalArtifact, "resultDigest"> = {
      id: `rehearsal-${this.#rehearsalHistory.length + 1}`,
      ...(proposalId === undefined ? {} : { proposalId }),
      occurredAt: command.occurredAt,
      createdBy: actor.value,
      siteDigest: this.#siteDigest,
      worldRevision: this.world.revision,
      planRevision: plan.revision,
      worldDigest: this.world.snapshotDigest,
      planDigest: plan.snapshotDigest,
      report,
    };
    const resultDigest = await sha256Hex(rehearsalDigestPayload(artifactSource));
    const afterAwait = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (afterAwait !== undefined) return failure(afterAwait);
    const artifact: RehearsalArtifact = deepFreeze({ ...artifactSource, resultDigest });
    const sequence = this.#activity.length + 1;
    this.#rehearsalHistory.push(artifact);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "rehearsal_recorded",
        summary: `Recorded ${command.target} rehearsal ${artifact.id} for W${artifact.worldRevision}/P${artifact.planRevision}.`,
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        rehearsalArtifactId: artifact.id,
      }),
    );
    return success(artifact);
  }

  async applyWorldEvent(input: unknown): Promise<RoomResult<WorldRevisionRecord>> {
    const parsed = parseBoundary(ApplyHumanWorldEventCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    if (actor.value.kind !== "human")
      return failure({ code: "human_world_edit_required", actorKind: actor.value.kind });
    if (this.#worldHistory.some((record) => record.sourceEvent?.id === command.eventId))
      return failure({
        code: "invalid_operation",
        message: `World event ${command.eventId} already exists.`,
      });
    const event: WorldEvent = {
      id: command.eventId,
      expectedWorldRevision: this.world.revision,
      actorId: actor.value.id,
      occurredAt: command.occurredAt,
      summary: command.summary,
      changes: command.changes,
    };
    let nextWorld: SiteWorld;
    try {
      nextWorld = applySpatialWorldEvent(
        worldForPlan(this.world.snapshot, this.plan.revision),
        event,
      ).world;
    } catch (error) {
      return failure({
        code: "invalid_operation",
        message: error instanceof Error ? error.message : "World event failed.",
      });
    }
    const digest = await sha256Hex(nextWorld);
    const afterAwait = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (afterAwait !== undefined) return failure(afterAwait);
    const record: WorldRevisionRecord = deepFreeze({
      revision: nextWorld.revision,
      snapshot: nextWorld,
      snapshotDigest: digest,
      createdAt: command.occurredAt,
      createdBy: actor.value,
      reason: command.summary,
      sourceEvent: event,
    });
    const sequence = this.#activity.length + 1;
    this.#worldHistory.push(record);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "world_changed",
        summary: `${command.summary} W${command.expectedWorldRevision}→W${record.revision}; P${this.plan.revision} is now stale.`,
        worldRevision: record.revision,
        planRevision: this.plan.revision,
        reversibleChange: {
          kind: "world",
          fromRevision: command.expectedWorldRevision,
          toRevision: record.revision,
          label: command.summary,
        },
      }),
    );
    return success(record);
  }

  private latestCandidateRehearsal(): RehearsalArtifact | undefined {
    return [...this.#rehearsalHistory]
      .reverse()
      .find(
        (artifact) =>
          artifact.worldRevision === this.world.revision &&
          artifact.planRevision === this.plan.revision,
      );
  }

  async requestReview(input: unknown): Promise<RoomResult<ReviewRequest>> {
    const parsed = parseBoundary(RequestReviewCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    if (actor.value.kind !== "agent")
      return failure({
        code: "actor_not_authorized",
        actorId: actor.value.id,
        actorKind: actor.value.kind,
      });
    if (this.plan.worldRevision !== this.world.revision)
      return failure({
        code: "plan_stale",
        planWorldRevision: this.plan.worldRevision,
        currentWorldRevision: this.world.revision,
        reasons: ["Candidate must be rebuilt from the live world before review."],
      });
    const rehearsal = this.latestCandidateRehearsal();
    if (rehearsal === undefined) return failure({ code: "rehearsal_required", reason: "missing" });
    if (!isPassingRehearsal(rehearsal.report, this.world.snapshot))
      return failure({ code: "rehearsal_required", reason: "rejected" });
    const fingerprint = await reviewFingerprint(this.#siteDigest, this.world, this.plan, rehearsal);
    const afterAwait = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (afterAwait !== undefined) return failure(afterAwait);
    const request: ReviewRequest = deepFreeze({
      id: `review-request-${this.#reviewRequests.length + 1}`,
      occurredAt: command.occurredAt,
      requestedBy: actor.value,
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
      rehearsalArtifactId: rehearsal.id,
      fingerprint,
      note: command.note,
    });
    const sequence = this.#activity.length + 1;
    this.#reviewRequests.push(request);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "review_requested",
        summary: `Requested human review for exact W${request.worldRevision}/P${request.planRevision}.`,
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        reviewRequestId: request.id,
        rehearsalArtifactId: rehearsal.id,
      }),
    );
    return success(request);
  }

  async grantApproval(input: unknown): Promise<RoomResult<PlanApproval>> {
    const parsed = parseBoundary(ApprovePlanCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    if (actor.value.kind !== "human")
      return failure({ code: "human_approval_required", actorKind: actor.value.kind });
    const request = this.#reviewRequests.find((candidate) => candidate.id === command.requestId);
    if (request === undefined)
      return failure({ code: "not_found", resource: "review_request", id: command.requestId });
    const rehearsal = this.#rehearsalHistory.find(
      (candidate) => candidate.id === request.rehearsalArtifactId,
    );
    if (
      request.worldRevision !== this.world.revision ||
      request.planRevision !== this.plan.revision ||
      rehearsal === undefined
    )
      return failure({ code: "review_request_stale", requestId: request.id });
    const fingerprint = await reviewFingerprint(this.#siteDigest, this.world, this.plan, rehearsal);
    if (
      fingerprint !== request.fingerprint ||
      !isPassingRehearsal(rehearsal.report, this.world.snapshot)
    )
      return failure({ code: "review_request_stale", requestId: request.id });
    const existing = this.#approvals.find((candidate) => candidate.requestId === request.id);
    if (existing !== undefined)
      return failure({ code: "already_approved", approvalId: existing.id });
    const afterAwait = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (afterAwait !== undefined) return failure(afterAwait);
    const approval: PlanApproval = deepFreeze({
      id: `approval-${this.#approvals.length + 1}`,
      requestId: request.id,
      occurredAt: command.occurredAt,
      approvedBy: actor.value as RoomActor & { readonly kind: "human" },
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
      rehearsalArtifactId: rehearsal.id,
      fingerprint,
      note: command.note,
    });
    const sequence = this.#activity.length + 1;
    this.#approvals.push(approval);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "plan_approved",
        summary: `Human approved exact W${approval.worldRevision}/P${approval.planRevision}.`,
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        approvalId: approval.id,
        reviewRequestId: request.id,
        rehearsalArtifactId: rehearsal.id,
      }),
    );
    return success(approval);
  }

  async generateBriefing(input: unknown): Promise<RoomResult<ShiftBriefing>> {
    const parsed = parseBoundary(GenerateBriefingCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    if (actor.value.kind === "system")
      return failure({
        code: "actor_not_authorized",
        actorId: actor.value.id,
        actorKind: actor.value.kind,
      });
    const approval = [...this.#approvals]
      .reverse()
      .find(
        (candidate) =>
          candidate.worldRevision === this.world.revision &&
          candidate.planRevision === this.plan.revision,
      );
    if (approval === undefined) return failure({ code: "approval_required" });
    const rehearsal = this.#rehearsalHistory.find(
      (candidate) => candidate.id === approval.rehearsalArtifactId,
    );
    if (rehearsal === undefined) return failure({ code: "approval_required" });
    const routeNames = [
      ...new Set(
        this.plan.snapshot.movements
          .map(
            (movement) =>
              this.world.snapshot.routes.find((route) => route.id === movement.routeId)?.name,
          )
          .filter((name): name is string => name !== undefined),
      ),
    ];
    const metrics = rehearsal.report.metrics;
    const lines = [
      `${this.plan.snapshot.movements.length} mixers deliver ${metrics.deliveredConcreteVolumeCubicYards} yd³ against the ${metrics.requiredConcreteVolumeCubicYards} yd³ pour requirement.`,
      `Circulation: ${routeNames.join("; ")}.`,
      `${this.world.snapshot.lockedConstraints.length} superintendent constraints remain locked into W${this.world.revision}.`,
      `Rehearsal: 0 critical conflicts, 0 protected-access blockage, 0 crane incursions, 0 worker–vehicle proximity events.`,
      `Queue ${metrics.totalQueueSeconds}s total; average turnaround ${metrics.averageTruckTurnaroundSeconds}s; maximum ${metrics.maximumTruckTurnaroundSeconds}s.`,
      `Approved by ${approval.approvedBy.name}; planning/rehearsal aid—field conditions and superintendent control remain authoritative.`,
      `Fingerprint: site ${this.#siteDigest.slice(0, 12)} · W${this.world.revision} ${this.world.snapshotDigest.slice(0, 12)} · P${this.plan.revision} ${this.plan.snapshotDigest.slice(0, 12)}.`,
    ];
    const briefing: ShiftBriefing = deepFreeze({
      id: `briefing-${this.#briefings.length + 1}`,
      generatedAt: command.occurredAt,
      generatedBy: actor.value,
      siteId: this.world.snapshot.id,
      siteName: this.world.snapshot.name,
      planTitle: this.plan.snapshot.title,
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
      approvalId: approval.id,
      rehearsalArtifactId: rehearsal.id,
      fingerprint: approval.fingerprint,
      lines,
    });
    const sequence = this.#activity.length + 1;
    this.#briefings.push(briefing);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "briefing_generated",
        summary: `Generated fingerprint-bound shift briefing for approval ${approval.id}.`,
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        approvalId: approval.id,
        rehearsalArtifactId: rehearsal.id,
      }),
    );
    return success(briefing);
  }

  async undoLatest(input: unknown): Promise<RoomResult<UndoReceipt>> {
    const parsed = parseBoundary(UndoCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    const latest = this.getLatestReversibleChange();
    if (latest === undefined) return failure({ code: "no_reversible_change" });
    if (latest.activityId !== command.targetActivityId)
      return failure({
        code: "target_change_mismatch",
        targetActivityId: command.targetActivityId,
        latestReversibleActivityId: latest.activityId,
      });
    const target = this.#activity.find((entry) => entry.id === latest.activityId) as RoomActivity;
    if (actor.value.kind === "system")
      return failure({
        code: "undo_not_permitted",
        actorKind: actor.value.kind,
        targetActivityId: target.id,
        reason: "System actors cannot compensate room decisions.",
      });
    if (actor.value.kind === "agent") {
      const laterHumanBoundary = this.#activity.some(
        (entry) =>
          entry.sequence > target.sequence &&
          entry.actor.kind === "human" &&
          (entry.type === "world_changed" || entry.type === "plan_approved"),
      );
      if (!latest.agentUndoAllowed || target.actor.id !== actor.value.id || laterHumanBoundary)
        return failure({
          code: "undo_not_permitted",
          actorKind: actor.value.kind,
          targetActivityId: target.id,
          reason: "Agent undo cannot cross a human world edit or approval.",
        });
    }
    const sequence = this.#activity.length + 1;
    if (latest.kind === "plan") {
      const source = this.#planHistory.find((record) => record.revision === latest.fromRevision);
      if (source === undefined)
        return failure({
          code: "not_found",
          resource: "plan_revision",
          id: String(latest.fromRevision),
        });
      const nextRevision = this.plan.revision + 1;
      const snapshot = restampPlan(source.snapshot, nextRevision);
      const digest = await sha256Hex(snapshot);
      const afterAwait = this.guardRevisions(
        command.expectedWorldRevision,
        command.expectedPlanRevision,
      );
      if (afterAwait !== undefined) return failure(afterAwait);
      const sourceWorld = this.#worldHistory.find(
        (record) => record.revision === source.worldRevision,
      );
      const sourceProposal =
        source.proposalId === undefined
          ? undefined
          : this.#proposalHistory.find((record) => record.proposal.id === source.proposalId);
      const restoredProposalId =
        sourceProposal === undefined ? undefined : `proposal-compensation-${sequence}`;
      if (sourceProposal !== undefined) {
        if (sourceWorld === undefined) {
          return failure({
            code: "not_found",
            resource: "world_revision",
            id: String(source.worldRevision),
          });
        }
        this.#proposalHistory.push(
          deepFreeze({
            proposal: {
              ...sourceProposal.proposal,
              id: restoredProposalId as string,
              title: `Restored · ${sourceProposal.proposal.title}`,
              createdAt: command.occurredAt,
              baseWorldRevision: source.worldRevision,
              basePlanRevision: this.plan.revision,
              plan: snapshot,
              rationale: [
                ...sourceProposal.proposal.rationale,
                `Restored exactly from P${source.revision} by compensating ${target.id}.`,
              ],
            },
            createdBy: sourceProposal.createdBy,
            worldDigest: sourceWorld.snapshotDigest,
            parentPlanDigest: this.plan.snapshotDigest,
            proposedPlanDigest: digest,
            restoration: {
              sourceProposalId: sourceProposal.proposal.id,
              compensatesActivityId: target.id,
            },
          }),
        );
      }
      this.#planHistory.push(
        deepFreeze({
          revision: nextRevision,
          worldRevision: source.worldRevision,
          snapshot,
          snapshotDigest: digest,
          createdAt: command.occurredAt,
          createdBy: actor.value,
          reason: command.reason,
          kind: "compensation",
          ...(restoredProposalId === undefined ? {} : { proposalId: restoredProposalId }),
          compensation: {
            compensatesActivityId: target.id,
            restoredFromRevision: source.revision,
            restoredSnapshotDigest: source.snapshotDigest,
          },
        }),
      );
      this.#activity.push(
        deepFreeze({
          id: activityId(sequence),
          sequence,
          occurredAt: command.occurredAt,
          actor: actor.value,
          type: "plan_compensated",
          summary: `${command.reason} Restored P${source.revision} content as P${nextRevision}.`,
          worldRevision: this.world.revision,
          planRevision: nextRevision,
          compensatesActivityId: target.id,
        }),
      );
      return success(
        deepFreeze({
          activityId: activityId(sequence),
          kind: "plan",
          restoredFromRevision: source.revision,
          restoredAsRevision: nextRevision,
          compensatedActivityId: target.id,
        }),
      );
    }
    if (actor.value.kind !== "human")
      return failure({
        code: "undo_not_permitted",
        actorKind: actor.value.kind,
        targetActivityId: target.id,
        reason: "Only a human may compensate physical site state.",
      });
    const source = this.#worldHistory.find((record) => record.revision === latest.fromRevision);
    if (source === undefined)
      return failure({
        code: "not_found",
        resource: "world_revision",
        id: String(latest.fromRevision),
      });
    const nextRevision = this.world.revision + 1;
    const snapshot = restampWorld(source.snapshot, nextRevision, this.plan.revision);
    const digest = await sha256Hex(snapshot);
    const afterAwait = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (afterAwait !== undefined) return failure(afterAwait);
    this.#worldHistory.push(
      deepFreeze({
        revision: nextRevision,
        snapshot,
        snapshotDigest: digest,
        createdAt: command.occurredAt,
        createdBy: actor.value,
        reason: command.reason,
        compensation: {
          compensatesActivityId: target.id,
          restoredFromRevision: source.revision,
          restoredSnapshotDigest: source.snapshotDigest,
        },
      }),
    );
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "world_compensated",
        summary: `${command.reason} Restored W${source.revision} content as W${nextRevision}; approval is invalidated.`,
        worldRevision: nextRevision,
        planRevision: this.plan.revision,
        compensatesActivityId: target.id,
      }),
    );
    return success(
      deepFreeze({
        activityId: activityId(sequence),
        kind: "world",
        restoredFromRevision: source.revision,
        restoredAsRevision: nextRevision,
        compensatedActivityId: target.id,
      }),
    );
  }
}
