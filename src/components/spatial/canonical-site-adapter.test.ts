import { describe, expect, it } from "vitest";

import { createRiversideScenario } from "../../site/index.js";
import { pointAlongPolyline, runSimulation } from "../../spatial/index.js";
import { groupHazardEpisodes } from "../../spatial/hazard-episodes.js";
import {
  projectSpatialWorkspace,
  scenePointToSiteMm,
  sitePointToScene,
} from "./canonical-site-adapter";

describe("canonical site workspace projection", () => {
  it("projects calculated rehearsal state and locked physical constraints into the scene", () => {
    const scenario = createRiversideScenario();
    const baselineReport = runSimulation(scenario.initialWorld, scenario.baselinePlan);
    const recoveredReport = runSimulation(
      scenario.constrainedWorld,
      scenario.recoveredProposal.plan,
    );

    const projection = projectSpatialWorkspace({
      world: scenario.constrainedWorld,
      baselinePlan: scenario.baselinePlan,
      livePlan: scenario.recoveredProposal.plan,
      proposal: scenario.recoveredProposal,
      baselineReport,
      proposalReport: recoveredReport,
      liveReport: recoveredReport,
      activeReport: recoveredReport,
      currentSecond: 180,
    });

    expect(projection.scene.siteId).toBe("riverside-medical-east-wing");
    expect(projection.scene.worldRevision).toBe(13);
    expect(projection.scene.boundary).toMatchObject({
      id: "site-boundary",
      center: [0, 0],
      size: [56, 42.5],
    });
    expect(projection.scene.boundary.points).toEqual([
      [-28, -21.25],
      [28, -21.25],
      [28, 21.25],
      [-28, 21.25],
    ]);
    expect(projection.scene.gates.find((gate) => gate.id === "gate-a")).toMatchObject({
      position: [-28, -13.75],
      width: 3.5,
    });
    expect(projection.scene.gates.find((gate) => gate.id === "gate-b")).toMatchObject({
      status: "closed",
      locked: true,
      width: 3,
    });
    expect(
      projection.scene.zones.find((zone) => zone.id === "zone-public-sidewalk")?.polygon,
    ).toEqual([
      [22, -21.25],
      [28, -21.25],
      [28, 21.25],
      [22, 21.25],
    ]);
    expect(
      projection.scene.zones.find((zone) => zone.id === "structure-riverside-hospital"),
    ).toMatchObject({
      kind: "existing-structure",
      height: 11,
      heightMetres: 22,
    });
    expect(
      projection.scene.barriers.find((barrier) => barrier.id === "barrier-water-main"),
    ).toMatchObject({
      path: [
        [-4, -9.25],
        [-4, -3.25],
      ],
      clearance: 0.75,
    });
    expect(projection.scene.constraints).toHaveLength(2);
    expect(projection.scene.routes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "route-gate-a-baseline", layer: "baseline" }),
        expect.objectContaining({ id: "route-gate-a-recovered-loop", layer: "proposal" }),
        expect.objectContaining({ id: "route-gate-a-recovered-loop", layer: "live" }),
        expect.objectContaining({ id: "worker-path-formwork", kind: "crew" }),
      ]),
    );
    expect(projection.scene.vehicles).toHaveLength(
      scenario.recoveredProposal.plan.movements.length + 1,
    );
    expect(
      projection.scene.vehicles.find((vehicle) => vehicle.id === "pump-east-wing"),
    ).toMatchObject({
      kind: "pump-truck",
      routeId: "route-gate-a-recovered-loop",
      state: "unloading",
    });
    expect(
      projection.scene.conflicts.filter((conflict) => conflict.layer === "baseline"),
    ).toHaveLength(groupHazardEpisodes(baselineReport.events).length);
    expect(
      projection.scene.conflicts.filter((conflict) => conflict.layer === "proposal"),
    ).toHaveLength(groupHazardEpisodes(recoveredReport.events).length);
    expect(projection.scene.conflicts.filter((conflict) => conflict.layer === "live")).toHaveLength(
      groupHazardEpisodes(recoveredReport.events).length,
    );
    expect(projection.scene.conflicts.flatMap((conflict) => conflict.rawEventIds)).toEqual(
      expect.arrayContaining(baselineReport.events.map((event) => event.id)),
    );
    expect(projection.scene.uncertainties).toHaveLength(
      scenario.recoveredProposal.uncertainties.length,
    );
    expect(projection.scene.metrics?.conflicts).toBe(
      groupHazardEpisodes(recoveredReport.events).length,
    );
    expect(projection.scene.metrics?.rawConflictEvents).toBe(recoveredReport.events.length);
    expect(projection.scene.metrics?.minimumWorkerVehicleDistance).toBeNull();
    expect(
      projection.scene.vehicles.find((vehicle) => vehicle.id === "truck-01")?.position,
    ).toBeUndefined();
    expect(projection.timeline.currentMinute).toBe(333);
  });

  it("round-trips a picked scene position to canonical integer millimetres", () => {
    const scenario = createRiversideScenario();
    const point = scenario.initialWorld.gates[1]?.position;
    expect(point).toBeDefined();
    if (!point) return;

    const scenePoint = sitePointToScene(point, scenario.initialWorld);
    expect(scenePointToSiteMm(scenePoint, scenario.initialWorld)).toEqual(point);
  });

  it("holds a service-queued truck at canonical vehicle spacing before the pour point", () => {
    const scenario = createRiversideScenario();
    const report = runSimulation(scenario.initialWorld, scenario.baselinePlan);
    const projection = projectSpatialWorkspace({
      world: scenario.initialWorld,
      baselinePlan: scenario.baselinePlan,
      livePlan: scenario.baselinePlan,
      baselineReport: report,
      liveReport: report,
      activeReport: report,
      currentSecond: 2_400,
    });
    const queuedMovement = scenario.baselinePlan.movements[1];
    const route = scenario.initialWorld.routes.find(
      (candidate) => candidate.id === queuedMovement?.routeId,
    );
    expect(queuedMovement).toBeDefined();
    expect(route).toBeDefined();
    if (!queuedMovement || !route) return;

    const queueSpacingMm =
      scenario.initialWorld.settings.truckRadiusMm * 2 +
      scenario.initialWorld.settings.vehicleVehicleClearanceMm;
    const holdingPoint = pointAlongPolyline(
      route,
      queuedMovement.serviceAtDistanceMm - queueSpacingMm,
    ).point;
    const queuedTruck = projection.scene.vehicles.find((vehicle) => vehicle.id === "truck-02");

    expect(queuedTruck).toMatchObject({ state: "queued" });
    expect(queuedTruck?.position).toEqual(sitePointToScene(holdingPoint, scenario.initialWorld));
    expect(queuedTruck?.position).not.toEqual(
      sitePointToScene(
        pointAlongPolyline(route, queuedMovement.serviceAtDistanceMm).point,
        scenario.initialWorld,
      ),
    );
  });

  it("keeps live-plan actors and conflicts bound to issued evidence while comparing a candidate", () => {
    const scenario = createRiversideScenario();
    const baselineReport = runSimulation(scenario.initialWorld, scenario.baselinePlan);
    const candidateReport = runSimulation(scenario.initialWorld, scenario.firstProposal.plan);

    const projection = projectSpatialWorkspace({
      world: scenario.initialWorld,
      baselinePlan: scenario.baselinePlan,
      livePlan: scenario.baselinePlan,
      proposal: scenario.firstProposal,
      baselineReport,
      proposalReport: candidateReport,
      liveReport: baselineReport,
      activeReport: candidateReport,
      currentSecond: 1_900,
    });

    expect(projection.scene.metrics?.conflicts).toBe(
      groupHazardEpisodes(candidateReport.events).length,
    );
    expect(projection.scene.conflicts.filter((conflict) => conflict.layer === "live")).toHaveLength(
      groupHazardEpisodes(baselineReport.events).length,
    );
    expect(projection.scene.vehicles.find((vehicle) => vehicle.id === "truck-01")?.routeId).toBe(
      "route-gate-a-baseline",
    );
  });

  it("projects server-owned ground regions and typed superintendent locks", () => {
    const scenario = createRiversideScenario();
    const world = {
      ...scenario.initialWorld,
      lockedConstraints: [
        ...scenario.initialWorld.lockedConstraints,
        {
          id: "constraint-soft-utility-cut",
          kind: "ground_condition" as const,
          sourceEventId: "field-answer-soft-ground",
          groundRegionId: "ground-soft-utility-cut",
          requiredCondition: "soft" as const,
          requiredVehicleAccess: "closed" as const,
          locked: true as const,
        },
      ],
    };
    const projection = projectSpatialWorkspace({
      world,
      baselinePlan: scenario.baselinePlan,
      currentSecond: 0,
    });

    expect(projection.scene.groundRegions).toHaveLength(world.movementGraph.groundRegions.length);
    expect(
      projection.scene.groundRegions.find((region) => region.id === "ground-soft-utility-cut"),
    ).toMatchObject({
      label: "Soft utility excavation ground",
      condition: "soft",
      vehicleAccess: "closed",
      locked: true,
    });
    expect(
      projection.scene.constraints.find(
        (constraint) => constraint.id === "constraint-soft-utility-cut",
      ),
    ).toMatchObject({
      targetId: "ground-soft-utility-cut",
      kind: "ground-condition",
      locked: true,
    });
  });
});
