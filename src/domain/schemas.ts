import { z } from "zod";

import { findProtectedPlanObligationViolations } from "./protected-obligations.js";

export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly DeepReadonly<U>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

const boundedText = (maximum: number) => z.string().trim().min(1).max(maximum);
const boundedList = <T extends z.ZodType>(item: T, maximum: number) => z.array(item).max(maximum);
const ApprovalNoteSchema = z.string().trim().max(500);
export const MAX_ASSUMPTION_EVIDENCE = 20;

export const HttpsUrlSchema = z
  .url()
  .max(500)
  .refine((value) => new URL(value).protocol === "https:", {
    message: "sourceUri must use HTTPS.",
  });

function duplicateIdIndices(items: readonly { id: string }[]): number[] {
  const seen = new Set<string>();
  const duplicates: number[] = [];
  items.forEach((item, index) => {
    if (seen.has(item.id)) duplicates.push(index);
    seen.add(item.id);
  });
  return duplicates;
}

export const IdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const TimestampSchema = z.iso.datetime({ offset: true });
export const RevisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const TimeZoneSchema = boundedText(80).refine(
  (value) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0);
      return true;
    } catch {
      return false;
    }
  },
  { message: "timezone must identify a supported IANA time zone." },
);

export const ActorSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    kind: z.enum(["human", "agent", "system"]),
  })
  .strict();

export const HumanActorSchema = ActorSchema.extend({ kind: z.literal("human") }).strict();

export const AuthorityPolicySchema = z
  .object({
    id: IdentifierSchema,
    version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    actors: boundedList(ActorSchema, 32).min(1),
  })
  .strict()
  .superRefine((policy, context) => {
    for (const index of duplicateIdIndices(policy.actors)) {
      context.addIssue({
        code: "custom",
        message: "Authorized actor identities must be unique.",
        path: ["actors", index, "id"],
      });
    }
  });

export const TimeWindowSchema = z
  .object({
    startAt: TimestampSchema,
    endAt: TimestampSchema,
  })
  .strict()
  .superRefine((window, context) => {
    if (Date.parse(window.startAt) >= Date.parse(window.endAt)) {
      context.addIssue({
        code: "custom",
        message: "endAt must be after startAt",
        path: ["endAt"],
      });
    }
  });

export const PersonSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    skills: boundedList(boundedText(80), 32),
    availability: boundedList(TimeWindowSchema, 16).min(1),
  })
  .strict();

export const AssetSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    kind: boundedText(80),
    availability: boundedList(TimeWindowSchema, 16).min(1),
  })
  .strict();

export const ZoneSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    capacity: z.number().int().min(0).max(10_000),
    closed: z.boolean(),
    reachable: z.boolean(),
  })
  .strict();

export const DemandSchema = z
  .object({
    id: IdentifierSchema,
    description: boundedText(240),
    quantity: z.number().int().min(1).max(1_000_000),
    destinationZoneId: IdentifierSchema,
    deadline: TimestampSchema,
  })
  .strict();

export const ShiftSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(160),
    siteName: boundedText(160),
    timezone: TimeZoneSchema,
    startAt: TimestampSchema,
    endAt: TimestampSchema,
    people: boundedList(PersonSchema, 500).min(1),
    assets: boundedList(AssetSchema, 500),
    zones: boundedList(ZoneSchema, 200).min(1),
    demands: boundedList(DemandSchema, 200),
  })
  .strict()
  .superRefine((shift, context) => {
    if (Date.parse(shift.startAt) >= Date.parse(shift.endAt)) {
      context.addIssue({
        code: "custom",
        message: "endAt must be after startAt",
        path: ["endAt"],
      });
    }
    for (const [field, items] of [
      ["people", shift.people],
      ["assets", shift.assets],
      ["zones", shift.zones],
      ["demands", shift.demands],
    ] as const) {
      for (const index of duplicateIdIndices(items)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate ${field} identity.`,
          path: [field, index, "id"],
        });
      }
    }
  });

export const WorldSnapshotSchema = z
  .object({
    shift: ShiftSchema,
    operationalNotes: boundedList(boundedText(400), 100),
  })
  .strict();

export const PendingCheckpointSchema = z
  .object({
    id: IdentifierSchema,
    label: boundedText(160),
    status: z.literal("pending"),
  })
  .strict();

export const CompletedCheckpointSchema = z
  .object({
    id: IdentifierSchema,
    label: boundedText(160),
    status: z.literal("completed"),
    completedAt: TimestampSchema,
    completedBy: HumanActorSchema,
    evidence: boundedText(500),
  })
  .strict();

export const CheckpointSchema = z.discriminatedUnion("status", [
  PendingCheckpointSchema,
  CompletedCheckpointSchema,
]);

export const AssumptionEvidenceSchema = z
  .object({
    id: IdentifierSchema,
    summary: boundedText(500),
    sourceUri: HttpsUrlSchema.optional(),
    attachedAt: TimestampSchema,
    attachedBy: ActorSchema,
  })
  .strict();

export const UnverifiedAssumptionSchema = z
  .object({
    id: IdentifierSchema,
    text: boundedText(400),
    critical: z.boolean(),
    status: z.literal("unverified"),
    evidence: boundedList(AssumptionEvidenceSchema, MAX_ASSUMPTION_EVIDENCE),
  })
  .strict();

export const VerifiedAssumptionSchema = z
  .object({
    id: IdentifierSchema,
    text: boundedText(400),
    critical: z.boolean(),
    status: z.literal("verified"),
    evidence: boundedList(AssumptionEvidenceSchema, MAX_ASSUMPTION_EVIDENCE),
    verification: z
      .object({
        verifiedAt: TimestampSchema,
        verifiedBy: HumanActorSchema,
        evidence: boundedText(500),
      })
      .strict(),
  })
  .strict();

export const AssumptionSchema = z.discriminatedUnion("status", [
  UnverifiedAssumptionSchema,
  VerifiedAssumptionSchema,
]);

export const PlanTaskSchema = z
  .object({
    id: IdentifierSchema,
    title: boundedText(160),
    startAt: TimestampSchema,
    endAt: TimestampSchema,
    zoneId: IdentifierSchema.optional(),
    assigneeIds: boundedList(IdentifierSchema, 40),
    assetIds: boundedList(IdentifierSchema, 24),
    requiredSkills: boundedList(boundedText(80), 24),
    requiredCheckpointIds: boundedList(IdentifierSchema, 24),
    dependsOnTaskIds: boundedList(IdentifierSchema, 40),
    demandId: IdentifierSchema.optional(),
    quantity: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict()
  .superRefine((task, context) => {
    if (Date.parse(task.startAt) >= Date.parse(task.endAt)) {
      context.addIssue({
        code: "custom",
        message: "endAt must be after startAt",
        path: ["endAt"],
      });
    }
    if (task.demandId !== undefined && task.quantity === undefined) {
      context.addIssue({
        code: "custom",
        message: "quantity is required when demandId is provided",
        path: ["quantity"],
      });
    }
    if (task.quantity !== undefined && task.demandId === undefined) {
      context.addIssue({
        code: "custom",
        message: "demandId is required when quantity is provided",
        path: ["demandId"],
      });
    }
  });

export const PlanSnapshotSchema = z
  .object({
    id: IdentifierSchema,
    title: boundedText(160),
    objective: boundedText(400),
    tasks: boundedList(PlanTaskSchema, 300).min(1),
    assumptions: boundedList(AssumptionSchema, 100),
    checkpoints: boundedList(CheckpointSchema, 100),
  })
  .strict()
  .superRefine((plan, context) => {
    for (const [field, items] of [
      ["tasks", plan.tasks],
      ["assumptions", plan.assumptions],
      ["checkpoints", plan.checkpoints],
    ] as const) {
      for (const index of duplicateIdIndices(items)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate ${field} identity.`,
          path: [field, index, "id"],
        });
      }
    }
  });

export const WorldRevisionSchema = z
  .object({
    revision: RevisionSchema,
    snapshot: WorldSnapshotSchema,
    createdAt: TimestampSchema,
    createdBy: ActorSchema,
    reason: boundedText(240),
  })
  .strict();

export const PlanRevisionSchema = z
  .object({
    revision: RevisionSchema,
    worldRevision: RevisionSchema,
    snapshot: PlanSnapshotSchema,
    createdAt: TimestampSchema,
    createdBy: ActorSchema,
    reason: boundedText(240),
  })
  .strict();

export const ConflictCodeSchema = z.enum([
  "duplicate_person_booking",
  "duplicate_asset_booking",
  "closed_zone",
  "unreachable_zone",
  "zone_capacity_exceeded",
  "dependency_timing",
  "missing_required_skill",
  "missing_required_checkpoint",
  "deadline_breach",
  "demand_under_allocated",
  "demand_over_allocated",
  "unverified_critical_assumption",
  "invalid_reference",
  "person_unavailable",
  "asset_unavailable",
]);

export const ConflictSchema = z
  .object({
    id: boundedText(300),
    code: ConflictCodeSchema,
    severity: z.literal("blocking"),
    message: boundedText(500),
    taskIds: boundedList(IdentifierSchema, 40),
    resourceIds: boundedList(boundedText(120), 40),
  })
  .strict();

export const TaskDelayDisruptionSchema = z
  .object({
    type: z.literal("task_delay"),
    taskId: IdentifierSchema,
    delayMinutes: z
      .number()
      .int()
      .min(1)
      .max(12 * 60),
  })
  .strict();

export const ZoneClosureDisruptionSchema = z
  .object({
    type: z.literal("zone_closure"),
    zoneId: IdentifierSchema,
    atMinute: z
      .number()
      .int()
      .min(0)
      .max(24 * 60),
  })
  .strict();

export const ScenarioSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(160),
    disruptions: boundedList(
      z.discriminatedUnion("type", [TaskDelayDisruptionSchema, ZoneClosureDisruptionSchema]),
      40,
    ),
  })
  .strict();

export const RehearsalPolicySchema = z
  .object({
    id: IdentifierSchema,
    version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    scenario: ScenarioSchema,
    seed: z.number().int().min(0).max(0xffff_ffff),
  })
  .strict();

export const RehearsalTraceEntrySchema = z
  .object({
    taskId: IdentifierSchema,
    status: z.enum(["completed", "blocked"]),
    startMinute: z.number().int(),
    endMinute: z.number().int(),
    blockers: boundedList(boundedText(300), 80),
    note: boundedText(300),
  })
  .strict()
  .superRefine((entry, context) => {
    if (entry.status === "blocked" && entry.blockers.length === 0) {
      context.addIssue({
        code: "custom",
        message: "Blocked rehearsal tasks must identify at least one blocker.",
        path: ["blockers"],
      });
    }
    if (entry.status === "completed" && entry.blockers.length > 0) {
      context.addIssue({
        code: "custom",
        message: "Completed rehearsal tasks cannot retain blockers.",
        path: ["blockers"],
      });
    }
  });

export const RehearsalMetricsSchema = z
  .object({
    taskCount: z.number().int().min(0).max(300),
    completedTasks: z.number().int().min(0).max(300),
    blockedTasks: z.number().int().min(0).max(300),
    lateMinutes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    deadlineBreaches: z.number().int().min(0).max(300),
    blockingConflicts: z.number().int().min(0).max(100_000),
  })
  .strict();

export const RehearsalArtifactSchema = z
  .object({
    id: IdentifierSchema,
    runId: IdentifierSchema,
    resultDigest: z.string().regex(/^[a-f0-9]{64}$/),
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    scenario: ScenarioSchema,
    seed: z.number().int().min(0).max(0xffff_ffff),
    actor: ActorSchema,
    occurredAt: TimestampSchema,
    rehearsalPolicyId: IdentifierSchema,
    rehearsalPolicyVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    baselineEligible: z.boolean(),
    metrics: RehearsalMetricsSchema,
    trace: boundedList(RehearsalTraceEntrySchema, 300),
    globalBlockers: boundedList(ConflictSchema, 500),
  })
  .strict()
  .superRefine((artifact, context) => {
    if (artifact.runId !== `rehearsal-${artifact.resultDigest}`) {
      context.addIssue({
        code: "custom",
        message: "runId must be derived from the full rehearsal result digest.",
        path: ["runId"],
      });
    }
    if (
      artifact.metrics.taskCount !== artifact.trace.length ||
      artifact.metrics.completedTasks + artifact.metrics.blockedTasks !== artifact.metrics.taskCount
    ) {
      context.addIssue({
        code: "custom",
        message: "Rehearsal task metrics must match the persisted trace.",
        path: ["metrics"],
      });
    }
    const completed = artifact.trace.filter((entry) => entry.status === "completed").length;
    const blocked = artifact.trace.filter((entry) => entry.status === "blocked").length;
    if (
      completed !== artifact.metrics.completedTasks ||
      blocked !== artifact.metrics.blockedTasks
    ) {
      context.addIssue({
        code: "custom",
        message: "Rehearsal status metrics must match the persisted trace.",
        path: ["metrics"],
      });
    }
    if (artifact.metrics.deadlineBreaches > artifact.metrics.completedTasks) {
      context.addIssue({
        code: "custom",
        message: "Deadline breaches cannot exceed completed rehearsal tasks.",
        path: ["metrics", "deadlineBreaches"],
      });
    }
    for (const index of duplicateIdIndices(artifact.trace.map((entry) => ({ id: entry.taskId })))) {
      context.addIssue({
        code: "custom",
        message: "Rehearsal trace task identities must be unique.",
        path: ["trace", index, "taskId"],
      });
    }
    artifact.globalBlockers.forEach((blocker, index) => {
      if (blocker.taskIds.length > 0) {
        context.addIssue({
          code: "custom",
          message: "Global rehearsal blockers cannot reference individual tasks.",
          path: ["globalBlockers", index, "taskIds"],
        });
      }
    });
    if (artifact.metrics.blockingConflicts < artifact.globalBlockers.length) {
      context.addIssue({
        code: "custom",
        message: "Blocking conflict metrics cannot omit global blockers.",
        path: ["metrics", "blockingConflicts"],
      });
    }
  });

export const RehearsalResultSchema = RehearsalArtifactSchema;

export const ReversibleChangeSchema = z
  .object({
    kind: z.literal("plan"),
    fromRevision: RevisionSchema,
    toRevision: RevisionSchema,
    label: boundedText(240),
  })
  .strict();

export const ActivityTypeSchema = z.enum([
  "engine_initialized",
  "world_changed",
  "plan_revised",
  "assumption_evidence_attached",
  "assumption_verified",
  "checkpoint_completed",
  "rehearsal_recorded",
  "approval_requested",
  "plan_approved",
  "undo_applied",
]);

export const LifecycleSubjectSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("assumption_evidence"),
      assumptionId: IdentifierSchema,
      evidenceId: IdentifierSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("assumption_verification"),
      assumptionId: IdentifierSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("checkpoint_completion"),
      checkpointId: IdentifierSchema,
    })
    .strict(),
]);

export const ActivityEntrySchema = z
  .object({
    id: IdentifierSchema,
    sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    occurredAt: TimestampSchema,
    actor: ActorSchema,
    type: ActivityTypeSchema,
    summary: boundedText(400),
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema.optional(),
    rehearsalArtifactId: IdentifierSchema.optional(),
    reversibleChange: ReversibleChangeSchema.optional(),
    compensatesActivityId: IdentifierSchema.optional(),
    lifecycleSubject: LifecycleSubjectSchema.optional(),
  })
  .strict()
  .superRefine((entry, context) => {
    const reversibleTypes = new Set([
      "plan_revised",
      "assumption_evidence_attached",
      "assumption_verified",
      "checkpoint_completed",
      "undo_applied",
    ]);
    if (reversibleTypes.has(entry.type) && !entry.reversibleChange) {
      context.addIssue({
        code: "custom",
        message: "Every plan-changing activity must carry reversible revision metadata.",
        path: ["reversibleChange"],
      });
    }
    if (reversibleTypes.has(entry.type) && entry.planRevision === undefined) {
      context.addIssue({
        code: "custom",
        message: "Every plan-changing activity must reference its resulting plan revision.",
        path: ["planRevision"],
      });
    }
    if (entry.reversibleChange && !reversibleTypes.has(entry.type)) {
      context.addIssue({
        code: "custom",
        message: "Only plan-changing activity may carry reversible metadata.",
        path: ["reversibleChange"],
      });
    }
    if (entry.type === "rehearsal_recorded" && !entry.rehearsalArtifactId) {
      context.addIssue({
        code: "custom",
        message: "Rehearsal activity must reference its persisted artifact.",
        path: ["rehearsalArtifactId"],
      });
    }
    if (entry.type !== "rehearsal_recorded" && entry.rehearsalArtifactId) {
      context.addIssue({
        code: "custom",
        message: "Only rehearsal activity may reference a rehearsal artifact.",
        path: ["rehearsalArtifactId"],
      });
    }
    if (entry.compensatesActivityId && !entry.reversibleChange) {
      context.addIssue({
        code: "custom",
        message: "A compensation activity must itself be a reversible plan change.",
        path: ["reversibleChange"],
      });
    }
    if (
      (entry.type === "undo_applied" && !entry.compensatesActivityId) ||
      (entry.type !== "undo_applied" && entry.compensatesActivityId)
    ) {
      context.addIssue({
        code: "custom",
        message: "Only undo activity may carry one compensation target.",
        path: ["compensatesActivityId"],
      });
    }
    const expectedLifecycleSubjectKind =
      entry.type === "assumption_evidence_attached"
        ? "assumption_evidence"
        : entry.type === "assumption_verified"
          ? "assumption_verification"
          : entry.type === "checkpoint_completed"
            ? "checkpoint_completion"
            : undefined;
    if (
      expectedLifecycleSubjectKind !== undefined &&
      entry.lifecycleSubject?.kind !== expectedLifecycleSubjectKind
    ) {
      context.addIssue({
        code: "custom",
        message: "Lifecycle activity must identify its exact changed resource.",
        path: ["lifecycleSubject"],
      });
    }
    if (expectedLifecycleSubjectKind === undefined && entry.lifecycleSubject !== undefined) {
      context.addIssue({
        code: "custom",
        message: "Only lifecycle activity may identify a lifecycle subject.",
        path: ["lifecycleSubject"],
      });
    }
  });

export const ApprovalRequestSchema = z
  .object({
    id: IdentifierSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    planDigest: z.string().regex(/^[a-f0-9]{64}$/),
    rehearsalArtifactId: IdentifierSchema,
    requestedAt: TimestampSchema,
    requestedBy: ActorSchema,
    note: ApprovalNoteSchema,
  })
  .strict();

export const ApprovalArtifactSchema = z
  .object({
    id: IdentifierSchema,
    requestId: IdentifierSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    planDigest: z.string().regex(/^[a-f0-9]{64}$/),
    rehearsalArtifactId: IdentifierSchema,
    approvedAt: TimestampSchema,
    approvedBy: HumanActorSchema,
    note: ApprovalNoteSchema,
  })
  .strict();

function sameStructuredValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export type PlanLifecycleViolation = DeepReadonly<{
  resource: "assumption" | "checkpoint";
  id: string;
  issue:
    | "lifecycle_changed"
    | "meaning_changed_with_provenance"
    | "non_default_added"
    | "provenance_removed";
}>;

type PlanSnapshotValue = DeepReadonly<z.infer<typeof PlanSnapshotSchema>>;
type AssumptionValue = DeepReadonly<z.infer<typeof AssumptionSchema>>;
type CheckpointValue = DeepReadonly<z.infer<typeof CheckpointSchema>>;
type ActivityEntryValue = DeepReadonly<z.infer<typeof ActivityEntrySchema>>;

function assumptionLifecycle(assumption: AssumptionValue): unknown {
  return assumption.status === "verified"
    ? {
        status: assumption.status,
        evidence: assumption.evidence,
        verification: assumption.verification,
      }
    : { status: assumption.status, evidence: assumption.evidence };
}

function checkpointLifecycle(checkpoint: CheckpointValue): unknown {
  return checkpoint.status === "completed"
    ? {
        status: checkpoint.status,
        completedAt: checkpoint.completedAt,
        completedBy: checkpoint.completedBy,
        evidence: checkpoint.evidence,
      }
    : { status: checkpoint.status };
}

export function findDirectPlanLifecycleViolations(
  previous: PlanSnapshotValue,
  next: PlanSnapshotValue,
): readonly PlanLifecycleViolation[] {
  const violations: PlanLifecycleViolation[] = [];
  const previousAssumptions = new Map(previous.assumptions.map((item) => [item.id, item]));
  const nextAssumptions = new Map(next.assumptions.map((item) => [item.id, item]));
  const previousCheckpoints = new Map(previous.checkpoints.map((item) => [item.id, item]));
  const nextCheckpoints = new Map(next.checkpoints.map((item) => [item.id, item]));

  for (const assumption of next.assumptions) {
    const prior = previousAssumptions.get(assumption.id);
    if (prior) {
      if (!sameStructuredValue(assumptionLifecycle(prior), assumptionLifecycle(assumption))) {
        violations.push({
          resource: "assumption",
          id: assumption.id,
          issue: "lifecycle_changed",
        });
      }
      if (
        (prior.text !== assumption.text || prior.critical !== assumption.critical) &&
        (prior.status === "verified" || prior.evidence.length > 0)
      ) {
        violations.push({
          resource: "assumption",
          id: assumption.id,
          issue: "meaning_changed_with_provenance",
        });
      }
    } else if (assumption.status !== "unverified" || assumption.evidence.length > 0) {
      violations.push({
        resource: "assumption",
        id: assumption.id,
        issue: "non_default_added",
      });
    }
  }
  for (const assumption of previous.assumptions) {
    if (
      !nextAssumptions.has(assumption.id) &&
      (assumption.status === "verified" || assumption.evidence.length > 0)
    ) {
      violations.push({
        resource: "assumption",
        id: assumption.id,
        issue: "provenance_removed",
      });
    }
  }

  for (const checkpoint of next.checkpoints) {
    const prior = previousCheckpoints.get(checkpoint.id);
    if (prior) {
      if (!sameStructuredValue(checkpointLifecycle(prior), checkpointLifecycle(checkpoint))) {
        violations.push({
          resource: "checkpoint",
          id: checkpoint.id,
          issue: "lifecycle_changed",
        });
      }
      if (prior.label !== checkpoint.label && prior.status === "completed") {
        violations.push({
          resource: "checkpoint",
          id: checkpoint.id,
          issue: "meaning_changed_with_provenance",
        });
      }
    } else if (checkpoint.status !== "pending") {
      violations.push({
        resource: "checkpoint",
        id: checkpoint.id,
        issue: "non_default_added",
      });
    }
  }
  for (const checkpoint of previous.checkpoints) {
    if (!nextCheckpoints.has(checkpoint.id) && checkpoint.status === "completed") {
      violations.push({
        resource: "checkpoint",
        id: checkpoint.id,
        issue: "provenance_removed",
      });
    }
  }

  return violations;
}

function planStructure(snapshot: PlanSnapshotValue): unknown {
  return {
    id: snapshot.id,
    title: snapshot.title,
    objective: snapshot.objective,
    tasks: snapshot.tasks,
    assumptions: snapshot.assumptions.map(({ id, text, critical }) => ({ id, text, critical })),
    checkpoints: snapshot.checkpoints.map(({ id, label }) => ({ id, label })),
  };
}

function hasValidEvidenceAttachment(
  previous: AssumptionValue,
  next: AssumptionValue,
  activity: ActivityEntryValue,
): boolean {
  if (next.status !== "unverified" || next.evidence.length !== previous.evidence.length + 1) {
    return false;
  }
  const priorEvidence = next.evidence.slice(0, previous.evidence.length);
  const attached = next.evidence.at(-1);
  return (
    activity.lifecycleSubject?.kind === "assumption_evidence" &&
    sameStructuredValue(priorEvidence, previous.evidence) &&
    attached !== undefined &&
    attached.id === activity.lifecycleSubject.evidenceId &&
    attached.attachedAt === activity.occurredAt &&
    sameStructuredValue(attached.attachedBy, activity.actor)
  );
}

function hasValidAssumptionVerification(
  previous: AssumptionValue,
  next: AssumptionValue,
  activity: ActivityEntryValue,
): boolean {
  return (
    activity.lifecycleSubject?.kind === "assumption_verification" &&
    previous.status === "unverified" &&
    next.status === "verified" &&
    activity.actor.kind === "human" &&
    sameStructuredValue(next.evidence, previous.evidence) &&
    next.verification.verifiedAt === activity.occurredAt &&
    sameStructuredValue(next.verification.verifiedBy, activity.actor)
  );
}

function hasValidCheckpointCompletion(
  previous: CheckpointValue,
  next: CheckpointValue,
  activity: ActivityEntryValue,
): boolean {
  return (
    activity.lifecycleSubject?.kind === "checkpoint_completion" &&
    previous.status === "pending" &&
    next.status === "completed" &&
    activity.actor.kind === "human" &&
    next.completedAt === activity.occurredAt &&
    sameStructuredValue(next.completedBy, activity.actor)
  );
}

function hasValidPlanLifecycleTransition(
  previous: PlanSnapshotValue,
  next: PlanSnapshotValue,
  activity: ActivityEntryValue,
): boolean {
  if (activity.type === "undo_applied") return true;
  if (activity.type === "plan_revised") {
    return findDirectPlanLifecycleViolations(previous, next).length === 0;
  }
  if (!sameStructuredValue(planStructure(previous), planStructure(next))) return false;

  const previousAssumptions = new Map(previous.assumptions.map((item) => [item.id, item]));
  const nextAssumptions = new Map(next.assumptions.map((item) => [item.id, item]));
  const previousCheckpoints = new Map(previous.checkpoints.map((item) => [item.id, item]));
  const nextCheckpoints = new Map(next.checkpoints.map((item) => [item.id, item]));
  const changedAssumptionIds = previous.assumptions
    .filter((item) => {
      const candidate = nextAssumptions.get(item.id);
      return (
        candidate && !sameStructuredValue(assumptionLifecycle(item), assumptionLifecycle(candidate))
      );
    })
    .map((item) => item.id);
  const changedCheckpointIds = previous.checkpoints
    .filter((item) => {
      const candidate = nextCheckpoints.get(item.id);
      return (
        candidate && !sameStructuredValue(checkpointLifecycle(item), checkpointLifecycle(candidate))
      );
    })
    .map((item) => item.id);

  if (activity.type === "assumption_evidence_attached" || activity.type === "assumption_verified") {
    if (changedAssumptionIds.length !== 1 || changedCheckpointIds.length !== 0) return false;
    const id = changedAssumptionIds[0];
    const prior = id ? previousAssumptions.get(id) : undefined;
    const candidate = id ? nextAssumptions.get(id) : undefined;
    if (!prior || !candidate) return false;
    const subjectAssumptionId =
      activity.lifecycleSubject?.kind === "assumption_evidence" ||
      activity.lifecycleSubject?.kind === "assumption_verification"
        ? activity.lifecycleSubject.assumptionId
        : undefined;
    if (subjectAssumptionId !== id) return false;
    return activity.type === "assumption_evidence_attached"
      ? hasValidEvidenceAttachment(prior, candidate, activity)
      : hasValidAssumptionVerification(prior, candidate, activity);
  }

  if (activity.type === "checkpoint_completed") {
    if (changedCheckpointIds.length !== 1 || changedAssumptionIds.length !== 0) return false;
    const id = changedCheckpointIds[0];
    const prior = id ? previousCheckpoints.get(id) : undefined;
    const candidate = id ? nextCheckpoints.get(id) : undefined;
    return Boolean(
      prior &&
      candidate &&
      activity.lifecycleSubject?.kind === "checkpoint_completion" &&
      activity.lifecycleSubject.checkpointId === id &&
      hasValidCheckpointCompletion(prior, candidate, activity),
    );
  }

  return false;
}

function hasAcceptedRehearsalMetrics(artifact: z.infer<typeof RehearsalArtifactSchema>): boolean {
  return (
    artifact.metrics.blockingConflicts === 0 &&
    artifact.metrics.blockedTasks === 0 &&
    artifact.metrics.deadlineBreaches === 0 &&
    artifact.globalBlockers.length === 0
  );
}

export const EngineStateSchema = z
  .object({
    version: z.literal(3),
    authorityPolicy: AuthorityPolicySchema,
    rehearsalPolicy: RehearsalPolicySchema,
    worldHistory: boundedList(WorldRevisionSchema, 10_000).min(1),
    planHistory: boundedList(PlanRevisionSchema, 10_000).min(1),
    activityLedger: boundedList(ActivityEntrySchema, 50_000).min(1),
    rehearsalHistory: boundedList(RehearsalArtifactSchema, 10_000),
    approvalRequests: boundedList(ApprovalRequestSchema, 10_000),
    approvals: boundedList(ApprovalArtifactSchema, 10_000),
  })
  .strict()
  .superRefine((state, context) => {
    const authorizedActorsById = new Map(
      state.authorityPolicy.actors.map((actor) => [actor.id, actor]),
    );
    const requireAuthorizedActor = (
      actor: DeepReadonly<z.infer<typeof ActorSchema>>,
      path: readonly (string | number)[],
    ) => {
      const authorized = authorizedActorsById.get(actor.id);
      if (!authorized || !sameStructuredValue(authorized, actor)) {
        context.addIssue({
          code: "custom",
          message: "Persisted actor must match the server-owned authority policy exactly.",
          path: [...path],
        });
      }
    };
    const worldRevisions = new Set(state.worldHistory.map((revision) => revision.revision));
    const plansByRevision = new Map(
      state.planHistory.map((revision) => [revision.revision, revision]),
    );
    const activityIndexById = new Map(
      state.activityLedger.map((entry, index) => [entry.id, index]),
    );
    const rehearsalArtifactsById = new Map(
      state.rehearsalHistory.map((artifact) => [artifact.id, artifact]),
    );
    const requestsById = new Map(state.approvalRequests.map((request) => [request.id, request]));
    const reversibleActivitiesByToRevision = new Map<number, number[]>();
    const rehearsalActivityCounts = new Map<string, number>();
    const compensationCounts = new Map<string, number>();
    const baselinePlan = state.planHistory[0]?.snapshot;
    const baselineWorld = state.worldHistory[0]?.snapshot;
    state.worldHistory.forEach((revision, index) => {
      requireAuthorizedActor(revision.createdBy, ["worldHistory", index, "createdBy"]);
      if (revision.revision !== index + 1) {
        context.addIssue({
          code: "custom",
          message: "World revisions must be contiguous and ordered.",
          path: ["worldHistory", index, "revision"],
        });
      }
    });
    state.planHistory.forEach((revision, index) => {
      requireAuthorizedActor(revision.createdBy, ["planHistory", index, "createdBy"]);
      revision.snapshot.assumptions.forEach((assumption, assumptionIndex) => {
        assumption.evidence.forEach((evidence, evidenceIndex) => {
          requireAuthorizedActor(evidence.attachedBy, [
            "planHistory",
            index,
            "snapshot",
            "assumptions",
            assumptionIndex,
            "evidence",
            evidenceIndex,
            "attachedBy",
          ]);
        });
        if (assumption.status === "verified") {
          requireAuthorizedActor(assumption.verification.verifiedBy, [
            "planHistory",
            index,
            "snapshot",
            "assumptions",
            assumptionIndex,
            "verification",
            "verifiedBy",
          ]);
        }
      });
      revision.snapshot.checkpoints.forEach((checkpoint, checkpointIndex) => {
        if (checkpoint.status === "completed") {
          requireAuthorizedActor(checkpoint.completedBy, [
            "planHistory",
            index,
            "snapshot",
            "checkpoints",
            checkpointIndex,
            "completedBy",
          ]);
        }
      });
      if (revision.revision !== index + 1) {
        context.addIssue({
          code: "custom",
          message: "Plan revisions must be contiguous and ordered.",
          path: ["planHistory", index, "revision"],
        });
      }
      if (!worldRevisions.has(revision.worldRevision)) {
        context.addIssue({
          code: "custom",
          message: "Plan revision references a world revision absent from history.",
          path: ["planHistory", index, "worldRevision"],
        });
      }
      if (baselinePlan && baselineWorld && index > 0) {
        const protectedViolations = findProtectedPlanObligationViolations(
          baselinePlan,
          revision.snapshot,
          baselineWorld,
        );
        if (protectedViolations.length > 0) {
          context.addIssue({
            code: "custom",
            message: "Plan revision violates server-owned safety or demand obligations.",
            path: ["planHistory", index, "snapshot"],
            params: { violations: protectedViolations },
          });
        }
      }
    });
    state.activityLedger.forEach((entry, index) => {
      requireAuthorizedActor(entry.actor, ["activityLedger", index, "actor"]);
      if (entry.sequence !== index + 1 || entry.id !== `activity-${index + 1}`) {
        context.addIssue({
          code: "custom",
          message: "Activity entries must have contiguous sequence-derived identities.",
          path: ["activityLedger", index],
        });
      }
      if (!worldRevisions.has(entry.worldRevision)) {
        context.addIssue({
          code: "custom",
          message: "Activity references a world revision absent from history.",
          path: ["activityLedger", index, "worldRevision"],
        });
      }
      if (entry.planRevision !== undefined && !plansByRevision.has(entry.planRevision)) {
        context.addIssue({
          code: "custom",
          message: "Activity references a plan revision absent from history.",
          path: ["activityLedger", index, "planRevision"],
        });
      }
      if (entry.reversibleChange) {
        const change = entry.reversibleChange;
        const fromPlan = plansByRevision.get(change.fromRevision);
        const toPlan = plansByRevision.get(change.toRevision);
        const revisionsAreExact =
          fromPlan !== undefined &&
          toPlan !== undefined &&
          change.toRevision === change.fromRevision + 1 &&
          entry.planRevision === change.toRevision;
        if (!revisionsAreExact) {
          context.addIssue({
            code: "custom",
            message:
              "Reversible plan metadata must reference adjacent persisted revisions and its exact resulting plan revision.",
            path: ["activityLedger", index, "reversibleChange"],
          });
        } else if (
          toPlan.worldRevision !== entry.worldRevision ||
          toPlan.createdAt !== entry.occurredAt ||
          !sameStructuredValue(toPlan.createdBy, entry.actor) ||
          toPlan.reason !== change.label
        ) {
          context.addIssue({
            code: "custom",
            message: "Reversible activity metadata must align with its persisted plan revision.",
            path: ["activityLedger", index, "reversibleChange"],
          });
        }
        const activityIndices = reversibleActivitiesByToRevision.get(change.toRevision) ?? [];
        activityIndices.push(index);
        reversibleActivitiesByToRevision.set(change.toRevision, activityIndices);
      }
      if (entry.rehearsalArtifactId) {
        const artifact = rehearsalArtifactsById.get(entry.rehearsalArtifactId);
        rehearsalActivityCounts.set(
          entry.rehearsalArtifactId,
          (rehearsalActivityCounts.get(entry.rehearsalArtifactId) ?? 0) + 1,
        );
        if (
          !artifact ||
          entry.worldRevision !== artifact.worldRevision ||
          entry.planRevision !== artifact.planRevision ||
          entry.occurredAt !== artifact.occurredAt ||
          !sameStructuredValue(entry.actor, artifact.actor)
        ) {
          context.addIssue({
            code: "custom",
            message: "Rehearsal activity must match its exact persisted artifact.",
            path: ["activityLedger", index, "rehearsalArtifactId"],
          });
        }
      }
      if (entry.compensatesActivityId) {
        const compensatedIndex = activityIndexById.get(entry.compensatesActivityId) ?? -1;
        compensationCounts.set(
          entry.compensatesActivityId,
          (compensationCounts.get(entry.compensatesActivityId) ?? 0) + 1,
        );
        if (
          compensatedIndex < 0 ||
          compensatedIndex >= index ||
          !state.activityLedger[compensatedIndex]?.reversibleChange
        ) {
          context.addIssue({
            code: "custom",
            message: "A compensation must reference an earlier reversible activity.",
            path: ["activityLedger", index, "compensatesActivityId"],
          });
        } else {
          const target = state.activityLedger[compensatedIndex];
          const targetChange = target?.reversibleChange;
          const compensationChange = entry.reversibleChange;
          const restoredPlan = compensationChange
            ? plansByRevision.get(compensationChange.toRevision)
            : undefined;
          const targetSource = targetChange
            ? plansByRevision.get(targetChange.fromRevision)
            : undefined;
          if (entry.actor.kind === "system") {
            context.addIssue({
              code: "custom",
              message: "A system actor cannot apply a compensating plan revision.",
              path: ["activityLedger", index, "actor"],
            });
          }
          if (
            entry.actor.kind === "agent" &&
            (target?.type !== "plan_revised" ||
              target.actor.kind !== "agent" ||
              target.actor.id !== entry.actor.id)
          ) {
            context.addIssue({
              code: "custom",
              message:
                "An agent compensation may target only that same agent's immediately prior draft revision.",
              path: ["activityLedger", index, "actor"],
            });
          }
          if (
            !targetChange ||
            !compensationChange ||
            compensationChange.fromRevision !== targetChange.toRevision ||
            !restoredPlan ||
            !targetSource ||
            !sameStructuredValue(restoredPlan.snapshot, targetSource.snapshot)
          ) {
            context.addIssue({
              code: "custom",
              message: "A compensation must exactly restore the target change's prior plan.",
              path: ["activityLedger", index, "compensatesActivityId"],
            });
          }
        }
      }
    });
    for (let planRevision = 2; planRevision <= state.planHistory.length; planRevision += 1) {
      const activityIndices = reversibleActivitiesByToRevision.get(planRevision) ?? [];
      if (activityIndices.length !== 1) {
        context.addIssue({
          code: "custom",
          message: "Every appended plan revision must have one exact reversible activity.",
          path: ["planHistory", planRevision - 1],
        });
      }
      const activityIndex = activityIndices[0];
      const activity =
        activityIndex === undefined ? undefined : state.activityLedger[activityIndex];
      const previousPlan = state.planHistory[planRevision - 2];
      const nextPlan = state.planHistory[planRevision - 1];
      if (
        activity &&
        previousPlan &&
        nextPlan &&
        !hasValidPlanLifecycleTransition(previousPlan.snapshot, nextPlan.snapshot, activity)
      ) {
        context.addIssue({
          code: "custom",
          message:
            "Plan lifecycle changes must match their exact dedicated activity and human provenance.",
          path: ["planHistory", planRevision - 1, "snapshot"],
        });
      }
      const priorIndices = reversibleActivitiesByToRevision.get(planRevision - 1) ?? [];
      if (
        planRevision > 2 &&
        activityIndices[0] !== undefined &&
        priorIndices[0] !== undefined &&
        activityIndices[0] <= priorIndices[0]
      ) {
        context.addIssue({
          code: "custom",
          message: "Reversible activities must follow plan revision order.",
          path: ["activityLedger", activityIndices[0]],
        });
      }
    }
    for (const [activityId, count] of compensationCounts) {
      if (count > 1) {
        const duplicateIndex = state.activityLedger.findIndex(
          (entry) => entry.compensatesActivityId === activityId,
        );
        context.addIssue({
          code: "custom",
          message: "A reversible activity can be compensated only once.",
          path: ["activityLedger", duplicateIndex, "compensatesActivityId"],
        });
      }
    }
    state.rehearsalHistory.forEach((artifact, index) => {
      requireAuthorizedActor(artifact.actor, ["rehearsalHistory", index, "actor"]);
      if (artifact.id !== `rehearsal-artifact-${index + 1}`) {
        context.addIssue({
          code: "custom",
          message: "Rehearsal artifact identities must be contiguous and ordered.",
          path: ["rehearsalHistory", index, "id"],
        });
      }
      const plan = plansByRevision.get(artifact.planRevision);
      if (!plan || plan.worldRevision !== artifact.worldRevision) {
        context.addIssue({
          code: "custom",
          message: "Rehearsal artifact references an unavailable plan fingerprint.",
          path: ["rehearsalHistory", index],
        });
      } else {
        const planTaskIds = [...plan.snapshot.tasks.map((task) => task.id)].sort();
        const traceTaskIds = [...artifact.trace.map((entry) => entry.taskId)].sort();
        if (!sameStructuredValue(planTaskIds, traceTaskIds)) {
          context.addIssue({
            code: "custom",
            message: "Rehearsal trace must cover every task in its exact plan revision once.",
            path: ["rehearsalHistory", index, "trace"],
          });
        }
      }
      const baselineEligible =
        artifact.seed === state.rehearsalPolicy.seed &&
        sameStructuredValue(artifact.scenario, state.rehearsalPolicy.scenario);
      if (
        artifact.rehearsalPolicyId !== state.rehearsalPolicy.id ||
        artifact.rehearsalPolicyVersion !== state.rehearsalPolicy.version
      ) {
        context.addIssue({
          code: "custom",
          message: "Rehearsal artifact policy provenance must match the persisted policy.",
          path: ["rehearsalHistory", index, "rehearsalPolicyId"],
        });
      }
      if (artifact.baselineEligible !== baselineEligible) {
        context.addIssue({
          code: "custom",
          message: "Rehearsal baseline eligibility must match the persisted policy exactly.",
          path: ["rehearsalHistory", index, "baselineEligible"],
        });
      }
      if ((rehearsalActivityCounts.get(artifact.id) ?? 0) !== 1) {
        context.addIssue({
          code: "custom",
          message: "Every rehearsal artifact must have one exact activity record.",
          path: ["rehearsalHistory", index, "id"],
        });
      }
    });
    state.approvalRequests.forEach((request, index) => {
      requireAuthorizedActor(request.requestedBy, ["approvalRequests", index, "requestedBy"]);
      if (request.id !== `approval-request-${index + 1}`) {
        context.addIssue({
          code: "custom",
          message: "Approval request identities must be contiguous and ordered.",
          path: ["approvalRequests", index, "id"],
        });
      }
      const plan = plansByRevision.get(request.planRevision);
      const rehearsal = rehearsalArtifactsById.get(request.rehearsalArtifactId);
      if (
        !plan ||
        plan.worldRevision !== request.worldRevision ||
        !rehearsal ||
        rehearsal.worldRevision !== request.worldRevision ||
        rehearsal.planRevision !== request.planRevision ||
        !rehearsal.baselineEligible ||
        !hasAcceptedRehearsalMetrics(rehearsal)
      ) {
        context.addIssue({
          code: "custom",
          message: "Approval request must reference an accepted baseline rehearsal fingerprint.",
          path: ["approvalRequests", index],
        });
      }
    });
    for (const [index, approval] of state.approvals.entries()) {
      requireAuthorizedActor(approval.approvedBy, ["approvals", index, "approvedBy"]);
      if (approval.id !== `approval-${index + 1}`) {
        context.addIssue({
          code: "custom",
          message: "Approval identities must be contiguous and ordered.",
          path: ["approvals", index, "id"],
        });
      }
      const request = requestsById.get(approval.requestId);
      if (
        !request ||
        request.worldRevision !== approval.worldRevision ||
        request.planRevision !== approval.planRevision ||
        request.planDigest !== approval.planDigest ||
        request.rehearsalArtifactId !== approval.rehearsalArtifactId
      ) {
        context.addIssue({
          code: "custom",
          message: "Approval must match an exact persisted approval request fingerprint.",
          path: ["approvals", index],
        });
      }
    }
  });

const ExpectedWorldSchema = z.object({ expectedWorldRevision: RevisionSchema });
const ExpectedPlanFields = { expectedPlanRevision: RevisionSchema };
const MutationMetadataFields = {
  actor: ActorSchema,
  occurredAt: TimestampSchema,
};

export const ZoneStatusChangedEventSchema = z
  .object({
    type: z.literal("zone_status_changed"),
    zoneId: IdentifierSchema,
    closed: z.boolean(),
    reachable: z.boolean(),
    reason: boundedText(240),
  })
  .strict();

export const ZoneCapacityChangedEventSchema = z
  .object({
    type: z.literal("zone_capacity_changed"),
    zoneId: IdentifierSchema,
    capacity: z.number().int().min(0).max(10_000),
    reason: boundedText(240),
  })
  .strict();

export const PersonAvailabilityChangedEventSchema = z
  .object({
    type: z.literal("person_availability_changed"),
    personId: IdentifierSchema,
    availability: boundedList(TimeWindowSchema, 16).min(1),
    reason: boundedText(240),
  })
  .strict();

export const AssetAvailabilityChangedEventSchema = z
  .object({
    type: z.literal("asset_availability_changed"),
    assetId: IdentifierSchema,
    availability: boundedList(TimeWindowSchema, 16).min(1),
    reason: boundedText(240),
  })
  .strict();

export const WorldEventSchema = z.discriminatedUnion("type", [
  ZoneStatusChangedEventSchema,
  ZoneCapacityChangedEventSchema,
  PersonAvailabilityChangedEventSchema,
  AssetAvailabilityChangedEventSchema,
]);

export const EngineSeedSchema = z
  .object({
    world: WorldSnapshotSchema,
    plan: PlanSnapshotSchema,
    authorityPolicy: AuthorityPolicySchema,
    rehearsalPolicy: RehearsalPolicySchema,
    actor: ActorSchema,
    occurredAt: TimestampSchema,
  })
  .strict()
  .superRefine((seed, context) => {
    const authorizedActorsById = new Map(
      seed.authorityPolicy.actors.map((actor) => [actor.id, actor]),
    );
    const requireAuthorizedActor = (
      actor: DeepReadonly<z.infer<typeof ActorSchema>>,
      path: readonly (string | number)[],
      message = "Seed lifecycle actor must match the server-owned authority policy exactly.",
    ) => {
      const authorized = authorizedActorsById.get(actor.id);
      if (!authorized || !sameStructuredValue(authorized, actor)) {
        context.addIssue({ code: "custom", message, path: [...path] });
      }
    };
    requireAuthorizedActor(
      seed.actor,
      ["actor"],
      "Initial actor must match the server-owned authority policy exactly.",
    );
    seed.plan.assumptions.forEach((assumption, assumptionIndex) => {
      assumption.evidence.forEach((evidence, evidenceIndex) => {
        requireAuthorizedActor(evidence.attachedBy, [
          "plan",
          "assumptions",
          assumptionIndex,
          "evidence",
          evidenceIndex,
          "attachedBy",
        ]);
      });
      if (assumption.status === "verified") {
        requireAuthorizedActor(assumption.verification.verifiedBy, [
          "plan",
          "assumptions",
          assumptionIndex,
          "verification",
          "verifiedBy",
        ]);
      }
    });
    seed.plan.checkpoints.forEach((checkpoint, checkpointIndex) => {
      if (checkpoint.status === "completed") {
        requireAuthorizedActor(checkpoint.completedBy, [
          "plan",
          "checkpoints",
          checkpointIndex,
          "completedBy",
        ]);
      }
    });
  });

export const ApplyWorldEventCommandSchema = ExpectedWorldSchema.extend({
  ...MutationMetadataFields,
  event: WorldEventSchema,
}).strict();

export const ReplacePlanCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  plan: PlanSnapshotSchema,
  reason: boundedText(240),
}).strict();

export const VerifyAssumptionCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  assumptionId: IdentifierSchema,
  evidence: boundedText(500),
}).strict();

export const AttachAssumptionEvidenceCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  assumptionId: IdentifierSchema,
  evidence: z
    .object({
      id: IdentifierSchema,
      summary: boundedText(500),
      sourceUri: HttpsUrlSchema.optional(),
    })
    .strict(),
}).strict();

export const CompleteCheckpointCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  checkpointId: IdentifierSchema,
  evidence: boundedText(500),
}).strict();

export const RequestApprovalCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  note: ApprovalNoteSchema.default(""),
}).strict();

export const GrantApprovalCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  requestId: IdentifierSchema,
  note: ApprovalNoteSchema.default(""),
}).strict();

export const UndoLatestCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  targetChangeId: IdentifierSchema,
}).strict();

export const RehearseCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  scenario: ScenarioSchema,
  seed: z.number().int().min(0).max(0xffff_ffff),
}).strict();

export const BriefingCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
}).strict();

export const BriefingAssignmentSchema = z
  .object({
    taskId: IdentifierSchema,
    text: boundedText(500),
  })
  .strict();

export const BriefingSchema = z
  .object({
    title: boundedText(200),
    fingerprint: z
      .object({
        worldRevision: RevisionSchema,
        planRevision: RevisionSchema,
        planDigest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
    shiftWindow: boundedText(240),
    objective: boundedText(400),
    assignments: boundedList(BriefingAssignmentSchema, 300),
    verifiedAssumptions: boundedList(boundedText(500), 100),
    approval: boundedText(300),
    renderedText: boundedText(200_000),
  })
  .strict();

export type Actor = DeepReadonly<z.infer<typeof ActorSchema>>;
export type HumanActor = DeepReadonly<z.infer<typeof HumanActorSchema>>;
export type AuthorityPolicy = DeepReadonly<z.infer<typeof AuthorityPolicySchema>>;
export type Person = DeepReadonly<z.infer<typeof PersonSchema>>;
export type Asset = DeepReadonly<z.infer<typeof AssetSchema>>;
export type Zone = DeepReadonly<z.infer<typeof ZoneSchema>>;
export type Demand = DeepReadonly<z.infer<typeof DemandSchema>>;
export type Shift = DeepReadonly<z.infer<typeof ShiftSchema>>;
export type WorldSnapshot = DeepReadonly<z.infer<typeof WorldSnapshotSchema>>;
export type PlanSnapshot = DeepReadonly<z.infer<typeof PlanSnapshotSchema>>;
export type PlanTask = DeepReadonly<z.infer<typeof PlanTaskSchema>>;
export type Assumption = DeepReadonly<z.infer<typeof AssumptionSchema>>;
export type AssumptionEvidence = DeepReadonly<z.infer<typeof AssumptionEvidenceSchema>>;
export type Checkpoint = DeepReadonly<z.infer<typeof CheckpointSchema>>;
export type WorldRevision = DeepReadonly<z.infer<typeof WorldRevisionSchema>>;
export type PlanRevision = DeepReadonly<z.infer<typeof PlanRevisionSchema>>;
export type ConflictCode = z.infer<typeof ConflictCodeSchema>;
export type Conflict = DeepReadonly<z.infer<typeof ConflictSchema>>;
export type ActivityEntry = DeepReadonly<z.infer<typeof ActivityEntrySchema>>;
export type LifecycleSubject = DeepReadonly<z.infer<typeof LifecycleSubjectSchema>>;
export type ApprovalRequest = DeepReadonly<z.infer<typeof ApprovalRequestSchema>>;
export type ApprovalArtifact = DeepReadonly<z.infer<typeof ApprovalArtifactSchema>>;
export type EngineState = DeepReadonly<z.infer<typeof EngineStateSchema>>;
export type WorldEvent = DeepReadonly<z.infer<typeof WorldEventSchema>>;
export type Scenario = DeepReadonly<z.infer<typeof ScenarioSchema>>;
export type RehearsalPolicy = DeepReadonly<z.infer<typeof RehearsalPolicySchema>>;
export type RehearsalArtifact = DeepReadonly<z.infer<typeof RehearsalArtifactSchema>>;
export type RehearsalResult = RehearsalArtifact;
export type Briefing = DeepReadonly<z.infer<typeof BriefingSchema>>;

export type EngineSeed = z.infer<typeof EngineSeedSchema>;
export type EngineStateInput = z.infer<typeof EngineStateSchema>;
export type ApplyWorldEventCommand = z.infer<typeof ApplyWorldEventCommandSchema>;
export type ReplacePlanCommand = z.infer<typeof ReplacePlanCommandSchema>;
export type VerifyAssumptionCommand = z.infer<typeof VerifyAssumptionCommandSchema>;
export type AttachAssumptionEvidenceCommand = z.infer<typeof AttachAssumptionEvidenceCommandSchema>;
export type CompleteCheckpointCommand = z.infer<typeof CompleteCheckpointCommandSchema>;
export type RequestApprovalCommand = z.infer<typeof RequestApprovalCommandSchema>;
export type GrantApprovalCommand = z.infer<typeof GrantApprovalCommandSchema>;
export type UndoLatestCommand = z.infer<typeof UndoLatestCommandSchema>;
export type RehearseCommand = z.infer<typeof RehearseCommandSchema>;
export type BriefingCommand = z.infer<typeof BriefingCommandSchema>;
