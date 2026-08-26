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

const serviceDwell = {
  type: "integer",
  minimum: 60,
  maximum: 3_600,
} as const;

const movement = {
  type: "object",
  additionalProperties: false,
  required: ["truck_id", "route_id", "scheduled_arrival_second", "service_dwell_seconds"],
  properties: {
    truck_id: {
      ...identifier,
      description: "Existing truck ID from read_site_state.",
    },
    route_id: {
      ...identifier,
      description: "Server-owned route ID from read_site_state.",
    },
    scheduled_arrival_second: {
      ...secondOffset,
      description: "Arrival offset in seconds from shift start.",
    },
    service_dwell_seconds: {
      ...serviceDwell,
      description: "Planned service dwell in seconds.",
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
      required: ["kind", "truck_id", "route_id"],
      properties: {
        kind: { const: "reroute_truck" },
        truck_id: identifier,
        route_id: identifier,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "truck_id", "service_dwell_seconds"],
      properties: {
        kind: { const: "set_service_dwell" },
        truck_id: identifier,
        service_dwell_seconds: serviceDwell,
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
        description: "Truck timings over existing server-owned routes.",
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
  run_pour_rehearsal: {
    ...topLevel,
    required: [...mutationRequired, "target"],
    properties: {
      ...mutationProperties,
      ...planTargetProperties,
    },
    allOf: [candidateCondition],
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
