import { z } from "zod";

export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly DeepReadonly<U>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

const boundedText = (maximum: number) => z.string().trim().min(1).max(maximum);
const boundedList = <T extends z.ZodType>(item: T, maximum: number) => z.array(item).max(maximum);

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

export const ActorSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    kind: z.enum(["human", "agent", "system"]),
  })
  .strict();

export const HumanActorSchema = ActorSchema.extend({ kind: z.literal("human") }).strict();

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
    timezone: boundedText(80),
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
    sourceUri: z.url().max(500),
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
    evidence: boundedList(AssumptionEvidenceSchema, 20),
  })
  .strict();

export const VerifiedAssumptionSchema = z
  .object({
    id: IdentifierSchema,
    text: boundedText(400),
    critical: z.boolean(),
    status: z.literal("verified"),
    evidence: boundedList(AssumptionEvidenceSchema, 20),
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
  "approval_requested",
  "plan_approved",
  "undo_applied",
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
    reversibleChange: ReversibleChangeSchema.optional(),
    compensatesActivityId: IdentifierSchema.optional(),
  })
  .strict();

export const ApprovalRequestSchema = z
  .object({
    id: IdentifierSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    planDigest: z.string().regex(/^[a-f0-9]{64}$/),
    requestedAt: TimestampSchema,
    requestedBy: ActorSchema,
    note: boundedText(500),
  })
  .strict();

export const ApprovalArtifactSchema = z
  .object({
    id: IdentifierSchema,
    requestId: IdentifierSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    planDigest: z.string().regex(/^[a-f0-9]{64}$/),
    approvedAt: TimestampSchema,
    approvedBy: HumanActorSchema,
    note: boundedText(500),
  })
  .strict();

export const EngineStateSchema = z
  .object({
    version: z.literal(1),
    worldHistory: boundedList(WorldRevisionSchema, 10_000).min(1),
    planHistory: boundedList(PlanRevisionSchema, 10_000).min(1),
    activityLedger: boundedList(ActivityEntrySchema, 50_000).min(1),
    approvalRequests: boundedList(ApprovalRequestSchema, 10_000),
    approvals: boundedList(ApprovalArtifactSchema, 10_000),
  })
  .strict()
  .superRefine((state, context) => {
    const worldRevisions = new Set(state.worldHistory.map((revision) => revision.revision));
    const plansByRevision = new Map(
      state.planHistory.map((revision) => [revision.revision, revision]),
    );
    const activityIndexById = new Map(
      state.activityLedger.map((entry, index) => [entry.id, index]),
    );
    const requestsById = new Map(state.approvalRequests.map((request) => [request.id, request]));
    state.worldHistory.forEach((revision, index) => {
      if (revision.revision !== index + 1) {
        context.addIssue({
          code: "custom",
          message: "World revisions must be contiguous and ordered.",
          path: ["worldHistory", index, "revision"],
        });
      }
    });
    state.planHistory.forEach((revision, index) => {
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
    });
    state.activityLedger.forEach((entry, index) => {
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
      if (entry.compensatesActivityId) {
        const compensatedIndex = activityIndexById.get(entry.compensatesActivityId) ?? -1;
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
        }
      }
    });
    state.approvalRequests.forEach((request, index) => {
      if (request.id !== `approval-request-${index + 1}`) {
        context.addIssue({
          code: "custom",
          message: "Approval request identities must be contiguous and ordered.",
          path: ["approvalRequests", index, "id"],
        });
      }
      const plan = plansByRevision.get(request.planRevision);
      if (!plan || plan.worldRevision !== request.worldRevision) {
        context.addIssue({
          code: "custom",
          message: "Approval request references an unavailable plan fingerprint.",
          path: ["approvalRequests", index],
        });
      }
    });
    for (const [index, approval] of state.approvals.entries()) {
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
        request.planDigest !== approval.planDigest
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
    actor: ActorSchema,
    occurredAt: TimestampSchema,
  })
  .strict();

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
      sourceUri: z.url().max(500),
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
  note: boundedText(500),
}).strict();

export const GrantApprovalCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  requestId: IdentifierSchema,
  note: boundedText(500),
}).strict();

export const UndoLatestCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  ...MutationMetadataFields,
  targetChangeId: IdentifierSchema,
}).strict();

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

export const RehearseCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
  scenario: ScenarioSchema,
  seed: z.number().int().min(0).max(0xffff_ffff),
}).strict();

export const BriefingCommandSchema = ExpectedWorldSchema.extend({
  ...ExpectedPlanFields,
}).strict();

export const RehearsalTraceEntrySchema = z
  .object({
    taskId: IdentifierSchema,
    status: z.enum(["completed", "blocked"]),
    startMinute: z.number().int(),
    endMinute: z.number().int(),
    note: boundedText(300),
  })
  .strict();

export const RehearsalResultSchema = z
  .object({
    runId: IdentifierSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    scenarioId: IdentifierSchema,
    seed: z.number().int().min(0).max(0xffff_ffff),
    metrics: z
      .object({
        taskCount: z.number().int().min(0),
        completedTasks: z.number().int().min(0),
        blockedTasks: z.number().int().min(0),
        lateMinutes: z.number().int().min(0),
        deadlineBreaches: z.number().int().min(0),
        blockingConflicts: z.number().int().min(0),
      })
      .strict(),
    trace: boundedList(RehearsalTraceEntrySchema, 300),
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
    assignments: boundedList(boundedText(500), 300),
    verifiedAssumptions: boundedList(boundedText(500), 100),
    approval: boundedText(300),
    renderedText: boundedText(200_000),
  })
  .strict();

export type Actor = DeepReadonly<z.infer<typeof ActorSchema>>;
export type HumanActor = DeepReadonly<z.infer<typeof HumanActorSchema>>;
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
export type ApprovalRequest = DeepReadonly<z.infer<typeof ApprovalRequestSchema>>;
export type ApprovalArtifact = DeepReadonly<z.infer<typeof ApprovalArtifactSchema>>;
export type EngineState = DeepReadonly<z.infer<typeof EngineStateSchema>>;
export type WorldEvent = DeepReadonly<z.infer<typeof WorldEventSchema>>;
export type Scenario = DeepReadonly<z.infer<typeof ScenarioSchema>>;
export type RehearsalResult = DeepReadonly<z.infer<typeof RehearsalResultSchema>>;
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
