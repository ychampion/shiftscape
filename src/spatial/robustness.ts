import type {
  GateStateConstraint,
  Seconds,
  ShiftPlan,
  SimulationMetrics,
  SimulationReport,
  SiteWorld,
} from "./contracts.js";
import { groupHazardEpisodes } from "./hazard-episodes.js";
import { resolvePlanRoutes } from "./route-compiler.js";
import {
  runSimulation,
  type GateClosurePerturbation,
  type SimulationOptions,
  type SimulationPerturbation,
} from "./simulation.js";

export const OPERATIONAL_ROBUSTNESS_PROFILE = "operational-v1" as const;

const TRUCK_DELAY_SECONDS = 300;
const GATE_CLOSURE_SECONDS = 600;
const MAX_MOVEMENTS = 8;
const MAX_HORIZON_SECONDS = 7_200;
const MAX_PERTURBED_SCENARIOS = 12;
const MAX_CACHED_REPORTS = 2;

export type RobustnessFailureCode =
  | "critical_hazard"
  | "protected_access_blockage"
  | "vehicle_overlap"
  | "worker_proximity"
  | "crane_violation"
  | "incomplete_delivery";

export interface OperationalRobustnessScenario {
  readonly id: string;
  readonly label: string;
  readonly options: SimulationOptions;
}

export interface RobustnessScenarioSummary {
  readonly id: string;
  readonly label: string;
  readonly nominal: boolean;
  readonly passed: boolean;
  readonly failureCodes: readonly RobustnessFailureCode[];
  readonly hazardEpisodeCount: number;
  readonly criticalHazardEpisodeCount: number;
  readonly metrics: SimulationMetrics;
  readonly perturbations: readonly SimulationPerturbation[];
}

export interface RobustnessReport {
  readonly status: "robustness_simulated";
  readonly profile: typeof OPERATIONAL_ROBUSTNESS_PROFILE;
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly planId: string;
  /** Nominal evidence is always run and retained separately from perturbations. */
  readonly nominalReport: SimulationReport;
  readonly nominalSummary: RobustnessScenarioSummary;
  /** Perturbed conditions only; operational-v1 caps this array at twelve. */
  readonly scenarios: readonly RobustnessScenarioSummary[];
  readonly scenarioCount: number;
  readonly passedScenarioCount: number;
  readonly robust: boolean;
  /** May be nominal when the unperturbed plan is already the worst case. */
  readonly worstScenario: RobustnessScenarioSummary;
  /** Full forensic evidence is retained only for the selected worst condition. */
  readonly worstCaseReport: SimulationReport;
}

interface EvaluatedScenario {
  readonly summary: RobustnessScenarioSummary;
  readonly report: SimulationReport;
}

// Full forensic hydration and checkpoint-mismatch recovery replay deterministic evidence.
// Keep only the two most recent exact inputs, and clone both directions so callers retain the
// independent-value behavior of a fresh simulation run.
const reportCache = new Map<string, RobustnessReport>();

function robustnessInputKey(world: SiteWorld, plan: ShiftPlan): string | undefined {
  try {
    return JSON.stringify([world, plan]);
  } catch {
    return undefined;
  }
}

function cloneReport(report: RobustnessReport): RobustnessReport | undefined {
  try {
    return structuredClone(report);
  } catch {
    return undefined;
  }
}

function readCachedReport(key: string | undefined): RobustnessReport | undefined {
  if (key === undefined) return undefined;
  const cached = reportCache.get(key);
  if (cached === undefined) return undefined;
  const replay = cloneReport(cached);
  if (replay === undefined) {
    reportCache.delete(key);
    return undefined;
  }
  reportCache.delete(key);
  reportCache.set(key, cached);
  return replay;
}

function cacheReport(key: string | undefined, report: RobustnessReport): void {
  if (key === undefined) return;
  const cached = cloneReport(report);
  if (cached === undefined) return;
  reportCache.delete(key);
  reportCache.set(key, cached);
  while (reportCache.size > MAX_CACHED_REPORTS) {
    const oldestKey = reportCache.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    reportCache.delete(oldestKey);
  }
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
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

function assertOperationalBounds(world: SiteWorld, plan: ShiftPlan): void {
  if (plan.movements.length > MAX_MOVEMENTS) {
    throw new Error(
      `${OPERATIONAL_ROBUSTNESS_PROFILE} accepts at most ${MAX_MOVEMENTS} movements.`,
    );
  }
  if (world.settings.horizonSeconds > MAX_HORIZON_SECONDS) {
    throw new Error(
      `${OPERATIONAL_ROBUSTNESS_PROFILE} accepts a horizon of at most ${MAX_HORIZON_SECONDS} seconds.`,
    );
  }
}

function effectiveGateIsOpen(world: SiteWorld, gateId: string): boolean {
  const gate = getRequired(world.gates, gateId, "gate");
  const constraint = world.lockedConstraints.find(
    (candidate): candidate is GateStateConstraint =>
      candidate.kind === "gate_state" && candidate.gateId === gateId,
  );
  return (constraint?.requiredState ?? gate.state) === "open";
}

function closureWindow(
  gateId: string,
  startSecond: Seconds,
  horizonSeconds: Seconds,
): GateClosurePerturbation {
  const clippedStart = Math.min(horizonSeconds, Math.max(0, startSecond));
  const clippedEnd = Math.min(horizonSeconds, startSecond + GATE_CLOSURE_SECONDS - 1);
  return {
    kind: "gate_closure",
    gateId,
    startSecond: clippedStart,
    endSecond: Math.max(clippedStart, clippedEnd),
  };
}

function perturbationKey(options: SimulationOptions): string {
  return JSON.stringify(options.perturbations);
}

/**
 * Builds the fixed, server-owned operational-v1 matrix. It never samples or
 * accepts caller-supplied conditions.
 */
export function buildOperationalRobustnessMatrix(
  world: SiteWorld,
  plan: ShiftPlan,
  nominalReport: SimulationReport = runSimulation(world, plan),
): readonly OperationalRobustnessScenario[] {
  assertOperationalBounds(world, plan);
  const planRoutes = resolvePlanRoutes(world, plan);
  const truckIds = [...new Set(plan.movements.map((movement) => movement.truckId))].sort(
    compareText,
  );
  const delayScenarios: OperationalRobustnessScenario[] = truckIds.map((truckId) => {
    const truck = getRequired(world.trucks, truckId, "truck");
    return {
      id: `delay:${truckId}:${TRUCK_DELAY_SECONDS}`,
      label: `${truck.label} arrives ${TRUCK_DELAY_SECONDS / 60} minutes late`,
      options: {
        perturbations: [{ kind: "truck_delay", truckId, delaySeconds: TRUCK_DELAY_SECONDS }],
      },
    };
  });

  const operationalMomentsByGateId = new Map<string, Seconds[]>();
  const nominalRuns = new Map(nominalReport.truckRuns.map((run) => [run.movementId, run] as const));
  const addGateMoment = (gateId: string, second: Seconds) => {
    if (!effectiveGateIsOpen(world, gateId)) return;
    const moments = operationalMomentsByGateId.get(gateId) ?? [];
    moments.push(second);
    operationalMomentsByGateId.set(gateId, moments);
  };
  for (const movement of plan.movements) {
    const route = getRequired(planRoutes, movement.routeId, "route");
    addGateMoment(route.entryGateId, movement.scheduledArrivalSecond);
    const completedSecond = nominalRuns.get(movement.id)?.completedSecond;
    if (completedSecond !== null && completedSecond !== undefined) {
      addGateMoment(route.exitGateId, completedSecond);
    }
  }

  const closureScenarios: OperationalRobustnessScenario[] = [];
  for (const [gateId, unsortedMoments] of [...operationalMomentsByGateId.entries()].sort(
    ([left], [right]) => compareText(left, right),
  )) {
    const moments = [...unsortedMoments].sort((left, right) => left - right);
    const firstMoment = moments[0];
    const lowerMedianMoment = moments[Math.floor((moments.length - 1) / 2)];
    if (firstMoment === undefined || lowerMedianMoment === undefined) continue;
    const gate = getRequired(world.gates, gateId, "gate");
    const conditions = [
      {
        phase: "opening",
        label: `${gate.name} unavailable around first delivery`,
        closure: closureWindow(gateId, firstMoment - 60, world.settings.horizonSeconds),
      },
      {
        phase: "mid",
        label: `${gate.name} unavailable during the delivery sequence`,
        closure: closureWindow(gateId, lowerMedianMoment - 300, world.settings.horizonSeconds),
      },
    ] as const;
    for (const condition of conditions) {
      closureScenarios.push({
        id: `closure:${gateId}:${condition.phase}:${condition.closure.startSecond}-${condition.closure.endSecond}`,
        label: condition.label,
        options: { perturbations: [condition.closure] },
      });
    }
  }

  const seen = new Set<string>();
  const uniqueClosures = closureScenarios
    .sort((left, right) => compareText(left.id, right.id))
    .filter((scenario) => {
      const key = perturbationKey(scenario.options);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const remainingCapacity = Math.max(0, MAX_PERTURBED_SCENARIOS - delayScenarios.length);
  return [...delayScenarios, ...uniqueClosures.slice(0, remainingCapacity)].sort((left, right) =>
    compareText(left.id, right.id),
  );
}

function failureCodes(report: SimulationReport): readonly RobustnessFailureCode[] {
  const codes: RobustnessFailureCode[] = [];
  const criticalHazardCount = groupHazardEpisodes(report.events).filter(
    (episode) => episode.severity === "critical",
  ).length;
  if (criticalHazardCount > 0) codes.push("critical_hazard");
  if (
    report.metrics.emergencyAccessBlockageSeconds > 0 ||
    report.metrics.publicSidewalkBlockageSeconds > 0
  ) {
    codes.push("protected_access_blockage");
  }
  if (report.metrics.vehicleOverlapEvents > 0) codes.push("vehicle_overlap");
  if (report.metrics.workerVehicleProximityEvents > 0) codes.push("worker_proximity");
  if (report.metrics.craneZoneViolations > 0) codes.push("crane_violation");
  if (!report.metrics.concreteVolumeRequirementMet) codes.push("incomplete_delivery");
  return codes;
}

function summarize(
  id: string,
  label: string,
  report: SimulationReport,
  perturbations: readonly SimulationPerturbation[],
  nominal: boolean,
): RobustnessScenarioSummary {
  const episodes = groupHazardEpisodes(report.events);
  const failures = failureCodes(report);
  return {
    id,
    label,
    nominal,
    passed: failures.length === 0,
    failureCodes: failures,
    hazardEpisodeCount: episodes.length,
    criticalHazardEpisodeCount: episodes.filter((episode) => episode.severity === "critical")
      .length,
    metrics: report.metrics,
    perturbations,
  };
}

function compareWorst(left: EvaluatedScenario, right: EvaluatedScenario): number {
  const leftIncomplete = left.report.metrics.remainingConcreteVolumeCubicYards;
  const rightIncomplete = right.report.metrics.remainingConcreteVolumeCubicYards;
  const leftLastUnload = left.report.metrics.lastUnloadCompleteSecond;
  const rightLastUnload = right.report.metrics.lastUnloadCompleteSecond;
  const comparisons = [
    Number(!right.summary.passed) - Number(!left.summary.passed),
    right.summary.criticalHazardEpisodeCount - left.summary.criticalHazardEpisodeCount,
    right.report.metrics.blockageDurationSeconds - left.report.metrics.blockageDurationSeconds,
    right.report.metrics.vehicleOverlapEvents - left.report.metrics.vehicleOverlapEvents,
    right.report.metrics.workerVehicleProximityEvents -
      left.report.metrics.workerVehicleProximityEvents,
    right.report.metrics.craneZoneViolations - left.report.metrics.craneZoneViolations,
    rightIncomplete - leftIncomplete,
    Number(rightLastUnload === null) - Number(leftLastUnload === null),
    (rightLastUnload ?? 0) - (leftLastUnload ?? 0),
    right.report.metrics.totalQueueSeconds - left.report.metrics.totalQueueSeconds,
  ];
  for (const comparison of comparisons) {
    if (comparison !== 0) return comparison;
  }
  return compareText(left.summary.id, right.summary.id);
}

export function runOperationalRobustness(world: SiteWorld, plan: ShiftPlan): RobustnessReport {
  assertOperationalBounds(world, plan);
  const inputKey = robustnessInputKey(world, plan);
  const cached = readCachedReport(inputKey);
  if (cached !== undefined) return cached;
  const nominalReport = runSimulation(world, plan);
  const nominalEvaluation: EvaluatedScenario = {
    summary: summarize("nominal", "Nominal plan", nominalReport, [], true),
    report: nominalReport,
  };
  const evaluatedScenarios = buildOperationalRobustnessMatrix(world, plan, nominalReport).map(
    (scenario): EvaluatedScenario => {
      const report = runSimulation(world, plan, scenario.options);
      return {
        summary: summarize(
          scenario.id,
          scenario.label,
          report,
          scenario.options.perturbations,
          false,
        ),
        report,
      };
    },
  );
  const worst = [nominalEvaluation, ...evaluatedScenarios].sort(compareWorst)[0];
  if (worst === undefined) throw new Error("Operational robustness requires nominal evidence.");
  const scenarios = evaluatedScenarios.map((scenario) => scenario.summary);
  const report: RobustnessReport = {
    status: "robustness_simulated",
    profile: OPERATIONAL_ROBUSTNESS_PROFILE,
    worldRevision: world.revision,
    planRevision: plan.revision,
    planId: plan.id,
    nominalReport,
    nominalSummary: nominalEvaluation.summary,
    scenarios,
    scenarioCount: scenarios.length,
    passedScenarioCount: scenarios.filter((scenario) => scenario.passed).length,
    robust: nominalEvaluation.summary.passed && scenarios.every((scenario) => scenario.passed),
    worstScenario: worst.summary,
    worstCaseReport: worst.report,
  };
  cacheReport(inputKey, report);
  return report;
}
