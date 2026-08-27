import type { ZodType } from "zod";

import {
  applyWorldEvent as applySpatialWorldEvent,
  checkProposalFreshness,
  compileRoute,
  deriveServiceDwellSeconds,
  deriveRequiredGateReleaseControl,
  isCompiledSiteRoute,
  polygonCentroid,
  polylineLengthMm,
  resolvePlanRoutes,
  runOperationalRobustness,
  runSimulation,
  validateCompiledRoutes,
  type PlanProposal,
  type GroundCondition,
  type ProposalFreshness,
  type ShiftPlan,
  type SiteWorld,
  type SimulationReport,
  type WorldChange,
  type WorldEvent,
} from "../spatial/index.js";
import type {
  FieldQuestion,
  FieldQuestionAllowedAnswers,
  FieldQuestionAnswer,
  FieldQuestionAnswerRecord,
  FieldQuestionKind,
  PlanApproval,
  PlanRevisionRecord,
  ProposalRecord,
  RehearsalArtifact,
  RobustnessArtifact,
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
  AnswerFieldQuestionCommandSchema,
  ApplyHumanWorldEventCommandSchema,
  AskFieldQuestionCommandSchema,
  ApprovePlanCommandSchema,
  CreateProposalCommandSchema,
  GenerateBriefingCommandSchema,
  RequestReviewCommandSchema,
  RoomAuthorityPolicySchema,
  RunRehearsalCommandSchema,
  RunRobustnessCommandSchema,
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
    movementGraph: world.movementGraph,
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

function robustnessDigestPayload(artifact: Omit<RobustnessArtifact, "resultDigest">): unknown {
  return artifact;
}

function proposalRecordDigestPayload(record: Omit<ProposalRecord, "recordDigest">): unknown {
  return record;
}

function robustnessActivitySummary(artifact: RobustnessArtifact): string {
  const total = artifact.report.scenarioCount + 1;
  const passed =
    artifact.report.passedScenarioCount + Number(artifact.report.nominalSummary.passed);
  return `Recorded ${artifact.report.profile} robustness ${artifact.id}: ${passed}/${total} conditions passed for W${artifact.worldRevision}/P${artifact.planRevision}.`;
}

function reviewRequestActivitySummary(request: ReviewRequest): string {
  return `Requested human review for exact W${request.worldRevision}/P${request.planRevision}.`;
}

function approvalActivitySummary(approval: PlanApproval): string {
  return `Human approved exact W${approval.worldRevision}/P${approval.planRevision}.`;
}

function briefingActivitySummary(briefing: ShiftBriefing): string {
  return `Generated fingerprint-bound shift briefing for approval ${briefing.approvalId}.`;
}

function canonicalBriefingLines(
  siteDigest: string,
  world: WorldRevisionRecord,
  plan: PlanRevisionRecord,
  approval: PlanApproval,
  rehearsal: RehearsalArtifact,
  robustness: RobustnessArtifact,
): readonly string[] {
  const planRoutes = resolvePlanRoutes(world.snapshot, plan.snapshot);
  const routeNames = [
    ...new Set(
      plan.snapshot.movements
        .map((movement) => planRoutes.find((route) => route.id === movement.routeId)?.name)
        .filter((name): name is string => name !== undefined),
    ),
  ];
  const metrics = rehearsal.report.metrics;
  return [
    `${plan.snapshot.movements.length} mixers deliver ${metrics.deliveredConcreteVolumeCubicYards} yd³ against the ${metrics.requiredConcreteVolumeCubicYards} yd³ pour requirement.`,
    `Circulation: ${routeNames.join("; ")}.`,
    `${world.snapshot.lockedConstraints.length} superintendent constraints remain locked into W${world.revision}.`,
    `Rehearsal: 0 critical conflicts, 0 protected-access blockage, 0 crane incursions, 0 worker–vehicle proximity events.`,
    `Robustness: nominal plus ${robustness.report.passedScenarioCount}/${robustness.report.scenarioCount} bounded delay and gate-closure conditions passed (${robustness.report.profile}).`,
    `Queue ${metrics.totalQueueSeconds}s total; average turnaround ${metrics.averageTruckTurnaroundSeconds}s; maximum ${metrics.maximumTruckTurnaroundSeconds}s.`,
    `Approved by ${approval.approvedBy.name}; planning/rehearsal aid—field conditions and superintendent control remain authoritative.`,
    `Fingerprint: site ${siteDigest.slice(0, 12)} · W${world.revision} ${world.snapshotDigest.slice(0, 12)} · P${plan.revision} ${plan.snapshotDigest.slice(0, 12)} · proposal ${approval.proposalRecordDigest.slice(0, 12)}.`,
  ];
}

async function reviewFingerprint(
  siteDigest: string,
  world: WorldRevisionRecord,
  plan: PlanRevisionRecord,
  proposal: ProposalRecord,
  rehearsal: RehearsalArtifact,
  robustness: RobustnessArtifact,
): Promise<string> {
  return sha256Hex({
    siteDigest,
    worldRevision: world.revision,
    worldDigest: world.snapshotDigest,
    planRevision: plan.revision,
    planDigest: plan.snapshotDigest,
    proposalId: proposal.proposal.id,
    proposalRecordDigest: proposal.recordDigest,
    rehearsalArtifactId: rehearsal.id,
    rehearsalDigest: rehearsal.resultDigest,
    robustnessArtifactId: robustness.id,
    robustnessDigest: robustness.resultDigest,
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

const FIELD_GROUND_CONDITIONS: readonly GroundCondition[] = [
  "paved",
  "compacted",
  "firm",
  "gravel",
  "soft",
  "waterlogged",
  "unstable",
];

function fieldQuestionAllowedAnswers(kind: FieldQuestionKind): FieldQuestionAllowedAnswers {
  return kind === "ground_condition"
    ? {
        kind,
        conditions: FIELD_GROUND_CONDITIONS,
        vehicleAccess: ["open", "closed"],
      }
    : { kind, states: ["open", "closed"] };
}

function fieldQuestionTarget(
  world: SiteWorld,
  kind: FieldQuestionKind,
  targetId: string,
): { readonly name: string; readonly position: FieldQuestion["position"] } | undefined {
  if (kind === "ground_condition") {
    const region = world.movementGraph.groundRegions.find((candidate) => candidate.id === targetId);
    return region === undefined
      ? undefined
      : { name: region.name, position: polygonCentroid(region.polygon) };
  }
  const gate = world.gates.find((candidate) => candidate.id === targetId);
  return gate === undefined ? undefined : { name: gate.name, position: gate.position };
}

function fieldQuestionDigestPayload(
  question: Pick<
    FieldQuestion,
    | "id"
    | "kind"
    | "question"
    | "targetId"
    | "targetName"
    | "position"
    | "allowedAnswers"
    | "askedAt"
    | "askedBy"
    | "worldRevision"
    | "planRevision"
  >,
): unknown {
  return {
    id: question.id,
    kind: question.kind,
    question: question.question,
    targetId: question.targetId,
    targetName: question.targetName,
    position: question.position,
    allowedAnswers: question.allowedAnswers,
    askedAt: question.askedAt,
    askedBy: question.askedBy,
    worldRevision: question.worldRevision,
    planRevision: question.planRevision,
  };
}

function fieldAnswerDigestPayload(
  questionDigest: string,
  answer: Omit<FieldQuestionAnswerRecord, "answerDigest">,
): unknown {
  return { questionDigest, ...answer };
}

function fieldQuestionWorldChange(
  question: FieldQuestion,
  answer: FieldQuestionAnswer,
): WorldChange | undefined {
  const constraintId = `constraint-${question.id}`;
  if (question.kind === "ground_condition" && answer.kind === "ground_condition") {
    return {
      kind: "set_ground_condition",
      constraintId,
      groundRegionId: question.targetId,
      condition: answer.condition,
      vehicleAccess: answer.vehicleAccess,
    };
  }
  if (question.kind === "gate_availability" && answer.kind === "gate_availability") {
    return {
      kind: "set_gate_state",
      constraintId,
      gateId: question.targetId,
      state: answer.state,
    };
  }
  return undefined;
}

function fieldQuestionAnswerSummary(question: FieldQuestion, answer: FieldQuestionAnswer): string {
  return answer.kind === "ground_condition"
    ? `Lock ${question.targetName} as ${answer.condition}; truck access ${answer.vehicleAccess}.`
    : `Lock ${question.targetName} ${answer.state}.`;
}

function fieldQuestionAskedSummary(question: FieldQuestion): string {
  return `Agent asked the superintendent about ${question.targetName}: ${question.question}`.slice(
    0,
    400,
  );
}

function fieldQuestionAnsweredActivitySummary(
  question: FieldQuestion,
  answer: FieldQuestionAnswer,
): string {
  return `${fieldQuestionAnswerSummary(question, answer)} W${question.worldRevision}→W${
    question.worldRevision + 1
  }; P${question.planRevision} is now stale.`;
}

function validatePlanAgainstWorld(
  plan: ShiftPlan,
  world: SiteWorld,
): readonly RoomValidationIssue[] {
  const issues: RoomValidationIssue[] = [];
  try {
    validateCompiledRoutes(world, plan);
  } catch (error) {
    issues.push(
      issue(
        ["plan", "composedRoutes"],
        error instanceof Error ? error.message : "Compiled routes are invalid.",
      ),
    );
  }
  const routes = new Map(
    [...world.routes, ...plan.composedRoutes].map((route) => [route.id, route]),
  );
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
    } else {
      if (movement.serviceAtDistanceMm > polylineLengthMm(route)) {
        issues.push(
          issue(
            ["plan", "movements", index, "serviceAtDistanceMm"],
            "Service distance exceeds the selected route.",
          ),
        );
      }
      if (
        isCompiledSiteRoute(route) &&
        movement.serviceAtDistanceMm !== route.serviceAtDistanceMm
      ) {
        issues.push(
          issue(
            ["plan", "movements", index, "serviceAtDistanceMm"],
            "Service distance must match the server-compiled route service node.",
          ),
        );
      }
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

export type SiteRoomEvidenceVerification = "digest" | "replay";

/**
 * Durable Object storage is a server-owned trust boundary. Request-path hydration
 * verifies schemas, lineage, authority, and content digests without spending CPU
 * replaying every historical simulation. Offline audits retain the default
 * `replay` mode and reproduce every deterministic evidence artifact.
 */
export interface SiteRoomHydrationOptions {
  readonly evidenceVerification?: SiteRoomEvidenceVerification;
}

export class SiteRoomEngine {
  readonly #authorityPolicy: RoomAuthorityPolicy;
  readonly #siteDigest: string;
  readonly #worldHistory: WorldRevisionRecord[];
  readonly #planHistory: PlanRevisionRecord[];
  readonly #proposalHistory: ProposalRecord[];
  readonly #rehearsalHistory: RehearsalArtifact[];
  readonly #robustnessHistory: RobustnessArtifact[];
  readonly #fieldQuestions: FieldQuestion[];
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
    this.#robustnessHistory = state.robustnessHistory.map((artifact) => deepFreeze(artifact));
    this.#fieldQuestions = state.fieldQuestions.map((question) => deepFreeze(question));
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
        version: 2,
        authorityPolicy: seed.authorityPolicy,
        siteDigest,
        worldHistory: [worldRecord],
        planHistory: [planRecord],
        proposalHistory: [],
        rehearsalHistory: [baselineRehearsal],
        robustnessHistory: [],
        fieldQuestions: [],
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
    options: SiteRoomHydrationOptions = {},
  ): Promise<RoomResult<SiteRoomEngine>> {
    const expectedPolicy = parseBoundary(RoomAuthorityPolicySchema, expectedAuthorityPolicyInput);
    if (!expectedPolicy.ok) return expectedPolicy;
    const parsed = parseBoundary(SiteRoomStateSchema, input);
    if (!parsed.ok) return parsed;
    const state = parsed.value as SiteRoomState;
    const issues = await SiteRoomEngine.validateHydratedState(
      state,
      expectedPolicy.value as RoomAuthorityPolicy,
      options.evidenceVerification ?? "replay",
    );
    return issues.length === 0
      ? success(new SiteRoomEngine(state))
      : failure({ code: "validation_failed", issues });
  }

  private static async validateHydratedState(
    state: SiteRoomState,
    expectedPolicy: RoomAuthorityPolicy,
    evidenceVerification: SiteRoomEvidenceVerification,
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
      if ((await sha256Hex({ ...record, recordDigest: undefined })) !== record.recordDigest) {
        issues.push(
          issue(
            ["proposalHistory", index, "recordDigest"],
            "Proposal-record fingerprint is invalid.",
          ),
        );
      }
    }
    for (const [index, question] of state.fieldQuestions.entries()) {
      if (question.id !== `field-question-${index + 1}`) {
        issues.push(
          issue(
            ["fieldQuestions", index, "id"],
            "Field-question IDs must preserve their server-owned sequence.",
          ),
        );
      }
      if (
        question.askedBy.kind !== "agent" ||
        !sameActor(state.authorityPolicy, question.askedBy)
      ) {
        issues.push(
          issue(
            ["fieldQuestions", index, "askedBy"],
            "Field questions must retain the server-owned agent actor.",
          ),
        );
      }
      const world = state.worldHistory.find(
        (candidate) => candidate.revision === question.worldRevision,
      );
      const plan = state.planHistory.find(
        (candidate) => candidate.revision === question.planRevision,
      );
      if (world === undefined || plan === undefined) {
        issues.push(
          issue(
            ["fieldQuestions", index],
            "Field question references missing world or plan history.",
          ),
        );
      } else {
        const target = fieldQuestionTarget(world.snapshot, question.kind, question.targetId);
        if (
          target === undefined ||
          target.name !== question.targetName ||
          canonicalJson(target.position) !== canonicalJson(question.position)
        ) {
          issues.push(
            issue(
              ["fieldQuestions", index, "targetId"],
              "Field question target is not the canonical server-owned site location.",
            ),
          );
        }
      }
      if (
        canonicalJson(question.allowedAnswers) !==
        canonicalJson(fieldQuestionAllowedAnswers(question.kind))
      ) {
        issues.push(
          issue(
            ["fieldQuestions", index, "allowedAnswers"],
            "Field-question answer choices are not server-owned.",
          ),
        );
      }
      if ((await sha256Hex(fieldQuestionDigestPayload(question))) !== question.questionDigest) {
        issues.push(
          issue(
            ["fieldQuestions", index, "questionDigest"],
            "Field-question fingerprint is invalid.",
          ),
        );
      }
      const askedActivities = state.activity.filter(
        (entry) => entry.type === "field_question_asked" && entry.fieldQuestionId === question.id,
      );
      const askedActivity = askedActivities[0];
      if (
        askedActivities.length !== 1 ||
        askedActivity === undefined ||
        canonicalJson(askedActivity.actor) !== canonicalJson(question.askedBy) ||
        askedActivity.occurredAt !== question.askedAt ||
        askedActivity.worldRevision !== question.worldRevision ||
        askedActivity.planRevision !== question.planRevision ||
        askedActivity.summary !== fieldQuestionAskedSummary(question)
      ) {
        issues.push(
          issue(
            ["fieldQuestions", index],
            "Field question is missing its exact visible activity record.",
          ),
        );
      }
      if (question.status !== "answered" || question.answer === undefined) continue;
      const answer = question.answer;
      if (!sameActor(state.authorityPolicy, answer.answeredBy)) {
        issues.push(
          issue(
            ["fieldQuestions", index, "answer", "answeredBy"],
            "Field answer must retain the server-owned human actor.",
          ),
        );
      }
      const answerSource: Omit<FieldQuestionAnswerRecord, "answerDigest"> = {
        value: answer.value,
        answeredAt: answer.answeredAt,
        answeredBy: answer.answeredBy,
        worldEventId: answer.worldEventId,
        worldRevision: answer.worldRevision,
      };
      if (
        (await sha256Hex(fieldAnswerDigestPayload(question.questionDigest, answerSource))) !==
        answer.answerDigest
      ) {
        issues.push(
          issue(
            ["fieldQuestions", index, "answer", "answerDigest"],
            "Field-answer fingerprint is invalid.",
          ),
        );
      }
      const change = fieldQuestionWorldChange(question, answer.value);
      const answeredWorld = state.worldHistory.find(
        (candidate) => candidate.revision === answer.worldRevision,
      );
      const event = answeredWorld?.sourceEvent;
      if (
        answer.worldRevision !== question.worldRevision + 1 ||
        change === undefined ||
        answeredWorld === undefined ||
        event === undefined ||
        event.id !== answer.worldEventId ||
        event.expectedWorldRevision !== question.worldRevision ||
        event.actorId !== answer.answeredBy.id ||
        event.occurredAt !== answer.answeredAt ||
        event.summary !== fieldQuestionAnswerSummary(question, answer.value) ||
        canonicalJson(event.changes) !== canonicalJson([change]) ||
        canonicalJson(answeredWorld.createdBy) !== canonicalJson(answer.answeredBy)
      ) {
        issues.push(
          issue(
            ["fieldQuestions", index, "answer"],
            "Field answer does not bind exactly one canonical human world event.",
          ),
        );
      }
      const answeredActivities = state.activity.filter(
        (entry) => entry.type === "world_changed" && entry.fieldQuestionId === question.id,
      );
      const answeredActivity = answeredActivities[0];
      if (
        answeredActivities.length !== 1 ||
        answeredActivity === undefined ||
        askedActivity === undefined ||
        answeredActivity.sequence <= askedActivity.sequence ||
        answeredActivity.occurredAt !== answer.answeredAt ||
        canonicalJson(answeredActivity.actor) !== canonicalJson(answer.answeredBy) ||
        answeredActivity.worldRevision !== answer.worldRevision ||
        answeredActivity.planRevision !== question.planRevision ||
        answeredActivity.summary !== fieldQuestionAnsweredActivitySummary(question, answer.value) ||
        canonicalJson(answeredActivity.reversibleChange) !==
          canonicalJson({
            kind: "world",
            fromRevision: question.worldRevision,
            toRevision: answer.worldRevision,
            label: fieldQuestionAnswerSummary(question, answer.value),
          })
      ) {
        issues.push(
          issue(
            ["fieldQuestions", index, "answer"],
            "Field answer is missing its exact reversible activity record.",
          ),
        );
      }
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
      if (evidenceVerification === "replay") {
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
            issue(
              ["rehearsalHistory", index, "report"],
              "Persisted rehearsal cannot be reproduced.",
            ),
          );
        }
      }
      if ((await sha256Hex({ ...artifact, resultDigest: undefined })) !== artifact.resultDigest)
        issues.push(
          issue(["rehearsalHistory", index, "resultDigest"], "Rehearsal digest is invalid."),
        );
    }
    for (const [index, artifact] of state.robustnessHistory.entries()) {
      const world = state.worldHistory.find(
        (candidate) => candidate.revision === artifact.worldRevision,
      );
      const plan = state.planHistory.find(
        (candidate) => candidate.revision === artifact.planRevision,
      );
      const proposal = state.proposalHistory.find(
        (candidate) => candidate.proposal.id === artifact.proposalId,
      );
      if (artifact.id !== `robustness-${index + 1}`) {
        issues.push(
          issue(["robustnessHistory", index, "id"], "Robustness artifact IDs must be contiguous."),
        );
      }
      if (world === undefined || plan === undefined || proposal === undefined) {
        issues.push(
          issue(
            ["robustnessHistory", index],
            "Robustness evidence references missing world, plan, or proposal history.",
          ),
        );
        continue;
      }
      if (
        artifact.createdBy.kind !== "agent" ||
        !sameActor(state.authorityPolicy, artifact.createdBy)
      ) {
        issues.push(
          issue(
            ["robustnessHistory", index, "createdBy"],
            "Robustness evidence must be recorded by the server-owned agent.",
          ),
        );
      }
      if (
        artifact.siteDigest !== state.siteDigest ||
        artifact.worldDigest !== world.snapshotDigest ||
        artifact.planDigest !== plan.snapshotDigest ||
        plan.proposalId !== artifact.proposalId ||
        proposal.proposal.plan.revision !== plan.revision ||
        artifact.report.worldRevision !== artifact.worldRevision ||
        artifact.report.planRevision !== artifact.planRevision ||
        artifact.report.planId !== plan.snapshot.id
      ) {
        issues.push(
          issue(
            ["robustnessHistory", index],
            "Robustness evidence does not bind the exact site, W/P, plan, and proposal lineage.",
          ),
        );
      }
      if (evidenceVerification === "replay") {
        try {
          const expectedReport = runOperationalRobustness(
            worldForPlan(world.snapshot, plan.revision),
            plan.snapshot,
          );
          if (canonicalJson(expectedReport) !== canonicalJson(artifact.report)) {
            issues.push(
              issue(
                ["robustnessHistory", index, "report"],
                "Persisted robustness evidence is not the deterministic operational-v1 result.",
              ),
            );
          }
        } catch {
          issues.push(
            issue(
              ["robustnessHistory", index, "report"],
              "Persisted robustness evidence cannot be reproduced.",
            ),
          );
        }
      }
      if ((await sha256Hex({ ...artifact, resultDigest: undefined })) !== artifact.resultDigest) {
        issues.push(
          issue(
            ["robustnessHistory", index, "resultDigest"],
            "Robustness evidence digest is invalid.",
          ),
        );
      }
      const activities = state.activity.filter(
        (entry) =>
          entry.type === "robustness_recorded" && entry.robustnessArtifactId === artifact.id,
      );
      const activity = activities[0];
      if (
        activities.length !== 1 ||
        activity === undefined ||
        canonicalJson(activity.actor) !== canonicalJson(artifact.createdBy) ||
        activity.occurredAt !== artifact.occurredAt ||
        activity.worldRevision !== artifact.worldRevision ||
        activity.planRevision !== artifact.planRevision ||
        activity.proposalId !== artifact.proposalId ||
        activity.summary !== robustnessActivitySummary(artifact)
      ) {
        issues.push(
          issue(
            ["robustnessHistory", index],
            "Robustness evidence is missing its exact immutable activity record.",
          ),
        );
      }
    }
    for (const [index, request] of state.reviewRequests.entries()) {
      if (request.id !== `review-request-${index + 1}`) {
        issues.push(
          issue(
            ["reviewRequests", index, "id"],
            "Review-request IDs must preserve their server-owned sequence.",
          ),
        );
      }
      const world = state.worldHistory.find(
        (candidate) => candidate.revision === request.worldRevision,
      );
      const plan = state.planHistory.find(
        (candidate) => candidate.revision === request.planRevision,
      );
      const rehearsal = state.rehearsalHistory.find(
        (candidate) => candidate.id === request.rehearsalArtifactId,
      );
      const robustness = state.robustnessHistory.find(
        (candidate) => candidate.id === request.robustnessArtifactId,
      );
      const proposal = state.proposalHistory.find(
        (candidate) => candidate.proposal.id === request.proposalId,
      );
      if (
        world === undefined ||
        plan === undefined ||
        rehearsal === undefined ||
        robustness === undefined ||
        proposal === undefined ||
        proposal.recordDigest !== request.proposalRecordDigest ||
        plan.proposalId !== request.proposalId ||
        proposal.proposal.plan.revision !== plan.revision ||
        proposal.proposal.baseWorldRevision !== request.worldRevision ||
        proposal.proposedPlanDigest !== plan.snapshotDigest ||
        canonicalJson(proposal.proposal.plan) !== canonicalJson(plan.snapshot) ||
        rehearsal.worldRevision !== request.worldRevision ||
        rehearsal.planRevision !== request.planRevision ||
        rehearsal.proposalId !== request.proposalId ||
        rehearsal.worldDigest !== world.snapshotDigest ||
        rehearsal.planDigest !== plan.snapshotDigest ||
        robustness.worldRevision !== request.worldRevision ||
        robustness.planRevision !== request.planRevision ||
        robustness.proposalId !== request.proposalId ||
        robustness.worldDigest !== world.snapshotDigest ||
        robustness.planDigest !== plan.snapshotDigest ||
        (await reviewFingerprint(
          state.siteDigest,
          world,
          plan,
          proposal,
          rehearsal,
          robustness,
        )) !== request.fingerprint
      )
        issues.push(
          issue(["reviewRequests", index, "fingerprint"], "Review request fingerprint is invalid."),
        );
      else if (
        request.requestedBy.kind !== "agent" ||
        !sameActor(state.authorityPolicy, request.requestedBy) ||
        !isPassingRehearsal(rehearsal.report, world.snapshot) ||
        !robustness.report.robust ||
        robustness.worldRevision !== request.worldRevision ||
        robustness.planRevision !== request.planRevision
      )
        issues.push(
          issue(
            ["reviewRequests", index],
            "Review requests require the server-owned agent plus passing nominal and robustness evidence.",
          ),
        );
      const activities = state.activity.filter(
        (entry) => entry.type === "review_requested" && entry.reviewRequestId === request.id,
      );
      const activity = activities[0];
      const subjectDigest = await sha256Hex(request);
      if (
        activities.length !== 1 ||
        activity === undefined ||
        canonicalJson(activity) !==
          canonicalJson({
            id: activity?.id,
            sequence: activity?.sequence,
            occurredAt: request.occurredAt,
            actor: request.requestedBy,
            type: "review_requested",
            summary: reviewRequestActivitySummary(request),
            worldRevision: request.worldRevision,
            planRevision: request.planRevision,
            proposalId: request.proposalId,
            rehearsalArtifactId: request.rehearsalArtifactId,
            robustnessArtifactId: request.robustnessArtifactId,
            reviewRequestId: request.id,
            subjectDigest,
          })
      ) {
        issues.push(
          issue(
            ["reviewRequests", index],
            "Review request is missing its exact immutable decision activity.",
          ),
        );
      }
    }
    for (const [index, approval] of state.approvals.entries()) {
      if (approval.id !== `approval-${index + 1}`) {
        issues.push(
          issue(
            ["approvals", index, "id"],
            "Approval IDs must preserve their server-owned sequence.",
          ),
        );
      }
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
        request.proposalId !== approval.proposalId ||
        request.proposalRecordDigest !== approval.proposalRecordDigest ||
        request.rehearsalArtifactId !== approval.rehearsalArtifactId ||
        request.robustnessArtifactId !== approval.robustnessArtifactId
      )
        issues.push(
          issue(["approvals", index], "Approval does not bind the exact review request."),
        );
      const activities = state.activity.filter(
        (entry) => entry.type === "plan_approved" && entry.approvalId === approval.id,
      );
      const activity = activities[0];
      const subjectDigest = await sha256Hex(approval);
      if (
        activities.length !== 1 ||
        activity === undefined ||
        canonicalJson(activity) !==
          canonicalJson({
            id: activity?.id,
            sequence: activity?.sequence,
            occurredAt: approval.occurredAt,
            actor: approval.approvedBy,
            type: "plan_approved",
            summary: approvalActivitySummary(approval),
            worldRevision: approval.worldRevision,
            planRevision: approval.planRevision,
            proposalId: approval.proposalId,
            rehearsalArtifactId: approval.rehearsalArtifactId,
            robustnessArtifactId: approval.robustnessArtifactId,
            reviewRequestId: approval.requestId,
            approvalId: approval.id,
            subjectDigest,
          })
      ) {
        issues.push(
          issue(
            ["approvals", index],
            "Approval is missing its exact immutable human decision activity.",
          ),
        );
      }
    }
    for (const [index, entry] of state.activity.entries()) {
      if (entry.sequence !== index + 1 || entry.id !== activityId(index + 1))
        issues.push(issue(["activity", index], "Activity sequence and ID must be contiguous."));
      if (!sameActor(state.authorityPolicy, entry.actor))
        issues.push(
          issue(["activity", index, "actor"], "Activity actor is not server-authorized."),
        );
      if (
        entry.robustnessArtifactId !== undefined &&
        !state.robustnessHistory.some((artifact) => artifact.id === entry.robustnessArtifactId)
      ) {
        issues.push(
          issue(
            ["activity", index, "robustnessArtifactId"],
            "Activity references unknown robustness evidence.",
          ),
        );
      }
      if (
        entry.robustnessArtifactId !== undefined &&
        entry.type !== "robustness_recorded" &&
        entry.type !== "review_requested" &&
        entry.type !== "plan_approved" &&
        entry.type !== "briefing_generated"
      ) {
        issues.push(
          issue(
            ["activity", index, "robustnessArtifactId"],
            "Only robustness, review, approval, and briefing activity may reference robustness evidence.",
          ),
        );
      }
      if (
        entry.fieldQuestionId !== undefined &&
        !state.fieldQuestions.some((question) => question.id === entry.fieldQuestionId)
      ) {
        issues.push(
          issue(
            ["activity", index, "fieldQuestionId"],
            "Activity references an unknown field question.",
          ),
        );
      }
      if (
        entry.fieldQuestionId !== undefined &&
        entry.type !== "field_question_asked" &&
        entry.type !== "world_changed"
      ) {
        issues.push(
          issue(
            ["activity", index, "fieldQuestionId"],
            "Only field-question and linked world-change activity may reference a field question.",
          ),
        );
      }
      if (
        entry.subjectDigest !== undefined &&
        entry.type !== "review_requested" &&
        entry.type !== "plan_approved" &&
        entry.type !== "briefing_generated"
      ) {
        issues.push(
          issue(
            ["activity", index, "subjectDigest"],
            "Only review, approval, and briefing activity may bind a decision digest.",
          ),
        );
      }
      if (
        (entry.type === "review_requested" &&
          !state.reviewRequests.some((request) => request.id === entry.reviewRequestId)) ||
        (entry.type === "plan_approved" &&
          !state.approvals.some((approval) => approval.id === entry.approvalId)) ||
        (entry.type === "briefing_generated" &&
          !state.briefings.some((briefing) => briefing.approvalId === entry.approvalId))
      ) {
        issues.push(
          issue(
            ["activity", index],
            "Decision activity must reference its exact persisted decision record.",
          ),
        );
      }
    }
    for (const [index, briefing] of state.briefings.entries()) {
      if (briefing.id !== `briefing-${index + 1}`) {
        issues.push(
          issue(
            ["briefings", index, "id"],
            "Briefing IDs must preserve their server-owned sequence.",
          ),
        );
      }
      const approval = state.approvals.find((candidate) => candidate.id === briefing.approvalId);
      const world = state.worldHistory.find(
        (candidate) => candidate.revision === briefing.worldRevision,
      );
      const plan = state.planHistory.find(
        (candidate) => candidate.revision === briefing.planRevision,
      );
      const rehearsal = state.rehearsalHistory.find(
        (candidate) => candidate.id === briefing.rehearsalArtifactId,
      );
      const robustness = state.robustnessHistory.find(
        (candidate) => candidate.id === briefing.robustnessArtifactId,
      );
      if (
        approval === undefined ||
        world === undefined ||
        plan === undefined ||
        rehearsal === undefined ||
        robustness === undefined ||
        approval.fingerprint !== briefing.fingerprint ||
        approval.worldRevision !== briefing.worldRevision ||
        approval.planRevision !== briefing.planRevision ||
        approval.proposalId !== briefing.proposalId ||
        approval.proposalRecordDigest !== briefing.proposalRecordDigest ||
        approval.rehearsalArtifactId !== briefing.rehearsalArtifactId ||
        approval.robustnessArtifactId !== briefing.robustnessArtifactId ||
        rehearsal.worldRevision !== briefing.worldRevision ||
        rehearsal.planRevision !== briefing.planRevision ||
        rehearsal.proposalId !== briefing.proposalId ||
        robustness.worldRevision !== briefing.worldRevision ||
        robustness.planRevision !== briefing.planRevision ||
        robustness.proposalId !== briefing.proposalId ||
        plan.proposalId !== briefing.proposalId ||
        briefing.siteId !== world.snapshot.id ||
        briefing.siteName !== world.snapshot.name ||
        briefing.planTitle !== plan.snapshot.title
      )
        issues.push(
          issue(
            ["briefings", index, "fingerprint"],
            "Briefing is not bound to its exact approval, site, W/P, plan, and evidence.",
          ),
        );
      if (
        briefing.generatedBy.kind === "system" ||
        !sameActor(state.authorityPolicy, briefing.generatedBy)
      )
        issues.push(
          issue(
            ["briefings", index, "generatedBy"],
            "Briefing must be generated by a server-authorized non-system actor.",
          ),
        );
      if (
        approval !== undefined &&
        world !== undefined &&
        plan !== undefined &&
        rehearsal !== undefined &&
        robustness !== undefined
      ) {
        try {
          const expectedLines = canonicalBriefingLines(
            state.siteDigest,
            world,
            plan,
            approval,
            rehearsal,
            robustness,
          );
          if (canonicalJson(briefing.lines) !== canonicalJson(expectedLines)) {
            issues.push(
              issue(
                ["briefings", index, "lines"],
                "Briefing content is not the canonical approved shift handoff.",
              ),
            );
          }
        } catch {
          issues.push(
            issue(
              ["briefings", index, "lines"],
              "Briefing content cannot be regenerated from its approved plan.",
            ),
          );
        }
      }
      const activities = state.activity.filter(
        (entry) => entry.type === "briefing_generated" && entry.approvalId === briefing.approvalId,
      );
      const activity = activities[0];
      const subjectDigest = await sha256Hex(briefing);
      if (
        activities.length !== 1 ||
        activity === undefined ||
        canonicalJson(activity) !==
          canonicalJson({
            id: activity?.id,
            sequence: activity?.sequence,
            occurredAt: briefing.generatedAt,
            actor: briefing.generatedBy,
            type: "briefing_generated",
            summary: briefingActivitySummary(briefing),
            worldRevision: briefing.worldRevision,
            planRevision: briefing.planRevision,
            proposalId: briefing.proposalId,
            rehearsalArtifactId: briefing.rehearsalArtifactId,
            robustnessArtifactId: briefing.robustnessArtifactId,
            approvalId: briefing.approvalId,
            subjectDigest,
          })
      ) {
        issues.push(
          issue(
            ["briefings", index],
            "Briefing is missing its exact immutable generation activity.",
          ),
        );
      }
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
      robustnessCount: this.#robustnessHistory.length,
      fieldQuestionCount: this.#fieldQuestions.length,
      reviewRequestCount: this.#reviewRequests.length,
      approvalCount: this.#approvals.length,
      briefingCount: this.#briefings.length,
      activityCount: this.#activity.length,
    });
  }

  exportState(): SiteRoomState {
    return deepFreeze({
      version: 2,
      authorityPolicy: this.#authorityPolicy,
      siteDigest: this.#siteDigest,
      worldHistory: [...this.#worldHistory],
      planHistory: [...this.#planHistory],
      proposalHistory: [...this.#proposalHistory],
      rehearsalHistory: [...this.#rehearsalHistory],
      robustnessHistory: [...this.#robustnessHistory],
      fieldQuestions: [...this.#fieldQuestions],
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
    const currentRobustness = [...this.#robustnessHistory]
      .reverse()
      .find(
        (artifact) =>
          artifact.worldRevision === this.world.revision &&
          artifact.planRevision === this.plan.revision &&
          artifact.proposalId === this.plan.proposalId,
      );
    const currentApproval = [...this.#approvals]
      .reverse()
      .find(
        (approval) =>
          approval.worldRevision === this.world.revision &&
          approval.planRevision === this.plan.revision,
      );
    const pendingFieldQuestion = [...this.#fieldQuestions]
      .reverse()
      .find(
        (question) =>
          question.status === "pending" &&
          question.worldRevision === this.world.revision &&
          question.planRevision === this.plan.revision,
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
        ...(currentRobustness === undefined ? {} : { currentRobustness }),
        fieldQuestions: [...this.#fieldQuestions],
        ...(pendingFieldQuestion === undefined ? {} : { pendingFieldQuestion }),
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
    const composedRoutes = [];
    for (const [index, composition] of command.plan.routeCompositions.entries()) {
      try {
        composedRoutes.push(compileRoute(this.world.snapshot, composition));
      } catch (error) {
        return failure({
          code: "validation_failed",
          issues: [
            issue(
              ["plan", "routeCompositions", index, "edgeIds"],
              error instanceof Error ? error.message : "Route compilation failed.",
            ),
          ],
        });
      }
    }
    const plan = ShiftPlanSchema.parse({
      id: command.plan.id,
      title: command.plan.title,
      revision: nextRevision,
      composedRoutes,
      gateReleaseControl: deriveRequiredGateReleaseControl(this.world.snapshot),
      movements: command.plan.movements,
    }) as ShiftPlan;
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
    const recordSource: Omit<ProposalRecord, "recordDigest"> = {
      proposal,
      createdBy: actor.value,
      worldDigest: this.world.snapshotDigest,
      parentPlanDigest: this.plan.snapshotDigest,
      proposedPlanDigest,
    };
    const recordDigest = await sha256Hex(proposalRecordDigestPayload(recordSource));
    const recordGuard = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (recordGuard !== undefined) return failure(recordGuard);
    const record: ProposalRecord = deepFreeze({ ...recordSource, recordDigest });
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

  async runRobustness(input: unknown): Promise<RoomResult<RobustnessArtifact>> {
    const parsed = parseBoundary(RunRobustnessCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    if (actor.value.kind !== "agent") {
      return failure({
        code: "actor_not_authorized",
        actorId: actor.value.id,
        actorKind: actor.value.kind,
      });
    }
    const proposal = this.currentProposalRecord();
    const freshness =
      proposal === undefined ? undefined : this.proposalFreshness(proposal.proposal.id);
    if (
      proposal === undefined ||
      !freshness?.ok ||
      !freshness.value.fresh ||
      this.plan.worldRevision !== this.world.revision
    ) {
      return failure({
        code: "plan_stale",
        planWorldRevision: this.plan.worldRevision,
        currentWorldRevision: this.world.revision,
        ...(proposal === undefined ? {} : { proposalId: proposal.proposal.id }),
        reasons: freshness?.ok
          ? freshness.value.reasons
          : ["Operational robustness requires a current agent-composed candidate plan."],
      });
    }
    const existing = this.currentRobustnessArtifact();
    if (existing !== undefined) return success(existing);

    let report: RobustnessArtifact["report"];
    try {
      report = runOperationalRobustness(
        worldForPlan(this.world.snapshot, this.plan.revision),
        this.plan.snapshot,
      );
    } catch (error) {
      return failure({
        code: "invalid_operation",
        message:
          error instanceof Error ? error.message : "Operational robustness rehearsal failed.",
      });
    }
    const artifactSource: Omit<RobustnessArtifact, "resultDigest"> = {
      id: `robustness-${this.#robustnessHistory.length + 1}`,
      proposalId: proposal.proposal.id,
      occurredAt: command.occurredAt,
      createdBy: actor.value as RoomActor & { readonly kind: "agent" },
      siteDigest: this.#siteDigest,
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
      worldDigest: this.world.snapshotDigest,
      planDigest: this.plan.snapshotDigest,
      report,
    };
    const resultDigest = await sha256Hex(robustnessDigestPayload(artifactSource));
    const afterAwait = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (afterAwait !== undefined) return failure(afterAwait);
    const concurrentlyRecorded = this.currentRobustnessArtifact();
    if (concurrentlyRecorded !== undefined) return success(concurrentlyRecorded);
    if (this.currentProposalRecord()?.proposal.id !== proposal.proposal.id) {
      return failure({
        code: "invalid_operation",
        message: "Candidate lineage changed while robustness evidence was being recorded.",
      });
    }
    const artifact: RobustnessArtifact = deepFreeze({ ...artifactSource, resultDigest });
    const sequence = this.#activity.length + 1;
    this.#robustnessHistory.push(artifact);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "robustness_recorded",
        summary: robustnessActivitySummary(artifact),
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        proposalId: proposal.proposal.id,
        robustnessArtifactId: artifact.id,
      }),
    );
    return success(artifact);
  }

  async askFieldQuestion(input: unknown): Promise<RoomResult<FieldQuestion>> {
    const parsed = parseBoundary(AskFieldQuestionCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    if (actor.value.kind !== "agent") {
      return failure({
        code: "actor_not_authorized",
        actorId: actor.value.id,
        actorKind: actor.value.kind,
      });
    }
    if (
      this.#fieldQuestions.some(
        (question) =>
          question.status === "pending" &&
          question.worldRevision === this.world.revision &&
          question.planRevision === this.plan.revision,
      )
    ) {
      return failure({
        code: "invalid_operation",
        message: "The current W/P already has a pending superintendent field question.",
      });
    }
    const target = fieldQuestionTarget(this.world.snapshot, command.questionKind, command.targetId);
    if (target === undefined) {
      return failure({
        code: "not_found",
        resource: command.questionKind === "ground_condition" ? "ground_region" : "gate",
        id: command.targetId,
      });
    }
    const nextQuestionIndex = this.#fieldQuestions.length + 1;
    const questionSource = {
      id: `field-question-${nextQuestionIndex}`,
      kind: command.questionKind,
      question: command.question,
      targetId: command.targetId,
      targetName: target.name,
      position: target.position,
      allowedAnswers: fieldQuestionAllowedAnswers(command.questionKind),
      askedAt: command.occurredAt,
      askedBy: actor.value as RoomActor & { readonly kind: "agent" },
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
    } satisfies Omit<FieldQuestion, "questionDigest" | "status" | "answer">;
    const questionDigest = await sha256Hex(fieldQuestionDigestPayload(questionSource));
    const afterAwait = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (afterAwait !== undefined) return failure(afterAwait);
    if (this.#fieldQuestions.length + 1 !== nextQuestionIndex) {
      return failure({
        code: "invalid_operation",
        message: "Field-question state changed while the question was being recorded.",
      });
    }
    const question: FieldQuestion = deepFreeze({
      ...questionSource,
      questionDigest,
      status: "pending",
    });
    const sequence = this.#activity.length + 1;
    this.#fieldQuestions.push(question);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "field_question_asked",
        summary: fieldQuestionAskedSummary(question),
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        fieldQuestionId: question.id,
      }),
    );
    return success(question);
  }

  async answerFieldQuestion(input: unknown): Promise<RoomResult<FieldQuestion>> {
    const parsed = parseBoundary(AnswerFieldQuestionCommandSchema, input);
    if (!parsed.ok) return parsed;
    const command = parsed.value;
    const guard = this.guardRevisions(command.expectedWorldRevision, command.expectedPlanRevision);
    if (guard !== undefined) return failure(guard);
    const actor = this.actor(command.actorId);
    if (!actor.ok) return actor;
    if (actor.value.kind !== "human") {
      return failure({ code: "human_world_edit_required", actorKind: actor.value.kind });
    }
    const questionIndex = this.#fieldQuestions.findIndex(
      (candidate) => candidate.id === command.questionId,
    );
    const question = this.#fieldQuestions[questionIndex];
    if (question === undefined) {
      return failure({
        code: "not_found",
        resource: "field_question",
        id: command.questionId,
      });
    }
    if (question.status !== "pending") {
      return failure({
        code: "invalid_operation",
        message: `Field question ${question.id} has already been answered.`,
      });
    }
    if (
      question.worldRevision !== this.world.revision ||
      question.planRevision !== this.plan.revision
    ) {
      return failure({
        code: "invalid_operation",
        message: `Field question ${question.id} is stale; the agent must reread and ask against the live W/P.`,
      });
    }
    const change = fieldQuestionWorldChange(question, command.answer);
    if (change === undefined) {
      return failure({
        code: "invalid_operation",
        message: `Answer kind ${command.answer.kind} does not match ${question.kind}.`,
      });
    }
    const eventId = `event-${question.id}-answer`;
    if (this.#worldHistory.some((record) => record.sourceEvent?.id === eventId)) {
      return failure({
        code: "invalid_operation",
        message: `World event ${eventId} already exists.`,
      });
    }
    const summary = fieldQuestionAnswerSummary(question, command.answer);
    const event: WorldEvent = {
      id: eventId,
      expectedWorldRevision: this.world.revision,
      actorId: actor.value.id,
      occurredAt: command.occurredAt,
      summary,
      changes: [change],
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
        message: error instanceof Error ? error.message : "Field answer world event failed.",
      });
    }
    const answerSource: Omit<FieldQuestionAnswerRecord, "answerDigest"> = {
      value: command.answer,
      answeredAt: command.occurredAt,
      answeredBy: actor.value as RoomActor & { readonly kind: "human" },
      worldEventId: event.id,
      worldRevision: nextWorld.revision,
    };
    const [worldDigest, answerDigest] = await Promise.all([
      sha256Hex(nextWorld),
      sha256Hex(fieldAnswerDigestPayload(question.questionDigest, answerSource)),
    ]);
    const afterAwait = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (afterAwait !== undefined) return failure(afterAwait);
    if (this.#fieldQuestions[questionIndex] !== question) {
      return failure({
        code: "invalid_operation",
        message: `Field question ${question.id} changed while its answer was being recorded.`,
      });
    }
    const answeredQuestion: FieldQuestion = deepFreeze({
      ...question,
      status: "answered",
      answer: { ...answerSource, answerDigest },
    });
    const record: WorldRevisionRecord = deepFreeze({
      revision: nextWorld.revision,
      snapshot: nextWorld,
      snapshotDigest: worldDigest,
      createdAt: command.occurredAt,
      createdBy: actor.value,
      reason: summary,
      sourceEvent: event,
    });
    const sequence = this.#activity.length + 1;
    this.#worldHistory.push(record);
    this.#fieldQuestions[questionIndex] = answeredQuestion;
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "world_changed",
        summary: fieldQuestionAnsweredActivitySummary(question, command.answer),
        worldRevision: record.revision,
        planRevision: this.plan.revision,
        fieldQuestionId: question.id,
        reversibleChange: {
          kind: "world",
          fromRevision: question.worldRevision,
          toRevision: record.revision,
          label: summary,
        },
      }),
    );
    return success(answeredQuestion);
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

  private currentRobustnessArtifact(): RobustnessArtifact | undefined {
    return [...this.#robustnessHistory]
      .reverse()
      .find(
        (artifact) =>
          artifact.worldRevision === this.world.revision &&
          artifact.planRevision === this.plan.revision &&
          artifact.proposalId === this.plan.proposalId,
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
    const robustness = this.currentRobustnessArtifact();
    if (robustness === undefined) {
      return failure({
        code: "robustness_required",
        reason: this.#robustnessHistory.length === 0 ? "missing" : "stale",
      });
    }
    if (!robustness.report.robust) {
      return failure({ code: "robustness_required", reason: "rejected" });
    }
    const proposal = this.currentProposalRecord();
    if (proposal === undefined) {
      return failure({
        code: "not_found",
        resource: "proposal",
        id: this.plan.proposalId ?? "current",
      });
    }
    const fingerprint = await reviewFingerprint(
      this.#siteDigest,
      this.world,
      this.plan,
      proposal,
      rehearsal,
      robustness,
    );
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
      proposalId: proposal.proposal.id,
      proposalRecordDigest: proposal.recordDigest,
      rehearsalArtifactId: rehearsal.id,
      robustnessArtifactId: robustness.id,
      fingerprint,
      note: command.note,
    });
    const subjectDigest = await sha256Hex(request);
    const decisionGuard = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (decisionGuard !== undefined) return failure(decisionGuard);
    const sequence = this.#activity.length + 1;
    this.#reviewRequests.push(request);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "review_requested",
        summary: reviewRequestActivitySummary(request),
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        proposalId: proposal.proposal.id,
        reviewRequestId: request.id,
        rehearsalArtifactId: rehearsal.id,
        robustnessArtifactId: robustness.id,
        subjectDigest,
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
    const robustness = this.#robustnessHistory.find(
      (candidate) => candidate.id === request.robustnessArtifactId,
    );
    const proposal = this.#proposalHistory.find(
      (candidate) => candidate.proposal.id === request.proposalId,
    );
    if (
      request.worldRevision !== this.world.revision ||
      request.planRevision !== this.plan.revision ||
      rehearsal === undefined ||
      robustness === undefined ||
      proposal === undefined ||
      proposal.recordDigest !== request.proposalRecordDigest ||
      robustness.worldRevision !== this.world.revision ||
      robustness.planRevision !== this.plan.revision ||
      !robustness.report.robust
    )
      return failure({ code: "review_request_stale", requestId: request.id });
    const fingerprint = await reviewFingerprint(
      this.#siteDigest,
      this.world,
      this.plan,
      proposal,
      rehearsal,
      robustness,
    );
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
      proposalId: proposal.proposal.id,
      proposalRecordDigest: proposal.recordDigest,
      rehearsalArtifactId: rehearsal.id,
      robustnessArtifactId: robustness.id,
      fingerprint,
      note: command.note,
    });
    const subjectDigest = await sha256Hex(approval);
    const decisionGuard = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (decisionGuard !== undefined) return failure(decisionGuard);
    const sequence = this.#activity.length + 1;
    this.#approvals.push(approval);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "plan_approved",
        summary: approvalActivitySummary(approval),
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        proposalId: approval.proposalId,
        approvalId: approval.id,
        reviewRequestId: request.id,
        rehearsalArtifactId: rehearsal.id,
        robustnessArtifactId: robustness.id,
        subjectDigest,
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
    const robustness = this.#robustnessHistory.find(
      (candidate) => candidate.id === approval.robustnessArtifactId,
    );
    if (rehearsal === undefined || robustness === undefined || !robustness.report.robust) {
      return failure({ code: "approval_required" });
    }
    const existing = this.#briefings.find((candidate) => candidate.approvalId === approval.id);
    if (existing !== undefined) return success(existing);
    const lines = canonicalBriefingLines(
      this.#siteDigest,
      this.world,
      this.plan,
      approval,
      rehearsal,
      robustness,
    );
    const briefing: ShiftBriefing = deepFreeze({
      id: `briefing-${this.#briefings.length + 1}`,
      generatedAt: command.occurredAt,
      generatedBy: actor.value,
      siteId: this.world.snapshot.id,
      siteName: this.world.snapshot.name,
      planTitle: this.plan.snapshot.title,
      worldRevision: this.world.revision,
      planRevision: this.plan.revision,
      proposalId: approval.proposalId,
      proposalRecordDigest: approval.proposalRecordDigest,
      approvalId: approval.id,
      rehearsalArtifactId: rehearsal.id,
      robustnessArtifactId: robustness.id,
      fingerprint: approval.fingerprint,
      lines,
    });
    const subjectDigest = await sha256Hex(briefing);
    const decisionGuard = this.guardRevisions(
      command.expectedWorldRevision,
      command.expectedPlanRevision,
    );
    if (decisionGuard !== undefined) return failure(decisionGuard);
    const sequence = this.#activity.length + 1;
    this.#briefings.push(briefing);
    this.#activity.push(
      deepFreeze({
        id: activityId(sequence),
        sequence,
        occurredAt: command.occurredAt,
        actor: actor.value,
        type: "briefing_generated",
        summary: briefingActivitySummary(briefing),
        worldRevision: this.world.revision,
        planRevision: this.plan.revision,
        proposalId: approval.proposalId,
        approvalId: approval.id,
        rehearsalArtifactId: rehearsal.id,
        robustnessArtifactId: robustness.id,
        subjectDigest,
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
        const restoredProposalSource: Omit<ProposalRecord, "recordDigest"> = {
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
        };
        const recordDigest = await sha256Hex(proposalRecordDigestPayload(restoredProposalSource));
        const recordGuard = this.guardRevisions(
          command.expectedWorldRevision,
          command.expectedPlanRevision,
        );
        if (recordGuard !== undefined) return failure(recordGuard);
        this.#proposalHistory.push(deepFreeze({ ...restoredProposalSource, recordDigest }));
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
