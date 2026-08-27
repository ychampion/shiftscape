import { z } from "zod";

const boundedText = (maximum: number) => z.string().trim().min(1).max(maximum);
const optionalNote = z.string().trim().max(500).default("");
const boundedArray = <T extends z.ZodType>(schema: T, maximum: number) =>
  z.array(schema).max(maximum);

export const IdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const TimestampSchema = z.iso.datetime({ offset: true });
export const RevisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const SequenceSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const NonNegativeIntegerSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const CoordinateSchema = z.number().int().min(-10_000_000).max(10_000_000);
const DigestSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const RoomActorSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    kind: z.enum(["human", "agent", "system"]),
  })
  .strict();
export const HumanActorSchema = RoomActorSchema.extend({ kind: z.literal("human") }).strict();
export const AgentActorSchema = RoomActorSchema.extend({ kind: z.literal("agent") }).strict();

export const RoomAuthorityPolicySchema = z
  .object({
    id: IdentifierSchema,
    version: RevisionSchema,
    actors: boundedArray(RoomActorSchema, 32).min(3),
  })
  .strict()
  .superRefine((policy, context) => {
    const seen = new Set<string>();
    policy.actors.forEach((actor, index) => {
      if (seen.has(actor.id)) {
        context.addIssue({
          code: "custom",
          path: ["actors", index, "id"],
          message: "Actor IDs must be unique.",
        });
      }
      seen.add(actor.id);
    });
    for (const kind of ["human", "agent", "system"] as const) {
      if (!policy.actors.some((actor) => actor.kind === kind)) {
        context.addIssue({
          code: "custom",
          path: ["actors"],
          message: `Authority policy requires a ${kind} actor.`,
        });
      }
    }
  });

export const PointMmSchema = z.object({ x: CoordinateSchema, z: CoordinateSchema }).strict();
export const PolylineMmSchema = z
  .object({ id: IdentifierSchema, points: boundedArray(PointMmSchema, 256).min(2) })
  .strict();
export const PolygonMmSchema = z
  .object({ id: IdentifierSchema, points: boundedArray(PointMmSchema, 256).min(3) })
  .strict();

export const ActiveWindowSchema = z
  .object({ startSecond: NonNegativeIntegerSchema, endSecond: NonNegativeIntegerSchema })
  .strict()
  .refine((window) => window.endSecond > window.startSecond, {
    message: "endSecond must be greater than startSecond.",
  });

export const SiteGateSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    position: PointMmSchema,
    widthMm: z.number().int().min(1).max(100_000),
    state: z.enum(["open", "closed"]),
    entryHeadwaySeconds: z.number().int().min(0).max(3_600),
  })
  .strict();

const SiteRouteObjectSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    points: boundedArray(PointMmSchema, 256).min(2),
    entryGateId: IdentifierSchema,
    exitGateId: IdentifierSchema,
    nominalSpeedMmPerSecond: z.number().int().min(1).max(100_000),
    reverseSegmentIndexes: boundedArray(z.number().int().min(0).max(254), 64),
  })
  .strict();

function validateReverseSegments(
  route: { readonly points: readonly unknown[]; readonly reverseSegmentIndexes: readonly number[] },
  context: z.RefinementCtx,
): void {
  const seen = new Set<number>();
  route.reverseSegmentIndexes.forEach((index, itemIndex) => {
    if (index >= route.points.length - 1) {
      context.addIssue({
        code: "custom",
        path: ["reverseSegmentIndexes", itemIndex],
        message: "Reverse segment index is outside the route.",
      });
    }
    if (seen.has(index)) {
      context.addIssue({
        code: "custom",
        path: ["reverseSegmentIndexes", itemIndex],
        message: "Reverse segment indexes must be unique.",
      });
    }
    seen.add(index);
  });
}

export const SiteRouteSchema = SiteRouteObjectSchema.superRefine(validateReverseSegments);

export const CompiledSiteRouteSchema = SiteRouteObjectSchema.extend({
  edgeIds: boundedArray(IdentifierSchema, 256).min(1),
  serviceAtDistanceMm: NonNegativeIntegerSchema,
}).superRefine(validateReverseSegments);

export const RouteCompositionInputSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    edgeIds: boundedArray(IdentifierSchema, 256).min(1),
  })
  .strict()
  .superRefine((composition, context) => {
    const seen = new Set<string>();
    composition.edgeIds.forEach((edgeId, index) => {
      if (seen.has(edgeId)) {
        context.addIssue({
          code: "custom",
          path: ["edgeIds", index],
          message: "Compiled route edge IDs must not repeat.",
        });
      }
      seen.add(edgeId);
    });
  });

export const MovementGraphNodeSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    kind: z.enum(["gate", "junction", "service"]),
    point: PointMmSchema,
    gateId: IdentifierSchema.optional(),
  })
  .strict()
  .superRefine((node, context) => {
    if (node.kind === "gate" && node.gateId === undefined) {
      context.addIssue({
        code: "custom",
        path: ["gateId"],
        message: "Gate graph nodes require a site gate ID.",
      });
    }
    if (node.kind !== "gate" && node.gateId !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["gateId"],
        message: "Only gate graph nodes may reference a site gate.",
      });
    }
  });

export const MovementGraphEdgeSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    fromNodeId: IdentifierSchema,
    toNodeId: IdentifierSchema,
    controlPoints: boundedArray(PointMmSchema, 64),
    widthMm: z.number().int().min(1).max(100_000),
    nominalSpeedMmPerSecond: z.number().int().min(1).max(100_000),
    traversal: z.enum(["forward", "reverse"]),
  })
  .strict();

const GroundConditionSchema = z.enum([
  "paved",
  "compacted",
  "firm",
  "gravel",
  "soft",
  "waterlogged",
  "unstable",
]);

export const GroundRegionSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    polygon: PolygonMmSchema,
    condition: GroundConditionSchema,
    vehicleAccess: z.enum(["open", "closed"]),
  })
  .strict();

export const MovementGraphSchema = z
  .object({
    id: IdentifierSchema,
    nodes: boundedArray(MovementGraphNodeSchema, 512).min(2),
    edges: boundedArray(MovementGraphEdgeSchema, 1_024).min(1),
    groundRegions: boundedArray(GroundRegionSchema, 256),
    maximumTurnAngleDegrees: z.number().int().min(1).max(179),
  })
  .strict()
  .superRefine((graph, context) => {
    for (const [field, items] of [
      ["nodes", graph.nodes],
      ["edges", graph.edges],
      ["groundRegions", graph.groundRegions],
    ] as const) {
      const seen = new Set<string>();
      items.forEach((item, index) => {
        if (seen.has(item.id)) {
          context.addIssue({
            code: "custom",
            path: [field, index, "id"],
            message: `Duplicate movement-graph ${field} identity.`,
          });
        }
        seen.add(item.id);
      });
    }
    const nodeIds = new Set(graph.nodes.map((node) => node.id));
    graph.edges.forEach((edge, index) => {
      if (!nodeIds.has(edge.fromNodeId)) {
        context.addIssue({
          code: "custom",
          path: ["edges", index, "fromNodeId"],
          message: "Movement-graph edge references an unknown start node.",
        });
      }
      if (!nodeIds.has(edge.toNodeId)) {
        context.addIssue({
          code: "custom",
          path: ["edges", index, "toNodeId"],
          message: "Movement-graph edge references an unknown end node.",
        });
      }
    });
  });

export const SiteZoneSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    kind: z.enum([
      "site_boundary",
      "staging",
      "pour",
      "public_sidewalk",
      "emergency_access",
      "existing_structure",
      "no_truck",
      "welfare",
    ]),
    polygon: PolygonMmSchema,
    access: z.enum(["open", "closed"]),
    heightMm: z.number().int().min(1_000).max(120_000).optional(),
  })
  .strict()
  .superRefine((zone, context) => {
    if (zone.kind === "existing_structure" && zone.heightMm === undefined) {
      context.addIssue({
        code: "custom",
        path: ["heightMm"],
        message: "Existing structures require a height.",
      });
    }
    if (zone.kind !== "existing_structure" && zone.heightMm !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["heightMm"],
        message: "Only existing structures may define a height.",
      });
    }
  });

export const SiteBarrierSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    path: PolylineMmSchema,
    clearanceMm: z.number().int().min(0).max(100_000),
    movable: z.boolean(),
  })
  .strict();

export const CraneEnvelopeSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(120),
    centre: PointMmSchema,
    exclusionRadiusMm: z.number().int().min(1).max(500_000),
  })
  .strict();

export const CrewPathSchema = z
  .object({
    id: IdentifierSchema,
    crewId: IdentifierSchema,
    name: boundedText(120),
    path: PolylineMmSchema,
    activeWindows: boundedArray(ActiveWindowSchema, 64),
    walkingSpeedMmPerSecond: z.number().int().min(1).max(20_000),
    memberCount: z.number().int().min(1).max(500),
  })
  .strict();

export const ConcreteTruckSchema = z
  .object({
    id: IdentifierSchema,
    label: boundedText(120),
    capacityCubicYards: z.number().int().positive().max(100),
    arrivalWindow: ActiveWindowSchema,
  })
  .strict();

export const SpatialNoteSchema = z
  .object({
    id: IdentifierSchema,
    text: boundedText(500),
    position: PointMmSchema,
    severity: z.enum(["info", "caution", "stop"]),
    sourceEventId: IdentifierSchema,
  })
  .strict();

const ConstraintBaseSchema = z.object({
  id: IdentifierSchema,
  sourceEventId: IdentifierSchema,
  locked: z.literal(true),
});
export const LockedConstraintSchema = z.discriminatedUnion("kind", [
  ConstraintBaseSchema.extend({
    kind: z.literal("gate_state"),
    gateId: IdentifierSchema,
    requiredState: z.enum(["open", "closed"]),
  }).strict(),
  ConstraintBaseSchema.extend({
    kind: z.literal("zone_access"),
    zoneId: IdentifierSchema,
    requiredAccess: z.enum(["open", "closed"]),
    prohibitedFor: z.enum(["vehicles", "workers", "all"]),
  }).strict(),
  ConstraintBaseSchema.extend({
    kind: z.literal("barrier_position"),
    barrierId: IdentifierSchema,
    requiredPath: PolylineMmSchema,
  }).strict(),
  ConstraintBaseSchema.extend({
    kind: z.literal("no_truck_area"),
    area: PolygonMmSchema,
    reason: boundedText(500),
  }).strict(),
  ConstraintBaseSchema.extend({
    kind: z.literal("ground_condition"),
    groundRegionId: IdentifierSchema,
    requiredCondition: GroundConditionSchema,
    requiredVehicleAccess: z.enum(["open", "closed"]),
  }).strict(),
]);

export const SiteWorldSchema = z
  .object({
    id: IdentifierSchema,
    name: boundedText(160),
    revision: RevisionSchema,
    planRevision: RevisionSchema,
    bounds: PolygonMmSchema,
    gates: boundedArray(SiteGateSchema, 64).min(1),
    routes: boundedArray(SiteRouteSchema, 256).min(1),
    movementGraph: MovementGraphSchema,
    zones: boundedArray(SiteZoneSchema, 128).min(1),
    barriers: boundedArray(SiteBarrierSchema, 128),
    crane: CraneEnvelopeSchema,
    crews: boundedArray(CrewPathSchema, 128),
    trucks: boundedArray(ConcreteTruckSchema, 256).min(1),
    pourRequirement: z
      .object({
        zoneId: IdentifierSchema,
        requiredVolumeCubicYards: z.number().int().positive().max(10_000),
        plannedPumpRateCubicYardsPerHour: z.number().int().positive().max(10_000),
        dischargeCapacity: z.literal(1),
      })
      .strict(),
    lockedConstraints: boundedArray(LockedConstraintSchema, 512),
    notes: boundedArray(SpatialNoteSchema, 512),
    settings: z
      .object({
        timeStepSeconds: z.literal(1),
        horizonSeconds: z.number().int().min(1).max(86_400),
        truckRadiusMm: z.number().int().min(1).max(50_000),
        workerVehicleClearanceMm: z.number().int().min(0).max(100_000),
        vehicleVehicleClearanceMm: z.number().int().min(0).max(100_000),
      })
      .strict(),
  })
  .strict()
  .superRefine((world, context) => {
    for (const [field, items] of [
      ["gates", world.gates],
      ["routes", world.routes],
      ["zones", world.zones],
      ["barriers", world.barriers],
      ["crews", world.crews],
      ["trucks", world.trucks],
      ["lockedConstraints", world.lockedConstraints],
      ["notes", world.notes],
    ] as const) {
      const seen = new Set<string>();
      items.forEach((item, index) => {
        if (seen.has(item.id))
          context.addIssue({
            code: "custom",
            path: [field, index, "id"],
            message: `Duplicate ${field} identity.`,
          });
        seen.add(item.id);
      });
    }
    const gateIds = new Set(world.gates.map((gate) => gate.id));
    world.routes.forEach((route, index) => {
      if (!gateIds.has(route.entryGateId))
        context.addIssue({
          code: "custom",
          path: ["routes", index, "entryGateId"],
          message: "Route references an unknown entry gate.",
        });
      if (!gateIds.has(route.exitGateId))
        context.addIssue({
          code: "custom",
          path: ["routes", index, "exitGateId"],
          message: "Route references an unknown exit gate.",
        });
    });
    const routeIds = new Set(world.routes.map((route) => route.id));
    world.movementGraph.nodes.forEach((node, index) => {
      if (node.kind === "gate" && node.gateId !== undefined && !gateIds.has(node.gateId)) {
        context.addIssue({
          code: "custom",
          path: ["movementGraph", "nodes", index, "gateId"],
          message: "Movement-graph gate node references an unknown site gate.",
        });
      }
    });
    const truckIds = new Set(world.trucks.map((truck) => truck.id));
    const zoneIds = new Set(world.zones.map((zone) => zone.id));
    const barrierIds = new Set(world.barriers.map((barrier) => barrier.id));
    if (!zoneIds.has(world.pourRequirement.zoneId)) {
      context.addIssue({
        code: "custom",
        path: ["pourRequirement", "zoneId"],
        message: "Pour requirement references an unknown zone.",
      });
    }
    world.lockedConstraints.forEach((constraint, index) => {
      if (constraint.kind === "gate_state" && !gateIds.has(constraint.gateId))
        context.addIssue({
          code: "custom",
          path: ["lockedConstraints", index, "gateId"],
          message: "Constraint references an unknown gate.",
        });
      if (constraint.kind === "zone_access" && !zoneIds.has(constraint.zoneId))
        context.addIssue({
          code: "custom",
          path: ["lockedConstraints", index, "zoneId"],
          message: "Constraint references an unknown zone.",
        });
      if (constraint.kind === "barrier_position" && !barrierIds.has(constraint.barrierId))
        context.addIssue({
          code: "custom",
          path: ["lockedConstraints", index, "barrierId"],
          message: "Constraint references an unknown barrier.",
        });
      if (
        constraint.kind === "ground_condition" &&
        !world.movementGraph.groundRegions.some((region) => region.id === constraint.groundRegionId)
      )
        context.addIssue({
          code: "custom",
          path: ["lockedConstraints", index, "groundRegionId"],
          message: "Constraint references an unknown ground region.",
        });
    });
    void routeIds;
    void truckIds;
  });

export const TruckMovementPlanSchema = z
  .object({
    id: IdentifierSchema,
    truckId: IdentifierSchema,
    routeId: IdentifierSchema,
    scheduledArrivalSecond: NonNegativeIntegerSchema,
    serviceAtDistanceMm: NonNegativeIntegerSchema,
    serviceDwellSeconds: NonNegativeIntegerSchema,
  })
  .strict();

export const ShiftPlanSchema = z
  .object({
    id: IdentifierSchema,
    title: boundedText(160),
    revision: RevisionSchema,
    composedRoutes: boundedArray(CompiledSiteRouteSchema, 64).default([]),
    gateReleaseControl: z
      .object({
        kind: z.literal("pump_metered"),
        holdAt: z.literal("entry_gate"),
      })
      .strict()
      .optional(),
    movements: boundedArray(TruckMovementPlanSchema, 512).min(1),
  })
  .strict()
  .superRefine((plan, context) => {
    const movementIds = new Set<string>();
    const truckIds = new Set<string>();
    const routeIds = new Set<string>();
    plan.composedRoutes.forEach((route, index) => {
      if (routeIds.has(route.id))
        context.addIssue({
          code: "custom",
          path: ["composedRoutes", index, "id"],
          message: "Composed route IDs must be unique.",
        });
      routeIds.add(route.id);
    });
    plan.movements.forEach((movement, index) => {
      if (movementIds.has(movement.id))
        context.addIssue({
          code: "custom",
          path: ["movements", index, "id"],
          message: "Movement IDs must be unique.",
        });
      if (truckIds.has(movement.truckId))
        context.addIssue({
          code: "custom",
          path: ["movements", index, "truckId"],
          message: "A truck may appear only once in a plan.",
        });
      movementIds.add(movement.id);
      truckIds.add(movement.truckId);
    });
  });

const ProposalUncertaintySchema = z
  .object({
    id: IdentifierSchema,
    targetId: IdentifierSchema,
    message: boundedText(500),
    position: PointMmSchema,
    confidence: z.enum(["low", "medium", "high"]),
  })
  .strict();
export const PlanProposalSchema = z
  .object({
    id: IdentifierSchema,
    title: boundedText(160),
    createdAt: TimestampSchema,
    baseWorldRevision: RevisionSchema,
    basePlanRevision: RevisionSchema,
    plan: ShiftPlanSchema,
    rationale: boundedArray(boundedText(500), 32),
    affectedObjectIds: boundedArray(IdentifierSchema, 256),
    uncertainties: boundedArray(ProposalUncertaintySchema, 64),
  })
  .strict();

export const WorldChangeSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("set_gate_state"),
      constraintId: IdentifierSchema,
      gateId: IdentifierSchema,
      state: z.enum(["open", "closed"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("lock_zone_access"),
      constraintId: IdentifierSchema,
      zoneId: IdentifierSchema,
      access: z.enum(["open", "closed"]),
      prohibitedFor: z.enum(["vehicles", "workers", "all"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("move_barrier"),
      constraintId: IdentifierSchema,
      barrierId: IdentifierSchema,
      path: PolylineMmSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("add_no_truck_note"),
      constraintId: IdentifierSchema,
      noteId: IdentifierSchema,
      text: boundedText(500),
      position: PointMmSchema,
      area: PolygonMmSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("set_ground_condition"),
      constraintId: IdentifierSchema,
      groundRegionId: IdentifierSchema,
      condition: GroundConditionSchema,
      vehicleAccess: z.enum(["open", "closed"]),
    })
    .strict(),
]);

export const WorldEventSchema = z
  .object({
    id: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    actorId: IdentifierSchema,
    occurredAt: TimestampSchema,
    summary: boundedText(300),
    changes: boundedArray(WorldChangeSchema, 16).min(1),
  })
  .strict();

const SimulationEventSchema = z
  .object({
    id: IdentifierSchema,
    kind: z.enum([
      "gate_blocked",
      "barrier_conflict",
      "emergency_access_blockage",
      "public_sidewalk_blockage",
      "no_truck_area_violation",
      "worker_vehicle_proximity",
      "vehicle_vehicle_proximity",
      "crane_zone_violation",
    ]),
    severity: z.enum(["warning", "critical"]),
    startSecond: NonNegativeIntegerSchema,
    endSecond: NonNegativeIntegerSchema,
    durationSeconds: NonNegativeIntegerSchema,
    entityIds: boundedArray(IdentifierSchema, 16),
    focus: PointMmSchema,
    message: boundedText(500),
    minimumClearanceMm: z.number().int().min(-500_000).max(500_000).optional(),
  })
  .strict();

const TruckRunSummarySchema = z
  .object({
    movementId: IdentifierSchema,
    truckId: IdentifierSchema,
    routeId: IdentifierSchema,
    scheduledArrivalSecond: NonNegativeIntegerSchema,
    actualEntrySecond: NonNegativeIntegerSchema.nullable(),
    serviceReadySecond: NonNegativeIntegerSchema.nullable(),
    serviceStartSecond: NonNegativeIntegerSchema.nullable(),
    serviceEndSecond: NonNegativeIntegerSchema.nullable(),
    completedSecond: NonNegativeIntegerSchema.nullable(),
    entryGateQueueSeconds: NonNegativeIntegerSchema,
    exitGateQueueSeconds: NonNegativeIntegerSchema,
    gateQueueSeconds: NonNegativeIntegerSchema,
    serviceQueueSeconds: NonNegativeIntegerSchema,
    queueSeconds: NonNegativeIntegerSchema,
    turnaroundSeconds: NonNegativeIntegerSchema,
    reversingCount: NonNegativeIntegerSchema,
    deliveredVolumeCubicYards: NonNegativeIntegerSchema,
  })
  .strict();

const SimulationMetricsSchema = z
  .object({
    conflictCount: NonNegativeIntegerSchema,
    criticalConflictCount: NonNegativeIntegerSchema,
    blockingConflictCount: NonNegativeIntegerSchema,
    blockageDurationSeconds: NonNegativeIntegerSchema,
    emergencyAccessBlockageSeconds: NonNegativeIntegerSchema,
    publicSidewalkBlockageSeconds: NonNegativeIntegerSchema,
    reversingCount: NonNegativeIntegerSchema,
    totalQueueSeconds: NonNegativeIntegerSchema,
    totalGateQueueSeconds: NonNegativeIntegerSchema,
    totalServiceQueueSeconds: NonNegativeIntegerSchema,
    averageQueueSeconds: NonNegativeIntegerSchema,
    maximumQueueLength: NonNegativeIntegerSchema,
    maximumGateQueueLength: NonNegativeIntegerSchema,
    maximumServiceQueueLength: NonNegativeIntegerSchema,
    workerVehicleProximityEvents: NonNegativeIntegerSchema,
    minimumWorkerVehicleClearanceMm: z.number().int().min(-500_000).max(500_000).nullable(),
    craneZoneViolations: NonNegativeIntegerSchema,
    craneZoneViolationSeconds: NonNegativeIntegerSchema,
    vehicleOverlapEvents: NonNegativeIntegerSchema,
    minimumVehicleClearanceMm: z.number().int().min(-500_000).max(500_000).nullable(),
    averageTruckTurnaroundSeconds: NonNegativeIntegerSchema,
    maximumTruckTurnaroundSeconds: NonNegativeIntegerSchema,
    pourIdleSeconds: NonNegativeIntegerSchema,
    firstUnloadStartSecond: NonNegativeIntegerSchema.nullable(),
    lastUnloadCompleteSecond: NonNegativeIntegerSchema.nullable(),
    completedTruckCount: NonNegativeIntegerSchema,
    requiredConcreteVolumeCubicYards: NonNegativeIntegerSchema,
    deliveredConcreteVolumeCubicYards: NonNegativeIntegerSchema,
    remainingConcreteVolumeCubicYards: NonNegativeIntegerSchema,
    concreteVolumeRequirementMet: z.boolean(),
  })
  .strict();

export const SimulationReportSchema = z
  .object({
    status: z.literal("simulated"),
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    planId: IdentifierSchema,
    stepSeconds: z.literal(1),
    events: boundedArray(SimulationEventSchema, 10_000),
    truckRuns: boundedArray(TruckRunSummarySchema, 512),
    metrics: SimulationMetricsSchema,
  })
  .strict();

const CompensationLinkSchema = z
  .object({
    compensatesActivityId: IdentifierSchema,
    restoredFromRevision: RevisionSchema,
    restoredSnapshotDigest: DigestSchema,
  })
  .strict();

export const WorldRevisionRecordSchema = z
  .object({
    revision: RevisionSchema,
    snapshot: SiteWorldSchema,
    snapshotDigest: DigestSchema,
    createdAt: TimestampSchema,
    createdBy: RoomActorSchema,
    reason: boundedText(300),
    sourceEvent: WorldEventSchema.optional(),
    compensation: CompensationLinkSchema.optional(),
  })
  .strict();

export const PlanRevisionRecordSchema = z
  .object({
    revision: RevisionSchema,
    worldRevision: RevisionSchema,
    snapshot: ShiftPlanSchema,
    snapshotDigest: DigestSchema,
    createdAt: TimestampSchema,
    createdBy: RoomActorSchema,
    reason: boundedText(300),
    kind: z.enum(["baseline", "proposal", "compensation"]),
    proposalId: IdentifierSchema.optional(),
    compensation: CompensationLinkSchema.optional(),
  })
  .strict();

export const ProposalRecordSchema = z
  .object({
    proposal: PlanProposalSchema,
    createdBy: RoomActorSchema,
    worldDigest: DigestSchema,
    parentPlanDigest: DigestSchema,
    proposedPlanDigest: DigestSchema,
    recordDigest: DigestSchema,
    restoration: z
      .object({
        sourceProposalId: IdentifierSchema,
        compensatesActivityId: IdentifierSchema,
      })
      .strict()
      .optional(),
  })
  .strict();

export const RehearsalArtifactSchema = z
  .object({
    id: IdentifierSchema,
    proposalId: IdentifierSchema.optional(),
    occurredAt: TimestampSchema,
    createdBy: RoomActorSchema,
    siteDigest: DigestSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    worldDigest: DigestSchema,
    planDigest: DigestSchema,
    report: SimulationReportSchema,
    resultDigest: DigestSchema,
  })
  .strict();

const SimulationPerturbationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("truck_delay"),
      truckId: IdentifierSchema,
      delaySeconds: NonNegativeIntegerSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("gate_closure"),
      gateId: IdentifierSchema,
      startSecond: NonNegativeIntegerSchema,
      endSecond: NonNegativeIntegerSchema,
    })
    .strict(),
]);

const RobustnessScenarioSummarySchema = z
  .object({
    id: IdentifierSchema,
    label: boundedText(200),
    nominal: z.boolean(),
    passed: z.boolean(),
    failureCodes: boundedArray(
      z.enum([
        "critical_hazard",
        "protected_access_blockage",
        "vehicle_overlap",
        "worker_proximity",
        "crane_violation",
        "incomplete_delivery",
      ]),
      6,
    ),
    hazardEpisodeCount: NonNegativeIntegerSchema,
    criticalHazardEpisodeCount: NonNegativeIntegerSchema,
    metrics: SimulationMetricsSchema,
    perturbations: boundedArray(SimulationPerturbationSchema, 2),
  })
  .strict();

export const RobustnessReportSchema = z
  .object({
    status: z.literal("robustness_simulated"),
    profile: z.literal("operational-v1"),
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    planId: IdentifierSchema,
    nominalReport: SimulationReportSchema,
    nominalSummary: RobustnessScenarioSummarySchema,
    scenarios: boundedArray(RobustnessScenarioSummarySchema, 12),
    scenarioCount: NonNegativeIntegerSchema,
    passedScenarioCount: NonNegativeIntegerSchema,
    robust: z.boolean(),
    worstScenario: RobustnessScenarioSummarySchema,
    worstCaseReport: SimulationReportSchema,
  })
  .strict();

export const RobustnessArtifactSchema = z
  .object({
    id: IdentifierSchema,
    proposalId: IdentifierSchema,
    occurredAt: TimestampSchema,
    createdBy: AgentActorSchema,
    siteDigest: DigestSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    worldDigest: DigestSchema,
    planDigest: DigestSchema,
    report: RobustnessReportSchema,
    resultDigest: DigestSchema,
  })
  .strict();

export const FieldQuestionAnswerSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("ground_condition"),
      condition: GroundConditionSchema,
      vehicleAccess: z.enum(["open", "closed"]),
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

const FieldQuestionAllowedAnswersSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("ground_condition"),
      conditions: boundedArray(GroundConditionSchema, 7).min(1),
      vehicleAccess: z.tuple([z.literal("open"), z.literal("closed")]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("gate_availability"),
      states: z.tuple([z.literal("open"), z.literal("closed")]),
    })
    .strict(),
]);

const FieldQuestionAnswerRecordSchema = z
  .object({
    value: FieldQuestionAnswerSchema,
    answeredAt: TimestampSchema,
    answeredBy: HumanActorSchema,
    worldEventId: IdentifierSchema,
    worldRevision: RevisionSchema,
    answerDigest: DigestSchema,
  })
  .strict();

export const FieldQuestionSchema = z
  .object({
    id: IdentifierSchema,
    kind: z.enum(["ground_condition", "gate_availability"]),
    question: boundedText(500),
    targetId: IdentifierSchema,
    targetName: boundedText(160),
    position: PointMmSchema,
    allowedAnswers: FieldQuestionAllowedAnswersSchema,
    askedAt: TimestampSchema,
    askedBy: AgentActorSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    questionDigest: DigestSchema,
    status: z.enum(["pending", "answered"]),
    answer: FieldQuestionAnswerRecordSchema.optional(),
  })
  .strict()
  .superRefine((fieldQuestion, context) => {
    if (fieldQuestion.allowedAnswers.kind !== fieldQuestion.kind) {
      context.addIssue({
        code: "custom",
        path: ["allowedAnswers", "kind"],
        message: "Allowed answers must match the field-question kind.",
      });
    }
    if (fieldQuestion.status === "pending" && fieldQuestion.answer !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["answer"],
        message: "Pending field questions cannot contain an answer.",
      });
    }
    if (fieldQuestion.status === "answered" && fieldQuestion.answer === undefined) {
      context.addIssue({
        code: "custom",
        path: ["answer"],
        message: "Answered field questions require an answer record.",
      });
    }
    if (
      fieldQuestion.answer !== undefined &&
      fieldQuestion.answer.value.kind !== fieldQuestion.kind
    ) {
      context.addIssue({
        code: "custom",
        path: ["answer", "value", "kind"],
        message: "The answer kind must match the field-question kind.",
      });
    }
  });

export const ReviewRequestSchema = z
  .object({
    id: IdentifierSchema,
    occurredAt: TimestampSchema,
    requestedBy: RoomActorSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    proposalId: IdentifierSchema,
    proposalRecordDigest: DigestSchema,
    rehearsalArtifactId: IdentifierSchema,
    robustnessArtifactId: IdentifierSchema,
    fingerprint: DigestSchema,
    note: z.string().trim().max(500),
  })
  .strict();

export const PlanApprovalSchema = z
  .object({
    id: IdentifierSchema,
    requestId: IdentifierSchema,
    occurredAt: TimestampSchema,
    approvedBy: HumanActorSchema,
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    proposalId: IdentifierSchema,
    proposalRecordDigest: DigestSchema,
    rehearsalArtifactId: IdentifierSchema,
    robustnessArtifactId: IdentifierSchema,
    fingerprint: DigestSchema,
    note: z.string().trim().max(500),
  })
  .strict();

const ReversibleChangeSchema = z
  .object({
    kind: z.enum(["world", "plan"]),
    fromRevision: RevisionSchema,
    toRevision: RevisionSchema,
    label: boundedText(160),
  })
  .strict();

export const RoomActivitySchema = z
  .object({
    id: IdentifierSchema,
    sequence: SequenceSchema,
    occurredAt: TimestampSchema,
    actor: RoomActorSchema,
    type: z.enum([
      "room_initialized",
      "field_question_asked",
      "proposal_created",
      "rehearsal_recorded",
      "robustness_recorded",
      "world_changed",
      "review_requested",
      "plan_approved",
      "plan_compensated",
      "world_compensated",
      "briefing_generated",
    ]),
    summary: boundedText(400),
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    proposalId: IdentifierSchema.optional(),
    rehearsalArtifactId: IdentifierSchema.optional(),
    robustnessArtifactId: IdentifierSchema.optional(),
    reviewRequestId: IdentifierSchema.optional(),
    approvalId: IdentifierSchema.optional(),
    fieldQuestionId: IdentifierSchema.optional(),
    subjectDigest: DigestSchema.optional(),
    reversibleChange: ReversibleChangeSchema.optional(),
    compensatesActivityId: IdentifierSchema.optional(),
  })
  .strict();

export const ShiftBriefingSchema = z
  .object({
    id: IdentifierSchema,
    generatedAt: TimestampSchema,
    generatedBy: RoomActorSchema,
    siteId: IdentifierSchema,
    siteName: boundedText(160),
    planTitle: boundedText(160),
    worldRevision: RevisionSchema,
    planRevision: RevisionSchema,
    proposalId: IdentifierSchema,
    proposalRecordDigest: DigestSchema,
    approvalId: IdentifierSchema,
    rehearsalArtifactId: IdentifierSchema,
    robustnessArtifactId: IdentifierSchema,
    fingerprint: DigestSchema,
    lines: boundedArray(boundedText(300), 16).min(1),
  })
  .strict();

export const SiteRoomSeedSchema = z
  .object({
    authorityPolicy: RoomAuthorityPolicySchema,
    actorId: IdentifierSchema,
    occurredAt: TimestampSchema,
    world: SiteWorldSchema,
    plan: ShiftPlanSchema,
  })
  .strict();

export const SiteRoomStateSchema = z
  .object({
    version: z.literal(2),
    authorityPolicy: RoomAuthorityPolicySchema,
    siteDigest: DigestSchema,
    worldHistory: boundedArray(WorldRevisionRecordSchema, 2_000).min(1),
    planHistory: boundedArray(PlanRevisionRecordSchema, 2_000).min(1),
    proposalHistory: boundedArray(ProposalRecordSchema, 2_000),
    rehearsalHistory: boundedArray(RehearsalArtifactSchema, 5_000),
    robustnessHistory: boundedArray(RobustnessArtifactSchema, 2_000),
    fieldQuestions: boundedArray(FieldQuestionSchema, 2_000),
    reviewRequests: boundedArray(ReviewRequestSchema, 2_000),
    approvals: boundedArray(PlanApprovalSchema, 2_000),
    briefings: boundedArray(ShiftBriefingSchema, 2_000),
    activity: boundedArray(RoomActivitySchema, 20_000).min(1),
  })
  .strict();

export const CreateProposalCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
    proposalId: IdentifierSchema,
    title: boundedText(160),
    plan: z
      .object({
        id: IdentifierSchema,
        title: boundedText(160),
        routeCompositions: boundedArray(RouteCompositionInputSchema, 64).default([]),
        movements: boundedArray(TruckMovementPlanSchema, 512).min(1),
      })
      .strict(),
    rationale: boundedArray(boundedText(500), 32),
    affectedObjectIds: boundedArray(IdentifierSchema, 256),
    uncertainties: boundedArray(ProposalUncertaintySchema, 64),
  })
  .strict();

export const RunRehearsalCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
    target: z.enum(["baseline", "candidate"]),
  })
  .strict();

export const RunRobustnessCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
    profile: z.literal("operational-v1"),
  })
  .strict();

export const ApplyHumanWorldEventCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
    eventId: IdentifierSchema,
    summary: boundedText(300),
    changes: boundedArray(WorldChangeSchema, 16).min(1),
  })
  .strict();

export const AskFieldQuestionCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
    questionKind: z.enum(["ground_condition", "gate_availability"]),
    targetId: IdentifierSchema,
    question: boundedText(500),
  })
  .strict();

export const AnswerFieldQuestionCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
    questionId: IdentifierSchema,
    answer: FieldQuestionAnswerSchema,
  })
  .strict();

export const RequestReviewCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
    note: optionalNote,
  })
  .strict();

export const ApprovePlanCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
    requestId: IdentifierSchema,
    note: optionalNote,
  })
  .strict();

export const GenerateBriefingCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
  })
  .strict();

export const UndoCommandSchema = z
  .object({
    actorId: IdentifierSchema,
    expectedWorldRevision: RevisionSchema,
    expectedPlanRevision: RevisionSchema,
    occurredAt: TimestampSchema,
    targetActivityId: IdentifierSchema,
    reason: boundedText(300),
  })
  .strict();
