import { describe, expect, it } from "vitest";

import {
  createRiversideScenario,
  riversideBaselinePlan,
  riversideRecoveredProposal,
} from "../site/index.js";
import { rehearseProposal, runSimulation, type ShiftPlan, type SiteWorld } from "./index.js";

describe("fixed-step spatial rehearsal", () => {
  it("is byte-for-byte deterministic and calculates a materially safer recovery", () => {
    const scenario = createRiversideScenario();
    const baseline = runSimulation(scenario.initialWorld, scenario.baselinePlan);
    const replay = runSimulation(scenario.initialWorld, scenario.baselinePlan);
    const recovered = rehearseProposal(scenario.constrainedWorld, scenario.recoveredProposal);

    expect(JSON.stringify(replay)).toBe(JSON.stringify(baseline));
    expect(recovered.status).toBe("simulated");
    if (recovered.status !== "simulated") throw new Error("Recovered proposal unexpectedly stale.");
    expect(recovered.metrics.conflictCount).toBeLessThan(baseline.metrics.conflictCount);
    expect(recovered.metrics.blockageDurationSeconds).toBeLessThan(
      baseline.metrics.blockageDurationSeconds,
    );
    expect(recovered.metrics.reversingCount).toBeLessThan(baseline.metrics.reversingCount);
    expect(recovered.metrics.totalQueueSeconds).toBeLessThan(baseline.metrics.totalQueueSeconds);
    expect(recovered.metrics.workerVehicleProximityEvents).toBeLessThan(
      baseline.metrics.workerVehicleProximityEvents,
    );
    expect(recovered.metrics.craneZoneViolations).toBeLessThan(
      baseline.metrics.craneZoneViolations,
    );
    expect(recovered.metrics.averageTruckTurnaroundSeconds).toBeLessThan(
      baseline.metrics.averageTruckTurnaroundSeconds,
    );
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
    expect(recovered.metrics.criticalConflictCount).toBe(0);
    expect(recovered.metrics.blockageDurationSeconds).toBe(0);
    expect(recovered.metrics.reversingCount).toBe(0);
    expect(recovered.metrics.totalQueueSeconds).toBe(0);
    expect(recovered.metrics.workerVehicleProximityEvents).toBe(0);
    expect(recovered.metrics.craneZoneViolations).toBe(0);
    expect(
      baseline.events.every(
        (event) => Number.isSafeInteger(event.focus.x) && Number.isSafeInteger(event.focus.z),
      ),
    ).toBe(true);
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

  it("derives gate queue time from arrival timing", () => {
    const scenario = createRiversideScenario();
    const congested = runSimulation(scenario.initialWorld, riversideBaselinePlan);
    const staggeredPlan: ShiftPlan = {
      ...riversideBaselinePlan,
      id: "timing-variant",
      movements: riversideBaselinePlan.movements.map((movement, index) => ({
        ...movement,
        scheduledArrivalSecond: 60 + index * 70,
      })),
    };
    const staggered = runSimulation(scenario.initialWorld, staggeredPlan);
    expect(congested.metrics.totalQueueSeconds).toBeGreaterThan(0);
    expect(staggered.metrics.totalQueueSeconds).toBe(0);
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
