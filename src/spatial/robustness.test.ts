import { describe, expect, it } from "vitest";

import {
  createRiversideScenario,
  riversideGateACompiledRoute,
  riversideGateBCompiledRoute,
  riversideRecoveredProposal,
} from "../site/index.js";
import {
  buildOperationalRobustnessMatrix,
  compileRoute,
  deriveRequiredGateReleaseControl,
  runOperationalRobustness,
  runSimulation,
  type ShiftPlan,
  type SiteWorld,
} from "./index.js";

function withoutGateReleaseControl(plan: ShiftPlan): ShiftPlan {
  return {
    id: plan.id,
    title: plan.title,
    revision: plan.revision,
    composedRoutes: plan.composedRoutes,
    movements: plan.movements,
  };
}

describe("server-internal simulation perturbations", () => {
  it("reorders gate demand by effective arrival without counting supplier delay as queue", () => {
    const scenario = createRiversideScenario();
    const report = runSimulation(
      scenario.constrainedWorld,
      withoutGateReleaseControl(riversideRecoveredProposal.plan),
      {
        perturbations: [{ kind: "truck_delay", truckId: "truck-01", delaySeconds: 600 }],
      },
    );
    const first = report.truckRuns.find((run) => run.truckId === "truck-01");
    const second = report.truckRuns.find((run) => run.truckId === "truck-02");

    expect(first?.actualEntrySecond).toBe(2_400);
    expect(first?.gateQueueSeconds).toBe(0);
    expect(second?.actualEntrySecond).toBe(2_304);
    expect(second?.gateQueueSeconds).toBe(0);
    expect(report.truckRuns.slice(0, 2).map((run) => run.truckId)).toEqual([
      "truck-02",
      "truck-01",
    ]);
  });

  it("applies temporary gate closure before headway while retaining planned-window validation", () => {
    const scenario = createRiversideScenario();
    const headwayWorld: SiteWorld = {
      ...scenario.initialWorld,
      gates: scenario.initialWorld.gates.map((gate) =>
        gate.id === "gate-a" ? { ...gate, entryHeadwaySeconds: 360 } : gate,
      ),
    };
    const report = runSimulation(headwayWorld, scenario.baselinePlan, {
      perturbations: [
        { kind: "gate_closure", gateId: "gate-a", startSecond: 1_750, endSecond: 2_000 },
      ],
    });

    expect(report.truckRuns.slice(0, 3).map((run) => run.actualEntrySecond)).toEqual([
      2_001, 2_361, 2_721,
    ]);
    expect(report.truckRuns.slice(0, 3).map((run) => run.gateQueueSeconds)).toEqual([
      201, 261, 321,
    ]);

    const invalidPlan: ShiftPlan = {
      ...scenario.baselinePlan,
      id: "invalid-planned-arrival",
      movements: scenario.baselinePlan.movements.map((movement, index) =>
        index === 0 ? { ...movement, scheduledArrivalSecond: 1_699 } : movement,
      ),
    };
    expect(() =>
      runSimulation(headwayWorld, invalidPlan, {
        perturbations: [{ kind: "truck_delay", truckId: "truck-01", delaySeconds: 300 }],
      }),
    ).toThrow("outside its arrival window");
  });

  it("rejects malformed, duplicate, or unknown internal perturbations", () => {
    const scenario = createRiversideScenario();
    expect(() =>
      runSimulation(scenario.initialWorld, scenario.baselinePlan, {
        perturbations: [{ kind: "truck_delay", truckId: "truck-99", delaySeconds: 300 }],
      }),
    ).toThrow("Unknown truck truck-99");
    expect(() =>
      runSimulation(scenario.initialWorld, scenario.baselinePlan, {
        perturbations: [
          { kind: "truck_delay", truckId: "truck-01", delaySeconds: 300 },
          { kind: "truck_delay", truckId: "truck-01", delaySeconds: 300 },
        ],
      }),
    ).toThrow("more than one delay perturbation");
    expect(() =>
      runSimulation(scenario.initialWorld, scenario.baselinePlan, {
        perturbations: [
          { kind: "gate_closure", gateId: "gate-a", startSecond: 500, endSecond: 499 },
        ],
      }),
    ).toThrow("ordered interval inside the rehearsal horizon");
  });
});

describe("operational-v1 robustness rehearsal", () => {
  it("rehearses temporary closures at both ends of a runtime-composed cross-gate route", () => {
    const scenario = createRiversideScenario();
    const edgeIds = [
      "edge-a-enter",
      "edge-a-north",
      "edge-a-upper-east",
      "edge-a-drop",
      "edge-a-service-in",
      "edge-b-service-out",
      "edge-b-return-north",
      "edge-b-return-east",
      "edge-b-exit",
    ];
    const route = compileRoute(scenario.initialWorld, {
      id: "route-runtime-cross-gate",
      name: "Gate A entry · Gate B exit",
      edgeIds,
    });
    const plan: ShiftPlan = {
      id: "plan-runtime-cross-gate",
      title: "Runtime cross-gate composition",
      revision: 5,
      composedRoutes: [route],
      gateReleaseControl: deriveRequiredGateReleaseControl(scenario.initialWorld),
      movements: scenario.firstProposal.plan.movements.map((movement) => ({
        ...movement,
        id: `${movement.truckId}-runtime-cross-gate`,
        routeId: route.id,
        serviceAtDistanceMm: route.serviceAtDistanceMm,
      })),
    };
    const nominal = runSimulation(scenario.initialWorld, plan);
    const gateBClosures = buildOperationalRobustnessMatrix(
      scenario.initialWorld,
      plan,
      nominal,
    ).filter((candidate) => candidate.id.startsWith("closure:gate-b:"));

    expect(route.entryGateId).toBe("gate-a");
    expect(route.exitGateId).toBe("gate-b");
    expect(gateBClosures).toHaveLength(2);
    const firstClosure = gateBClosures[0];
    if (firstClosure === undefined) throw new Error("Expected a Gate B exit-closure scenario.");
    const closed = runSimulation(scenario.initialWorld, plan, firstClosure.options);
    expect(closed.truckRuns.map((run) => run.actualEntrySecond)).toEqual(
      nominal.truckRuns.map((run) => run.actualEntrySecond),
    );
    expect(closed.metrics.totalGateQueueSeconds).toBeGreaterThan(
      nominal.metrics.totalGateQueueSeconds,
    );
    expect(closed.truckRuns.some((run) => run.exitGateQueueSeconds > 0)).toBe(true);
    expect(closed).not.toEqual(nominal);
  });

  it("builds a deterministic bounded matrix and retains nominal plus worst-case evidence", () => {
    const scenario = createRiversideScenario();
    const first = runOperationalRobustness(
      scenario.constrainedWorld,
      riversideRecoveredProposal.plan,
    );
    const replay = runOperationalRobustness(
      structuredClone(scenario.constrainedWorld),
      structuredClone(riversideRecoveredProposal.plan),
    );

    expect(JSON.stringify(replay)).toBe(JSON.stringify(first));
    expect(replay).not.toBe(first);
    expect(replay.nominalReport).not.toBe(first.nominalReport);
    expect(replay.worstCaseReport).not.toBe(first.worstCaseReport);
    expect(first.nominalReport).toEqual(
      runSimulation(scenario.constrainedWorld, riversideRecoveredProposal.plan),
    );
    expect(first.scenarioCount).toBe(10);
    expect(
      first.scenarios.filter((scenarioResult) => scenarioResult.id.startsWith("delay:")),
    ).toHaveLength(8);
    expect(
      first.scenarios.filter((scenarioResult) => scenarioResult.id.startsWith("closure:")),
    ).toHaveLength(2);
    expect(first.scenarios.map((scenarioResult) => scenarioResult.id)).toEqual(
      [...first.scenarios.map((scenarioResult) => scenarioResult.id)].sort(),
    );
    expect(first.nominalSummary.passed).toBe(true);
    expect(first.passedScenarioCount).toBe(10);
    expect(first.robust).toBe(true);
    expect(first.scenarios.every((scenarioResult) => scenarioResult.passed)).toBe(true);
    expect(first.worstScenario).toMatchObject({
      id: "closure:gate-a:opening:1740-2339",
      passed: true,
      failureCodes: [],
      criticalHazardEpisodeCount: 0,
      metrics: {
        totalGateQueueSeconds: 4_320,
        totalServiceQueueSeconds: 0,
        vehicleOverlapEvents: 0,
        averageTruckTurnaroundSeconds: 1_434,
        maximumTruckTurnaroundSeconds: 1_434,
        lastUnloadCompleteSecond: 6_604,
        deliveredConcreteVolumeCubicYards: 80,
      },
    });
    expect(first.worstCaseReport.planId).toBe(first.planId);
    expect(first.worstCaseReport.metrics).toEqual(first.worstScenario.metrics);
    expect(new Set(first.worstScenario.failureCodes).size).toBe(
      first.worstScenario.failureCodes.length,
    );
  }, 10_000);

  it("proves the recovered plan's robustness comes from its explicit metering rule", () => {
    const scenario = createRiversideScenario();
    const unmeteredPlan = withoutGateReleaseControl(riversideRecoveredProposal.plan);
    const metered = runOperationalRobustness(
      scenario.constrainedWorld,
      riversideRecoveredProposal.plan,
    );
    const unmetered = runOperationalRobustness(scenario.constrainedWorld, unmeteredPlan);

    expect(metered.passedScenarioCount).toBe(10);
    expect(metered.robust).toBe(true);
    expect(unmetered.passedScenarioCount).toBe(0);
    expect(unmetered.robust).toBe(false);
    expect(unmetered.worstScenario.failureCodes).toEqual(["critical_hazard", "vehicle_overlap"]);
  });

  it("covers two used gates but never exceeds twelve perturbed conditions", () => {
    const scenario = createRiversideScenario();
    const mixedPlan: ShiftPlan = {
      ...riversideRecoveredProposal.plan,
      id: "mixed-gate-robustness-plan",
      composedRoutes: [riversideGateACompiledRoute, riversideGateBCompiledRoute],
      movements: riversideRecoveredProposal.plan.movements.map((movement, index) =>
        index < 4
          ? movement
          : {
              ...movement,
              routeId: riversideGateBCompiledRoute.id,
              serviceAtDistanceMm: riversideGateBCompiledRoute.serviceAtDistanceMm,
            },
      ),
    };
    const matrix = buildOperationalRobustnessMatrix(scenario.initialWorld, mixedPlan);

    expect(matrix).toHaveLength(12);
    expect(matrix.filter((condition) => condition.id.startsWith("delay:"))).toHaveLength(8);
    expect(matrix.filter((condition) => condition.id.startsWith("closure:gate-a"))).toHaveLength(2);
    expect(matrix.filter((condition) => condition.id.startsWith("closure:gate-b"))).toHaveLength(2);
    expect(
      matrix
        .filter((condition) => condition.id.startsWith("closure:"))
        .every((condition) => {
          const closure = condition.options.perturbations[0];
          return (
            closure?.kind === "gate_closure" && closure.endSecond - closure.startSecond + 1 === 600
          );
        }),
    ).toBe(true);
  });

  it("rejects plans and worlds beyond the fixed profile bounds", () => {
    const scenario = createRiversideScenario();
    const ninthMovementPlan: ShiftPlan = {
      ...scenario.baselinePlan,
      id: "nine-movement-plan",
      movements: [
        ...scenario.baselinePlan.movements,
        {
          ...(scenario.baselinePlan.movements[0] as ShiftPlan["movements"][number]),
          id: "movement-09-over-profile-limit",
        },
      ],
    };
    expect(() => runOperationalRobustness(scenario.initialWorld, ninthMovementPlan)).toThrow(
      "at most 8 movements",
    );

    const longWorld: SiteWorld = {
      ...scenario.initialWorld,
      settings: { ...scenario.initialWorld.settings, horizonSeconds: 7_201 },
    };
    expect(() => runOperationalRobustness(longWorld, scenario.baselinePlan)).toThrow(
      "at most 7200 seconds",
    );
  });

  it("selects the same failed worst condition and its exact full report on replay", () => {
    const scenario = createRiversideScenario();
    const result = runOperationalRobustness(scenario.initialWorld, scenario.baselinePlan);
    const replay = runOperationalRobustness(scenario.initialWorld, scenario.baselinePlan);

    expect(result.robust).toBe(false);
    expect(result.worstScenario.passed).toBe(false);
    expect(result.worstScenario.failureCodes).toContain("critical_hazard");
    expect(result.worstCaseReport.metrics).toEqual(result.worstScenario.metrics);
    expect(replay.worstScenario.id).toBe(result.worstScenario.id);
    expect(replay.worstCaseReport).toEqual(result.worstCaseReport);
  }, 15_000);
});
