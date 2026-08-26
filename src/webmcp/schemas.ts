const JSON_SCHEMA_DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema";
const MAX_SAFE_REVISION = 9_007_199_254_740_991;

const identifierSchema = {
  type: "string",
  minLength: 1,
  maxLength: 80,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$",
} as const;

const boundedLabelSchema = {
  type: "string",
  minLength: 1,
  maxLength: 160,
} as const;

const boundedReasonSchema = {
  type: "string",
  minLength: 1,
  maxLength: 240,
} as const;

const revisionSchema = {
  type: "integer",
  minimum: 1,
  maximum: MAX_SAFE_REVISION,
} as const;

const operationIdSchema = {
  type: "string",
  minLength: 8,
  maxLength: 128,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$",
  description: "Stable idempotency key for this exact mutation payload.",
} as const;

const identifierListSchema = (maximum: number) =>
  ({
    type: "array",
    maxItems: maximum,
    uniqueItems: true,
    items: identifierSchema,
  }) as const;

const taskSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "task_id",
    "title",
    "start_at",
    "end_at",
    "assignee_ids",
    "asset_ids",
    "required_skills",
    "required_checkpoint_ids",
    "depends_on_task_ids",
  ],
  properties: {
    task_id: identifierSchema,
    title: boundedLabelSchema,
    start_at: { type: "string", format: "date-time", maxLength: 64 },
    end_at: { type: "string", format: "date-time", maxLength: 64 },
    zone_id: identifierSchema,
    assignee_ids: identifierListSchema(40),
    asset_ids: identifierListSchema(24),
    required_skills: {
      type: "array",
      maxItems: 24,
      uniqueItems: true,
      items: { type: "string", minLength: 1, maxLength: 80 },
    },
    required_checkpoint_ids: identifierListSchema(24),
    depends_on_task_ids: identifierListSchema(40),
    demand_id: identifierSchema,
    quantity: { type: "integer", minimum: 1, maximum: 1_000_000 },
  },
  allOf: [
    {
      if: { required: ["demand_id"] },
      then: { required: ["quantity"] },
    },
    {
      if: { required: ["quantity"] },
      then: { required: ["demand_id"] },
    },
  ],
} as const;

const assumptionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["assumption_id", "text", "critical"],
  properties: {
    assumption_id: identifierSchema,
    text: { type: "string", minLength: 1, maxLength: 400 },
    critical: { type: "boolean" },
  },
} as const;

const checkpointSchema = {
  type: "object",
  additionalProperties: false,
  required: ["checkpoint_id", "label"],
  properties: {
    checkpoint_id: identifierSchema,
    label: boundedLabelSchema,
  },
} as const;

const planSchema = {
  type: "object",
  additionalProperties: false,
  required: ["plan_id", "title", "objective", "tasks", "assumptions", "checkpoints"],
  properties: {
    plan_id: identifierSchema,
    title: boundedLabelSchema,
    objective: { type: "string", minLength: 1, maxLength: 400 },
    tasks: {
      type: "array",
      minItems: 1,
      maxItems: 300,
      items: taskSchema,
    },
    assumptions: {
      type: "array",
      maxItems: 100,
      items: assumptionSchema,
    },
    checkpoints: {
      type: "array",
      maxItems: 100,
      items: checkpointSchema,
    },
  },
} as const;

const exactPlanProperties = {
  expected_world_revision: revisionSchema,
  expected_plan_revision: revisionSchema,
} as const;

const planMutationProperties = {
  operation_id: operationIdSchema,
  ...exactPlanProperties,
} as const;

const planMutationRequired = [
  "operation_id",
  "expected_world_revision",
  "expected_plan_revision",
] as const;

const planChangeSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "task"],
      properties: {
        kind: { const: "upsert_task" },
        task: taskSchema,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "task_id"],
      properties: {
        kind: { const: "remove_task" },
        task_id: identifierSchema,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "assumption"],
      properties: {
        kind: { const: "upsert_assumption" },
        assumption: assumptionSchema,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "assumption_id"],
      properties: {
        kind: { const: "remove_assumption" },
        assumption_id: identifierSchema,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "checkpoint"],
      properties: {
        kind: { const: "upsert_checkpoint" },
        checkpoint: checkpointSchema,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "checkpoint_id"],
      properties: {
        kind: { const: "remove_checkpoint" },
        checkpoint_id: identifierSchema,
      },
    },
  ],
} as const;

const disruptionSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["type", "task_id", "delay_minutes"],
      properties: {
        type: { const: "task_delay" },
        task_id: identifierSchema,
        delay_minutes: { type: "integer", minimum: 1, maximum: 720 },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["type", "zone_id", "at_minute"],
      properties: {
        type: { const: "zone_closure" },
        zone_id: identifierSchema,
        at_minute: { type: "integer", minimum: 0, maximum: 1440 },
      },
    },
  ],
} as const;

export const SHIFT_TOOL_INPUT_SCHEMAS = {
  read_shift_context: {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    additionalProperties: false,
    properties: {
      known_world_revision: revisionSchema,
      include: {
        type: "array",
        maxItems: 5,
        uniqueItems: true,
        items: {
          type: "string",
          enum: ["activity", "assumptions", "gates", "plan", "world"],
        },
      },
    },
  },
  propose_shift_plan: {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    additionalProperties: false,
    required: [...planMutationRequired, "plan", "reason"],
    properties: {
      ...planMutationProperties,
      plan: planSchema,
      reason: boundedReasonSchema,
    },
  },
  revise_shift_plan: {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    additionalProperties: false,
    required: [...planMutationRequired, "reason", "changes"],
    properties: {
      ...planMutationProperties,
      reason: boundedReasonSchema,
      changes: {
        type: "array",
        minItems: 1,
        maxItems: 40,
        items: planChangeSchema,
      },
    },
  },
  inspect_conflicts: {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    additionalProperties: false,
    required: ["expected_world_revision", "expected_plan_revision"],
    properties: {
      ...exactPlanProperties,
      include_advisories: { type: "boolean" },
    },
  },
  run_shift_simulation: {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    additionalProperties: false,
    required: [...planMutationRequired, "scenario", "seed"],
    properties: {
      ...planMutationProperties,
      scenario: {
        type: "object",
        additionalProperties: false,
        description:
          "A bounded what-if scenario. Only the exact server-defined baseline policy exposed by read_shift_context can satisfy approval readiness.",
        required: ["scenario_id", "name", "disruptions"],
        properties: {
          scenario_id: identifierSchema,
          name: boundedLabelSchema,
          disruptions: {
            type: "array",
            maxItems: 40,
            items: disruptionSchema,
          },
        },
      },
      seed: { type: "integer", minimum: 0, maximum: 4_294_967_295 },
    },
  },
  attach_shift_evidence: {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    additionalProperties: false,
    required: [...planMutationRequired, "assumption_id", "evidence_summary"],
    properties: {
      ...planMutationProperties,
      assumption_id: identifierSchema,
      evidence_summary: { type: "string", minLength: 1, maxLength: 500 },
      source_uri: {
        type: "string",
        format: "uri",
        maxLength: 500,
        pattern: "^[Hh][Tt][Tt][Pp][Ss]://[^\\s]+$",
        description:
          "Optional HTTPS reference stored with the evidence. Shiftscape never fetches it.",
      },
    },
  },
  undo_last_plan_change: {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    additionalProperties: false,
    required: [...planMutationRequired, "target_change_id", "reason"],
    properties: {
      ...planMutationProperties,
      target_change_id: identifierSchema,
      reason: boundedReasonSchema,
    },
  },
  request_shift_approval: {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    additionalProperties: false,
    required: [...planMutationRequired, "plan_digest"],
    properties: {
      ...planMutationProperties,
      plan_digest: {
        type: "string",
        minLength: 64,
        maxLength: 64,
        pattern: "^[a-f0-9]{64}$",
        description: "Digest of the exact plan revision presented for human review.",
      },
      note: {
        type: "string",
        maxLength: 500,
        description: "Optional human-review context; the server normalizes absence to empty.",
      },
    },
  },
  read_approved_briefing: {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    additionalProperties: false,
    required: ["expected_world_revision", "expected_plan_revision"],
    properties: {
      ...exactPlanProperties,
      format: { type: "string", enum: ["structured", "text"] },
    },
  },
} as const;

export type ShiftToolName = keyof typeof SHIFT_TOOL_INPUT_SCHEMAS;
