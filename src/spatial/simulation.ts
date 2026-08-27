import type {
  ConcreteTruck,
  CrewPath,
  GateStateConstraint,
  Millimetres,
  PlanProposal,
  PointMm,
  PumpMeteredGateReleaseControl,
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
import {
  isCompiledSiteRoute,
  resolvePlanRoutes,
  validateCompiledRoutes,
} from "./route-compiler.js";

const QUEUE_SPACING_MM = 11_000;

export interface TruckDelayPerturbation {
  readonly kind: "truck_delay";
  readonly truckId: string;
  readonly delaySeconds: Seconds;
}

export interface GateClosurePerturbation {
  readonly kind: "gate_closure";
  readonly gateId: string;
  /** Inclusive start of the temporary operational closure. */
  readonly startSecond: Seconds;
  /** Inclusive end of the temporary operational closure. */
  readonly endSecond: Seconds;
}

export type SimulationPerturbation = TruckDelayPerturbation | GateClosurePerturbation;

/**
 * Server-internal rehearsal controls. These are deliberately not part of the
 * persisted plan or agent-callable contracts.
 */
export interface SimulationOptions {
  readonly perturbations: readonly SimulationPerturbation[];
}

interface NormalizedSimulationOptions {
  readonly delaysByTruckId: ReadonlyMap<string, Seconds>;
  readonly closuresByGateId: ReadonlyMap<string, readonly GateClosurePerturbation[]>;
}

interface ResolvedRun {
  readonly movement: TruckMovementPlan;
  readonly truck: ConcreteTruck;
  readonly route: SiteRoute;
  readonly effectiveArrivalSecond: Seconds;
  readonly arrivalDelaySeconds: Seconds;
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
}

interface ActiveTruck {
  readonly run: ResolvedRun;
  readonly point: PointMm;
}

interface MeteredTrajectory {
  readonly entrySecond: Seconds;
  readonly points: readonly PointMm[];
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

interface QueuePeaks {
  readonly gate: number;
  readonly service: number;
  readonly combined: number;
}

function assertInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new Error(`${label} must be a safe integer.`);
}

function normalizeSimulationOptions(
  world: SiteWorld,
  options: SimulationOptions | undefined,
): NormalizedSimulationOptions {
  const delaysByTruckId = new Map<string, Seconds>();
  const mutableClosuresByGateId = new Map<string, GateClosurePerturbation[]>();
  const perturbations = options?.perturbations ?? [];
  if (perturbations.length > 24) {
    throw new Error("A simulation accepts at most 24 internal perturbations.");
  }

  for (const perturbation of perturbations) {
    if (perturbation.kind === "truck_delay") {
      getRequired(world.trucks, perturbation.truckId, "truck");
      assertInteger(perturbation.delaySeconds, `${perturbation.truckId}.delaySeconds`);
      if (perturbation.delaySeconds < 0) {
        throw new Error(`${perturbation.truckId}.delaySeconds must not be negative.`);
      }
      if (delaysByTruckId.has(perturbation.truckId)) {
        throw new Error(`Truck ${perturbation.truckId} has more than one delay perturbation.`);
      }
      delaysByTruckId.set(perturbation.truckId, perturbation.delaySeconds);
      continue;
    }

    getRequired(world.gates, perturbation.gateId, "gate");
    assertInteger(perturbation.startSecond, `${perturbation.gateId}.closure.startSecond`);
    assertInteger(perturbation.endSecond, `${perturbation.gateId}.closure.endSecond`);
    if (
      perturbation.startSecond < 0 ||
      perturbation.endSecond < perturbation.startSecond ||
      perturbation.endSecond > world.settings.horizonSeconds
    ) {
      throw new Error(
        `Gate ${perturbation.gateId} closure must be an ordered interval inside the rehearsal horizon.`,
      );
    }
    const closures = mutableClosuresByGateId.get(perturbation.gateId) ?? [];
    if (
      closures.some(
        (closure) =>
          closure.startSecond === perturbation.startSecond &&
          closure.endSecond === perturbation.endSecond,
      )
    ) {
      throw new Error(`Gate ${perturbation.gateId} contains a duplicate closure interval.`);
    }
    closures.push(perturbation);
    mutableClosuresByGateId.set(perturbation.gateId, closures);
  }

  const closuresByGateId = new Map<string, readonly GateClosurePerturbation[]>();
  for (const [gateId, closures] of mutableClosuresByGateId) {
    closuresByGateId.set(
      gateId,
      [...closures].sort(
        (left, right) => left.startSecond - right.startSecond || left.endSecond - right.endSecond,
      ),
    );
  }
  return { delaysByTruckId, closuresByGateId };
}

function effectiveArrivalSecond(
  movement: TruckMovementPlan,
  normalized: NormalizedSimulationOptions,
): Seconds {
  return movement.scheduledArrivalSecond + (normalized.delaysByTruckId.get(movement.truckId) ?? 0);
}

function advanceBeyondGateClosures(
  second: Seconds,
  closures: readonly GateClosurePerturbation[],
): Seconds {
  let candidate = second;
  for (;;) {
    const closure = closures.find(
      (window) => candidate >= window.startSecond && candidate <= window.endSecond,
    );
    if (closure === undefined) return candidate;
    candidate = closure.endSecond + 1;
  }
}

function resolveExitCompletion(
  world: SiteWorld,
  route: SiteRoute,
  unboundedCompletion: Seconds,
  normalized: NormalizedSimulationOptions,
): {
  readonly completedSecond: Seconds | null;
  readonly exitGateQueueSeconds: Seconds;
} {
  if (unboundedCompletion > world.settings.horizonSeconds) {
    return { completedSecond: null, exitGateQueueSeconds: 0 };
  }
  const exitGate = getRequired(world.gates, route.exitGateId, "exit gate");
  const lockedExit = world.lockedConstraints.find(
    (constraint): constraint is GateStateConstraint =>
      constraint.kind === "gate_state" && constraint.gateId === exitGate.id,
  );
  if ((lockedExit?.requiredState ?? exitGate.state) === "closed") {
    return {
      completedSecond: null,
      exitGateQueueSeconds: world.settings.horizonSeconds - unboundedCompletion,
    };
  }
  const released = advanceBeyondGateClosures(
    unboundedCompletion,
    normalized.closuresByGateId.get(exitGate.id) ?? [],
  );
  return released <= world.settings.horizonSeconds
    ? { completedSecond: released, exitGateQueueSeconds: released - unboundedCompletion }
    : {
        completedSecond: null,
        exitGateQueueSeconds: world.settings.horizonSeconds - unboundedCompletion,
      };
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

export function deriveServiceDwellSeconds(world: SiteWorld, truck: ConcreteTruck): Seconds {
  const rate = world.pourRequirement.plannedPumpRateCubicYardsPerHour;
  if (!Number.isSafeInteger(rate) || rate <= 0) {
    throw new Error("plannedPumpRateCubicYardsPerHour must be a positive integer.");
  }
  return Math.ceil((truck.capacityCubicYards * 3_600) / rate);
}

/**
 * Returns the only gate-release control Shiftscape currently issues. Runtime
 * proposal builders call this server-side; agent inputs never carry the rule.
 */
export function deriveRequiredGateReleaseControl(world: SiteWorld): PumpMeteredGateReleaseControl {
  if (world.pourRequirement.dischargeCapacity !== 1) {
    throw new Error("Pump-metered release requires a capacity-one discharge point.");
  }
  const rate = world.pourRequirement.plannedPumpRateCubicYardsPerHour;
  if (!Number.isSafeInteger(rate) || rate <= 0) {
    throw new Error("Pump-metered release requires a positive integer pump rate.");
  }
  return { kind: "pump_metered", holdAt: "entry_gate" };
}

function assertGateReleaseControl(plan: ShiftPlan): void {
  const control = plan.gateReleaseControl;
  if (control === undefined) return;
  if (
    control.kind !== "pump_metered" ||
    control.holdAt !== "entry_gate" ||
    Object.keys(control).some((key) => key !== "kind" && key !== "holdAt")
  ) {
    throw new Error("Unsupported or caller-tuned gate release control.");
  }
}

function assertWorld(world: SiteWorld): void {
  if (world.settings.timeStepSeconds !== 1) {
    throw new Error("Shiftscape simulations require a one-second step.");
  }
  assertInteger(world.settings.horizonSeconds, "horizonSeconds");
  if (world.settings.horizonSeconds <= 0) throw new Error("horizonSeconds must be positive.");
  if (world.pourRequirement.dischargeCapacity !== 1) {
    throw new Error("Riverside rehearsal requires the capacity-one discharge point.");
  }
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

function physicalServiceClearanceSeconds(world: SiteWorld, route: SiteRoute): Seconds {
  return Math.ceil(
    (world.settings.truckRadiusMm * 2 + world.settings.vehicleVehicleClearanceMm * 3) /
      route.nominalSpeedMmPerSecond,
  );
}

function distanceTravelledAt(run: ResolvedRun, second: Seconds): Millimetres {
  if (
    run.actualEntrySecond === null ||
    run.serviceReadySecond === null ||
    run.serviceStartSecond === null ||
    run.serviceEndSecond === null ||
    second < run.actualEntrySecond
  ) {
    return 0;
  }
  const speed = run.route.nominalSpeedMmPerSecond;
  const serviceDistance = run.movement.serviceAtDistanceMm;
  if (second < run.serviceReadySecond) {
    return Math.min(serviceDistance, (second - run.actualEntrySecond) * speed);
  }
  if (second < run.serviceEndSecond) return serviceDistance;
  const outboundSeconds = second - run.serviceEndSecond + 1;
  return Math.min(polylineLengthMm(run.route), serviceDistance + outboundSeconds * speed);
}

function meteredRunAtEntry(
  world: SiteWorld,
  movement: TruckMovementPlan,
  truck: ConcreteTruck,
  route: SiteRoute,
  effectiveArrival: Seconds,
  arrivalDelaySeconds: Seconds,
  actualEntrySecond: Seconds,
  nextServiceAvailable: Seconds,
  normalized: NormalizedSimulationOptions,
): ResolvedRun {
  const serviceReadySecond =
    actualEntrySecond + travelSeconds(movement.serviceAtDistanceMm, route.nominalSpeedMmPerSecond);
  const serviceStartSecond = Math.max(serviceReadySecond, nextServiceAvailable);
  const serviceEndSecond = serviceStartSecond + deriveServiceDwellSeconds(world, truck);
  const afterServiceDistance = polylineLengthMm(route) - movement.serviceAtDistanceMm;
  const unboundedCompletion =
    serviceEndSecond + travelSeconds(afterServiceDistance, route.nominalSpeedMmPerSecond);
  const { completedSecond, exitGateQueueSeconds } = resolveExitCompletion(
    world,
    route,
    unboundedCompletion,
    normalized,
  );
  const serviceQueueSeconds = serviceStartSecond - serviceReadySecond;
  const entryGateQueueSeconds = actualEntrySecond - effectiveArrival;
  const gateQueueSeconds = entryGateQueueSeconds + exitGateQueueSeconds;
  return {
    movement,
    truck,
    route,
    effectiveArrivalSecond: effectiveArrival,
    arrivalDelaySeconds,
    actualEntrySecond,
    serviceReadySecond,
    serviceStartSecond,
    serviceEndSecond,
    completedSecond,
    entryGateQueueSeconds,
    exitGateQueueSeconds,
    gateQueueSeconds,
    serviceQueueSeconds,
    queueSeconds: gateQueueSeconds + serviceQueueSeconds,
    turnaroundSeconds:
      (completedSecond ?? world.settings.horizonSeconds) - movement.scheduledArrivalSecond,
    reversingCount: 0,
  };
}

function buildMeteredTrajectory(run: ResolvedRun, horizonSeconds: Seconds): MeteredTrajectory {
  if (
    run.actualEntrySecond === null ||
    run.serviceEndSecond === null ||
    run.serviceQueueSeconds !== 0
  ) {
    throw new Error("Pump-metered admission requires a queue-free resolved trajectory.");
  }
  const durationSeconds = (run.completedSecond ?? horizonSeconds) - run.actualEntrySecond;
  const points: PointMm[] = [];
  for (let offset = 0; offset <= durationSeconds; offset += 1) {
    points.push(
      pointAlongPolyline(run.route, distanceTravelledAt(run, run.actualEntrySecond + offset)).point,
    );
  }
  return { entrySecond: run.actualEntrySecond, points };
}

function meteredTrajectoriesPhysicallyOverlap(
  world: SiteWorld,
  candidateEntrySecond: Seconds,
  candidatePoints: readonly PointMm[],
  admitted: MeteredTrajectory,
): boolean {
  const startSecond = Math.max(candidateEntrySecond, admitted.entrySecond);
  const endSecond = Math.min(
    candidateEntrySecond + candidatePoints.length - 1,
    admitted.entrySecond + admitted.points.length - 1,
    world.settings.horizonSeconds,
  );
  for (let second = startSecond; second <= endSecond; second += 1) {
    const candidatePoint = candidatePoints[second - candidateEntrySecond];
    const admittedPoint = admitted.points[second - admitted.entrySecond];
    if (candidatePoint === undefined || admittedPoint === undefined) continue;
    const clearance = distanceMm(candidatePoint, admittedPoint) - world.settings.truckRadiusMm * 2;
    if (clearance < 0) return true;
  }
  return false;
}

function countTraversedReverseSegments(run: ResolvedRun, horizonSeconds: Seconds): number {
  if (run.actualEntrySecond === null) return 0;
  const travelled = distanceTravelledAt(run, horizonSeconds);
  let segmentStart = 0;
  let count = 0;
  for (let index = 0; index < run.route.points.length - 1; index += 1) {
    if (run.route.reverseSegmentIndexes.includes(index) && travelled > segmentStart) count += 1;
    const start = run.route.points[index];
    const end = run.route.points[index + 1];
    if (start !== undefined && end !== undefined) segmentStart += distanceMm(start, end);
  }
  return count;
}

function resolveRuns(
  world: SiteWorld,
  plan: ShiftPlan,
  options: SimulationOptions | undefined,
): readonly ResolvedRun[] {
  validateCompiledRoutes(world, plan);
  assertGateReleaseControl(plan);
  const planRoutes = resolvePlanRoutes(world, plan);
  const normalizedOptions = normalizeSimulationOptions(world, options);
  const nextGateEntry = new Map<string, Seconds>();
  const admittedMeteredTrajectories: MeteredTrajectory[] = [];
  let nextMeteredServiceAvailable = 0;
  const ordered = [...plan.movements].sort(
    (left, right) =>
      effectiveArrivalSecond(left, normalizedOptions) -
        effectiveArrivalSecond(right, normalizedOptions) || left.id.localeCompare(right.id),
  );
  const gateResolved = ordered.map((movement): ResolvedRun => {
    assertInteger(movement.scheduledArrivalSecond, `${movement.id}.scheduledArrivalSecond`);
    const truck = getRequired(world.trucks, movement.truckId, "truck");
    const route = getRequired(planRoutes, movement.routeId, "route");
    const gate = getRequired(world.gates, route.entryGateId, "gate");
    const routeLength = polylineLengthMm(route);
    if (route.nominalSpeedMmPerSecond <= 0) {
      throw new Error(`Route ${route.id} has a non-positive speed.`);
    }
    if (movement.serviceAtDistanceMm < 0 || movement.serviceAtDistanceMm > routeLength) {
      throw new Error(`Movement ${movement.id} service point is outside route ${route.id}.`);
    }
    if (isCompiledSiteRoute(route) && movement.serviceAtDistanceMm !== route.serviceAtDistanceMm) {
      throw new Error(
        `Movement ${movement.id} service point must match compiled route ${route.id}.`,
      );
    }
    const derivedDwellSeconds = deriveServiceDwellSeconds(world, truck);
    if (movement.serviceDwellSeconds !== derivedDwellSeconds) {
      throw new Error(
        `Movement ${movement.id} service dwell must be server-derived as ${derivedDwellSeconds} seconds.`,
      );
    }
    if (
      movement.scheduledArrivalSecond < truck.arrivalWindow.startSecond ||
      movement.scheduledArrivalSecond > truck.arrivalWindow.endSecond
    ) {
      throw new Error(
        `Movement ${movement.id} schedules ${truck.label} outside its arrival window.`,
      );
    }
    const arrivalDelaySeconds = normalizedOptions.delaysByTruckId.get(truck.id) ?? 0;
    const effectiveArrival = movement.scheduledArrivalSecond + arrivalDelaySeconds;
    const constrainedGate = world.lockedConstraints.find(
      (constraint): constraint is GateStateConstraint =>
        constraint.kind === "gate_state" && constraint.gateId === gate.id,
    );
    if ((constrainedGate?.requiredState ?? gate.state) === "closed") {
      const gateQueueSeconds = Math.max(0, world.settings.horizonSeconds - effectiveArrival);
      return {
        movement,
        truck,
        route,
        effectiveArrivalSecond: effectiveArrival,
        arrivalDelaySeconds,
        actualEntrySecond: null,
        serviceReadySecond: null,
        serviceStartSecond: null,
        serviceEndSecond: null,
        completedSecond: null,
        entryGateQueueSeconds: gateQueueSeconds,
        exitGateQueueSeconds: 0,
        gateQueueSeconds,
        serviceQueueSeconds: 0,
        queueSeconds: gateQueueSeconds,
        turnaroundSeconds: Math.max(
          0,
          world.settings.horizonSeconds - movement.scheduledArrivalSecond,
        ),
        reversingCount: 0,
      };
    }
    const travelToServiceSeconds = travelSeconds(
      movement.serviceAtDistanceMm,
      route.nominalSpeedMmPerSecond,
    );
    const pumpMeteredEntrySecond =
      plan.gateReleaseControl?.kind === "pump_metered"
        ? Math.max(0, nextMeteredServiceAvailable - travelToServiceSeconds)
        : 0;
    const gateClosures = normalizedOptions.closuresByGateId.get(gate.id) ?? [];
    let actualEntrySecond = advanceBeyondGateClosures(
      Math.max(
        effectiveArrival,
        nextGateEntry.get(gate.id) ?? effectiveArrival,
        pumpMeteredEntrySecond,
      ),
      gateClosures,
    );
    if (plan.gateReleaseControl?.kind === "pump_metered") {
      let meteredRun = meteredRunAtEntry(
        world,
        movement,
        truck,
        route,
        effectiveArrival,
        arrivalDelaySeconds,
        actualEntrySecond,
        nextMeteredServiceAvailable,
        normalizedOptions,
      );
      let candidateTrajectory = buildMeteredTrajectory(
        meteredRun,
        world.settings.horizonSeconds,
      ).points;
      while (
        actualEntrySecond <= world.settings.horizonSeconds &&
        admittedMeteredTrajectories.some((admitted) =>
          meteredTrajectoriesPhysicallyOverlap(
            world,
            actualEntrySecond,
            candidateTrajectory,
            admitted,
          ),
        )
      ) {
        actualEntrySecond = advanceBeyondGateClosures(actualEntrySecond + 1, gateClosures);
        meteredRun = meteredRunAtEntry(
          world,
          movement,
          truck,
          route,
          effectiveArrival,
          arrivalDelaySeconds,
          actualEntrySecond,
          nextMeteredServiceAvailable,
          normalizedOptions,
        );
        candidateTrajectory = buildMeteredTrajectory(
          meteredRun,
          world.settings.horizonSeconds,
        ).points;
      }
      nextGateEntry.set(gate.id, actualEntrySecond + gate.entryHeadwaySeconds);
      nextMeteredServiceAvailable =
        (meteredRun.serviceEndSecond ?? world.settings.horizonSeconds) +
        physicalServiceClearanceSeconds(world, route);
      admittedMeteredTrajectories.push({
        entrySecond: actualEntrySecond,
        points: candidateTrajectory,
      });
      return meteredRun;
    }
    nextGateEntry.set(gate.id, actualEntrySecond + gate.entryHeadwaySeconds);
    const serviceReadySecond = actualEntrySecond + travelToServiceSeconds;
    return {
      movement,
      truck,
      route,
      effectiveArrivalSecond: effectiveArrival,
      arrivalDelaySeconds,
      actualEntrySecond,
      serviceReadySecond,
      serviceStartSecond: null,
      serviceEndSecond: null,
      completedSecond: null,
      entryGateQueueSeconds: actualEntrySecond - effectiveArrival,
      exitGateQueueSeconds: 0,
      gateQueueSeconds: actualEntrySecond - effectiveArrival,
      serviceQueueSeconds: 0,
      queueSeconds: actualEntrySecond - effectiveArrival,
      turnaroundSeconds: 0,
      reversingCount: 0,
    };
  });

  const serviceOrder = gateResolved
    .filter(
      (run): run is ResolvedRun & { readonly serviceReadySecond: Seconds } =>
        run.serviceReadySecond !== null,
    )
    .sort(
      (left, right) =>
        left.serviceReadySecond - right.serviceReadySecond ||
        left.movement.id.localeCompare(right.movement.id),
    );
  const resolvedByMovement = new Map<string, ResolvedRun>();
  let nextServiceAvailable = 0;
  for (const run of serviceOrder) {
    const serviceStartSecond = Math.max(run.serviceReadySecond, nextServiceAvailable);
    const serviceEndSecond = serviceStartSecond + deriveServiceDwellSeconds(world, run.truck);
    const physicalClearanceSeconds = physicalServiceClearanceSeconds(world, run.route);
    nextServiceAvailable = serviceEndSecond + physicalClearanceSeconds;
    const afterServiceDistance = polylineLengthMm(run.route) - run.movement.serviceAtDistanceMm;
    const unboundedCompletion =
      serviceEndSecond + travelSeconds(afterServiceDistance, run.route.nominalSpeedMmPerSecond);
    const { completedSecond, exitGateQueueSeconds } = resolveExitCompletion(
      world,
      run.route,
      unboundedCompletion,
      normalizedOptions,
    );
    const serviceQueueSeconds = serviceStartSecond - run.serviceReadySecond;
    const gateQueueSeconds = run.entryGateQueueSeconds + exitGateQueueSeconds;
    const queueSeconds = gateQueueSeconds + serviceQueueSeconds;
    const resolved: ResolvedRun = {
      ...run,
      serviceStartSecond,
      serviceEndSecond,
      completedSecond,
      exitGateQueueSeconds,
      gateQueueSeconds,
      serviceQueueSeconds,
      queueSeconds,
      turnaroundSeconds:
        (completedSecond ?? world.settings.horizonSeconds) - run.movement.scheduledArrivalSecond,
      reversingCount: 0,
    };
    resolvedByMovement.set(run.movement.id, resolved);
  }

  return gateResolved.map((run) => {
    const resolved = resolvedByMovement.get(run.movement.id) ?? run;
    return {
      ...resolved,
      reversingCount: countTraversedReverseSegments(resolved, world.settings.horizonSeconds),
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

function queuePointBeforeRoute(route: SiteRoute, rank: number): PointMm {
  const start = route.points[0];
  const next = route.points[1];
  if (start === undefined || next === undefined) throw new Error(`Route ${route.id} has no entry.`);
  const length = Math.hypot(next.x - start.x, next.z - start.z);
  if (length === 0) throw new Error(`Route ${route.id} begins with a zero-length segment.`);
  const offset = (rank + 1) * QUEUE_SPACING_MM;
  return {
    x: Math.round(start.x - ((next.x - start.x) / length) * offset),
    z: Math.round(start.z - ((next.z - start.z) / length) * offset),
  };
}

function queueRanks(
  runs: readonly ResolvedRun[],
  second: Seconds,
): {
  readonly gate: ReadonlyMap<string, number>;
  readonly service: ReadonlyMap<string, number>;
  readonly maximumGateQueueLength: number;
} {
  const gateWaiting = runs
    .filter(
      (run) =>
        second >= run.effectiveArrivalSecond &&
        (run.actualEntrySecond === null || second < run.actualEntrySecond),
    )
    .sort(
      (left, right) =>
        left.route.entryGateId.localeCompare(right.route.entryGateId) ||
        left.effectiveArrivalSecond - right.effectiveArrivalSecond ||
        left.movement.id.localeCompare(right.movement.id),
    );
  const serviceWaiting = runs
    .filter(
      (run) =>
        run.serviceReadySecond !== null &&
        run.serviceStartSecond !== null &&
        second >= run.serviceReadySecond &&
        second < run.serviceStartSecond,
    )
    .sort(
      (left, right) =>
        (left.serviceReadySecond ?? 0) - (right.serviceReadySecond ?? 0) ||
        left.movement.id.localeCompare(right.movement.id),
    );
  const gateCounts = new Map<string, number>();
  const gateRanks = new Map<string, number>();
  for (const run of gateWaiting) {
    const rank = gateCounts.get(run.route.entryGateId) ?? 0;
    gateRanks.set(run.movement.id, rank);
    gateCounts.set(run.route.entryGateId, rank + 1);
  }
  return {
    gate: gateRanks,
    service: new Map(serviceWaiting.map((run, index) => [run.movement.id, index])),
    maximumGateQueueLength: Math.max(0, ...gateCounts.values()),
  };
}

function truckPointAt(
  run: ResolvedRun,
  second: Seconds,
  gateQueueRank: number | undefined,
  serviceQueueRank: number | undefined,
): PointMm | null {
  if (second < run.effectiveArrivalSecond) return null;
  if (run.completedSecond !== null && second > run.completedSecond) return null;
  if (gateQueueRank !== undefined) return queuePointBeforeRoute(run.route, gateQueueRank);
  if (run.actualEntrySecond === null) return null;
  if (serviceQueueRank !== undefined) {
    return pointAlongPolyline(
      run.route,
      Math.max(0, run.movement.serviceAtDistanceMm - (serviceQueueRank + 1) * QUEUE_SPACING_MM),
    ).point;
  }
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
    key: `${kind}:${severity}:${orderedIds.join(":")}`,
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
    if (constraint.kind !== "no_truck_area" || !pointInPolygon(truck.point, constraint.area)) {
      continue;
    }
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
  if (run.actualEntrySecond !== null || second < run.effectiveArrivalSecond) return null;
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

function pourIdleSeconds(runs: readonly ResolvedRun[]): Seconds {
  const spans = runs
    .filter(
      (
        run,
      ): run is ResolvedRun & {
        readonly serviceStartSecond: Seconds;
        readonly serviceEndSecond: Seconds;
      } => run.serviceStartSecond !== null && run.serviceEndSecond !== null,
    )
    .sort((left, right) => left.serviceStartSecond - right.serviceStartSecond);
  let idle = 0;
  for (let index = 1; index < spans.length; index += 1) {
    const previous = spans[index - 1];
    const current = spans[index];
    if (previous !== undefined && current !== undefined) {
      idle += Math.max(0, current.serviceStartSecond - previous.serviceEndSecond);
    }
  }
  return idle;
}

function runMetrics(
  world: SiteWorld,
  events: readonly SimulationEvent[],
  runs: readonly ResolvedRun[],
  emergencyBlockedSeconds: ReadonlySet<Seconds>,
  sidewalkBlockedSeconds: ReadonlySet<Seconds>,
  queuePeaks: QueuePeaks,
): SimulationMetrics {
  const combinedBlockage = new Set([...emergencyBlockedSeconds, ...sidewalkBlockedSeconds]);
  const workerEvents = events.filter((event) => event.kind === "worker_vehicle_proximity");
  const craneEvents = events.filter((event) => event.kind === "crane_zone_violation");
  const vehicleEvents = events.filter((event) => event.kind === "vehicle_vehicle_proximity");
  const overlapEvents = vehicleEvents.filter(
    (event) => event.minimumClearanceMm !== undefined && event.minimumClearanceMm < 0,
  );
  const completedRuns = runs.filter((run) => run.completedSecond !== null);
  const totalGateQueueSeconds = runs.reduce((sum, run) => sum + run.gateQueueSeconds, 0);
  const totalServiceQueueSeconds = runs.reduce((sum, run) => sum + run.serviceQueueSeconds, 0);
  const totalQueueSeconds = totalGateQueueSeconds + totalServiceQueueSeconds;
  const completedTurnaround = completedRuns.map((run) => run.turnaroundSeconds);
  const workerClearances = workerEvents.flatMap((event) =>
    event.minimumClearanceMm === undefined ? [] : [event.minimumClearanceMm],
  );
  const vehicleClearances = vehicleEvents.flatMap((event) =>
    event.minimumClearanceMm === undefined ? [] : [event.minimumClearanceMm],
  );
  const deliveredConcreteVolumeCubicYards = completedRuns.reduce(
    (sum, run) => sum + run.truck.capacityCubicYards,
    0,
  );
  const requiredConcreteVolumeCubicYards = world.pourRequirement.requiredVolumeCubicYards;
  const serviceStarts = runs.flatMap((run) =>
    run.serviceStartSecond === null ? [] : [run.serviceStartSecond],
  );
  const serviceEnds = runs.flatMap((run) =>
    run.serviceEndSecond === null ? [] : [run.serviceEndSecond],
  );
  return {
    conflictCount: events.length,
    criticalConflictCount: events.filter((event) => event.severity === "critical").length,
    blockingConflictCount: events.filter((event) => event.severity === "critical").length,
    blockageDurationSeconds: combinedBlockage.size,
    emergencyAccessBlockageSeconds: emergencyBlockedSeconds.size,
    publicSidewalkBlockageSeconds: sidewalkBlockedSeconds.size,
    reversingCount: runs.reduce((sum, run) => sum + run.reversingCount, 0),
    totalQueueSeconds,
    totalGateQueueSeconds,
    totalServiceQueueSeconds,
    averageQueueSeconds: runs.length === 0 ? 0 : Math.round(totalQueueSeconds / runs.length),
    maximumQueueLength: queuePeaks.combined,
    maximumGateQueueLength: queuePeaks.gate,
    maximumServiceQueueLength: queuePeaks.service,
    workerVehicleProximityEvents: workerEvents.length,
    minimumWorkerVehicleClearanceMm:
      workerClearances.length === 0 ? null : Math.min(...workerClearances),
    craneZoneViolations: craneEvents.length,
    craneZoneViolationSeconds: craneEvents.reduce((sum, event) => sum + event.durationSeconds, 0),
    vehicleOverlapEvents: overlapEvents.length,
    minimumVehicleClearanceMm:
      vehicleClearances.length === 0 ? null : Math.min(...vehicleClearances),
    averageTruckTurnaroundSeconds:
      completedTurnaround.length === 0
        ? 0
        : Math.round(
            completedTurnaround.reduce((sum, duration) => sum + duration, 0) /
              completedTurnaround.length,
          ),
    maximumTruckTurnaroundSeconds:
      completedTurnaround.length === 0 ? 0 : Math.max(...completedTurnaround),
    pourIdleSeconds: pourIdleSeconds(runs),
    firstUnloadStartSecond: serviceStarts.length === 0 ? null : Math.min(...serviceStarts),
    lastUnloadCompleteSecond: serviceEnds.length === 0 ? null : Math.max(...serviceEnds),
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

export function runSimulation(
  world: SiteWorld,
  plan: ShiftPlan,
  options?: SimulationOptions,
): SimulationReport {
  assertWorld(world);
  const runs = resolveRuns(world, plan, options);
  const episodes: MutableEpisode[] = [];
  const activeEpisodes = new Map<string, MutableEpisode>();
  const emergencyBlockedSeconds = new Set<Seconds>();
  const sidewalkBlockedSeconds = new Set<Seconds>();
  let maximumGateQueueLength = 0;
  let maximumServiceQueueLength = 0;
  let maximumQueueLength = 0;

  for (let second = 0; second <= world.settings.horizonSeconds; second += 1) {
    const ranks = queueRanks(runs, second);
    maximumGateQueueLength = Math.max(maximumGateQueueLength, ranks.maximumGateQueueLength);
    maximumServiceQueueLength = Math.max(maximumServiceQueueLength, ranks.service.size);
    maximumQueueLength = Math.max(maximumQueueLength, ranks.gate.size + ranks.service.size);
    const occurrences: Occurrence[] = [];
    const activeTrucks: ActiveTruck[] = [];
    for (const run of runs) {
      const blocked = occurrenceForBlockedRun(world, run, second);
      if (blocked !== null) occurrences.push(blocked);
      const point = truckPointAt(
        run,
        second,
        ranks.gate.get(run.movement.id),
        ranks.service.get(run.movement.id),
      );
      if (point === null) continue;
      const activeTruck = { run, point };
      activeTrucks.push(activeTruck);
      const spatialOccurrences = occurrenceForTruck(world, activeTruck, second);
      occurrences.push(...spatialOccurrences);
      if (
        spatialOccurrences.some((occurrence) => occurrence.kind === "emergency_access_blockage")
      ) {
        emergencyBlockedSeconds.add(second);
      }
      if (spatialOccurrences.some((occurrence) => occurrence.kind === "public_sidewalk_blockage")) {
        sidewalkBlockedSeconds.add(second);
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
          const physicalOverlap = clearance < 0;
          occurrences.push(
            eventOccurrence(
              "vehicle_vehicle_proximity",
              physicalOverlap ? "critical" : "warning",
              second,
              [left.run.truck.id, right.run.truck.id],
              averagePoint(left.point, right.point),
              physicalOverlap
                ? `${left.run.truck.label} physically overlaps ${right.run.truck.label}.`
                : `${left.run.truck.label} and ${right.run.truck.label} lose vehicle separation.`,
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
    serviceReadySecond: run.serviceReadySecond,
    serviceStartSecond: run.serviceStartSecond,
    serviceEndSecond: run.serviceEndSecond,
    completedSecond: run.completedSecond,
    entryGateQueueSeconds: run.entryGateQueueSeconds,
    exitGateQueueSeconds: run.exitGateQueueSeconds,
    gateQueueSeconds: run.gateQueueSeconds,
    serviceQueueSeconds: run.serviceQueueSeconds,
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
    metrics: runMetrics(world, events, runs, emergencyBlockedSeconds, sidewalkBlockedSeconds, {
      gate: maximumGateQueueLength,
      service: maximumServiceQueueLength,
      combined: maximumQueueLength,
    }),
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
