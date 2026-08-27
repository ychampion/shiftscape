import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createRiversideScenario } from "../../site/index.js";
import { runSimulation } from "../../spatial/index.js";
import { groupHazardEpisodes } from "../../spatial/hazard-episodes.js";
import { AccessibleSiteIndex } from "./AccessibleSiteIndex";
import { projectSpatialWorkspace } from "./canonical-site-adapter";

describe("accessible site index", () => {
  it("mirrors semantic hazard episodes, ground regions, and canonical routes", () => {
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

    const onSelectObject = vi.fn();
    const onFocusObject = vi.fn();
    const { container } = render(
      <AccessibleSiteIndex
        model={projection.scene}
        viewMode="baseline"
        onSelectObject={onSelectObject}
        onFocusObject={onFocusObject}
      />,
    );

    const mirroredConflictLabels = Array.from(
      container.querySelectorAll<HTMLElement>(
        '.site-object-index button[data-site-kind="conflict"] strong',
      ),
      (element) => element.textContent,
    );
    const baselineEpisodes = groupHazardEpisodes(baselineReport.events);
    expect(mirroredConflictLabels).toHaveLength(baselineEpisodes.length);
    expect(screen.getByText("Gate A crossing route")).toBeInTheDocument();
    expect(screen.getAllByText("Formwork crew crossing")).toHaveLength(2);
    expect(screen.getByText("Soft utility excavation ground")).toBeInTheDocument();
    expect(screen.getByText("soft ground, truck access closed")).toBeInTheDocument();
    expect(screen.queryByText("East wing structure")).not.toBeInTheDocument();

    const episodeLabelCounts = new Map<string, number>();
    baselineEpisodes.forEach((episode) =>
      episodeLabelCounts.set(episode.message, (episodeLabelCounts.get(episode.message) ?? 0) + 1),
    );
    const mirroredLabelCounts = new Map<string, number>();
    mirroredConflictLabels.forEach((label) => {
      if (label) mirroredLabelCounts.set(label, (mirroredLabelCounts.get(label) ?? 0) + 1);
    });
    expect([...mirroredLabelCounts.entries()].sort()).toEqual(
      [...episodeLabelCounts.entries()].sort(),
    );

    const groundRegionButton = screen.getByText("Soft utility excavation ground").closest("button");
    expect(groundRegionButton).not.toBeNull();
    if (!groundRegionButton) return;
    const details = groundRegionButton.closest("details");
    if (details) details.open = true;
    fireEvent.click(groundRegionButton);
    expect(onSelectObject).toHaveBeenCalledWith({
      id: "ground-soft-utility-cut",
      kind: "ground-region",
      label: "Soft utility excavation ground",
    });
    expect(onFocusObject).toHaveBeenCalledWith("ground-soft-utility-cut");
    expect(details?.open).toBe(false);
    expect(document.activeElement).toBe(details?.querySelector("summary"));
  }, 15_000);
});
