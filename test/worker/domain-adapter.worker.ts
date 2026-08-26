import { describe, expect, it } from "vitest";

import { cedarPointInitialPlan } from "../../src/demo/cedarPoint.js";
import { PlanSnapshotSchema } from "../../src/domain/schemas.js";
import { mapPlanProposal } from "../../worker/domain-adapter.js";

describe("plan input mapping", () => {
  it("does not migrate evidence when an assumption claim changes", () => {
    const initialAssumption = cedarPointInitialPlan.assumptions[0];
    if (!initialAssumption) throw new Error("The Cedar Point fixture requires an assumption.");
    const current = PlanSnapshotSchema.parse({
      ...cedarPointInitialPlan,
      assumptions: [
        {
          ...initialAssumption,
          evidence: [
            {
              id: "evidence-old",
              summary: "Evidence for the old claim",
              sourceUri: "https://example.com/old",
              attachedAt: "2026-09-15T21:50:00-04:00",
              attachedBy: {
                id: "agent-shift-planner",
                name: "Shift Planner Agent",
                kind: "agent" as const,
              },
            },
          ],
        },
      ],
    });

    const proposal = {
      plan_id: current.id,
      title: current.title,
      objective: current.objective,
      tasks: current.tasks.map((task) => ({
        task_id: task.id,
        title: task.title,
        start_at: task.startAt,
        end_at: task.endAt,
        ...(task.zoneId === undefined ? {} : { zone_id: task.zoneId }),
        assignee_ids: [...task.assigneeIds],
        asset_ids: [...task.assetIds],
        required_skills: [...task.requiredSkills],
        required_checkpoint_ids: [...task.requiredCheckpointIds],
        depends_on_task_ids: [...task.dependsOnTaskIds],
        ...(task.demandId === undefined ? {} : { demand_id: task.demandId }),
        ...(task.quantity === undefined ? {} : { quantity: task.quantity }),
      })),
      assumptions: [
        {
          assumption_id: "replacement-kit-on-site",
          text: "A different replacement kit is staged.",
          critical: true,
        },
      ],
      checkpoints: current.checkpoints.map((checkpoint) => ({
        checkpoint_id: checkpoint.id,
        label: checkpoint.label,
      })),
    };

    const mapped = mapPlanProposal(proposal, current);
    expect(mapped.assumptions[0]).toMatchObject({
      status: "unverified",
      evidence: [],
    });
  });
});
