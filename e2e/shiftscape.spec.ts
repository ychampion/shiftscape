import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

declare global {
  interface Window {
    readonly __shiftTools: Record<string, WebMCP.ModelContextTool>;
  }
}

interface BrowserRoomContext {
  readonly ok: true;
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly plan_world_revision: number;
  readonly plan_digest: string;
  readonly assessment: { readonly status: string };
  readonly rehearsal_policy: {
    readonly scenario: {
      readonly id: string;
      readonly name: string;
      readonly disruptions: readonly Record<string, unknown>[];
    };
    readonly seed: number;
  };
  readonly plan?: {
    readonly snapshot: {
      readonly id: string;
      readonly title: string;
      readonly objective: string;
      readonly tasks: readonly BrowserPlanTask[];
      readonly assumptions: readonly {
        readonly id: string;
        readonly text: string;
        readonly critical: boolean;
      }[];
      readonly checkpoints: readonly { readonly id: string; readonly label: string }[];
    };
  };
  readonly approval?: { readonly id: string };
  readonly approval_request?: {
    readonly id: string;
    readonly world_revision: number;
    readonly plan_revision: number;
    readonly plan_digest: string;
    readonly rehearsal_artifact_id: string;
  };
  readonly latest_reversible_change?: {
    readonly activity_id: string;
    readonly from_revision: number;
    readonly to_revision: number;
    readonly agent_undo_allowed: boolean;
  };
  readonly activity: readonly { readonly type: string }[];
}

interface BrowserPlanTask {
  readonly id: string;
  readonly title: string;
  readonly start_at: string;
  readonly end_at: string;
  readonly zone_id?: string;
  readonly assignee_ids: readonly string[];
  readonly asset_ids: readonly string[];
  readonly required_skills: readonly string[];
  readonly required_checkpoint_ids: readonly string[];
  readonly depends_on_task_ids: readonly string[];
  readonly demand_id?: string;
  readonly quantity?: number;
}

interface BrowserPlanTaskInput extends Omit<BrowserPlanTask, "id"> {
  readonly task_id: string;
}

type ShiftToolName =
  | "read_shift_context"
  | "propose_shift_plan"
  | "revise_shift_plan"
  | "inspect_conflicts"
  | "run_shift_simulation"
  | "attach_shift_evidence"
  | "undo_last_plan_change"
  | "request_shift_approval"
  | "read_approved_briefing";

function roomId(label: string): string {
  return `e2e-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

async function roomContext(page: Page, room: string): Promise<BrowserRoomContext> {
  const response = await page.request.get(`/api/rooms/${room}/context`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as BrowserRoomContext;
}

async function executeTool(
  page: Page,
  name: ShiftToolName,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return page.evaluate(
    async ({ toolName, toolInput }) => {
      const tool = window.__shiftTools[toolName];
      if (!tool) throw new Error(`${toolName} was not registered`);
      return tool.execute(toolInput, { signal: new AbortController().signal });
    },
    { toolName: name, toolInput: input },
  ) as Promise<Record<string, unknown>>;
}

function operationId(label: string): string {
  return `e2e-${label}-${crypto.randomUUID()}`;
}

function taskInput(
  task: BrowserPlanTask,
  overrides: Partial<Omit<BrowserPlanTaskInput, "task_id">> = {},
): BrowserPlanTaskInput {
  const next = { ...task, ...overrides };
  return {
    task_id: task.id,
    title: next.title,
    start_at: next.start_at,
    end_at: next.end_at,
    ...(next.zone_id === undefined ? {} : { zone_id: next.zone_id }),
    assignee_ids: next.assignee_ids,
    asset_ids: next.asset_ids,
    required_skills: next.required_skills,
    required_checkpoint_ids: next.required_checkpoint_ids,
    depends_on_task_ids: next.depends_on_task_ids,
    ...(next.demand_id === undefined ? {} : { demand_id: next.demand_id }),
    ...(next.quantity === undefined ? {} : { quantity: next.quantity }),
  };
}

function planProposal(
  context: BrowserRoomContext,
  taskOverrides: Readonly<Record<string, Partial<Omit<BrowserPlanTaskInput, "task_id">>>> = {},
) {
  const snapshot = context.plan?.snapshot;
  if (!snapshot) throw new Error("Expected the current plan in room context");
  return {
    plan_id: snapshot.id,
    title: snapshot.title,
    objective: snapshot.objective,
    tasks: snapshot.tasks.map((task) => taskInput(task, taskOverrides[task.id])),
    assumptions: snapshot.assumptions.map((assumption) => ({
      assumption_id: assumption.id,
      text: assumption.text,
      critical: assumption.critical,
    })),
    checkpoints: snapshot.checkpoints.map((checkpoint) => ({
      checkpoint_id: checkpoint.id,
      label: checkpoint.label,
    })),
  };
}

async function installModelContext(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const tools: Record<string, WebMCP.ModelContextTool> = {};
    Object.defineProperty(window, "__shiftTools", {
      configurable: true,
      value: tools,
    });

    const modelContext = {
      registerTool(
        tool: WebMCP.ModelContextTool,
        options?: WebMCP.ModelContextRegisterToolOptions,
      ): Promise<void> {
        tools[tool.name] = tool;
        options?.signal?.addEventListener(
          "abort",
          () => {
            if (tools[tool.name] === tool) delete tools[tool.name];
          },
          { once: true },
        );
        return Promise.resolve();
      },
    } as WebMCP.ModelContext;

    Object.defineProperty(document, "modelContext", {
      configurable: true,
      value: modelContext,
    });
  });
}

async function openRoom(page: Page, room: string): Promise<void> {
  await page.goto(`/?room=${room}`);
  await expect(page.getByRole("heading", { name: "Cedar Point Distribution" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Realtime" })).toBeVisible();
}

async function expectResponsiveFrame(page: Page, width: number, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
  const reset = page.getByRole("button", { name: "Reset scenario" });
  await expect(reset).toBeVisible();
  await expect(reset).toHaveText("Reset");
  const target = await reset.boundingBox();
  expect(target).not.toBeNull();
  expect(target?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(target?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  const controlsHeading = page.getByRole("heading", { name: "Decision controls" });
  if (width < 1088 && (await controlsHeading.count()) > 0) {
    const controls = await controlsHeading.boundingBox();
    const plan = await page.getByRole("heading", { name: /B-17 replacement/ }).boundingBox();
    expect(controls).not.toBeNull();
    expect(plan).not.toBeNull();
    expect(controls?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(plan?.y ?? 0);
  }
}

test("runs the full stale approval recovery through a real Worker room", async ({ page }) => {
  const room = roomId("approval");
  await installModelContext(page);
  await openRoom(page, room);

  const protectedTask = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "Replace sorter belt B-17" }) });
  await expect(protectedTask).toContainText("Safety-critical baseline");
  await expect(protectedTask).toContainText("maintenance-safety-brief");
  await expect(protectedTask).toContainText("maintenance-electrical");
  await expect(page.getByText("Audit contract for Replace sorter belt B-17")).toBeVisible();

  await expect
    .poll(() => page.evaluate(() => Object.keys(window.__shiftTools).sort()))
    .toEqual([
      "attach_shift_evidence",
      "inspect_conflicts",
      "propose_shift_plan",
      "read_approved_briefing",
      "read_shift_context",
      "request_shift_approval",
      "revise_shift_plan",
      "run_shift_simulation",
      "undo_last_plan_change",
    ]);

  const initial = (await executeTool(page, "read_shift_context", {
    include: ["activity", "assumptions", "gates", "plan", "world"],
  })) as unknown as BrowserRoomContext;
  expect(initial).toMatchObject({ ok: true, world_revision: 1, plan_revision: 1 });

  const inspected = await executeTool(page, "inspect_conflicts", {
    expected_world_revision: initial.world_revision,
    expected_plan_revision: initial.plan_revision,
    include_advisories: true,
  });
  expect(inspected).toMatchObject({
    ok: true,
    status: "blocked",
    conflicts: expect.arrayContaining([
      expect.objectContaining({ code: "duplicate_asset_booking" }),
      expect.objectContaining({ code: "unverified_critical_assumption" }),
    ]),
  });

  const evidence = await executeTool(page, "attach_shift_evidence", {
    operation_id: operationId("attach-evidence"),
    expected_world_revision: initial.world_revision,
    expected_plan_revision: initial.plan_revision,
    assumption_id: "replacement-kit-on-site",
    evidence_summary: "Browser agent recorded the sealed B-17 kit inventory label for review.",
    source_uri: "https://example.invalid/evidence/b17-kit-inventory",
  });
  expect(evidence).toMatchObject({ ok: true, context: { plan_revision: 2 } });

  const afterEvidence = await roomContext(page, room);
  const proposed = await executeTool(page, "propose_shift_plan", {
    operation_id: operationId("propose-forklift-9"),
    expected_world_revision: afterEvidence.world_revision,
    expected_plan_revision: afterEvidence.plan_revision,
    plan: planProposal(afterEvidence, {
      "stage-dock-3": { asset_ids: ["forklift-9"] },
    }),
    reason: "Remove the overlapping Forklift 7 booking while preserving reviewed evidence.",
  });
  expect(proposed).toMatchObject({ ok: true, context: { plan_revision: 3 } });
  await expect(page.getByText(/resolved with Forklift 9/)).toBeVisible();

  await page.getByRole("button", { name: "Dana Cole: verify replacement kit" }).click();
  await expect(page.getByText(/verified by Dana Cole/)).toBeVisible();

  const readyForBaseline = await roomContext(page, room);
  const baseline = await executeTool(page, "run_shift_simulation", {
    operation_id: operationId("baseline"),
    expected_world_revision: readyForBaseline.world_revision,
    expected_plan_revision: readyForBaseline.plan_revision,
    scenario: {
      scenario_id: readyForBaseline.rehearsal_policy.scenario.id,
      name: readyForBaseline.rehearsal_policy.scenario.name,
      disruptions: readyForBaseline.rehearsal_policy.scenario.disruptions,
    },
    seed: readyForBaseline.rehearsal_policy.seed,
  });
  expect(baseline).toMatchObject({
    ok: true,
    result: { baseline_eligible: true },
    context: { assessment: { status: "ready" } },
  });
  const artifact = page.getByTestId("rehearsal-artifact");
  await expect(artifact).toContainText("Required baseline");
  await expect(page.getByText("Ready for human review")).toBeVisible();
  const agentReviewGroup = page.getByRole("region", { name: "Agent review request" });
  await expect(agentReviewGroup).toContainText("May request review, never approve it");
  await expect(page.getByRole("button", { name: "Simulate agent review request" })).toBeVisible();

  const ready = await roomContext(page, room);
  const requestResult = await executeTool(page, "request_shift_approval", {
    operation_id: operationId("agent-review"),
    expected_world_revision: ready.world_revision,
    expected_plan_revision: ready.plan_revision,
    plan_digest: ready.plan_digest,
    note: "Browser agent requests Dana Cole's review; the tool does not approve.",
  });
  expect(requestResult).toMatchObject({ ok: true });
  await expect(page.getByRole("region", { name: "Human review decisions" })).toContainText(
    "Operator-only world changes and decisions",
  );
  await expect(page.getByRole("button", { name: /close Dock 3/i })).toBeVisible();
  const requested = await roomContext(page, room);
  const approvalRequest = requested.approval_request;
  if (!approvalRequest) throw new Error("Expected an authoritative approval request");
  const reviewProof = page.getByLabel("Exact approval review fingerprint");
  await expect(reviewProof).toContainText(
    `W${approvalRequest.world_revision} / P${approvalRequest.plan_revision}`,
  );
  await expect(reviewProof).toContainText(requested.plan_digest);
  await expect(reviewProof).toContainText(approvalRequest.rehearsal_artifact_id);
  await expect(reviewProof).toContainText(approvalRequest.id);

  await page.getByRole("button", { name: /close Dock 3/i }).click();
  await expect(page.getByText("Plan stale")).toBeVisible();
  const afterClosure = await roomContext(page, room);
  expect(afterClosure.approval).toBeUndefined();

  await page.getByRole("button", { name: "Dana Cole: attempt prior review approval" }).click();
  const staleGate = page.locator(".stale-gate");
  await expect(staleGate).toBeFocused();
  await expect(staleGate.getByRole("heading", { name: "Approval rejected" })).toBeVisible();
  await expect(staleGate.getByText("No approval was recorded.")).toBeVisible();
  await expect(staleGate).toContainText("Closed · unreachable");
  await expect(staleGate).toContainText("Stage outbound wave 2");
  await expect(staleGate).toContainText("Approval artifact");
  await expect(staleGate).toContainText("None");
  await expect(staleGate).toContainText("Decision state");
  await expect(staleGate).toContainText("Unchanged");
  await expect(
    page.getByText("Requires a reachable operating zone — unmet: Dock 3 is closed"),
  ).toHaveCount(2);
  await expect(page.locator("[aria-live='polite']")).toHaveText(
    "Approval rejected. No approval was recorded.",
  );

  const afterRejectedApproval = await roomContext(page, room);
  expect(afterRejectedApproval.world_revision).toBe(afterClosure.world_revision);
  expect(afterRejectedApproval.plan_revision).toBe(afterClosure.plan_revision);
  expect(afterRejectedApproval.approval).toBeUndefined();
  expect(afterRejectedApproval.activity).toHaveLength(afterClosure.activity.length);
  await page.screenshot({ path: "test-results/stale-approval-gate.png", fullPage: true });
  await expectResponsiveFrame(page, 375, 812);
  const safeguardTextSize = await protectedTask
    .locator(".task-safeguards__status")
    .evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));
  expect(safeguardTextSize).toBeGreaterThanOrEqual(14);
  await page.screenshot({ path: "test-results/stale-approval-gate-mobile.png", fullPage: true });
  await expectResponsiveFrame(page, 1280);

  const stageDock3 = afterRejectedApproval.plan?.snapshot.tasks.find(
    (task) => task.id === "stage-dock-3",
  );
  const dispatchDock3 = afterRejectedApproval.plan?.snapshot.tasks.find(
    (task) => task.id === "dispatch-dock-3",
  );
  if (!stageDock3 || !dispatchDock3) throw new Error("Expected both Dock 3 tasks");
  const revised = await executeTool(page, "revise_shift_plan", {
    operation_id: operationId("revise-dock-5"),
    expected_world_revision: afterRejectedApproval.world_revision,
    expected_plan_revision: afterRejectedApproval.plan_revision,
    reason: "Reconcile the closed Dock 3 work to reachable Dock 5 overflow capacity.",
    changes: [
      {
        kind: "upsert_task",
        task: taskInput(stageDock3, {
          zone_id: "dock-5",
          asset_ids: ["forklift-9"],
        }),
      },
      {
        kind: "upsert_task",
        task: taskInput(dispatchDock3, {
          zone_id: "dock-5",
        }),
      },
    ],
  });
  expect(revised).toMatchObject({
    ok: true,
    context: { world_revision: 2, plan_revision: 5, assessment: { status: "rehearsal_required" } },
  });
  await expect(page.getByRole("heading", { name: "Stage outbound wave 2" })).toBeVisible();

  const reconciled = await roomContext(page, room);
  const reconciledBaseline = await executeTool(page, "run_shift_simulation", {
    operation_id: operationId("reconciled-baseline"),
    expected_world_revision: reconciled.world_revision,
    expected_plan_revision: reconciled.plan_revision,
    scenario: {
      scenario_id: reconciled.rehearsal_policy.scenario.id,
      name: reconciled.rehearsal_policy.scenario.name,
      disruptions: reconciled.rehearsal_policy.scenario.disruptions,
    },
    seed: reconciled.rehearsal_policy.seed,
  });
  expect(reconciledBaseline).toMatchObject({
    ok: true,
    result: { baseline_eligible: true },
    context: { assessment: { status: "ready" } },
  });
  await expect(page.getByText("Ready for human review")).toBeVisible();

  const reconciledReady = await roomContext(page, room);
  const reconciledRequest = await executeTool(page, "request_shift_approval", {
    operation_id: operationId("reconciled-review"),
    expected_world_revision: reconciledReady.world_revision,
    expected_plan_revision: reconciledReady.plan_revision,
    plan_digest: reconciledReady.plan_digest,
    note: "Browser agent requests review of the reconciled Dock 5 rehearsal.",
  });
  expect(reconciledRequest).toMatchObject({ ok: true });
  await expect(page.getByRole("button", { name: "Dana Cole: approve planning aid" })).toBeVisible();
  await page.getByLabel(/Review note/).fill("Dana reviewed the reconciled Dock 5 rehearsal.");
  await page.getByRole("button", { name: "Dana Cole: approve planning aid" }).click();

  await expect(page.locator(".approved-briefing")).toBeFocused();
  await expect(page.getByText("Approved planning / rehearsal aid only")).toBeVisible();
  await expect(
    page.getByText("No dispatch or equipment actuation is authorized by this artifact."),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /B-17 replacement and 48-pallet outbound plan/ }),
  ).toBeVisible();
  await expect(page.locator(".briefing-fingerprint")).toContainText("Approved by Dana Cole");
  await expect(page.getByText(/Dock 5/).first()).toBeVisible();
  await expect(page.getByText(/cleared for operations/i)).toHaveCount(0);
  await page.screenshot({ path: "test-results/approved-briefing.png", fullPage: true });
  await expectResponsiveFrame(page, 375, 812);
  await expect(page.getByText(/server-protected/).first()).toBeVisible();
  await expect(page.getByText(/Audit proof · W2 \/ P5/)).toBeVisible();
  await page.screenshot({ path: "test-results/approved-briefing-mobile.png", fullPage: true });

  const approved = await roomContext(page, room);
  const briefingResult = await executeTool(page, "read_approved_briefing", {
    expected_world_revision: approved.world_revision,
    expected_plan_revision: approved.plan_revision,
    format: "structured",
  });
  expect(briefingResult).toMatchObject({
    ok: true,
    result: {
      fingerprint: {
        world_revision: approved.world_revision,
        plan_revision: approved.plan_revision,
        plan_digest: approved.plan_digest,
      },
      approval: expect.stringContaining("Approved by Dana Cole"),
      assignments: expect.arrayContaining([
        expect.objectContaining({
          task_id: "lockout-b17",
          text: expect.stringContaining("Lock out and isolate sorter belt B-17"),
        }),
      ]),
    },
  });
  expect(approved.assessment.status).toBe("approved");
  expect(approved.world_revision).toBe(2);
  expect(approved.plan_revision).toBe(5);
  expect(approved.approval).toBeDefined();
});

test("refreshes a second tab, stays responsive across target widths, and has no serious axe findings", async ({
  context,
}) => {
  const room = roomId("realtime");
  const first = await context.newPage();
  const second = await context.newPage();
  await openRoom(first, room);
  await openRoom(second, room);

  await first.getByRole("button", { name: "Dana Cole: assign Forklift 9" }).click();
  await expect(second.getByText("P2", { exact: true })).toBeVisible();
  await expect(second.getByText(/resolved with Forklift 9/)).toBeVisible();

  for (const width of [375, 414, 768, 1024, 1440]) {
    await expectResponsiveFrame(second, width, 812);
  }
  await second.setViewportSize({ width: 375, height: 812 });

  await second.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await second.keyboard.press("Tab");
  await expect(second.getByRole("link", { name: "Skip to shift workspace" })).toBeFocused();

  const accessibility = await new AxeBuilder({ page: second }).analyze();
  expect(
    accessibility.violations.filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    ),
  ).toEqual([]);

  await context.setOffline(true);
  await expect(second.getByRole("status").filter({ hasText: "Offline" })).toBeVisible();
  await context.setOffline(false);
  await expect(second.getByRole("status").filter({ hasText: "Realtime" })).toBeVisible();
});

test("undoes the latest agent-authored draft through WebMCP as a compensating revision", async ({
  page,
}) => {
  const room = roomId("undo");
  await installModelContext(page);
  await openRoom(page, room);
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__shiftTools.undo_last_plan_change)))
    .toBe(true);

  const initial = await roomContext(page, room);
  const stagingTask = initial.plan?.snapshot.tasks.find((task) => task.id === "stage-dock-3");
  if (!stagingTask) throw new Error("Expected the Dock 3 staging task");
  const revised = await executeTool(page, "revise_shift_plan", {
    operation_id: operationId("undoable-agent-revision"),
    expected_world_revision: initial.world_revision,
    expected_plan_revision: initial.plan_revision,
    reason: "Move the overlapping staging booking to Forklift 9.",
    changes: [
      {
        kind: "upsert_task",
        task: taskInput(stagingTask, { asset_ids: ["forklift-9"] }),
      },
    ],
  });
  expect(revised).toMatchObject({ ok: true, context: { plan_revision: 2 } });
  await expect(page.getByText("P2", { exact: true })).toBeVisible();
  const changed = await roomContext(page, room);
  const reversible = changed.latest_reversible_change;
  if (!reversible) throw new Error("Expected a reversible plan change");
  expect(reversible.agent_undo_allowed).toBe(true);
  const undone = await executeTool(page, "undo_last_plan_change", {
    operation_id: operationId("undo-plan"),
    expected_world_revision: changed.world_revision,
    expected_plan_revision: changed.plan_revision,
    target_change_id: reversible.activity_id,
    reason: "Restore the prior planning baseline as an append-only compensating revision.",
  });
  expect(undone).toMatchObject({
    ok: true,
    context: { plan_revision: 3 },
    result: { restored_as_revision: 3 },
  });
  await expect(page.getByText("P3", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Activity" }).click();
  await expect(page.getByRole("heading", { name: "undo applied" })).toBeVisible();
  await expect(page.getByText(/compensates activity-/)).toBeVisible();
});
