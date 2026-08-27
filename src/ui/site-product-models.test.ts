import { describe, expect, it } from "vitest";

import { createRiversideScenario } from "../site/index.js";
import { runSimulation } from "../spatial/index.js";

import { rehearsalMetricItems, shiftBriefingModel } from "./site-product-models.js";
import type { SiteWorkspaceContext } from "./site-runtime.js";

describe("site product rehearsal metrics", () => {
  it("uses semantic hazard counts in the primary comparison while retaining raw evidence counts", () => {
    const scenario = createRiversideScenario();
    const report = runSimulation(scenario.initialWorld, scenario.baselinePlan);
    const hazardItem = rehearsalMetricItems(report.metrics, report.metrics, {
      baseline: { total: 23, critical: 17, rawEvents: report.events.length },
      proposal: { total: 4, critical: 0, rawEvents: 7 },
    }).find((item) => item.id === "conflicts");

    expect(hazardItem).toMatchObject({
      label: "Critical / hazard episodes",
      baseline: { value: "17 / 23" },
      proposal: { value: "0 / 4" },
      deltaLabel: "−17",
      trend: "improved",
    });
    expect(hazardItem?.baseline.accessibleLabel).toContain(
      `${report.events.length} raw evidence intervals`,
    );
    expect(hazardItem?.proposal.accessibleLabel).toContain("7 raw evidence intervals");
  });

  it("names plan-owned composed routes and typed ground locks in the shift briefing", () => {
    const scenario = createRiversideScenario();
    const actor = { id: "system", name: "Shiftscape", kind: "system" as const };
    const world = {
      ...scenario.constrainedWorld,
      lockedConstraints: [
        ...scenario.constrainedWorld.lockedConstraints,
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
    const plan = scenario.recoveredProposal.plan;
    const context: SiteWorkspaceContext = {
      siteDigest: "site-digest",
      worldRevision: world.revision,
      planRevision: plan.revision,
      planWorldRevision: world.revision,
      proposalFresh: true,
      approved: false,
      fieldQuestions: [],
      world: {
        revision: world.revision,
        snapshot: world,
        snapshotDigest: "world-digest",
        createdAt: "2026-08-26T17:44:00.000Z",
        createdBy: actor,
        reason: "Field answer",
      },
      plan: {
        revision: plan.revision,
        worldRevision: world.revision,
        snapshot: plan,
        snapshotDigest: "plan-digest",
        createdAt: "2026-08-26T17:44:08.000Z",
        createdBy: actor,
        reason: "Agent recovery",
        kind: "proposal",
        proposalId: scenario.recoveredProposal.id,
      },
      lockedConstraintCount: world.lockedConstraints.length,
      activity: [],
    };

    const briefing = shiftBriefingModel(context);

    expect(briefing.arrivalSequence[0]).toContain("Gate A north-in, south-out loop");
    expect(briefing.siteControls).toContain(
      "Soft utility excavation ground is locked as soft; truck access closed.",
    );
  });
});
