import { describe, expect, it } from "vitest";

import { createRiversideScenario } from "../../site/index.js";
import { runSimulation } from "../../spatial/index.js";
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
      activeReport: recoveredReport,
      currentSecond: 180,
    });

    expect(projection.scene.siteId).toBe("riverside-medical-east-wing");
    expect(projection.scene.worldRevision).toBe(13);
    expect(projection.scene.gates.find((gate) => gate.id === "gate-b")).toMatchObject({
      status: "closed",
      locked: true,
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
      scenario.recoveredProposal.plan.movements.length,
    );
    expect(projection.scene.conflicts).toHaveLength(baselineReport.events.length);
    expect(projection.scene.uncertainties).toHaveLength(
      scenario.recoveredProposal.uncertainties.length,
    );
    expect(projection.scene.metrics?.conflicts).toBe(recoveredReport.metrics.conflictCount);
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
});
