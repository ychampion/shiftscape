import {
  polygonCentroid,
  type LockedConstraint,
  type PlanProposal,
  type PointMm,
  type ShiftPlan,
  type SimulationEvent,
  type SimulationReport,
  type SiteRoute as CanonicalSiteRoute,
  type SiteWorld,
  type TruckMovementPlan,
} from "../../spatial/index.js";

import type {
  SiteBarrier,
  SiteConflict,
  SiteConstraint,
  SiteCoordinate,
  SiteCrew,
  SiteGate,
  SiteMetricSummary,
  SiteNote,
  SiteRoute,
  SiteTimeline,
  SiteUncertainty,
  SiteVehicle,
  SiteZone,
  SpatialSiteModel,
} from "./spatial-workspace.types";

const SCENE_METRES_SCALE = 0.5;

export interface SpatialProjectionInput {
  world: SiteWorld;
  baselinePlan: ShiftPlan;
  currentSecond: number;
  livePlan?: ShiftPlan | undefined;
  proposal?: PlanProposal | undefined;
  baselineReport?: SimulationReport | undefined;
  proposalReport?: SimulationReport | undefined;
  activeReport?: SimulationReport | undefined;
  shiftStartMinuteOfDay?: number | undefined;
  statusLabel?: string | undefined;
}

export interface SpatialProjection {
  scene: SpatialSiteModel;
  timeline: SiteTimeline;
}

interface SiteProjectionFrame {
  centreMm: PointMm;
}

function projectionFrame(world: SiteWorld): SiteProjectionFrame {
  return { centreMm: polygonCentroid(world.bounds) };
}

export function sitePointToScene(point: PointMm, world: SiteWorld): SiteCoordinate {
  const frame = projectionFrame(world);
  return [
    ((point.x - frame.centreMm.x) / 1_000) * SCENE_METRES_SCALE,
    ((point.z - frame.centreMm.z) / 1_000) * SCENE_METRES_SCALE,
  ];
}

export function scenePointToSiteMm(point: SiteCoordinate, world: SiteWorld): PointMm {
  const frame = projectionFrame(world);
  return {
    x: Math.round(frame.centreMm.x + (point[0] / SCENE_METRES_SCALE) * 1_000),
    z: Math.round(frame.centreMm.z + (point[1] / SCENE_METRES_SCALE) * 1_000),
  };
}

function secondsToMinute(second: number, shiftStartMinuteOfDay: number): number {
  return shiftStartMinuteOfDay + second / 60;
}

function routeIds(plan: ShiftPlan): Set<string> {
  return new Set(plan.movements.map((movement) => movement.routeId));
}

function projectedRoute(
  route: CanonicalSiteRoute,
  world: SiteWorld,
  layer: SiteRoute["layer"],
  affected: boolean,
): SiteRoute {
  return {
    id: route.id,
    label: route.name,
    points: route.points.map((point) => sitePointToScene(point, world)),
    kind: "truck",
    layer,
    reversingSegments: route.reverseSegmentIndexes,
    affected,
  };
}

function projectPlanRoutes(
  world: SiteWorld,
  plan: ShiftPlan,
  layer: SiteRoute["layer"],
  affectedObjectIds: ReadonlySet<string>,
): SiteRoute[] {
  const included = routeIds(plan);
  return world.routes
    .filter((route) => included.has(route.id))
    .map((route) => projectedRoute(route, world, layer, affectedObjectIds.has(route.id)));
}

function bounds(points: readonly SiteCoordinate[]): {
  center: SiteCoordinate;
  size: SiteCoordinate;
} {
  const xs = points.map(([x]) => x);
  const zs = points.map(([, z]) => z);
  const minimumX = Math.min(...xs);
  const maximumX = Math.max(...xs);
  const minimumZ = Math.min(...zs);
  const maximumZ = Math.max(...zs);
  return {
    center: [(minimumX + maximumX) / 2, (minimumZ + maximumZ) / 2],
    size: [Math.max(0.4, maximumX - minimumX), Math.max(0.4, maximumZ - minimumZ)],
  };
}

function projectZones(world: SiteWorld): SiteZone[] {
  return world.zones.map((zone) => {
    const polygon = zone.polygon.points.map((point) => sitePointToScene(point, world));
    const extent = bounds(polygon);
    const locked = world.lockedConstraints.some(
      (constraint) => constraint.kind === "zone_access" && constraint.zoneId === zone.id,
    );
    const kind: SiteZone["kind"] =
      zone.kind === "emergency_access"
        ? "emergency-access"
        : zone.kind === "public_sidewalk"
          ? "public-sidewalk"
          : zone.kind === "site_boundary"
            ? "site-boundary"
            : zone.kind === "no_truck"
              ? "restricted"
              : zone.kind;
    return {
      id: zone.id,
      label: zone.name,
      center: extent.center,
      size: extent.size,
      kind,
      locked,
    };
  });
}

function projectGates(world: SiteWorld): SiteGate[] {
  const frame = projectionFrame(world);
  return world.gates.map((gate) => ({
    id: gate.id,
    label: gate.name,
    position: sitePointToScene(gate.position, world),
    rotation:
      Math.abs(gate.position.x - frame.centreMm.x) > Math.abs(gate.position.z - frame.centreMm.z)
        ? Math.PI / 2
        : 0,
    status: gate.state,
    locked: world.lockedConstraints.some(
      (constraint) => constraint.kind === "gate_state" && constraint.gateId === gate.id,
    ),
  }));
}

function projectBarriers(world: SiteWorld): SiteBarrier[] {
  return world.barriers.map((barrier) => {
    const start = barrier.path.points[0] ?? { x: 0, z: 0 };
    const end = barrier.path.points.at(-1) ?? start;
    const projectedStart = sitePointToScene(start, world);
    const projectedEnd = sitePointToScene(end, world);
    return {
      id: barrier.id,
      label: barrier.name,
      position: [
        (projectedStart[0] + projectedEnd[0]) / 2,
        (projectedStart[1] + projectedEnd[1]) / 2,
      ],
      rotation: Math.atan2(
        projectedEnd[0] - projectedStart[0],
        projectedEnd[1] - projectedStart[1],
      ),
      length: Math.hypot(projectedEnd[0] - projectedStart[0], projectedEnd[1] - projectedStart[1]),
      locked: world.lockedConstraints.some(
        (constraint) =>
          constraint.kind === "barrier_position" && constraint.barrierId === barrier.id,
      ),
    };
  });
}

function constraintPosition(constraint: LockedConstraint, world: SiteWorld): SiteCoordinate {
  if (constraint.kind === "gate_state") {
    const gate = world.gates.find((item) => item.id === constraint.gateId);
    return gate ? sitePointToScene(gate.position, world) : [0, 0];
  }
  if (constraint.kind === "zone_access") {
    const zone = world.zones.find((item) => item.id === constraint.zoneId);
    return zone ? sitePointToScene(polygonCentroid(zone.polygon), world) : [0, 0];
  }
  if (constraint.kind === "barrier_position") {
    const point = constraint.requiredPath.points[0];
    return point ? sitePointToScene(point, world) : [0, 0];
  }
  return sitePointToScene(polygonCentroid(constraint.area), world);
}

function projectConstraints(world: SiteWorld): SiteConstraint[] {
  return world.lockedConstraints.map((constraint) => {
    if (constraint.kind === "gate_state") {
      const gate = world.gates.find((item) => item.id === constraint.gateId);
      return {
        id: constraint.id,
        label: `${gate?.name ?? constraint.gateId} must remain ${constraint.requiredState}`,
        targetId: constraint.gateId,
        position: constraintPosition(constraint, world),
        kind: "gate-closed",
        locked: true,
      };
    }
    if (constraint.kind === "zone_access") {
      const zone = world.zones.find((item) => item.id === constraint.zoneId);
      return {
        id: constraint.id,
        label: `${zone?.name ?? constraint.zoneId} remains ${constraint.requiredAccess}`,
        targetId: constraint.zoneId,
        position: constraintPosition(constraint, world),
        kind: constraint.prohibitedFor === "vehicles" ? "sidewalk-open" : "no-access",
        locked: true,
      };
    }
    if (constraint.kind === "barrier_position") {
      const barrier = world.barriers.find((item) => item.id === constraint.barrierId);
      return {
        id: constraint.id,
        label: `${barrier?.name ?? constraint.barrierId} position locked`,
        targetId: constraint.barrierId,
        position: constraintPosition(constraint, world),
        kind: "barrier-locked",
        locked: true,
      };
    }
    return {
      id: constraint.id,
      label: constraint.reason,
      targetId: constraint.area.id,
      position: constraintPosition(constraint, world),
      kind: "no-access",
      locked: true,
    };
  });
}

function projectCrewRoutes(world: SiteWorld, shiftStartMinuteOfDay: number): SiteRoute[] {
  return world.crews.map((crew) => ({
    id: crew.path.id,
    label: crew.name,
    points: crew.path.points.map((point) => sitePointToScene(point, world)),
    kind: "crew",
    layer: "live",
    startMinute: secondsToMinute(crew.activeWindows[0]?.startSecond ?? 0, shiftStartMinuteOfDay),
    endMinute: secondsToMinute(crew.activeWindows.at(-1)?.endSecond ?? 0, shiftStartMinuteOfDay),
    affected: false,
  }));
}

function projectCrews(world: SiteWorld, shiftStartMinuteOfDay: number): SiteCrew[] {
  return world.crews.map((crew) => ({
    id: crew.crewId,
    label: crew.name,
    position: sitePointToScene(crew.path.points[0] ?? { x: 0, z: 0 }, world),
    routeId: crew.path.id,
    startMinute: secondsToMinute(crew.activeWindows[0]?.startSecond ?? 0, shiftStartMinuteOfDay),
    endMinute: secondsToMinute(crew.activeWindows.at(-1)?.endSecond ?? 0, shiftStartMinuteOfDay),
    headcount: crew.memberCount,
    affected: false,
  }));
}

function movementState(
  movement: TruckMovementPlan,
  currentSecond: number,
  report: SimulationReport | undefined,
): NonNullable<SiteVehicle["state"]> {
  const run = report?.truckRuns.find((item) => item.movementId === movement.id);
  if (currentSecond < movement.scheduledArrivalSecond) return "approaching";
  if (run?.actualEntrySecond === null || (run && currentSecond < run.actualEntrySecond))
    return "queued";
  if (
    run?.completedSecond !== null &&
    run?.completedSecond !== undefined &&
    currentSecond >= run.completedSecond
  ) {
    return "departing";
  }
  return "unloading";
}

function projectVehicles(
  world: SiteWorld,
  plan: ShiftPlan,
  shiftStartMinuteOfDay: number,
  currentSecond: number,
  report: SimulationReport | undefined,
  affectedObjectIds: ReadonlySet<string>,
): SiteVehicle[] {
  return plan.movements.map((movement) => {
    const truck = world.trucks.find((item) => item.id === movement.truckId);
    const run = report?.truckRuns.find((item) => item.movementId === movement.id);
    return {
      id: movement.truckId,
      label: truck?.label ?? movement.truckId,
      kind: "concrete-truck",
      routeId: movement.routeId,
      startMinute: secondsToMinute(
        run?.actualEntrySecond ?? movement.scheduledArrivalSecond,
        shiftStartMinuteOfDay,
      ),
      endMinute: secondsToMinute(
        run?.completedSecond ??
          movement.scheduledArrivalSecond + movement.serviceDwellSeconds + 180,
        shiftStartMinuteOfDay,
      ),
      state: movementState(movement, currentSecond, report),
      affected: affectedObjectIds.has(movement.truckId) || affectedObjectIds.has(movement.routeId),
    };
  });
}

function sameConflict(
  baselineEvent: SimulationEvent,
  proposalReport: SimulationReport | undefined,
): boolean {
  return Boolean(
    proposalReport?.events.some(
      (candidate) =>
        candidate.kind === baselineEvent.kind &&
        candidate.entityIds.some((id) => baselineEvent.entityIds.includes(id)),
    ),
  );
}

function projectConflicts(
  world: SiteWorld,
  report: SimulationReport | undefined,
  proposalReport: SimulationReport | undefined,
  shiftStartMinuteOfDay: number,
): SiteConflict[] {
  return (report?.events ?? []).map((event) => ({
    id: event.id,
    label: event.message,
    position: sitePointToScene(event.focus, world),
    severity: event.severity,
    startMinute: secondsToMinute(event.startSecond, shiftStartMinuteOfDay),
    endMinute: secondsToMinute(event.endSecond, shiftStartMinuteOfDay),
    involvedObjectIds: event.entityIds,
    resolvedInProposal: !sameConflict(event, proposalReport),
  }));
}

function projectMetrics(report: SimulationReport | undefined): SiteMetricSummary | undefined {
  if (!report) return undefined;
  return {
    conflicts: report.metrics.conflictCount,
    blockageMinutes: report.metrics.blockageDurationSeconds / 60,
    reversingCount: report.metrics.reversingCount,
    queueMinutes: report.metrics.totalQueueSeconds / 60,
    minimumWorkerVehicleDistance: (report.metrics.minimumWorkerVehicleClearanceMm ?? 0) / 1_000,
    craneZoneViolations: report.metrics.craneZoneViolations,
    averageTruckTurnaroundMinutes: report.metrics.averageTruckTurnaroundSeconds / 60,
  };
}

function projectNotes(world: SiteWorld): SiteNote[] {
  return world.notes.map((note) => ({
    id: note.id,
    label: note.text,
    position: sitePointToScene(note.position, world),
    tone: note.severity === "info" ? "field" : "caution",
    locked: true,
  }));
}

function projectUncertainties(
  world: SiteWorld,
  proposal: PlanProposal | undefined,
): SiteUncertainty[] {
  return (proposal?.uncertainties ?? []).map((uncertainty) => ({
    id: uncertainty.id,
    label: uncertainty.message,
    position: sitePointToScene(uncertainty.position, world),
    confidence:
      uncertainty.confidence === "high" ? 0.9 : uncertainty.confidence === "medium" ? 0.68 : 0.4,
  }));
}

export function projectSpatialWorkspace(input: SpatialProjectionInput): SpatialProjection {
  const shiftStartMinuteOfDay = input.shiftStartMinuteOfDay ?? 5 * 60 + 30;
  const livePlan = input.livePlan ?? input.baselinePlan;
  const affectedObjectIds = new Set(input.proposal?.affectedObjectIds ?? []);
  const routes = [
    ...projectPlanRoutes(input.world, input.baselinePlan, "baseline", affectedObjectIds),
    ...(input.proposal
      ? projectPlanRoutes(input.world, input.proposal.plan, "proposal", affectedObjectIds)
      : []),
    ...projectPlanRoutes(input.world, livePlan, "live", affectedObjectIds),
    ...projectCrewRoutes(input.world, shiftStartMinuteOfDay),
  ];
  const activeReport = input.activeReport ?? input.baselineReport;
  const metrics = projectMetrics(activeReport);

  return {
    scene: {
      siteId: input.world.id,
      siteName: input.world.name,
      operationLabel: livePlan.title,
      worldRevision: input.world.revision,
      planRevision: livePlan.revision,
      statusLabel: input.statusLabel ?? "Live site connected",
      gates: projectGates(input.world),
      zones: projectZones(input.world),
      routes,
      barriers: projectBarriers(input.world),
      vehicles: projectVehicles(
        input.world,
        livePlan,
        shiftStartMinuteOfDay,
        input.currentSecond,
        activeReport,
        affectedObjectIds,
      ),
      crews: projectCrews(input.world, shiftStartMinuteOfDay),
      crane: {
        id: input.world.crane.id,
        label: input.world.crane.name,
        position: sitePointToScene(input.world.crane.centre, input.world),
        exclusionRadius: (input.world.crane.exclusionRadiusMm / 1_000) * SCENE_METRES_SCALE,
        locked: false,
      },
      conflicts: projectConflicts(
        input.world,
        input.baselineReport ?? activeReport,
        input.proposalReport,
        shiftStartMinuteOfDay,
      ),
      constraints: projectConstraints(input.world),
      notes: projectNotes(input.world),
      uncertainties: projectUncertainties(input.world, input.proposal),
      ...(metrics ? { metrics } : {}),
    },
    timeline: {
      startMinute: shiftStartMinuteOfDay,
      endMinute: secondsToMinute(input.world.settings.horizonSeconds, shiftStartMinuteOfDay),
      currentMinute: secondsToMinute(input.currentSecond, shiftStartMinuteOfDay),
      label: "Tomorrow's concrete-pour rehearsal",
    },
  };
}
