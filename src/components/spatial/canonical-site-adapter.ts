import {
  distancePointToSegmentMm,
  pointAlongPolyline,
  polygonCentroid,
  polylineLengthMm,
  resolvePlanRoute,
  resolvePlanRoutes,
  type LockedConstraint,
  type PlanProposal,
  type PointMm,
  type ShiftPlan,
  type SimulationReport,
  type SiteRoute as CanonicalSiteRoute,
  type SiteWorld,
  type TruckMovementPlan,
  type TruckRunSummary,
} from "../../spatial/index.js";
import { groupHazardEpisodes, type HazardEpisode } from "../../spatial/hazard-episodes.js";

import type {
  SiteBarrier,
  SiteBoundary,
  SiteConflict,
  SiteConstraint,
  SiteCoordinate,
  SiteCrew,
  SiteGate,
  SiteGroundRegion,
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
  /** Evidence that belongs to the issued live plan, independent of the selected comparison view. */
  liveReport?: SimulationReport | undefined;
  /** Metrics selected by the current baseline/proposal/compare/live view. */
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
  return resolvePlanRoutes(world, plan)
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

function projectBoundary(world: SiteWorld): SiteBoundary {
  const points = world.bounds.points.map((point) => sitePointToScene(point, world));
  const extent = bounds(points);
  return {
    id: world.bounds.id,
    label: `${world.name} site extent`,
    points,
    center: extent.center,
    size: extent.size,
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
        : zone.kind === "existing_structure"
          ? "existing-structure"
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
      polygon,
      kind,
      locked,
      ...(zone.heightMm === undefined
        ? {}
        : {
            height: (zone.heightMm / 1_000) * SCENE_METRES_SCALE,
            heightMetres: zone.heightMm / 1_000,
          }),
    };
  });
}

function projectGroundRegions(world: SiteWorld): SiteGroundRegion[] {
  return world.movementGraph.groundRegions.map((region) => {
    const polygon = region.polygon.points.map((point) => sitePointToScene(point, world));
    const extent = bounds(polygon);
    const lockedConstraint = world.lockedConstraints.find(
      (
        constraint,
      ): constraint is Extract<LockedConstraint, { readonly kind: "ground_condition" }> =>
        constraint.kind === "ground_condition" && constraint.groundRegionId === region.id,
    );
    return {
      id: region.id,
      label: region.name,
      center: extent.center,
      size: extent.size,
      polygon,
      condition: lockedConstraint?.requiredCondition ?? region.condition,
      vehicleAccess: lockedConstraint?.requiredVehicleAccess ?? region.vehicleAccess,
      locked: lockedConstraint !== undefined,
    };
  });
}

function projectGates(world: SiteWorld): SiteGate[] {
  return world.gates.map((gate) => ({
    id: gate.id,
    label: gate.name,
    position: sitePointToScene(gate.position, world),
    width: (gate.widthMm / 1_000) * SCENE_METRES_SCALE,
    rotation: nearestBoundarySegmentRotation(gate.position, world),
    status: gate.state,
    locked: world.lockedConstraints.some(
      (constraint) => constraint.kind === "gate_state" && constraint.gateId === gate.id,
    ),
  }));
}

function nearestBoundarySegmentRotation(point: PointMm, world: SiteWorld): number {
  let nearestDistance = Number.POSITIVE_INFINITY;
  let rotation = 0;
  const points = world.bounds.points;
  for (let index = 0; index < points.length; index += 1) {
    const start = points[index];
    const end = points[(index + 1) % points.length];
    if (!start || !end) continue;
    const distance = distancePointToSegmentMm(point, start, end);
    if (distance >= nearestDistance) continue;
    nearestDistance = distance;
    rotation = Math.atan2(end.z - start.z, end.x - start.x);
  }
  return rotation;
}

function projectBarriers(world: SiteWorld): SiteBarrier[] {
  return world.barriers.map((barrier) => {
    const path = barrier.path.points.map((point) => sitePointToScene(point, world));
    const extent = bounds(path);
    const start = path[0] ?? ([0, 0] as const);
    const end = path.at(-1) ?? start;
    return {
      id: barrier.id,
      label: barrier.name,
      position: extent.center,
      path,
      clearance: (barrier.clearanceMm / 1_000) * SCENE_METRES_SCALE,
      clearanceMetres: barrier.clearanceMm / 1_000,
      rotation: Math.atan2(end[0] - start[0], end[1] - start[1]),
      length: Math.hypot(end[0] - start[0], end[1] - start[1]),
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
  if (constraint.kind === "ground_condition") {
    const region = world.movementGraph.groundRegions.find(
      (item) => item.id === constraint.groundRegionId,
    );
    return region ? sitePointToScene(polygonCentroid(region.polygon), world) : [0, 0];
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
    if (constraint.kind === "ground_condition") {
      const region = world.movementGraph.groundRegions.find(
        (item) => item.id === constraint.groundRegionId,
      );
      return {
        id: constraint.id,
        label: `${region?.name ?? constraint.groundRegionId} is ${constraint.requiredCondition}; truck access ${constraint.requiredVehicleAccess}`,
        targetId: constraint.groundRegionId,
        position: constraintPosition(constraint, world),
        kind: "ground-condition",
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

function projectCrews(
  world: SiteWorld,
  shiftStartMinuteOfDay: number,
  currentSecond: number,
): SiteCrew[] {
  return world.crews.map((crew) => {
    const length = polylineLengthMm(crew.path);
    const cycle = length * 2;
    const raw = cycle === 0 ? 0 : (currentSecond * crew.walkingSpeedMmPerSecond) % cycle;
    const distance = raw <= length ? raw : cycle - raw;
    const position = pointAlongPolyline(crew.path, Math.round(distance));
    const start = crew.path.points[position.segmentIndex] ?? position.point;
    const end = crew.path.points[position.segmentIndex + 1] ?? start;
    return {
      id: crew.crewId,
      label: crew.name,
      position: sitePointToScene(position.point, world),
      heading: Math.atan2(end.x - start.x, end.z - start.z),
      routeId: crew.path.id,
      startMinute: secondsToMinute(crew.activeWindows[0]?.startSecond ?? 0, shiftStartMinuteOfDay),
      endMinute: secondsToMinute(crew.activeWindows.at(-1)?.endSecond ?? 0, shiftStartMinuteOfDay),
      headcount: crew.memberCount,
      affected: false,
    };
  });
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
    run?.serviceReadySecond !== null &&
    run?.serviceReadySecond !== undefined &&
    currentSecond >= run.serviceReadySecond &&
    (run.serviceStartSecond === null || currentSecond < run.serviceStartSecond)
  ) {
    return "queued";
  }
  if (
    run?.serviceStartSecond !== null &&
    run?.serviceStartSecond !== undefined &&
    run.serviceEndSecond !== null &&
    currentSecond >= run.serviceStartSecond &&
    currentSecond <= run.serviceEndSecond
  ) {
    return "unloading";
  }
  if (
    run?.serviceEndSecond !== null &&
    run?.serviceEndSecond !== undefined &&
    currentSecond > run.serviceEndSecond
  ) {
    return "departing";
  }
  if (
    run?.completedSecond !== null &&
    run?.completedSecond !== undefined &&
    currentSecond >= run.completedSecond
  ) {
    return "departing";
  }
  return run ? "approaching" : "unloading";
}

function projectVehicles(
  world: SiteWorld,
  plan: ShiftPlan,
  shiftStartMinuteOfDay: number,
  currentSecond: number,
  report: SimulationReport | undefined,
  affectedObjectIds: ReadonlySet<string>,
): SiteVehicle[] {
  const routes = new Map(resolvePlanRoutes(world, plan).map((route) => [route.id, route]));
  const serviceQueue = (report?.truckRuns ?? [])
    .filter(
      (run) =>
        run.serviceReadySecond !== null &&
        currentSecond >= run.serviceReadySecond &&
        (run.serviceStartSecond === null || currentSecond < run.serviceStartSecond),
    )
    .sort(
      (left, right) =>
        (left.serviceReadySecond ?? 0) - (right.serviceReadySecond ?? 0) ||
        left.movementId.localeCompare(right.movementId),
    );
  const queueSpacingMm =
    world.settings.truckRadiusMm * 2 + world.settings.vehicleVehicleClearanceMm;
  return plan.movements.map((movement) => {
    const truck = world.trucks.find((item) => item.id === movement.truckId);
    const run = report?.truckRuns.find((item) => item.movementId === movement.id);
    const route = routes.get(movement.routeId);
    if (!route) throw new Error(`Unknown route ${movement.routeId}.`);
    const position = vehiclePositionAtSecond(
      route,
      movement,
      run,
      currentSecond,
      serviceQueue.findIndex((item) => item.movementId === movement.id),
      queueSpacingMm,
    );
    return {
      id: movement.truckId,
      label: truck?.label ?? movement.truckId,
      kind: "concrete-truck",
      routeId: movement.routeId,
      ...(position
        ? {
            position: sitePointToScene(position.point, world),
            heading: position.heading,
          }
        : {}),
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

function projectPumpVehicle(world: SiteWorld, plan: ShiftPlan): SiteVehicle | undefined {
  const movement = plan.movements[0];
  if (!movement) return undefined;
  const route = resolvePlanRoute(world, plan, movement.routeId);
  const pumpPosition = pointAlongPolyline(route, Math.max(0, movement.serviceAtDistanceMm - 6_000));
  const start = route.points[pumpPosition.segmentIndex] ?? pumpPosition.point;
  const end = route.points[pumpPosition.segmentIndex + 1] ?? start;
  return {
    id: "pump-east-wing",
    label: "East-wing concrete pump",
    kind: "pump-truck",
    routeId: route.id,
    position: sitePointToScene(pumpPosition.point, world),
    heading: Math.atan2(end.x - start.x, end.z - start.z),
    state: "unloading",
    affected: false,
  };
}

function vehiclePositionAtSecond(
  route: CanonicalSiteRoute,
  movement: TruckMovementPlan,
  run: TruckRunSummary | undefined,
  currentSecond: number,
  serviceQueueIndex: number,
  queueSpacingMm: number,
): { point: PointMm; heading: number } | undefined {
  if (currentSecond < movement.scheduledArrivalSecond) return undefined;
  const actualEntrySecond = run?.actualEntrySecond;
  const entrySecond = actualEntrySecond ?? movement.scheduledArrivalSecond;
  const elapsed = Math.max(0, currentSecond - entrySecond);
  let distance: number;
  if (actualEntrySecond === null || currentSecond < entrySecond) {
    distance = 0;
  } else if (
    run?.serviceReadySecond !== null &&
    run?.serviceReadySecond !== undefined &&
    currentSecond < run.serviceReadySecond
  ) {
    distance = Math.min(movement.serviceAtDistanceMm, elapsed * route.nominalSpeedMmPerSecond);
  } else if (
    serviceQueueIndex >= 0 &&
    (run?.serviceStartSecond === null ||
      (run?.serviceStartSecond !== undefined && currentSecond < run.serviceStartSecond))
  ) {
    distance = Math.max(0, movement.serviceAtDistanceMm - (serviceQueueIndex + 1) * queueSpacingMm);
  } else if (
    run?.serviceStartSecond !== null &&
    run?.serviceStartSecond !== undefined &&
    run.serviceEndSecond !== null &&
    currentSecond <= run.serviceEndSecond
  ) {
    distance = movement.serviceAtDistanceMm;
  } else if (run?.serviceEndSecond !== null && run?.serviceEndSecond !== undefined) {
    distance = Math.min(
      polylineLengthMm(route),
      movement.serviceAtDistanceMm +
        Math.max(0, currentSecond - run.serviceEndSecond) * route.nominalSpeedMmPerSecond,
    );
  } else {
    const serviceTravelSeconds = Math.ceil(
      movement.serviceAtDistanceMm / route.nominalSpeedMmPerSecond,
    );
    if (elapsed <= serviceTravelSeconds + movement.serviceDwellSeconds) {
      distance = movement.serviceAtDistanceMm;
    } else {
      distance = Math.min(
        polylineLengthMm(route),
        movement.serviceAtDistanceMm +
          (elapsed - serviceTravelSeconds - movement.serviceDwellSeconds) *
            route.nominalSpeedMmPerSecond,
      );
    }
  }
  const position = pointAlongPolyline(route, Math.round(distance));
  const start = route.points[position.segmentIndex] ?? position.point;
  const end = route.points[position.segmentIndex + 1] ?? start;
  return {
    point: position.point,
    heading: Math.atan2(end.x - start.x, end.z - start.z),
  };
}

function sameHazard(
  baselineEpisode: HazardEpisode,
  proposalEpisodes: readonly HazardEpisode[],
): boolean {
  return proposalEpisodes.some(
    (candidate) =>
      candidate.kind === baselineEpisode.kind &&
      candidate.entityIds.length === baselineEpisode.entityIds.length &&
      candidate.entityIds.every((id) => baselineEpisode.entityIds.includes(id)),
  );
}

function projectConflicts(
  world: SiteWorld,
  report: SimulationReport | undefined,
  layer: SiteConflict["layer"],
  proposalReport: SimulationReport | undefined,
  shiftStartMinuteOfDay: number,
): SiteConflict[] {
  const proposalEpisodes = groupHazardEpisodes(proposalReport?.events ?? []);
  return groupHazardEpisodes(report?.events ?? []).map((episode) => ({
    id: episode.id,
    label: episode.message,
    hazardKind: episode.kind,
    position: sitePointToScene(episode.focus, world),
    severity: episode.severity,
    startMinute: secondsToMinute(episode.startSecond, shiftStartMinuteOfDay),
    endMinute: secondsToMinute(episode.endSecond, shiftStartMinuteOfDay),
    involvedObjectIds: episode.entityIds,
    rawEventIds: episode.memberEventIds,
    peakEventId: episode.peakEventId,
    eventCount: episode.memberEventIds.length,
    exposureSeconds: episode.exposureSeconds,
    spanSeconds: episode.spanSeconds,
    layer,
    ...(layer === "baseline"
      ? {
          resolvedInProposal: Boolean(proposalReport) && !sameHazard(episode, proposalEpisodes),
        }
      : {}),
  }));
}

function projectMetrics(report: SimulationReport | undefined): SiteMetricSummary | undefined {
  if (!report) return undefined;
  const hazards = groupHazardEpisodes(report.events);
  return {
    conflicts: hazards.length,
    rawConflictEvents: report.events.length,
    blockageMinutes: report.metrics.blockageDurationSeconds / 60,
    reversingCount: report.metrics.reversingCount,
    queueMinutes: report.metrics.totalQueueSeconds / 60,
    minimumWorkerVehicleDistance:
      report.metrics.minimumWorkerVehicleClearanceMm === null
        ? null
        : report.metrics.minimumWorkerVehicleClearanceMm / 1_000,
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
    targetId: uncertainty.targetId,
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
  const liveReport = input.liveReport ?? input.baselineReport;
  const activeReport = input.activeReport ?? input.baselineReport;
  const metrics = projectMetrics(activeReport);
  const projectedVehicles = projectVehicles(
    input.world,
    livePlan,
    shiftStartMinuteOfDay,
    input.currentSecond,
    liveReport,
    affectedObjectIds,
  );
  const pump = projectPumpVehicle(input.world, livePlan);

  return {
    scene: {
      siteId: input.world.id,
      siteName: input.world.name,
      operationLabel: livePlan.title,
      worldRevision: input.world.revision,
      planRevision: livePlan.revision,
      statusLabel: input.statusLabel ?? "Live site connected",
      boundary: projectBoundary(input.world),
      gates: projectGates(input.world),
      zones: projectZones(input.world),
      groundRegions: projectGroundRegions(input.world),
      routes,
      barriers: projectBarriers(input.world),
      vehicles: pump ? [pump, ...projectedVehicles] : projectedVehicles,
      crews: projectCrews(input.world, shiftStartMinuteOfDay, input.currentSecond),
      crane: {
        id: input.world.crane.id,
        label: input.world.crane.name,
        position: sitePointToScene(input.world.crane.centre, input.world),
        exclusionRadius: (input.world.crane.exclusionRadiusMm / 1_000) * SCENE_METRES_SCALE,
        exclusionRadiusMetres: input.world.crane.exclusionRadiusMm / 1_000,
        locked: false,
      },
      conflicts: [
        ...projectConflicts(
          input.world,
          liveReport,
          "live",
          input.proposalReport,
          shiftStartMinuteOfDay,
        ),
        ...projectConflicts(
          input.world,
          input.baselineReport,
          "baseline",
          input.proposalReport,
          shiftStartMinuteOfDay,
        ),
        ...projectConflicts(
          input.world,
          input.proposalReport,
          "proposal",
          undefined,
          shiftStartMinuteOfDay,
        ),
      ],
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
