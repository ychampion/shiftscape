const JSON_SCHEMA_DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema";
const MAX_SAFE_REVISION = 9_007_199_254_740_991;

const identifier = {
  type: "string",
  minLength: 1,
  maxLength: 80,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$",
} as const;

const revision = {
  type: "integer",
  minimum: 1,
  maximum: MAX_SAFE_REVISION,
} as const;

const operationId = {
  type: "string",
  minLength: 8,
  maxLength: 128,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$",
  description: "Stable idempotency key for this exact mutation.",
} as const;

const reason = {
  type: "string",
  minLength: 1,
  maxLength: 240,
} as const;

const exactRevisionProperties = {
  expected_world_revision: {
    ...revision,
    description: "Exact live world revision read before this call.",
  },
  expected_plan_revision: {
    ...revision,
    description: "Exact live plan revision read before this call.",
  },
} as const;

const mutationProperties = {
  operation_id: operationId,
  ...exactRevisionProperties,
} as const;

const mutationRequired = [
  "operation_id",
  "expected_world_revision",
  "expected_plan_revision",
] as const;

const proposalProperties = {
  proposal_id: {
    ...identifier,
    description: "Current non-destructive proposal identifier.",
  },
  expected_proposal_revision: {
    ...revision,
    description: "Exact proposal revision read before this call.",
  },
} as const;

const secondOffset = {
  type: "integer",
  minimum: 0,
  maximum: 43_200,
} as const;

const movement = {
  type: "object",
  additionalProperties: false,
  required: ["truck_id", "edge_ids", "scheduled_arrival_second"],
  properties: {
    truck_id: {
      ...identifier,
      description: "Existing truck ID from read_site_state.",
    },
    edge_ids: {
      type: "array",
      minItems: 2,
      maxItems: 32,
      uniqueItems: true,
      items: identifier,
      description:
        "Ordered directed edge IDs from inspect_movement_graph. Geometry is compiled server-side.",
    },
    scheduled_arrival_second: {
      ...secondOffset,
      description: "Arrival offset in seconds from shift start.",
    },
  },
} as const;

const candidateCondition = {
  if: {
    properties: { target: { const: "candidate" } },
    required: ["target"],
  },
  then: {
    required: ["proposal_id", "expected_proposal_revision"],
  },
} as const;

const topLevel = {
  $schema: JSON_SCHEMA_DRAFT_2020_12,
  type: "object",
  additionalProperties: false,
} as const;

const planTargetProperties = {
  target: {
    type: "string",
    enum: ["baseline", "candidate"],
    description: "Rehearse the approved baseline or current candidate.",
  },
  ...proposalProperties,
} as const;

const planChange = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "movement"],
      properties: {
        kind: { const: "schedule_truck" },
        movement,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "truck_id", "scheduled_arrival_second"],
      properties: {
        kind: { const: "reschedule_truck" },
        truck_id: identifier,
        scheduled_arrival_second: secondOffset,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "truck_id", "edge_ids"],
      properties: {
        kind: { const: "reroute_truck" },
        truck_id: identifier,
        edge_ids: movement.properties.edge_ids,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "truck_id"],
      properties: {
        kind: { const: "remove_truck" },
        truck_id: identifier,
      },
    },
  ],
} as const;

export const SITE_TOOL_INPUT_SCHEMAS = {
  read_site_state: {
    ...topLevel,
    properties: {
      known_world_revision: {
        ...revision,
        description: "Last world revision already held by the caller.",
      },
      known_plan_revision: {
        ...revision,
        description: "Last plan revision already held by the caller.",
      },
      object_ids: {
        type: "array",
        maxItems: 12,
        uniqueItems: true,
        description:
          "Optional stable server-owned object IDs. Returns their exact read-only geometry in objects.",
        items: identifier,
      },
      include: {
        type: "array",
        maxItems: 7,
        uniqueItems: true,
        description: "Optional compact context sections to return.",
        items: {
          type: "string",
          enum: ["activity", "constraints", "plan", "proposal", "rehearsals", "routes", "world"],
        },
      },
    },
  },
  inspect_movement_graph: {
    ...topLevel,
    required: ["expected_world_revision", "expected_plan_revision", "anchor"],
    properties: {
      ...exactRevisionProperties,
      anchor: {
        type: "string",
        enum: [
          "entry_gates",
          "service",
          "current_selection",
          "selected_ground_region",
          "focused_conflict",
        ],
        description:
          "Start from a server-owned landmark or the live page context injected by Shiftscape.",
      },
      node_id: {
        ...identifier,
        description: "Optional exact graph node returned by an earlier bounded inspection.",
      },
      max_hops: {
        type: "integer",
        minimum: 1,
        maximum: 3,
        description: "Bounded directed neighborhood depth; defaults to 2.",
      },
    },
  },
  create_pour_proposal: {
    ...topLevel,
    required: [...mutationRequired, "title", "reason", "movements", "rationale", "uncertainties"],
    properties: {
      ...mutationProperties,
      title: { type: "string", minLength: 1, maxLength: 120 },
      reason,
      movements: {
        type: "array",
        minItems: 1,
        maxItems: 24,
        description: "Truck timings over routes composed from server-owned directed edge IDs.",
        items: movement,
      },
      rationale: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: { type: "string", minLength: 1, maxLength: 160 },
      },
      uncertainties: {
        type: "array",
        maxItems: 8,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["target_id", "summary", "confidence"],
          properties: {
            target_id: identifier,
            summary: { type: "string", minLength: 1, maxLength: 180 },
            confidence: { type: "string", enum: ["low", "medium", "high"] },
          },
        },
      },
    },
  },
  revise_pour_proposal: {
    ...topLevel,
    required: [
      ...mutationRequired,
      "proposal_id",
      "expected_proposal_revision",
      "reason",
      "changes",
    ],
    properties: {
      ...mutationProperties,
      ...proposalProperties,
      reason,
      changes: {
        type: "array",
        minItems: 1,
        maxItems: 16,
        description: "Bounded schedule edits; geometry cannot be supplied.",
        items: planChange,
      },
    },
  },
  focus_rehearsal_event: {
    ...topLevel,
    required: ["expected_world_revision", "expected_plan_revision", "rehearsal_id", "event_id"],
    properties: {
      ...exactRevisionProperties,
      rehearsal_id: {
        ...identifier,
        description: "Exact rehearsal containing the spatial event.",
      },
      event_id: {
        ...identifier,
        description: "Event ID returned by run_pour_rehearsal.",
      },
    },
  },
  ask_field_question: {
    ...topLevel,
    required: [...mutationRequired, "question_kind", "target_ref", "question"],
    properties: {
      ...mutationProperties,
      question_kind: {
        type: "string",
        enum: ["ground_condition", "gate_availability"],
      },
      target_ref: {
        type: "string",
        enum: ["current_selection", "selected_ground_region", "focused_conflict"],
        description: "Deictic reference resolved from the live page context by the server.",
      },
      question: { type: "string", minLength: 1, maxLength: 240 },
    },
  },
  run_pour_rehearsal: {
    ...topLevel,
    required: [...mutationRequired, "target"],
    properties: {
      ...mutationProperties,
      ...planTargetProperties,
    },
    allOf: [candidateCondition],
  },
  run_robustness_rehearsal: {
    ...topLevel,
    required: [...mutationRequired, "proposal_id", "expected_proposal_revision", "profile"],
    properties: {
      ...mutationProperties,
      ...proposalProperties,
      profile: {
        type: "string",
        enum: ["operational-v1"],
        description: "Server-owned bounded delay-and-closure matrix.",
      },
    },
  },
  request_plan_review: {
    ...topLevel,
    required: [...mutationRequired, "proposal_id", "expected_proposal_revision", "rehearsal_id"],
    properties: {
      ...mutationProperties,
      ...proposalProperties,
      rehearsal_id: identifier,
      note: { type: "string", minLength: 1, maxLength: 300 },
    },
  },
  read_shift_briefing: {
    ...topLevel,
    required: ["expected_world_revision", "expected_plan_revision"],
    properties: {
      ...exactRevisionProperties,
      format: {
        type: "string",
        enum: ["structured", "text"],
        description: "Choose compact structured fields or briefing text.",
      },
    },
  },
  undo_agent_change: {
    ...topLevel,
    required: [...mutationRequired, "proposal_id", "target_change_id", "reason"],
    properties: {
      ...mutationProperties,
      proposal_id: {
        ...identifier,
        description: "Agent proposal owning the latest eligible change.",
      },
      target_change_id: {
        ...identifier,
        description: "Exact latest eligible agent change from context.",
      },
      reason,
    },
  },
} as const;

export type SiteToolInputSchemas = typeof SITE_TOOL_INPUT_SCHEMAS;
