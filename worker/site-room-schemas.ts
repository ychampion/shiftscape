import { z } from "zod";

const MAX_SAFE_REVISION = Number.MAX_SAFE_INTEGER;
const MAX_SHIFT_SECOND = 43_200;
const MAX_COORDINATE_MM = 1_000_000;

const boundedText = (maximum: number) => z.string().trim().min(1).max(maximum);

const identifier = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const roomIdentifier = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const operationId = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const revision = z.number().int().min(1).max(MAX_SAFE_REVISION);
const shiftSecond = z.number().int().min(0).max(MAX_SHIFT_SECOND);

export const SitePageContextSchema = z
  .object({
    selection: z
      .object({
        id: identifier,
        kind: identifier,
      })
      .strict()
      .optional(),
    selected_ground_region_id: identifier.optional(),
    focused_conflict_id: identifier.optional(),
    timeline_second: shiftSecond,
    visible_layer: z.enum(["live", "baseline", "proposal", "compare"]),
  })
  .strict();

const exactRevisionFields = {
  expected_world_revision: revision,
  expected_plan_revision: revision,
};

const pageContextFields = {
  page_context: SitePageContextSchema.optional(),
};

const mutationFields = {
  operation_id: operationId,
  ...exactRevisionFields,
  ...pageContextFields,
};

const humanMutationFields = {
  operation_id: operationId,
  ...exactRevisionFields,
};

const proposalRevisionFields = {
  proposal_id: identifier,
  expected_proposal_revision: revision,
};

const pointMm = z
  .object({
    x: z.number().int().min(-MAX_COORDINATE_MM).max(MAX_COORDINATE_MM),
    z: z.number().int().min(-MAX_COORDINATE_MM).max(MAX_COORDINATE_MM),
  })
  .strict();

const polyline = z
  .object({
    points: z.array(pointMm).min(2).max(24),
  })
  .strict();

const polygon = z
  .object({
    points: z.array(pointMm).min(3).max(24),
  })
  .strict();

export const SiteRoomIdSchema = roomIdentifier;
export const SiteOperationIdSchema = operationId;
export const SiteHumanCapabilitySchema = z.string().regex(/^[a-f0-9]{64}$/);

export const HumanClaimBodySchema = z.object({}).strict();

export const ProvisionSiteRoomBodySchema = z
  .object({
    provisioning_token: z.string().trim().min(1).max(2_048).optional(),
  })
  .strict();

export const SiteContextSectionSchema = z.enum([
  "activity",
  "constraints",
  "plan",
  "proposal",
  "rehearsals",
  "routes",
  "world",
]);

export const ReadSiteStateQuerySchema = z
  .object({
    known_world_revision: revision.optional(),
    known_plan_revision: revision.optional(),
    object_ids: z.array(identifier).max(12).optional(),
    include: z.array(SiteContextSectionSchema).max(7).optional(),
    page_context: SitePageContextSchema.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    const sections = input.include ?? [];
    if (new Set(sections).size !== sections.length) {
      context.addIssue({
        code: "custom",
        path: ["include"],
        message: "Context sections must be unique.",
      });
    }
    const objectIds = input.object_ids ?? [];
    if (new Set(objectIds).size !== objectIds.length) {
      context.addIssue({
        code: "custom",
        path: ["object_ids"],
        message: "Object IDs must be unique.",
      });
    }
  });

export const PourMovementInputSchema = z
  .object({
    truck_id: identifier,
    edge_ids: z.array(identifier).min(2).max(32),
    scheduled_arrival_second: shiftSecond,
  })
  .strict()
  .superRefine((input, context) => {
    if (new Set(input.edge_ids).size !== input.edge_ids.length) {
      context.addIssue({
        code: "custom",
        path: ["edge_ids"],
        message: "A composed route may traverse each directed edge only once.",
      });
    }
  });

export const ProposalUncertaintyInputSchema = z
  .object({
    target_id: identifier,
    summary: boundedText(180),
    confidence: z.enum(["low", "medium", "high"]),
  })
  .strict();

export const CreatePourProposalBodySchema = z
  .object({
    ...mutationFields,
    title: boundedText(120),
    reason: boundedText(240),
    movements: z.array(PourMovementInputSchema).min(1).max(24),
    rationale: z.array(boundedText(160)).min(1).max(8),
    uncertainties: z.array(ProposalUncertaintyInputSchema).max(8),
  })
  .strict()
  .superRefine((input, context) => {
    const truckIds = input.movements.map((movement) => movement.truck_id);
    if (new Set(truckIds).size !== truckIds.length) {
      context.addIssue({
        code: "custom",
        path: ["movements"],
        message: "A proposal may schedule each truck only once.",
      });
    }
    const targets = input.uncertainties.map((uncertainty) => uncertainty.target_id);
    if (new Set(targets).size !== targets.length) {
      context.addIssue({
        code: "custom",
        path: ["uncertainties"],
        message: "Uncertainty targets must be unique.",
      });
    }
  });

export const PourPlanChangeInputSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("schedule_truck"),
      movement: PourMovementInputSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("reschedule_truck"),
      truck_id: identifier,
      scheduled_arrival_second: shiftSecond,
    })
    .strict(),
  z
    .object({
      kind: z.literal("reroute_truck"),
      truck_id: identifier,
      edge_ids: z.array(identifier).min(2).max(32),
    })
    .strict()
    .superRefine((input, context) => {
      if (new Set(input.edge_ids).size !== input.edge_ids.length) {
        context.addIssue({
          code: "custom",
          path: ["edge_ids"],
          message: "A composed route may traverse each directed edge only once.",
        });
      }
    }),
  z
    .object({
      kind: z.literal("remove_truck"),
      truck_id: identifier,
    })
    .strict(),
]);

export const RevisePourProposalBodySchema = z
  .object({
    ...mutationFields,
    ...proposalRevisionFields,
    reason: boundedText(240),
    changes: z.array(PourPlanChangeInputSchema).min(1).max(16),
  })
  .strict();

export const RunPourRehearsalBodySchema = z
  .object({
    ...mutationFields,
    target: z.enum(["baseline", "candidate"]),
    proposal_id: identifier.optional(),
    expected_proposal_revision: revision.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    const hasProposalId = input.proposal_id !== undefined;
    const hasProposalRevision = input.expected_proposal_revision !== undefined;
    if (input.target === "candidate" && (!hasProposalId || !hasProposalRevision)) {
      context.addIssue({
        code: "custom",
        path: ["proposal_id"],
        message: "Candidate rehearsal requires an exact proposal fingerprint.",
      });
    }
    if (input.target === "baseline" && (hasProposalId || hasProposalRevision)) {
      context.addIssue({
        code: "custom",
        path: ["proposal_id"],
        message: "Baseline rehearsal must not identify a proposal.",
      });
    }
  });

export const RunRobustnessRehearsalBodySchema = z
  .object({
    ...mutationFields,
    ...proposalRevisionFields,
    profile: z.literal("operational-v1"),
  })
  .strict();

export const FocusRehearsalEventQuerySchema = z
  .object({
    ...exactRevisionFields,
    ...pageContextFields,
    rehearsal_id: identifier,
    event_id: identifier,
  })
  .strict();

export const AskFieldQuestionBodySchema = z
  .object({
    operation_id: operationId,
    ...exactRevisionFields,
    page_context: SitePageContextSchema,
    question_kind: z.enum(["ground_condition", "gate_availability"]),
    target_ref: z.enum(["current_selection", "selected_ground_region", "focused_conflict"]),
    question: boundedText(240),
  })
  .strict()
  .superRefine((input, context) => {
    const anchorPresent =
      (input.target_ref === "current_selection" && input.page_context.selection !== undefined) ||
      (input.target_ref === "selected_ground_region" &&
        input.page_context.selected_ground_region_id !== undefined) ||
      (input.target_ref === "focused_conflict" &&
        input.page_context.focused_conflict_id !== undefined);
    if (!anchorPresent) {
      context.addIssue({
        code: "custom",
        path: ["page_context", input.target_ref],
        message: `The injected page context does not contain ${input.target_ref}.`,
      });
    }
  });

export const InspectMovementGraphQuerySchema = z
  .object({
    ...exactRevisionFields,
    ...pageContextFields,
    anchor: z.enum([
      "entry_gates",
      "service",
      "current_selection",
      "selected_ground_region",
      "focused_conflict",
    ]),
    node_id: identifier.optional(),
    max_hops: z.number().int().min(1).max(3).optional(),
  })
  .strict();

export const RequestPlanReviewBodySchema = z
  .object({
    ...mutationFields,
    ...proposalRevisionFields,
    rehearsal_id: identifier,
    note: z.string().trim().min(1).max(300).optional(),
  })
  .strict();

export const ReadShiftBriefingQuerySchema = z
  .object({
    ...exactRevisionFields,
    ...pageContextFields,
    format: z.enum(["structured", "text"]).optional(),
  })
  .strict();

export const UndoAgentChangeBodySchema = z
  .object({
    ...mutationFields,
    proposal_id: identifier,
    target_change_id: identifier,
    reason: boundedText(240),
  })
  .strict();

export const HumanWorldEditSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("set_gate_state"),
      gate_id: identifier,
      state: z.enum(["open", "closed"]),
      reason: boundedText(240),
    })
    .strict(),
  z
    .object({
      kind: z.literal("keep_sidewalk_open"),
      zone_id: identifier,
      reason: boundedText(240),
    })
    .strict(),
  z
    .object({
      kind: z.literal("move_barrier"),
      barrier_id: identifier,
      path: polyline,
      reason: boundedText(240),
    })
    .strict(),
  z
    .object({
      kind: z.literal("add_no_truck_note"),
      text: boundedText(240),
      position_mm: pointMm,
      area: polygon,
      reason: boundedText(240),
    })
    .strict(),
]);

export const HumanLockedWorldEventBodySchema = z
  .object({
    ...humanMutationFields,
    edit: HumanWorldEditSchema,
  })
  .strict();

const HumanFieldQuestionAnswerSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("ground_condition"),
      condition: z.enum([
        "paved",
        "compacted",
        "firm",
        "gravel",
        "soft",
        "waterlogged",
        "unstable",
      ]),
      vehicle_access: z.enum(["open", "closed"]),
      note: boundedText(500),
    })
    .strict(),
  z
    .object({
      kind: z.literal("gate_availability"),
      state: z.enum(["open", "closed"]),
      note: boundedText(500),
    })
    .strict(),
]);

export const HumanAnswerFieldQuestionBodySchema = z
  .object({
    ...humanMutationFields,
    question_id: identifier,
    answer: HumanFieldQuestionAnswerSchema,
  })
  .strict();

export const HumanApprovePlanBodySchema = z
  .object({
    ...humanMutationFields,
    request_id: identifier,
    note: z.string().trim().min(1).max(300).optional(),
  })
  .strict();

export const HumanExactUndoBodySchema = z
  .object({
    ...humanMutationFields,
    target_activity_id: identifier,
    reason: boundedText(240),
  })
  .strict();

export type SiteContextSection = z.infer<typeof SiteContextSectionSchema>;
export type SitePageContext = z.infer<typeof SitePageContextSchema>;
export type ReadSiteStateQuery = z.infer<typeof ReadSiteStateQuerySchema>;
export type PourMovementInput = z.infer<typeof PourMovementInputSchema>;
export type ProposalUncertaintyInput = z.infer<typeof ProposalUncertaintyInputSchema>;
export type CreatePourProposalBody = z.infer<typeof CreatePourProposalBodySchema>;
export type PourPlanChangeInput = z.infer<typeof PourPlanChangeInputSchema>;
export type RevisePourProposalBody = z.infer<typeof RevisePourProposalBodySchema>;
export type RunPourRehearsalBody = z.infer<typeof RunPourRehearsalBodySchema>;
export type RunRobustnessRehearsalBody = z.infer<typeof RunRobustnessRehearsalBodySchema>;
export type FocusRehearsalEventQuery = z.infer<typeof FocusRehearsalEventQuerySchema>;
export type AskFieldQuestionBody = z.infer<typeof AskFieldQuestionBodySchema>;
export type InspectMovementGraphQuery = z.infer<typeof InspectMovementGraphQuerySchema>;
export type RequestPlanReviewBody = z.infer<typeof RequestPlanReviewBodySchema>;
export type ReadShiftBriefingQuery = z.infer<typeof ReadShiftBriefingQuerySchema>;
export type UndoAgentChangeBody = z.infer<typeof UndoAgentChangeBodySchema>;
export type HumanWorldEdit = z.infer<typeof HumanWorldEditSchema>;
export type HumanLockedWorldEventBody = z.infer<typeof HumanLockedWorldEventBodySchema>;
export type HumanAnswerFieldQuestionBody = z.infer<typeof HumanAnswerFieldQuestionBodySchema>;
export type HumanApprovePlanBody = z.infer<typeof HumanApprovePlanBodySchema>;
export type HumanExactUndoBody = z.infer<typeof HumanExactUndoBodySchema>;
