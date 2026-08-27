export type SiteCoordinate = readonly [x: number, z: number];

export type SiteViewMode = "live" | "baseline" | "proposal" | "compare";

export type SiteObjectKind =
  | "barrier"
  | "conflict"
  | "constraint"
  | "crane"
  | "crew"
  | "gate"
  | "ground-region"
  | "note"
  | "route"
  | "staging-zone"
  | "structure"
  | "truck"
  | "uncertainty";

export interface SiteBoundary {
  id: string;
  label: string;
  points: readonly SiteCoordinate[];
  center: SiteCoordinate;
  size: SiteCoordinate;
}

export interface SiteFocusRequest {
  /** A changing id replays camera choreography even when the target is unchanged. */
  id: string;
  targetId?: string;
  lookAt?: SiteCoordinate;
  cameraPosition?: readonly [x: number, y: number, z: number];
  zoom?: number;
}

export interface SiteGate {
  id: string;
  label: string;
  position: SiteCoordinate;
  width: number;
  rotation?: number;
  status: "open" | "closed" | "restricted";
  locked?: boolean;
}

export interface SiteZone {
  id: string;
  label: string;
  center: SiteCoordinate;
  size: SiteCoordinate;
  polygon: readonly SiteCoordinate[];
  kind:
    | "pour"
    | "staging"
    | "washout"
    | "emergency-access"
    | "existing-structure"
    | "public-sidewalk"
    | "site-boundary"
    | "welfare"
    | "restricted";
  rotation?: number;
  locked?: boolean;
  height?: number;
  heightMetres?: number;
}

export type SiteGroundCondition =
  "paved" | "compacted" | "firm" | "gravel" | "soft" | "waterlogged" | "unstable";

export interface SiteGroundRegion {
  id: string;
  label: string;
  center: SiteCoordinate;
  size: SiteCoordinate;
  polygon: readonly SiteCoordinate[];
  condition: SiteGroundCondition;
  vehicleAccess: "open" | "closed";
  locked: boolean;
}

export interface SiteRoute {
  id: string;
  label: string;
  points: readonly SiteCoordinate[];
  kind: "truck" | "crew" | "emergency";
  layer: "live" | "baseline" | "proposal";
  startMinute?: number;
  endMinute?: number;
  reversingSegments?: readonly number[];
  affected?: boolean;
}

export interface SiteBarrier {
  id: string;
  label: string;
  position: SiteCoordinate;
  path: readonly SiteCoordinate[];
  clearance: number;
  clearanceMetres: number;
  rotation?: number;
  length?: number;
  locked?: boolean;
}

export interface SiteVehicle {
  id: string;
  label: string;
  kind: "concrete-truck" | "pump-truck" | "support-vehicle";
  routeId?: string;
  position?: SiteCoordinate;
  heading?: number;
  startMinute?: number;
  endMinute?: number;
  state?: "approaching" | "queued" | "unloading" | "departing" | "held";
  affected?: boolean;
}

export interface SiteCrew {
  id: string;
  label: string;
  position: SiteCoordinate;
  heading?: number;
  routeId?: string;
  startMinute?: number;
  endMinute?: number;
  headcount?: number;
  affected?: boolean;
}

export interface SiteCrane {
  id: string;
  label: string;
  position: SiteCoordinate;
  exclusionRadius: number;
  exclusionRadiusMetres: number;
  locked?: boolean;
}

export type SiteHazardKind =
  | "gate_blocked"
  | "barrier_conflict"
  | "emergency_access_blockage"
  | "public_sidewalk_blockage"
  | "no_truck_area_violation"
  | "worker_vehicle_proximity"
  | "vehicle_vehicle_proximity"
  | "crane_zone_violation";

export interface SiteConflict {
  id: string;
  label: string;
  hazardKind: SiteHazardKind;
  position: SiteCoordinate;
  severity: "warning" | "critical";
  startMinute: number;
  endMinute: number;
  involvedObjectIds: readonly string[];
  /** Raw, persisted simulator intervals grouped into this semantic hazard episode. */
  rawEventIds: readonly string[];
  peakEventId: string;
  eventCount: number;
  exposureSeconds: number;
  spanSeconds: number;
  layer: "live" | "baseline" | "proposal";
  resolvedInProposal?: boolean;
}

export interface SiteConstraint {
  id: string;
  label: string;
  targetId: string;
  position: SiteCoordinate;
  kind: "gate-closed" | "sidewalk-open" | "barrier-locked" | "no-access" | "ground-condition";
  locked: true;
}

export interface SiteNote {
  id: string;
  label: string;
  position: SiteCoordinate;
  tone?: "field" | "caution" | "decision";
  locked?: boolean;
}

export interface SiteUncertainty {
  id: string;
  targetId: string;
  label: string;
  position: SiteCoordinate;
  confidence: number;
}

export interface SiteTimeline {
  startMinute: number;
  endMinute: number;
  currentMinute: number;
  label?: string;
}

export interface SiteMetricSummary {
  /** Semantic hazard episodes shown in the primary product UI. */
  conflicts: number;
  /** Raw simulator intervals retained for forensic inspection. */
  rawConflictEvents: number;
  blockageMinutes: number;
  reversingCount: number;
  queueMinutes: number;
  minimumWorkerVehicleDistance: number | null;
  craneZoneViolations: number;
  averageTruckTurnaroundMinutes: number;
}

/**
 * Presentation boundary for the spatial workspace. Keep calculation and room
 * authority upstream; this model is a read-only projection of canonical state.
 */
export interface SpatialSiteModel {
  siteId: string;
  siteName: string;
  operationLabel: string;
  worldRevision: number;
  planRevision?: number;
  statusLabel: string;
  boundary: SiteBoundary;
  gates: readonly SiteGate[];
  zones: readonly SiteZone[];
  groundRegions: readonly SiteGroundRegion[];
  routes: readonly SiteRoute[];
  barriers: readonly SiteBarrier[];
  vehicles: readonly SiteVehicle[];
  crews: readonly SiteCrew[];
  crane: SiteCrane;
  conflicts: readonly SiteConflict[];
  constraints: readonly SiteConstraint[];
  notes: readonly SiteNote[];
  uncertainties: readonly SiteUncertainty[];
  metrics?: SiteMetricSummary;
}

export interface SiteObjectSelection {
  id: string;
  kind: SiteObjectKind;
  label: string;
}

export interface SpatialWorkspaceProps {
  scene: SpatialSiteModel;
  timeline: SiteTimeline;
  viewMode: SiteViewMode;
  /** True only when the room has persisted calculated evidence for the current candidate. */
  candidateRehearsalPresent?: boolean | undefined;
  selectedObjectId?: string | undefined;
  focusRequest?: SiteFocusRequest | undefined;
  isPlaying?: boolean | undefined;
  className?: string | undefined;
  /** Product shells provide their own synchronized timeline and comparison controls. */
  embedded?: boolean | undefined;
  notePlacementEnabled?: boolean | undefined;
  onTimelineChange?: ((minute: number) => void) | undefined;
  onPlaybackToggle?: (() => void) | undefined;
  onViewModeChange?: ((mode: SiteViewMode) => void) | undefined;
  onSelectObject?: ((selection: SiteObjectSelection) => void) | undefined;
  onPlaceNote?: ((position: SiteCoordinate) => void) | undefined;
}
