import { describe, expect, it } from "vitest";

import {
  createRiversideScenario,
  riversideBaselinePlan,
  riversideGateACompiledRoute,
  riversideGateBCompiledRoute,
  riversideGateBProposal,
  riversideRecoveredProposal,
} from "../site/index.js";
import {
  deriveRequiredGateReleaseControl,
  rehearseProposal,
  runSimulation,
  type ShiftPlan,
  type SiteWorld,
} from "./index.js";

const baselineGoldenMetrics = {
  conflictCount: 264,
  criticalConflictCount: 235,
  blockingConflictCount: 235,
  blockageDurationSeconds: 583,
  emergencyAccessBlockageSeconds: 583,
  publicSidewalkBlockageSeconds: 0,
  reversingCount: 16,
  totalQueueSeconds: 5_712,
  totalGateQueueSeconds: 0,
  totalServiceQueueSeconds: 5_712,
  averageQueueSeconds: 714,
  maximumQueueLength: 3,
  maximumGateQueueLength: 0,
  maximumServiceQueueLength: 3,
  workerVehicleProximityEvents: 172,
  minimumWorkerVehicleClearanceMm: -1_451,
  craneZoneViolations: 15,
  craneZoneViolationSeconds: 3_356,
  vehicleOverlapEvents: 16,
  minimumVehicleClearanceMm: -2_891,
  averageTruckTurnaroundSeconds: 1_567,
  maximumTruckTurnaroundSeconds: 2_281,
  pourIdleSeconds: 168,
  firstUnloadStartSecond: 2_027,
  lastUnloadCompleteSecond: 6_035,
  completedTruckCount: 8,
  requiredConcreteVolumeCubicYards: 80,
  deliveredConcreteVolumeCubicYards: 80,
  remainingConcreteVolumeCubicYards: 0,
  concreteVolumeRequirementMet: true,
} as const;

const gateBGoldenMetrics = {
  conflictCount: 7,
  criticalConflictCount: 0,
  blockingConflictCount: 0,
  blockageDurationSeconds: 0,
  emergencyAccessBlockageSeconds: 0,
  publicSidewalkBlockageSeconds: 0,
  reversingCount: 0,
  totalQueueSeconds: 0,
  totalGateQueueSeconds: 0,
  totalServiceQueueSeconds: 0,
  averageQueueSeconds: 0,
  maximumQueueLength: 0,
  maximumGateQueueLength: 0,
  maximumServiceQueueLength: 0,
  workerVehicleProximityEvents: 0,
  minimumWorkerVehicleClearanceMm: null,
  craneZoneViolations: 0,
  craneZoneViolationSeconds: 0,
  vehicleOverlapEvents: 0,
  minimumVehicleClearanceMm: 1_508,
  averageTruckTurnaroundSeconds: 942,
  maximumTruckTurnaroundSeconds: 942,
  pourIdleSeconds: 168,
  firstUnloadStartSecond: 2_033,
  lastUnloadCompleteSecond: 6_041,
  completedTruckCount: 8,
  requiredConcreteVolumeCubicYards: 80,
  deliveredConcreteVolumeCubicYards: 80,
  remainingConcreteVolumeCubicYards: 0,
  concreteVolumeRequirementMet: true,
} as const;

const recoveredGoldenMetrics = {
  ...gateBGoldenMetrics,
  conflictCount: 0,
  minimumVehicleClearanceMm: null,
  averageTruckTurnaroundSeconds: 894,
  maximumTruckTurnaroundSeconds: 894,
  firstUnloadStartSecond: 2_056,
  lastUnloadCompleteSecond: 6_064,
} as const;

describe("fixed-step spatial rehearsal", () => {
  it("locks exact golden baseline, Gate B, and recovered rehearsal metrics", () => {
    const scenario = createRiversideScenario();
    const baseline = runSimulation(scenario.initialWorld, scenario.baselinePlan);
    const replay = runSimulation(scenario.initialWorld, scenario.baselinePlan);
    const gateB = runSimulation(scenario.initialWorld, riversideGateBProposal.plan);
    const recovered = rehearseProposal(scenario.constrainedWorld, scenario.recoveredProposal);

    expect(JSON.stringify(replay)).toBe(JSON.stringify(baseline));
    expect(recovered.status).toBe("simulated");
    if (recovered.status !== "simulated") throw new Error("Recovered proposal unexpectedly stale.");
    expect(baseline.metrics).toEqual(baselineGoldenMetrics);
    expect(gateB.metrics).toEqual(gateBGoldenMetrics);
    expect(recovered.metrics).toEqual(recoveredGoldenMetrics);
    expect(scenario.baselinePlan.gateReleaseControl).toBeUndefined();
    expect(riversideGateBProposal.plan.gateReleaseControl).toEqual(
      deriveRequiredGateReleaseControl(scenario.initialWorld),
    );
    expect(scenario.recoveredProposal.plan.gateReleaseControl).toEqual(
      deriveRequiredGateReleaseControl(scenario.constrainedWorld),
    );
    expect(baseline.truckRuns.map((run) => run.serviceQueueSeconds)).toEqual([
      0, 204, 408, 612, 816, 1_020, 1_224, 1_428,
    ]);
    expect(baseline.truckRuns.map((run) => run.serviceStartSecond)).toEqual([
      2_027, 2_531, 3_035, 3_539, 4_043, 4_547, 5_051, 5_555,
    ]);
    expect(gateB.truckRuns.map((run) => run.serviceStartSecond)).toEqual([
      2_033, 2_537, 3_041, 3_545, 4_049, 4_553, 5_057, 5_561,
    ]);
    expect(recovered.truckRuns.map((run) => run.serviceStartSecond)).toEqual([
      2_056, 2_560, 3_064, 3_568, 4_072, 4_576, 5_080, 5_584,
    ]);
    expect(scenario.initialWorld.trucks).toHaveLength(8);
    expect(
      scenario.initialWorld.trucks.reduce((total, truck) => total + truck.capacityCubicYards, 0),
    ).toBe(80);
    expect(baseline.metrics.completedTruckCount).toBe(8);
    expect(baseline.metrics.deliveredConcreteVolumeCubicYards).toBe(80);
    expect(baseline.metrics.concreteVolumeRequirementMet).toBe(true);
    expect(recovered.metrics.completedTruckCount).toBe(8);
    expect(recovered.metrics.requiredConcreteVolumeCubicYards).toBe(80);
    expect(recovered.metrics.deliveredConcreteVolumeCubicYards).toBe(80);
    expect(recovered.metrics.remainingConcreteVolumeCubicYards).toBe(0);
    expect(recovered.metrics.concreteVolumeRequirementMet).toBe(true);
    expect(
      baseline.events.every(
        (event) => Number.isSafeInteger(event.focus.x) && Number.isSafeInteger(event.focus.z),
      ),
    ).toBe(true);
  });

  it("holds a missed pump slot at Gate A until the shared loop clears", () => {
    const scenario = createRiversideScenario();
    const delayed = runSimulation(scenario.constrainedWorld, scenario.recoveredProposal.plan, {
      perturbations: [{ kind: "truck_delay", truckId: "truck-02", delaySeconds: 300 }],
    });
    const midSequenceClosure = runSimulation(
      scenario.constrainedWorld,
      scenario.recoveredProposal.plan,
      {
        perturbations: [
          { kind: "gate_closure", gateId: "gate-a", startSecond: 3_012, endSecond: 3_611 },
        ],
      },
    );

    expect(delayed.truckRuns[1]).toMatchObject({
      truckId: "truck-02",
      actualEntrySecond: 2_695,
      serviceStartSecond: 2_951,
      gateQueueSeconds: 91,
      serviceQueueSeconds: 0,
    });
    for (const report of [delayed, midSequenceClosure]) {
      expect(report.events).toHaveLength(0);
      expect(report.metrics.criticalConflictCount).toBe(0);
      expect(report.metrics.vehicleOverlapEvents).toBe(0);
      expect(report.metrics.totalServiceQueueSeconds).toBe(0);
      expect(report.metrics.completedTruckCount).toBe(8);
      expect(report.metrics.concreteVolumeRequirementMet).toBe(true);
    }
    expect(
      midSequenceClosure.truckRuns.reduce((total, run) => total + run.entryGateQueueSeconds, 0),
    ).toBe(1_955);
    expect(
      midSequenceClosure.truckRuns.reduce((total, run) => total + run.exitGateQueueSeconds, 0),
    ).toBe(414);
    expect(midSequenceClosure.metrics).toMatchObject({
      totalGateQueueSeconds: 2_369,
      lastUnloadCompleteSecond: 6_455,
    });
  });

  it("ranks simultaneous entry queues independently at Gate A and Gate B", () => {
    const scenario = createRiversideScenario();
    const plan: ShiftPlan = {
      id: "plan-dual-gate-queue",
      title: "Dual-gate queue partition",
      revision: 5,
      composedRoutes: [riversideGateACompiledRoute, riversideGateBCompiledRoute],
      gateReleaseControl: deriveRequiredGateReleaseControl(scenario.initialWorld),
      movements: riversideBaselinePlan.movements.map((movement, index) => {
        const route = index % 2 === 0 ? riversideGateACompiledRoute : riversideGateBCompiledRoute;
        return {
          ...movement,
          id: `dual-gate-${movement.truckId}`,
          routeId: route.id,
          serviceAtDistanceMm: route.serviceAtDistanceMm,
        };
      }),
    };
    const report = runSimulation(scenario.initialWorld, plan, {
      perturbations: [
        { kind: "gate_closure", gateId: "gate-a", startSecond: 1_700, endSecond: 4_000 },
        { kind: "gate_closure", gateId: "gate-b", startSecond: 1_700, endSecond: 4_000 },
      ],
    });

    expect(report.metrics.maximumGateQueueLength).toBe(4);
    expect(report.metrics.maximumQueueLength).toBe(8);
    const waitingAt3_900 = report.truckRuns.filter(
      (run) =>
        run.scheduledArrivalSecond <= 3_900 &&
        (run.actualEntrySecond === null || run.actualEntrySecond > 3_900),
    );
    expect(waitingAt3_900).toHaveLength(8);
    expect(
      waitingAt3_900.filter((run) => run.routeId === riversideGateACompiledRoute.id),
    ).toHaveLength(4);
    expect(
      waitingAt3_900.filter((run) => run.routeId === riversideGateBCompiledRoute.id),
    ).toHaveLength(4);
  });

  it("rejects caller-tuned fields on the server-owned metering enum", () => {
    const scenario = createRiversideScenario();
    const tunedPlan = {
      ...scenario.recoveredProposal.plan,
      gateReleaseControl: {
        kind: "pump_metered",
        holdAt: "entry_gate",
        releaseIntervalSeconds: 60,
      },
    } as ShiftPlan;

    expect(() => runSimulation(scenario.constrainedWorld, tunedPlan)).toThrow(
      "Unsupported or caller-tuned gate release control",
    );
  });

  it("refuses to rehearse a proposal after a human revision without silently rebasing it", () => {
    const scenario = createRiversideScenario();
    const result = rehearseProposal(scenario.constrainedWorld, scenario.firstProposal);
    expect(result.status).toBe("stale");
    if (result.status !== "stale") throw new Error("Gate B proposal unexpectedly ran.");
    expect(result.freshness.reasons[0]).toContain("read the live site again");
  });

  it("derives barrier conflicts from geometry rather than a canned result", () => {
    const scenario = createRiversideScenario();
    const baseline = runSimulation(scenario.initialWorld, riversideBaselinePlan);
    const movedWorld: SiteWorld = {
      ...scenario.initialWorld,
      barriers: scenario.initialWorld.barriers.map((barrier) =>
        barrier.id === "barrier-water-main"
          ? {
              ...barrier,
              path: {
                id: "barrier-water-main-moved",
                points: [
                  { x: 8_000, z: 72_000 },
                  { x: 18_000, z: 72_000 },
                ],
              },
            }
          : barrier,
      ),
    };
    const changed = runSimulation(movedWorld, riversideBaselinePlan);
    expect(
      baseline.events.filter((event) => event.kind === "barrier_conflict").length,
    ).toBeGreaterThan(0);
    expect(changed.events.filter((event) => event.kind === "barrier_conflict")).toHaveLength(0);
  });

  it("separates gate queue time from capacity-one discharge queue time", () => {
    const scenario = createRiversideScenario();
    const gateConstrainedWorld: SiteWorld = {
      ...scenario.initialWorld,
      gates: scenario.initialWorld.gates.map((gate) =>
        gate.id === "gate-a" ? { ...gate, entryHeadwaySeconds: 360 } : gate,
      ),
    };
    const baseline = runSimulation(scenario.initialWorld, riversideBaselinePlan);
    const constrained = runSimulation(gateConstrainedWorld, riversideBaselinePlan);

    expect(baseline.metrics.totalGateQueueSeconds).toBe(0);
    expect(baseline.metrics.totalServiceQueueSeconds).toBe(5_712);
    expect(constrained.metrics.totalGateQueueSeconds).toBe(1_680);
    expect(constrained.metrics.totalServiceQueueSeconds).toBe(4_032);
    expect(constrained.metrics.totalQueueSeconds).toBe(
      constrained.metrics.totalGateQueueSeconds + constrained.metrics.totalServiceQueueSeconds,
    );
  });

  it("rejects any persisted dwell that does not match the server-owned pump rate", () => {
    const scenario = createRiversideScenario();
    const tamperedPlan: ShiftPlan = {
      ...riversideBaselinePlan,
      id: "tampered-dwell-plan",
      movements: riversideBaselinePlan.movements.map((movement, index) =>
        index === 0 ? { ...movement, serviceDwellSeconds: 60 } : movement,
      ),
    };

    expect(() => runSimulation(scenario.initialWorld, tamperedPlan)).toThrow(
      "must be server-derived as 480 seconds",
    );
  });

  it("derives delivered volume from completed mixer runs", () => {
    const scenario = createRiversideScenario();
    const sevenMixerPlan: ShiftPlan = {
      ...riversideRecoveredProposal.plan,
      id: "seven-mixer-volume-check",
      movements: riversideRecoveredProposal.plan.movements.slice(0, 7),
    };
    const result = runSimulation(scenario.constrainedWorld, sevenMixerPlan);
    expect(result.metrics.completedTruckCount).toBe(7);
    expect(result.metrics.deliveredConcreteVolumeCubicYards).toBe(70);
    expect(result.metrics.remainingConcreteVolumeCubicYards).toBe(10);
    expect(result.metrics.concreteVolumeRequirementMet).toBe(false);
  });

  it("keeps exported seed objects aligned with factory instances", () => {
    const scenario = createRiversideScenario();
    expect(scenario.baselinePlan).toEqual(riversideBaselinePlan);
    expect(scenario.recoveredProposal).toEqual(riversideRecoveredProposal);
  });
});
