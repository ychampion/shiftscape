import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createRiversideScenario } from "../../site/index.js";
import { runSimulation } from "../../spatial/index.js";
import { AccessibleSiteIndex } from "./AccessibleSiteIndex";
import { projectSpatialWorkspace } from "./canonical-site-adapter";

describe("accessible site index", () => {
  it("mirrors every event in the selected spatial layer and exposes canonical routes", () => {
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

    const { container } = render(
      <AccessibleSiteIndex model={projection.scene} viewMode="baseline" onFocusObject={vi.fn()} />,
    );

    const mirroredConflictLabels = Array.from(
      container.querySelectorAll<HTMLElement>(
        '.site-object-index button[data-site-kind="conflict"] strong',
      ),
      (element) => element.textContent,
    );
    expect(mirroredConflictLabels).toHaveLength(baselineReport.events.length);
    expect(screen.getByText("Gate A crossing route")).toBeInTheDocument();
    expect(screen.getAllByText("Formwork crew crossing")).toHaveLength(2);
    expect(screen.queryByText("East wing structure")).not.toBeInTheDocument();

    const eventLabelCounts = new Map<string, number>();
    baselineReport.events.forEach((event) =>
      eventLabelCounts.set(event.message, (eventLabelCounts.get(event.message) ?? 0) + 1),
    );
    const mirroredLabelCounts = new Map<string, number>();
    mirroredConflictLabels.forEach((label) => {
      if (label) mirroredLabelCounts.set(label, (mirroredLabelCounts.get(label) ?? 0) + 1);
    });
    expect([...mirroredLabelCounts.entries()].sort()).toEqual(
      [...eventLabelCounts.entries()].sort(),
    );
  }, 15_000);
});
