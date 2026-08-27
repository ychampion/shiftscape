/**
 * Canonical, serialisable contracts for Shiftscape's site rehearsal engine.
 *
 * All spatial coordinates are integer millimetres in a right-handed X/Z site
 * plane. All temporal values are integer seconds from the shift start. The
 * simulator advances in a fixed one-second step.
 */

export type Millimetres = number;
export type Seconds = number;
export type CubicYards = number;
export type WorldRevision = number;
export type PlanRevision = number;

export interface PointMm {
  readonly x: Millimetres;
  readonly z: Millimetres;
}

export interface PolylineMm {
  readonly id: string;
  readonly points: readonly PointMm[];
}

export interface PolygonMm {
  readonly id: string;
  readonly points: readonly PointMm[];
}

export type SiteZoneKind =
  | "site_boundary"
  | "staging"
  | "pour"
  | "public_sidewalk"
  | "emergency_access"
  | "existing_structure"
  | "no_truck"
  | "welfare";

export interface SiteZone {
  readonly id: string;
  readonly name: string;
  readonly kind: SiteZoneKind;
  readonly polygon: PolygonMm;
  readonly access: "open" | "closed";
  /** Required for existing structures; omitted for ground-plane operational zones. */
  readonly heightMm?: Millimetres;
}

export interface SiteGate {
  readonly id: string;
  readonly name: string;
  readonly position: PointMm;
  readonly widthMm: Millimetres;
  readonly state: "open" | "closed";
  readonly entryHeadwaySeconds: Seconds;
}

export interface SiteRoute extends PolylineMm {
  readonly name: string;
  readonly entryGateId: string;
  readonly exitGateId: string;
  readonly nominalSpeedMmPerSecond: Millimetres;
  /** Segment indexes whose traversal requires a reversing manoeuvre. */
  readonly reverseSegmentIndexes: readonly number[];
}

export type MovementGraphNodeKind = "gate" | "junction" | "service";

/** A canonical, server-owned point in the site movement graph. */
export interface MovementGraphNode {
  readonly id: string;
  readonly name: string;
  readonly kind: MovementGraphNodeKind;
  readonly point: PointMm;
  /** Required only for gate nodes and resolved against SiteWorld.gates. */
  readonly gateId?: string;
}

/** A directed, server-owned corridor between two canonical graph nodes. */
export interface MovementGraphEdge {
  readonly id: string;
  readonly name: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  /** Intermediate geometry; endpoints always come from the referenced nodes. */
  readonly controlPoints: readonly PointMm[];
  readonly widthMm: Millimetres;
  readonly nominalSpeedMmPerSecond: Millimetres;
  readonly traversal: "forward" | "reverse";
}

export type GroundCondition =
  "paved" | "compacted" | "firm" | "gravel" | "soft" | "waterlogged" | "unstable";

/** A bounded server-owned ground classification used during route compilation. */
export interface GroundRegion {
  readonly id: string;
  readonly name: string;
  readonly polygon: PolygonMm;
  readonly condition: GroundCondition;
  readonly vehicleAccess: "open" | "closed";
}

export interface MovementGraph {
  readonly id: string;
  readonly nodes: readonly MovementGraphNode[];
  readonly edges: readonly MovementGraphEdge[];
  readonly groundRegions: readonly GroundRegion[];
  /** Maximum change in heading accepted at any internal route vertex. */
  readonly maximumTurnAngleDegrees: number;
}

/**
 * A candidate route compiled from the canonical graph. Geometry and movement
 * metadata are derived by the server; agent-facing inputs contain no points.
 */
export interface CompiledSiteRoute extends SiteRoute {
  readonly edgeIds: readonly string[];
  readonly serviceAtDistanceMm: Millimetres;
}

/** The complete, coordinate-free input accepted by the pure route compiler. */
export interface RouteCompositionInput {
  readonly id: string;
  readonly name: string;
  readonly edgeIds: readonly string[];
}

export interface SiteBarrier {
  readonly id: string;
  readonly name: string;
  readonly path: PolylineMm;
  readonly clearanceMm: Millimetres;
  readonly movable: boolean;
}

export interface CraneEnvelope {
  readonly id: string;
  readonly name: string;
  readonly centre: PointMm;
  readonly exclusionRadiusMm: Millimetres;
}

export interface ActiveWindow {
  readonly startSecond: Seconds;
  readonly endSecond: Seconds;
}

export interface CrewPath {
  readonly id: string;
  readonly crewId: string;
  readonly name: string;
  readonly path: PolylineMm;
  readonly activeWindows: readonly ActiveWindow[];
  readonly walkingSpeedMmPerSecond: Millimetres;
  readonly memberCount: number;
}

export interface ConcreteTruck {
  readonly id: string;
  readonly label: string;
  /** Integer ready-mix payload in cubic yards. */
  readonly capacityCubicYards: CubicYards;
  readonly arrivalWindow: ActiveWindow;
}

export interface ConcretePourRequirement {
  readonly zoneId: string;
  /** Integer design volume in cubic yards. */
  readonly requiredVolumeCubicYards: CubicYards;
  /** Server-owned production assumption used to derive every unload duration. */
  readonly plannedPumpRateCubicYardsPerHour: CubicYards;
  /** Riverside has one discharge point; only one mixer may unload at a time. */
  readonly dischargeCapacity: 1;
}

export interface SpatialNote {
  readonly id: string;
  readonly text: string;
  readonly position: PointMm;
  readonly severity: "info" | "caution" | "stop";
  readonly sourceEventId: string;
}

export interface GateStateConstraint {
  readonly id: string;
  readonly kind: "gate_state";
  readonly sourceEventId: string;
  readonly gateId: string;
  readonly requiredState: "open" | "closed";
  readonly locked: true;
}

export interface ZoneAccessConstraint {
  readonly id: string;
  readonly kind: "zone_access";
  readonly sourceEventId: string;
  readonly zoneId: string;
  readonly requiredAccess: "open" | "closed";
  readonly prohibitedFor: "vehicles" | "workers" | "all";
  readonly locked: true;
}

export interface BarrierPositionConstraint {
  readonly id: string;
  readonly kind: "barrier_position";
  readonly sourceEventId: string;
  readonly barrierId: string;
  readonly requiredPath: PolylineMm;
  readonly locked: true;
}

export interface NoTruckAreaConstraint {
  readonly id: string;
  readonly kind: "no_truck_area";
  readonly sourceEventId: string;
  readonly area: PolygonMm;
  readonly reason: string;
  readonly locked: true;
}

export interface GroundConditionConstraint {
  readonly id: string;
  readonly kind: "ground_condition";
  readonly sourceEventId: string;
  readonly groundRegionId: string;
  readonly requiredCondition: GroundCondition;
  readonly requiredVehicleAccess: "open" | "closed";
  readonly locked: true;
}

export type LockedConstraint =
  | GateStateConstraint
  | ZoneAccessConstraint
  | BarrierPositionConstraint
  | NoTruckAreaConstraint
  | GroundConditionConstraint;

export interface SiteSimulationSettings {
  readonly timeStepSeconds: 1;
  readonly horizonSeconds: Seconds;
  readonly truckRadiusMm: Millimetres;
  readonly workerVehicleClearanceMm: Millimetres;
  readonly vehicleVehicleClearanceMm: Millimetres;
}

export interface SiteWorld {
  readonly id: string;
  readonly name: string;
  readonly revision: WorldRevision;
  readonly planRevision: PlanRevision;
  readonly bounds: PolygonMm;
  readonly gates: readonly SiteGate[];
  /** Issued/baseline routes only; candidate routes belong to ShiftPlan. */
  readonly routes: readonly SiteRoute[];
  readonly movementGraph: MovementGraph;
  readonly zones: readonly SiteZone[];
  readonly barriers: readonly SiteBarrier[];
  readonly crane: CraneEnvelope;
  readonly crews: readonly CrewPath[];
  readonly trucks: readonly ConcreteTruck[];
  readonly pourRequirement: ConcretePourRequirement;
  readonly lockedConstraints: readonly LockedConstraint[];
  readonly notes: readonly SpatialNote[];
  readonly settings: SiteSimulationSettings;
}

export interface TruckMovementPlan {
  readonly id: string;
  readonly truckId: string;
  readonly routeId: string;
  readonly scheduledArrivalSecond: Seconds;
  readonly serviceAtDistanceMm: Millimetres;
  /**
   * Persisted server-derived value. Agent-callable inputs never accept this
   * field and the simulator verifies it against the world pump rate.
   */
  readonly serviceDwellSeconds: Seconds;
}

/**
 * A server-issued operational rule that holds each mixer at its entry gate
 * until its derived pump slot can be reached without waiting on the live route.
 * A mixer that misses that slot waits only until its server-owned trajectory
 * clears the preceding on-site movements. The plan stores no caller-tunable
 * timing; the simulator derives release seconds from the world pump rate,
 * route travel, gate state, and geometric clearances.
 */
export interface PumpMeteredGateReleaseControl {
  readonly kind: "pump_metered";
  readonly holdAt: "entry_gate";
}

export interface ShiftPlan {
  readonly id: string;
  readonly title: string;
  readonly revision: PlanRevision;
  /** Server-compiled candidate routes used only by this immutable plan. */
  readonly composedRoutes: readonly CompiledSiteRoute[];
  /** Omitted on issued legacy plans; server-created candidates receive it. */
  readonly gateReleaseControl?: PumpMeteredGateReleaseControl;
  readonly movements: readonly TruckMovementPlan[];
}

export interface ProposalUncertainty {
  readonly id: string;
  readonly targetId: string;
  readonly message: string;
  readonly position: PointMm;
  readonly confidence: "low" | "medium" | "high";
}

export interface PlanProposal {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly baseWorldRevision: WorldRevision;
  readonly basePlanRevision: PlanRevision;
  readonly plan: ShiftPlan;
  readonly rationale: readonly string[];
  readonly affectedObjectIds: readonly string[];
  readonly uncertainties: readonly ProposalUncertainty[];
}

export type WorldChange =
  | {
      readonly kind: "set_gate_state";
      readonly constraintId: string;
      readonly gateId: string;
      readonly state: "open" | "closed";
    }
  | {
      readonly kind: "lock_zone_access";
      readonly constraintId: string;
      readonly zoneId: string;
      readonly access: "open" | "closed";
      readonly prohibitedFor: "vehicles" | "workers" | "all";
    }
  | {
      readonly kind: "move_barrier";
      readonly constraintId: string;
      readonly barrierId: string;
      readonly path: PolylineMm;
    }
  | {
      readonly kind: "add_no_truck_note";
      readonly constraintId: string;
      readonly noteId: string;
      readonly text: string;
      readonly position: PointMm;
      readonly area: PolygonMm;
    }
  | {
      readonly kind: "set_ground_condition";
      readonly constraintId: string;
      readonly groundRegionId: string;
      readonly condition: GroundCondition;
      readonly vehicleAccess: "open" | "closed";
    };

export interface WorldEvent {
  readonly id: string;
  readonly expectedWorldRevision: WorldRevision;
  readonly actorId: string;
  readonly occurredAt: string;
  readonly summary: string;
  readonly changes: readonly WorldChange[];
}

export interface AppliedWorldEvent {
  readonly event: WorldEvent;
  readonly beforeRevision: WorldRevision;
  readonly afterRevision: WorldRevision;
  /** Exact pre-event values used by the guarded undo path. */
  readonly beforeWorld: SiteWorld;
}

export type SimulationEventKind =
  | "gate_blocked"
  | "barrier_conflict"
  | "emergency_access_blockage"
  | "public_sidewalk_blockage"
  | "no_truck_area_violation"
  | "worker_vehicle_proximity"
  | "vehicle_vehicle_proximity"
  | "crane_zone_violation";

export interface SimulationEvent {
  readonly id: string;
  readonly kind: SimulationEventKind;
  readonly severity: "warning" | "critical";
  readonly startSecond: Seconds;
  readonly endSecond: Seconds;
  readonly durationSeconds: Seconds;
  readonly entityIds: readonly string[];
  readonly focus: PointMm;
  readonly message: string;
  readonly minimumClearanceMm?: Millimetres;
}

export interface TruckRunSummary {
  readonly movementId: string;
  readonly truckId: string;
  readonly routeId: string;
  readonly scheduledArrivalSecond: Seconds;
  readonly actualEntrySecond: Seconds | null;
  readonly serviceReadySecond: Seconds | null;
  readonly serviceStartSecond: Seconds | null;
  readonly serviceEndSecond: Seconds | null;
  readonly completedSecond: Seconds | null;
  readonly entryGateQueueSeconds: Seconds;
  readonly exitGateQueueSeconds: Seconds;
  readonly gateQueueSeconds: Seconds;
  readonly serviceQueueSeconds: Seconds;
  readonly queueSeconds: Seconds;
  readonly turnaroundSeconds: Seconds;
  readonly reversingCount: number;
  readonly deliveredVolumeCubicYards: CubicYards;
}

export interface SimulationMetrics {
  readonly conflictCount: number;
  readonly criticalConflictCount: number;
  readonly blockingConflictCount: number;
  readonly blockageDurationSeconds: Seconds;
  readonly emergencyAccessBlockageSeconds: Seconds;
  readonly publicSidewalkBlockageSeconds: Seconds;
  readonly reversingCount: number;
  readonly totalQueueSeconds: Seconds;
  readonly totalGateQueueSeconds: Seconds;
  readonly totalServiceQueueSeconds: Seconds;
  readonly averageQueueSeconds: Seconds;
  readonly maximumQueueLength: number;
  readonly maximumGateQueueLength: number;
  readonly maximumServiceQueueLength: number;
  readonly workerVehicleProximityEvents: number;
  readonly minimumWorkerVehicleClearanceMm: Millimetres | null;
  readonly craneZoneViolations: number;
  readonly craneZoneViolationSeconds: Seconds;
  readonly vehicleOverlapEvents: number;
  readonly minimumVehicleClearanceMm: Millimetres | null;
  readonly averageTruckTurnaroundSeconds: Seconds;
  readonly maximumTruckTurnaroundSeconds: Seconds;
  readonly pourIdleSeconds: Seconds;
  readonly firstUnloadStartSecond: Seconds | null;
  readonly lastUnloadCompleteSecond: Seconds | null;
  readonly completedTruckCount: number;
  readonly requiredConcreteVolumeCubicYards: CubicYards;
  readonly deliveredConcreteVolumeCubicYards: CubicYards;
  readonly remainingConcreteVolumeCubicYards: CubicYards;
  readonly concreteVolumeRequirementMet: boolean;
}

export interface SimulationReport {
  readonly status: "simulated";
  readonly worldRevision: WorldRevision;
  readonly planRevision: PlanRevision;
  readonly planId: string;
  readonly stepSeconds: 1;
  readonly events: readonly SimulationEvent[];
  readonly truckRuns: readonly TruckRunSummary[];
  readonly metrics: SimulationMetrics;
}

export interface ProposalFreshness {
  readonly fresh: boolean;
  readonly expectedWorldRevision: WorldRevision;
  readonly actualWorldRevision: WorldRevision;
  readonly expectedPlanRevision: PlanRevision;
  readonly actualPlanRevision: PlanRevision;
  readonly reasons: readonly string[];
}

export interface StaleProposalResult {
  readonly status: "stale";
  readonly proposalId: string;
  readonly freshness: ProposalFreshness;
}

export type ProposalRehearsalResult = SimulationReport | StaleProposalResult;
