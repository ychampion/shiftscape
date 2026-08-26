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
  readonly nominalSpeedMmPerSecond: Millimetres;
  /** Segment indexes whose traversal requires a reversing manoeuvre. */
  readonly reverseSegmentIndexes: readonly number[];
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

export type LockedConstraint =
  GateStateConstraint | ZoneAccessConstraint | BarrierPositionConstraint | NoTruckAreaConstraint;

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
  readonly routes: readonly SiteRoute[];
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

export interface ShiftPlan {
  readonly id: string;
  readonly title: string;
  readonly revision: PlanRevision;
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
