import { z } from "zod";

const boundedText = (maximum: number) => z.string().trim().min(1).max(maximum);
const identifier = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const operationId = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const timestamp = z.iso.datetime({ offset: true });
const approvalNote = z.string().trim().max(500).optional();

const exactPlanFields = {
  expected_world_revision: revision,
  expected_plan_revision: revision,
};

const mutationFields = {
  operation_id: operationId,
  ...exactPlanFields,
};

export const RoomIdSchema = identifier;
export const OperationIdSchema = operationId;

export const PlanTaskInputSchema = z
  .object({
    task_id: identifier,
    title: boundedText(160),
    start_at: timestamp,
    end_at: timestamp,
    zone_id: identifier.optional(),
    assignee_ids: z.array(identifier).max(40),
    asset_ids: z.array(identifier).max(24),
    required_skills: z.array(boundedText(80)).max(24),
    required_checkpoint_ids: z.array(identifier).max(24),
    depends_on_task_ids: z.array(identifier).max(40),
    demand_id: identifier.optional(),
    quantity: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict()
  .superRefine((task, context) => {
    if (task.demand_id !== undefined && task.quantity === undefined) {
      context.addIssue({
        code: "custom",
        message: "quantity is required when demand_id is provided",
        path: ["quantity"],
      });
    }
    if (task.quantity !== undefined && task.demand_id === undefined) {
      context.addIssue({
        code: "custom",
        message: "demand_id is required when quantity is provided",
        path: ["demand_id"],
      });
    }
  });

export const PlanAssumptionInputSchema = z
  .object({
    assumption_id: identifier,
    text: boundedText(400),
    critical: z.boolean(),
  })
  .strict();

export const PlanCheckpointInputSchema = z
  .object({
    checkpoint_id: identifier,
    label: boundedText(160),
  })
  .strict();

export const PlanProposalInputSchema = z
  .object({
    plan_id: identifier,
    title: boundedText(160),
    objective: boundedText(400),
    tasks: z.array(PlanTaskInputSchema).min(1).max(300),
    assumptions: z.array(PlanAssumptionInputSchema).max(100),
    checkpoints: z.array(PlanCheckpointInputSchema).max(100),
  })
  .strict();

export const ProposePlanBodySchema = z
  .object({
    ...mutationFields,
    plan: PlanProposalInputSchema,
    reason: boundedText(240),
  })
  .strict();

export const PlanChangeInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("upsert_task"), task: PlanTaskInputSchema }).strict(),
  z.object({ kind: z.literal("remove_task"), task_id: identifier }).strict(),
  z
    .object({ kind: z.literal("upsert_assumption"), assumption: PlanAssumptionInputSchema })
    .strict(),
  z.object({ kind: z.literal("remove_assumption"), assumption_id: identifier }).strict(),
  z
    .object({ kind: z.literal("upsert_checkpoint"), checkpoint: PlanCheckpointInputSchema })
    .strict(),
  z.object({ kind: z.literal("remove_checkpoint"), checkpoint_id: identifier }).strict(),
]);

export const RevisePlanBodySchema = z
  .object({
    ...mutationFields,
    reason: boundedText(240),
    changes: z.array(PlanChangeInputSchema).min(1).max(100),
  })
  .strict();

export const InspectConflictsBodySchema = z
  .object({
    ...exactPlanFields,
    include_advisories: z.boolean().optional(),
  })
  .strict();

const SimulationDisruptionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("task_delay"),
      task_id: identifier,
      delay_minutes: z.number().int().min(1).max(720),
    })
    .strict(),
  z
    .object({
      type: z.literal("zone_closure"),
      zone_id: identifier,
      at_minute: z.number().int().min(0).max(1_440),
    })
    .strict(),
]);

export const RunSimulationBodySchema = z
  .object({
    ...mutationFields,
    scenario: z
      .object({
        scenario_id: identifier,
        name: boundedText(160),
        disruptions: z.array(SimulationDisruptionSchema).max(40),
      })
      .strict(),
    seed: z.number().int().min(0).max(0xffff_ffff),
  })
  .strict();

export const AttachEvidenceBodySchema = z
  .object({
    ...mutationFields,
    assumption_id: identifier,
    evidence_summary: boundedText(500),
    source_uri: z
      .url()
      .max(500)
      .refine((value) => new URL(value).protocol === "https:", {
        message: "source_uri must use HTTPS",
      })
      .optional(),
  })
  .strict();

export const UndoPlanBodySchema = z
  .object({
    ...mutationFields,
    target_change_id: identifier,
    reason: boundedText(240),
  })
  .strict();

export const RequestApprovalBodySchema = z
  .object({
    ...mutationFields,
    plan_digest: z.string().regex(/^[a-f0-9]{64}$/),
    note: approvalNote,
  })
  .strict();

export const ReadBriefingBodySchema = z
  .object({
    ...exactPlanFields,
    format: z.enum(["structured", "text"]).optional(),
  })
  .strict();

export const VerifyAssumptionBodySchema = z
  .object({
    ...mutationFields,
    assumption_id: identifier,
    evidence: boundedText(500),
  })
  .strict();

export const CompleteCheckpointBodySchema = z
  .object({
    ...mutationFields,
    checkpoint_id: identifier,
    evidence: boundedText(500),
  })
  .strict();

export const GrantApprovalBodySchema = z
  .object({
    ...mutationFields,
    request_id: identifier,
    plan_digest: z.string().regex(/^[a-f0-9]{64}$/),
    note: approvalNote,
  })
  .strict();

export const DemoDock3BodySchema = z
  .object({
    ...mutationFields,
  })
  .strict();

export const ResetRoomBodySchema = z
  .object({
    ...mutationFields,
  })
  .strict();

export const ReadContextInputSchema = z
  .object({
    known_world_revision: revision.optional(),
    include: z
      .array(z.enum(["activity", "assumptions", "gates", "plan", "world"]))
      .max(5)
      .optional(),
  })
  .strict();

export type ProposePlanBody = z.infer<typeof ProposePlanBodySchema>;
export type RevisePlanBody = z.infer<typeof RevisePlanBodySchema>;
export type RunSimulationBody = z.infer<typeof RunSimulationBodySchema>;
export type PlanTaskInput = z.infer<typeof PlanTaskInputSchema>;
export type PlanAssumptionInput = z.infer<typeof PlanAssumptionInputSchema>;
export type PlanCheckpointInput = z.infer<typeof PlanCheckpointInputSchema>;
export type PlanProposalInput = z.infer<typeof PlanProposalInputSchema>;
