import type {
  ConcreteTruck,
  CrewPath,
  GateStateConstraint,
  Millimetres,
  PlanProposal,
  PointMm,
  ProposalFreshness,
  ProposalRehearsalResult,
  Seconds,
  ShiftPlan,
  SimulationEvent,
  SimulationEventKind,
  SimulationMetrics,
  SimulationReport,
  SiteRoute,
  SiteWorld,
  TruckMovementPlan,
  TruckRunSummary,
} from "./contracts.js";
import {
  assertPolygon,
  assertPolyline,
  distanceMm,
  distancePointToPolylineMm,
  pointAlongPolyline,
  pointInPolygon,
  polygonCentroid,
  polylineLengthMm,
} from "./geometry.js";

interface ResolvedRun {
  readonly movement: TruckMovementPlan;
  readonly truck: ConcreteTruck;
  readonly route: SiteRoute;
  readonly actualEntrySecond: Seconds | null;
  readonly completedSecond: Seconds | null;
  readonly queueSeconds: Seconds;
  readonly turnaroundSeconds: Seconds;
  readonly reversingCount: number;
}

interface ActiveTruck {
  readonly run: ResolvedRun;
  readonly point: PointMm;
}

interface Occurrence {
  readonly key: string;
  readonly kind: SimulationEventKind;
  readonly severity: "warning" | "critical";
  readonly second: Seconds;
  readonly entityIds: readonly string[];
  readonly focus: PointMm;
  readonly message: string;
  readonly clearanceMm?: Millimetres;
}

interface MutableEpisode {
  readonly key: string;
  readonly kind: SimulationEventKind;
  readonly severity: "warning" | "critical";
  readonly startSecond: Seconds;
  endSecond: Seconds;
  readonly entityIds: readonly string[];
  focus: PointMm;
  readonly message: string;
  minimumClearanceMm?: Millimetres;
}

function assertInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new Error(`${label} must be a safe integer.`);
}

function getRequired<T extends { readonly id: string }>(
  items: readonly T[],
  id: string,
  label: string,
): T {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) throw new Error(`Unknown ${label} ${id}.`);
  return item;
}

function assertWorld(world: SiteWorld): void {
  if (world.settings.timeStepSeconds !== 1)
    throw new Error("Shiftscape simulations require a one-second step.");
  assertInteger(world.settings.horizonSeconds, "horizonSeconds");
  if (world.settings.horizonSeconds <= 0) throw new Error("horizonSeconds must be positive.");
  assertPolygon(world.bounds);
  world.routes.forEach(assertPolyline);
  world.zones.forEach((zone) => assertPolygon(zone.polygon));
  world.barriers.forEach((barrier) => assertPolyline(barrier.path));
  world.crews.forEach((crew) => assertPolyline(crew.path));
  assertInteger(
    world.pourRequirement.requiredVolumeCubicYards,
    "pourRequirement.requiredVolumeCubicYards",
  );
  if (world.pourRequirement.requiredVolumeCubicYards <= 0) {
    throw new Error("requiredVolumeCubicYards must be positive.");
  }
  getRequired(world.zones, world.pourRequirement.zoneId, "pour zone");
  for (const truck of world.trucks) {
    assertInteger(truck.capacityCubicYards, `${truck.id}.capacityCubicYards`);
    if (truck.capacityCubicYards <= 0) throw new Error(`${truck.id} capacity must be positive.`);
  }
}

function travelSeconds(distance: Millimetres, speed: Millimetres): Seconds {
  return Math.ceil(distance / speed);
}

function movementDurationSeconds(movement: TruckMovementPlan, route: SiteRoute): Seconds {
  const routeLength = polylineLengthMm(route);
  if (movement.serviceAtDistanceMm < 0 || movement.serviceAtDistanceMm > routeLength) {
    throw new Error(`Movement ${movement.id} service point is outside route ${route.id}.`);
  }
  return (
    travelSeconds(movement.serviceAtDistanceMm, route.nominalSpeedMmPerSecond) +
    movement.serviceDwellSeconds +
    travelSeconds(routeLength - movement.serviceAtDistanceMm, route.nominalSpeedMmPerSecond)
  );
}

function distanceTravelledAt(run: ResolvedRun, second: Seconds): Millimetres {
  if (run.actualEntrySecond === null || second < run.actualEntrySecond) return 0;
  const elapsed = second - run.actualEntrySecond;
  const speed = run.route.nominalSpeedMmPerSecond;
  const serviceDistance = run.movement.serviceAtDistanceMm;
  const beforeServiceSeconds = travelSeconds(serviceDistance, speed);
  if (elapsed <= beforeServiceSeconds) return Math.min(serviceDistance, elapsed * speed);
  if (elapsed <= beforeServiceSeconds + run.movement.serviceDwellSeconds) return serviceDistance;
  const afterServiceElapsed = elapsed - beforeServiceSeconds - run.movement.serviceDwellSeconds;
  return Math.min(polylineLengthMm(run.route), serviceDistance + afterServiceElapsed * speed);
}

function countTraversedReverseSegments(
  route: SiteRoute,
  movement: TruckMovementPlan,
  actualEntrySecond: Seconds | null,
  horizonSeconds: Seconds,
): number {
  if (actualEntrySecond === null) return 0;
  const provisional: ResolvedRun = {
    movement,
    truck: {
      id: "",
      label: "",
      capacityCubicYards: 0,
      arrivalWindow: { startSecond: 0, endSecond: 0 },
    },
    route,
    actualEntrySecond,
    completedSecond: null,
    queueSeconds: 0,
    turnaroundSeconds: 0,
    reversingCount: 0,
  };
  const travelled = distanceTravelledAt(provisional, horizonSeconds);
  let segmentStart = 0;
  let count = 0;
  for (let index = 0; index < route.points.length - 1; index += 1) {
    if (route.reverseSegmentIndexes.includes(index) && travelled > segmentStart) count += 1;
    const start = route.points[index];
    const end = route.points[index + 1];
    if (start !== undefined && end !== undefined) segmentStart += distanceMm(start, end);
  }
  return count;
}

function resolveRuns(world: SiteWorld, plan: ShiftPlan): readonly ResolvedRun[] {
  const nextGateEntry = new Map<string, Seconds>();
  const ordered = [...plan.movements].sort(
    (left, right) =>
      left.scheduledArrivalSecond - right.scheduledArrivalSecond || left.id.localeCompare(right.id),
  );
  return ordered.map((movement) => {
    assertInteger(movement.scheduledArrivalSecond, `${movement.id}.scheduledArrivalSecond`);
    assertInteger(movement.serviceDwellSeconds, `${movement.id}.serviceDwellSeconds`);
    const truck = getRequired(world.trucks, movement.truckId, "truck");
    const route = getRequired(world.routes, movement.routeId, "route");
    const gate = getRequired(world.gates, route.entryGateId, "gate");
    if (
      movement.scheduledArrivalSecond < truck.arrivalWindow.startSecond ||
      movement.scheduledArrivalSecond > truck.arrivalWindow.endSecond
    ) {
      throw new Error(
        `Movement ${movement.id} schedules ${truck.label} outside its arrival window.`,
      );
    }
    if (route.nominalSpeedMmPerSecond <= 0)
      throw new Error(`Route ${route.id} has a non-positive speed.`);
    const constrainedGate = world.lockedConstraints.find(
      (constraint): constraint is GateStateConstraint =>
        constraint.kind === "gate_state" && constraint.gateId === gate.id,
    );
    const gateState = constrainedGate?.requiredState ?? gate.state;
    if (gateState === "closed") {
      const queueSeconds = Math.max(
        0,
        world.settings.horizonSeconds - movement.scheduledArrivalSecond,
      );
      return {
        movement,
        truck,
        route,
        actualEntrySecond: null,
        completedSecond: null,
        queueSeconds,
        turnaroundSeconds: queueSeconds,
        reversingCount: 0,
      };
    }
    const actualEntrySecond = Math.max(
      movement.scheduledArrivalSecond,
      nextGateEntry.get(gate.id) ?? movement.scheduledArrivalSecond,
    );
    nextGateEntry.set(gate.id, actualEntrySecond + gate.entryHeadwaySeconds);
    const completedSecond = actualEntrySecond + movementDurationSeconds(movement, route);
    const queueSeconds = actualEntrySecond - movement.scheduledArrivalSecond;
    const boundedCompletion =
      completedSecond <= world.settings.horizonSeconds ? completedSecond : null;
    return {
      movement,
      truck,
      route,
      actualEntrySecond,
      completedSecond: boundedCompletion,
      queueSeconds,
      turnaroundSeconds:
        (boundedCompletion ?? world.settings.horizonSeconds) - movement.scheduledArrivalSecond,
      reversingCount: countTraversedReverseSegments(
        route,
        movement,
        actualEntrySecond,
        world.settings.horizonSeconds,
      ),
    };
  });
}

function isCrewActive(crew: CrewPath, second: Seconds): boolean {
  return crew.activeWindows.some(
    (window) => second >= window.startSecond && second <= window.endSecond,
  );
}

function crewPointAt(crew: CrewPath, second: Seconds): PointMm {
  const length = polylineLengthMm(crew.path);
  const cycle = length * 2;
  const raw = cycle === 0 ? 0 : (second * crew.walkingSpeedMmPerSecond) % cycle;
  const distance = raw <= length ? raw : cycle - raw;
  return pointAlongPolyline(crew.path, Math.round(distance)).point;
}

function truckPointAt(run: ResolvedRun, second: Seconds): PointMm | null {
  if (run.actualEntrySecond === null || second < run.actualEntrySecond) return null;
  if (run.completedSecond !== null && second > run.completedSecond) return null;
  return pointAlongPolyline(run.route, distanceTravelledAt(run, second)).point;
}

function eventOccurrence(
  kind: SimulationEventKind,
  severity: "warning" | "critical",
  second: Seconds,
  entityIds: readonly string[],
  focus: PointMm,
  message: string,
  clearanceMm?: Millimetres,
): Occurrence {
  const orderedIds = [...entityIds].sort();
  return {
    key: `${kind}:${orderedIds.join(":")}`,
    kind,
    severity,
    second,
    entityIds: orderedIds,
    focus,
    message,
    ...(clearanceMm === undefined ? {} : { clearanceMm }),
  };
}

function occurrenceForTruck(
  world: SiteWorld,
  truck: ActiveTruck,
  second: Seconds,
): readonly Occurrence[] {
  const occurrences: Occurrence[] = [];
  for (const barrier of world.barriers) {
    const clearance =
      distancePointToPolylineMm(truck.point, barrier.path) - world.settings.truckRadiusMm;
    if (clearance <= barrier.clearanceMm) {
      occurrences.push(
        eventOccurrence(
          "barrier_conflict",
          "critical",
          second,
          [truck.run.truck.id, barrier.id],
          truck.point,
          `${truck.run.truck.label} enters the locked clearance around ${barrier.name}.`,
          clearance,
        ),
      );
    }
  }
  for (const zone of world.zones) {
    if (!pointInPolygon(truck.point, zone.polygon)) continue;
    if (zone.kind === "emergency_access") {
      occurrences.push(
        eventOccurrence(
          "emergency_access_blockage",
          "critical",
          second,
          [truck.run.truck.id, zone.id],
          truck.point,
          `${truck.run.truck.label} blocks ${zone.name}.`,
        ),
      );
    }
    const vehicleProhibited = world.lockedConstraints.some(
      (constraint) =>
        constraint.kind === "zone_access" &&
        constraint.zoneId === zone.id &&
        constraint.requiredAccess === "open" &&
        (constraint.prohibitedFor === "vehicles" || constraint.prohibitedFor === "all"),
    );
    if (zone.kind === "public_sidewalk" && vehicleProhibited) {
      occurrences.push(
        eventOccurrence(
          "public_sidewalk_blockage",
          "critical",
          second,
          [truck.run.truck.id, zone.id],
          truck.point,
          `${truck.run.truck.label} occupies the locked-open public sidewalk.`,
        ),
      );
    }
  }
  for (const constraint of world.lockedConstraints) {
    if (constraint.kind !== "no_truck_area" || !pointInPolygon(truck.point, constraint.area))
      continue;
    occurrences.push(
      eventOccurrence(
        "no_truck_area_violation",
        "critical",
        second,
        [truck.run.truck.id, constraint.id],
        truck.point,
        `${truck.run.truck.label} enters a no-truck area: ${constraint.reason}`,
      ),
    );
  }
  const craneClearance = distanceMm(truck.point, world.crane.centre) - world.settings.truckRadiusMm;
  if (craneClearance < world.crane.exclusionRadiusMm) {
    occurrences.push(
      eventOccurrence(
        "crane_zone_violation",
        "critical",
        second,
        [truck.run.truck.id, world.crane.id],
        truck.point,
        `${truck.run.truck.label} enters ${world.crane.name}'s exclusion radius.`,
        craneClearance,
      ),
    );
  }
  return occurrences;
}

function occurrenceForBlockedRun(
  world: SiteWorld,
  run: ResolvedRun,
  second: Seconds,
): Occurrence | null {
  if (run.actualEntrySecond !== null || second < run.movement.scheduledArrivalSecond) return null;
  const gate = getRequired(world.gates, run.route.entryGateId, "gate");
  return eventOccurrence(
    "gate_blocked",
    "critical",
    second,
    [run.truck.id, gate.id],
    gate.position,
    `${run.truck.label} cannot enter because ${gate.name} is locked closed.`,
  );
}

function averagePoint(a: PointMm, b: PointMm): PointMm {
  return { x: Math.round((a.x + b.x) / 2), z: Math.round((a.z + b.z) / 2) };
}

function accumulateEpisodes(
  episodes: MutableEpisode[],
  active: Map<string, MutableEpisode>,
  occurrences: readonly Occurrence[],
  second: Seconds,
): void {
  const seen = new Set<string>();
  for (const occurrence of occurrences) {
    seen.add(occurrence.key);
    const current = active.get(occurrence.key);
    if (current !== undefined && current.endSecond === second - 1) {
      current.endSecond = second;
      current.focus = occurrence.focus;
      if (occurrence.clearanceMm !== undefined) {
        current.minimumClearanceMm = Math.min(
          current.minimumClearanceMm ?? occurrence.clearanceMm,
          occurrence.clearanceMm,
        );
      }
      continue;
    }
    const episode: MutableEpisode = {
      key: occurrence.key,
      kind: occurrence.kind,
      severity: occurrence.severity,
      startSecond: occurrence.second,
      endSecond: occurrence.second,
      entityIds: occurrence.entityIds,
      focus: occurrence.focus,
      message: occurrence.message,
      ...(occurrence.clearanceMm === undefined
        ? {}
        : { minimumClearanceMm: occurrence.clearanceMm }),
    };
    active.set(occurrence.key, episode);
    episodes.push(episode);
  }
  for (const key of active.keys()) {
    if (!seen.has(key)) active.delete(key);
  }
}

function freezeEpisodes(episodes: readonly MutableEpisode[]): readonly SimulationEvent[] {
  return episodes
    .map((episode) => ({
      id: `${episode.key}:${episode.startSecond}`,
      kind: episode.kind,
      severity: episode.severity,
      startSecond: episode.startSecond,
      endSecond: episode.endSecond,
      durationSeconds: episode.endSecond - episode.startSecond + 1,
      entityIds: episode.entityIds,
      focus: episode.focus,
      message: episode.message,
      ...(episode.minimumClearanceMm === undefined
        ? {}
        : { minimumClearanceMm: episode.minimumClearanceMm }),
    }))
    .sort(
      (left, right) =>
        left.startSecond - right.startSecond ||
        left.kind.localeCompare(right.kind) ||
        left.id.localeCompare(right.id),
    );
}

function runMetrics(
  world: SiteWorld,
  events: readonly SimulationEvent[],
  runs: readonly ResolvedRun[],
  emergencyBlockedSeconds: ReadonlySet<Seconds>,
  sidewalkBlockedSeconds: ReadonlySet<Seconds>,
): SimulationMetrics {
  const combinedBlockage = new Set([...emergencyBlockedSeconds, ...sidewalkBlockedSeconds]);
  const workerEvents = events.filter((event) => event.kind === "worker_vehicle_proximity");
  const craneEvents = events.filter((event) => event.kind === "crane_zone_violation");
  const completedRuns = runs.filter((run) => run.completedSecond !== null);
  const totalQueueSeconds = runs.reduce((sum, run) => sum + run.queueSeconds, 0);
  const completedTurnaround = completedRuns.map((run) => run.turnaroundSeconds);
  const minimumClearances = workerEvents.flatMap((event) =>
    event.minimumClearanceMm === undefined ? [] : [event.minimumClearanceMm],
  );
  const deliveredConcreteVolumeCubicYards = completedRuns.reduce(
    (sum, run) => sum + run.truck.capacityCubicYards,
    0,
  );
  const requiredConcreteVolumeCubicYards = world.pourRequirement.requiredVolumeCubicYards;
  return {
    conflictCount: events.length,
    criticalConflictCount: events.filter((event) => event.severity === "critical").length,
    blockageDurationSeconds: combinedBlockage.size,
    emergencyAccessBlockageSeconds: emergencyBlockedSeconds.size,
    publicSidewalkBlockageSeconds: sidewalkBlockedSeconds.size,
    reversingCount: runs.reduce((sum, run) => sum + run.reversingCount, 0),
    totalQueueSeconds,
    averageQueueSeconds: runs.length === 0 ? 0 : Math.round(totalQueueSeconds / runs.length),
    workerVehicleProximityEvents: workerEvents.length,
    minimumWorkerVehicleClearanceMm:
      minimumClearances.length === 0 ? null : Math.min(...minimumClearances),
    craneZoneViolations: craneEvents.length,
    craneZoneViolationSeconds: craneEvents.reduce((sum, event) => sum + event.durationSeconds, 0),
    averageTruckTurnaroundSeconds:
      completedTurnaround.length === 0
        ? 0
        : Math.round(
            completedTurnaround.reduce((sum, duration) => sum + duration, 0) /
              completedTurnaround.length,
          ),
    maximumTruckTurnaroundSeconds:
      completedTurnaround.length === 0 ? 0 : Math.max(...completedTurnaround),
    completedTruckCount: completedRuns.length,
    requiredConcreteVolumeCubicYards,
    deliveredConcreteVolumeCubicYards,
    remainingConcreteVolumeCubicYards: Math.max(
      0,
      requiredConcreteVolumeCubicYards - deliveredConcreteVolumeCubicYards,
    ),
    concreteVolumeRequirementMet:
      deliveredConcreteVolumeCubicYards >= requiredConcreteVolumeCubicYards,
  };
}

export function runSimulation(world: SiteWorld, plan: ShiftPlan): SimulationReport {
  assertWorld(world);
  const runs = resolveRuns(world, plan);
  const episodes: MutableEpisode[] = [];
  const activeEpisodes = new Map<string, MutableEpisode>();
  const emergencyBlockedSeconds = new Set<Seconds>();
  const sidewalkBlockedSeconds = new Set<Seconds>();

  for (let second = 0; second <= world.settings.horizonSeconds; second += 1) {
    const occurrences: Occurrence[] = [];
    const activeTrucks: ActiveTruck[] = [];
    for (const run of runs) {
      const blocked = occurrenceForBlockedRun(world, run, second);
      if (blocked !== null) occurrences.push(blocked);
      const point = truckPointAt(run, second);
      if (point !== null) {
        const activeTruck = { run, point };
        activeTrucks.push(activeTruck);
        const spatialOccurrences = occurrenceForTruck(world, activeTruck, second);
        occurrences.push(...spatialOccurrences);
        if (
          spatialOccurrences.some((occurrence) => occurrence.kind === "emergency_access_blockage")
        ) {
          emergencyBlockedSeconds.add(second);
        }
        if (
          spatialOccurrences.some((occurrence) => occurrence.kind === "public_sidewalk_blockage")
        ) {
          sidewalkBlockedSeconds.add(second);
        }
      }
    }

    for (let leftIndex = 0; leftIndex < activeTrucks.length; leftIndex += 1) {
      const left = activeTrucks[leftIndex];
      if (left === undefined) continue;
      for (let rightIndex = leftIndex + 1; rightIndex < activeTrucks.length; rightIndex += 1) {
        const right = activeTrucks[rightIndex];
        if (right === undefined) continue;
        const clearance = distanceMm(left.point, right.point) - world.settings.truckRadiusMm * 2;
        if (clearance < world.settings.vehicleVehicleClearanceMm) {
          occurrences.push(
            eventOccurrence(
              "vehicle_vehicle_proximity",
              "warning",
              second,
              [left.run.truck.id, right.run.truck.id],
              averagePoint(left.point, right.point),
              `${left.run.truck.label} and ${right.run.truck.label} lose vehicle separation.`,
              clearance,
            ),
          );
        }
      }
      for (const crew of world.crews) {
        if (!isCrewActive(crew, second)) continue;
        const crewPoint = crewPointAt(crew, second);
        const clearance = distanceMm(left.point, crewPoint) - world.settings.truckRadiusMm;
        if (clearance < world.settings.workerVehicleClearanceMm) {
          occurrences.push(
            eventOccurrence(
              "worker_vehicle_proximity",
              "critical",
              second,
              [left.run.truck.id, crew.crewId],
              averagePoint(left.point, crewPoint),
              `${left.run.truck.label} enters the protected clearance around ${crew.name}.`,
              clearance,
            ),
          );
        }
      }
    }
    accumulateEpisodes(episodes, activeEpisodes, occurrences, second);
  }

  const events = freezeEpisodes(episodes);
  const truckRuns: readonly TruckRunSummary[] = runs.map((run) => ({
    movementId: run.movement.id,
    truckId: run.truck.id,
    routeId: run.route.id,
    scheduledArrivalSecond: run.movement.scheduledArrivalSecond,
    actualEntrySecond: run.actualEntrySecond,
    completedSecond: run.completedSecond,
    queueSeconds: run.queueSeconds,
    turnaroundSeconds: run.turnaroundSeconds,
    reversingCount: run.reversingCount,
    deliveredVolumeCubicYards: run.completedSecond === null ? 0 : run.truck.capacityCubicYards,
  }));
  return {
    status: "simulated",
    worldRevision: world.revision,
    planRevision: plan.revision,
    planId: plan.id,
    stepSeconds: 1,
    events,
    truckRuns,
    metrics: runMetrics(world, events, runs, emergencyBlockedSeconds, sidewalkBlockedSeconds),
  };
}

export function checkProposalFreshness(
  world: SiteWorld,
  proposal: PlanProposal,
): ProposalFreshness {
  const reasons: string[] = [];
  if (proposal.baseWorldRevision !== world.revision) {
    reasons.push(
      `World revision changed from ${proposal.baseWorldRevision} to ${world.revision}; read the live site again.`,
    );
  }
  if (proposal.basePlanRevision !== world.planRevision) {
    reasons.push(
      `Approved plan revision changed from ${proposal.basePlanRevision} to ${world.planRevision}; rebase the proposal.`,
    );
  }
  return {
    fresh: reasons.length === 0,
    expectedWorldRevision: proposal.baseWorldRevision,
    actualWorldRevision: world.revision,
    expectedPlanRevision: proposal.basePlanRevision,
    actualPlanRevision: world.planRevision,
    reasons,
  };
}

export function rehearseProposal(
  world: SiteWorld,
  proposal: PlanProposal,
): ProposalRehearsalResult {
  const freshness = checkProposalFreshness(world, proposal);
  if (!freshness.fresh) return { status: "stale", proposalId: proposal.id, freshness };
  return runSimulation(world, proposal.plan);
}

export function conflictFocusPoints(report: SimulationReport): readonly PointMm[] {
  return report.events.map((event) => event.focus);
}

export function zoneFocusPoint(world: SiteWorld, zoneId: string): PointMm {
  return polygonCentroid(getRequired(world.zones, zoneId, "zone").polygon);
}
