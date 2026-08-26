import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const TOOL_NAMES = [
  "create_pour_proposal",
  "focus_rehearsal_event",
  "read_shift_briefing",
  "read_site_state",
  "request_plan_review",
  "revise_pour_proposal",
  "run_pour_rehearsal",
  "undo_agent_change",
] as const;

type SiteToolName = (typeof TOOL_NAMES)[number];
type JsonRecord = Record<string, unknown>;

interface BrowserRegisteredTool {
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  readonly inputSchema?: string | object;
  readonly origin?: string;
}

interface BrowserModelContext extends EventTarget {
  getTools(): Promise<readonly BrowserRegisteredTool[]>;
  executeTool(tool: BrowserRegisteredTool, input: string | object): Promise<unknown>;
}

interface FullSiteContext extends JsonRecord {
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly plan_world_revision: number;
  readonly proposal_revision?: number;
  readonly proposal_fresh: boolean;
  readonly approved: boolean;
  readonly world: {
    readonly snapshot: {
      readonly pour_requirement: {
        readonly planned_pump_rate_cubic_yards_per_hour: number;
      };
    };
  };
  readonly active_proposal?: {
    readonly proposal: {
      readonly id: string;
      readonly rationale: readonly string[];
      readonly uncertainties: readonly JsonRecord[];
      readonly plan: {
        readonly revision: number;
        readonly movements: readonly {
          readonly route_id: string;
          readonly scheduled_arrival_second: number;
          readonly service_dwell_seconds: number;
        }[];
      };
    };
  };
  readonly baseline_rehearsal?: {
    readonly id: string;
    readonly report: {
      readonly events: readonly { readonly id: string }[];
      readonly metrics: JsonRecord;
    };
  };
  readonly candidate_rehearsal?: {
    readonly id: string;
    readonly report: {
      readonly events: readonly { readonly id: string }[];
      readonly metrics: JsonRecord;
    };
  };
  readonly current_review_request?: { readonly id: string };
  readonly current_approval?: { readonly id: string };
  readonly latest_reversible_change?: { readonly activity_id: string };
  readonly activity: readonly JsonRecord[];
}

declare global {
  interface Window {
    readonly __siteWebMcpHarness?: {
      readonly calls: readonly { readonly name: string; readonly input: JsonRecord }[];
    };
  }
}

const screenshotDirectory = resolve("test-results/product-states");

function roomId(label: string): string {
  return `product-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function operationId(label: string): string {
  return `e2e-${label}-${crypto.randomUUID()}`;
}

function gateBMovements() {
  return [1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328].map((arrival, index) => ({
    truck_id: `truck-0${index + 1}`,
    route_id: "route-gate-b-north-loop",
    scheduled_arrival_second: arrival,
  }));
}

function recoveredChanges() {
  return Array.from({ length: 8 }, (_, index) => ({
    kind: "reroute_truck",
    truck_id: `truck-0${index + 1}`,
    route_id: "route-gate-a-recovered-loop",
  }));
}

async function installModelContextHarness(page: Page): Promise<void> {
  await page.addInitScript(() => {
    interface HarnessRegistration {
      readonly tool: WebMCP.ModelContextTool;
      readonly controller?: AbortSignal;
    }

    class SiteModelContextHarness extends EventTarget {
      readonly registrations = new Map<string, HarnessRegistration>();
      readonly calls: { readonly name: string; readonly input: Record<string, unknown> }[] = [];

      async registerTool(
        tool: WebMCP.ModelContextTool,
        options?: WebMCP.ModelContextRegisterToolOptions,
      ): Promise<void> {
        if (options?.signal?.aborted) return;
        this.registrations.set(tool.name, {
          tool,
          ...(options?.signal ? { controller: options.signal } : {}),
        });
        options?.signal?.addEventListener(
          "abort",
          () => {
            if (this.registrations.get(tool.name)?.tool === tool) {
              this.registrations.delete(tool.name);
              this.dispatchEvent(new Event("toolchange"));
            }
          },
          { once: true },
        );
        this.dispatchEvent(new Event("toolchange"));
      }

      async getTools(): Promise<BrowserRegisteredTool[]> {
        return [...this.registrations.values()]
          .map(({ tool }) => ({
            name: tool.name,
            title: tool.title ?? tool.name,
            description: tool.description,
            ...(tool.inputSchema === undefined
              ? {}
              : { inputSchema: JSON.stringify(tool.inputSchema) }),
            origin: location.origin,
          }))
          .sort((left, right) => left.name.localeCompare(right.name));
      }

      async executeTool(tool: BrowserRegisteredTool, input: string | object): Promise<string> {
        const registration = this.registrations.get(tool.name);
        if (!registration) throw new Error(`${tool.name} is not registered`);
        const parsed =
          typeof input === "string"
            ? (JSON.parse(input) as Record<string, unknown>)
            : (input as Record<string, unknown>);
        this.calls.push({ name: tool.name, input: parsed });

        // Chrome 151 currently invokes the callback without the optional second
        // argument. This is intentional coverage for the real preview runtime.
        const result = await registration.tool.execute(parsed, undefined as never);
        return JSON.stringify(result);
      }
    }

    const harness = new SiteModelContextHarness();
    Object.defineProperty(document, "modelContext", {
      configurable: true,
      value: harness,
    });
    Object.defineProperty(window, "__siteWebMcpHarness", {
      configurable: true,
      value: harness,
    });
  });
}

async function openProduct(page: Page, room: string): Promise<void> {
  const response = await page.goto(`/?room=${encodeURIComponent(room)}`);
  expect(response?.ok()).toBe(true);
  expect(response?.headers()["permissions-policy"]).toContain("tools=(self)");
  expect(response?.headers()["origin-agent-cluster"]).toBe("?1");
  await expect(page.getByText(/Riverside Medical Center/i).first()).toBeVisible();
  await expect(page.getByRole("main")).toBeVisible();
  await expect(page.locator(".site-workspace canvas")).toBeVisible();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: /Live|Realtime/i })
      .first(),
  ).toBeVisible();
}

async function openFreshProduct(page: Page): Promise<string> {
  const response = await page.goto("/");
  expect(response?.ok()).toBe(true);
  expect(response?.headers()["permissions-policy"]).toContain("tools=(self)");
  await expect(page.locator(".site-workspace canvas")).toBeVisible();
  const room = new URL(page.url()).searchParams.get("room");
  expect(room).toMatch(/^room-[a-f0-9]{32}\.[a-f0-9]{32}\.[a-f0-9]{32}$/);
  expect(
    await page.evaluate(
      (roomId) => localStorage.getItem(`shiftscape.human-capability.${roomId}`),
      room,
    ),
  ).toMatch(/^[a-f0-9]{64}$/);
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: /Live|Realtime/i })
      .first(),
  ).toBeVisible();
  return room as string;
}

async function registeredTools(page: Page): Promise<BrowserRegisteredTool[]> {
  return page.evaluate(async () => {
    const modelContext = document.modelContext as BrowserModelContext | undefined;
    if (!modelContext) throw new Error("document.modelContext is unavailable");
    return [...(await modelContext.getTools())];
  });
}

async function waitForExactTools(page: Page): Promise<BrowserRegisteredTool[]> {
  await expect
    .poll(async () => (await registeredTools(page)).map((tool) => tool.name).sort())
    .toEqual([...TOOL_NAMES]);
  return registeredTools(page);
}

async function executeTool(page: Page, name: SiteToolName, input: JsonRecord): Promise<JsonRecord> {
  const result = await page.evaluate(
    async ({ toolName, toolInput }) => {
      const modelContext = document.modelContext as BrowserModelContext | undefined;
      if (!modelContext) throw new Error("document.modelContext is unavailable");
      const tool = (await modelContext.getTools()).find((candidate) => candidate.name === toolName);
      if (!tool) throw new Error(`${toolName} was not registered`);
      const raw = await modelContext.executeTool(tool, JSON.stringify(toolInput));
      let value = raw;
      for (let depth = 0; depth < 2 && typeof value === "string"; depth += 1) {
        value = JSON.parse(value) as unknown;
      }
      if (value === null || Array.isArray(value) || typeof value !== "object") {
        throw new TypeError("WebMCP tool did not return a JSON object");
      }
      return value as JsonRecord;
    },
    { toolName: name, toolInput: input },
  );

  expect(JSON.stringify(result).length, `${name} output character budget`).toBeLessThanOrEqual(
    1_500,
  );
  const summary = result.summary;
  if (typeof summary === "string" && summary.length > 0) {
    await expect(page.locator(".ss-visually-hidden[role='status']")).toContainText(summary);
  }
  return result;
}

async function fullContext(page: Page, room: string): Promise<FullSiteContext> {
  const capability = await page.evaluate(
    (roomId) => localStorage.getItem(`shiftscape.human-capability.${roomId}`),
    room,
  );
  expect(capability).toMatch(/^[a-f0-9]{64}$/);
  const response = await page.request.get(
    `/api/site-rooms/${encodeURIComponent(room)}/context/full`,
    { headers: { "X-Shiftscape-Human-Capability": capability as string } },
  );
  expect(response.ok(), await response.text()).toBe(true);
  const payload = (await response.json()) as {
    readonly ok: boolean;
    readonly context?: FullSiteContext;
  };
  expect(payload.ok).toBe(true);
  if (!payload.context) throw new Error("Full site response omitted context");
  return payload.context;
}

async function screenshot(page: Page, name: string): Promise<void> {
  await mkdir(screenshotDirectory, { recursive: true });
  await page.screenshot({
    path: resolve(screenshotDirectory, `${name}.png`),
    fullPage: true,
    animations: "disabled",
  });
}

async function clickHumanGateBClosed(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Site reality" }).click();
  const gateField = page.getByRole("group", { name: /Gate B/i });
  const button = gateField.getByRole("button", { name: "Keep closed" });
  if ((await button.count()) > 0) {
    await button.click();
    return;
  }
  await page.getByRole("button", { name: "Keep closed" }).click();
}

async function openInspector(page: Page): Promise<void> {
  const webMcpSummary = page.locator("details.ss-webmcp > summary");
  if (
    !(await webMcpSummary.evaluate((element) => (element.parentElement as HTMLDetailsElement).open))
  ) {
    await webMcpSummary.click();
  }
  await page.getByRole("button", { name: "Inspect tools" }).click();
  await expect(page.getByRole("dialog", { name: "Tool & audit inspector" })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("rehearses Riverside, rejects a stale proposal, recovers, and leaves approval to the human", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const room = roomId("golden-path");
  await installModelContextHarness(page);
  await openProduct(page, room);

  const tools = await waitForExactTools(page);
  for (const tool of tools) {
    expect(tool.description.length).toBeGreaterThan(40);
    expect(tool.origin).toBe("http://127.0.0.1:4173");
    const schema =
      typeof tool.inputSchema === "string" ? JSON.parse(tool.inputSchema) : tool.inputSchema;
    expect(schema).toMatchObject({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      additionalProperties: false,
    });
    expect(JSON.stringify(schema)).not.toContain("service_dwell_seconds");
    expect(JSON.stringify(schema)).not.toContain("set_service_dwell");
  }
  expect(tools.map((tool) => tool.name)).not.toContain("approve_plan");
  expect(tools.map((tool) => tool.name)).not.toContain("apply_world_event");

  const pathStartedAt = performance.now();
  const initial = await fullContext(page, room);
  expect(initial).toMatchObject({
    world_revision: 12,
    plan_revision: 4,
    proposal_fresh: true,
    approved: false,
  });
  expect(initial.world.snapshot.pour_requirement.planned_pump_rate_cubic_yards_per_hour).toBe(75);
  expect(initial.baseline_rehearsal?.report.metrics).toMatchObject({
    conflict_count: 264,
    critical_conflict_count: 235,
    blocking_conflict_count: 235,
    blockage_duration_seconds: 583,
    total_service_queue_seconds: 5_712,
    vehicle_overlap_events: 16,
  });
  await expect(page.getByText(/264 ahead/i)).toBeVisible();
  await screenshot(page, "01-opening-baseline");

  const read = await executeTool(page, "read_site_state", {
    include: ["world", "routes", "constraints", "rehearsals"],
  });
  expect(read).toMatchObject({ ok: true, world_revision: 12, plan_revision: 4 });

  const baselineEvent = initial.baseline_rehearsal?.report.events[0];
  if (!initial.baseline_rehearsal || !baselineEvent) {
    throw new Error("Opening room must include a calculated baseline conflict");
  }
  const focused = await executeTool(page, "focus_rehearsal_event", {
    expected_world_revision: 12,
    expected_plan_revision: 4,
    rehearsal_id: initial.baseline_rehearsal.id,
    event_id: baselineEvent.id,
  });
  expect(focused).toMatchObject({ ok: true, event_id: baselineEvent.id });
  await screenshot(page, "02-baseline-conflict-focused");

  const created = await executeTool(page, "create_pour_proposal", {
    operation_id: operationId("create-gate-b"),
    expected_world_revision: 12,
    expected_plan_revision: 4,
    title: "Gate B north-perimeter sequence",
    reason: "Separate mixer arrivals and remove reversing from the issued sequence.",
    movements: gateBMovements(),
    rationale: [
      "Use the server-owned north loop.",
      "Separate arrivals by Gate B headway.",
      "Keep mixers outside the emergency access lane.",
    ],
    uncertainties: [
      {
        target_id: "gate-b",
        summary: "Frontage access still needs superintendent confirmation.",
        confidence: "medium",
      },
    ],
  });
  expect(created).toMatchObject({ ok: true, world_revision: 12, plan_revision: 5 });
  const proposalId = String(created.proposal_id);
  const proposalRevision = Number(created.proposal_revision);
  expect(proposalId.length).toBeGreaterThan(0);
  expect(proposalRevision).toBe(5);

  await page.getByRole("button", { name: "Proposal" }).click();
  await expect(page.getByText("Candidate not rehearsed")).toBeVisible();

  const firstRehearsal = await executeTool(page, "run_pour_rehearsal", {
    operation_id: operationId("rehearse-gate-b"),
    expected_world_revision: 12,
    expected_plan_revision: 5,
    target: "candidate",
    proposal_id: proposalId,
    expected_proposal_revision: proposalRevision,
  });
  expect(firstRehearsal).toMatchObject({ ok: true, plan_revision: 5 });
  await expect(page.getByRole("button", { name: "Compare" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const gateBContext = await fullContext(page, room);
  expect(
    gateBContext.active_proposal?.proposal.plan.movements.map(
      (movement) => movement.scheduled_arrival_second,
    ),
  ).toEqual([1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328]);
  expect(
    gateBContext.active_proposal?.proposal.plan.movements.every(
      (movement) => movement.service_dwell_seconds === 480,
    ),
  ).toBe(true);
  expect(gateBContext.candidate_rehearsal?.report.metrics).toMatchObject({
    conflict_count: 7,
    critical_conflict_count: 0,
    blocking_conflict_count: 0,
    total_queue_seconds: 0,
    total_service_queue_seconds: 0,
    vehicle_overlap_events: 0,
  });
  await page.getByRole("button", { name: "Compare" }).click();
  await screenshot(page, "03-gate-b-proposal");

  await clickHumanGateBClosed(page);
  await expect(page.getByText("The site changed. This plan cannot run.")).toBeVisible();
  await expect(page.getByText(/No decision|cannot run|rejected/i).first()).toBeVisible();
  const constrained = await fullContext(page, room);
  expect(constrained).toMatchObject({
    world_revision: 13,
    plan_revision: 5,
    proposal_fresh: false,
    approved: false,
  });
  await screenshot(page, "04-human-constraint");

  const beforeStaleRun = await fullContext(page, room);
  const staleRun = await executeTool(page, "run_pour_rehearsal", {
    operation_id: operationId("stale-run"),
    expected_world_revision: 12,
    expected_plan_revision: 5,
    target: "candidate",
    proposal_id: proposalId,
    expected_proposal_revision: proposalRevision,
  });
  expect(staleRun).toMatchObject({ ok: false, status: "stale" });
  const afterStaleRun = await fullContext(page, room);
  expect(afterStaleRun.world_revision).toBe(beforeStaleRun.world_revision);
  expect(afterStaleRun.plan_revision).toBe(beforeStaleRun.plan_revision);
  expect(afterStaleRun.activity).toHaveLength(beforeStaleRun.activity.length);
  expect(afterStaleRun.candidate_rehearsal?.id).toBe(beforeStaleRun.candidate_rehearsal?.id);
  await screenshot(page, "05-stale-proposal-rejected");

  const reread = await executeTool(page, "read_site_state", {
    known_world_revision: 12,
    known_plan_revision: 5,
    include: ["world", "constraints", "routes", "proposal"],
  });
  expect(reread).toMatchObject({ ok: true, world_revision: 13, plan_revision: 5 });

  const revised = await executeTool(page, "revise_pour_proposal", {
    operation_id: operationId("recover-gate-a"),
    expected_world_revision: 13,
    expected_plan_revision: 5,
    proposal_id: proposalId,
    expected_proposal_revision: proposalRevision,
    reason: "Honor the locked Gate B and public-sidewalk constraints through Gate A.",
    changes: recoveredChanges(),
  });
  expect(revised).toMatchObject({ ok: true, world_revision: 13, plan_revision: 6 });
  const recoveredProposalRevision = Number(revised.proposal_revision);
  const recoveredProposalId = String(revised.proposal_id);
  expect(recoveredProposalRevision).toBe(6);
  expect(recoveredProposalId).not.toBe(proposalId);
  const recoveredBeforeRehearsal = await fullContext(page, room);
  expect(recoveredBeforeRehearsal.active_proposal?.proposal).toMatchObject({
    rationale: expect.arrayContaining([
      expect.stringContaining("Gate A"),
      expect.stringContaining("human-locked constraint"),
    ]),
    uncertainties: [],
  });

  const recoveredRehearsal = await executeTool(page, "run_pour_rehearsal", {
    operation_id: operationId("rehearse-recovery"),
    expected_world_revision: 13,
    expected_plan_revision: 6,
    target: "candidate",
    proposal_id: recoveredProposalId,
    expected_proposal_revision: recoveredProposalRevision,
  });
  expect(recoveredRehearsal).toMatchObject({ ok: true, world_revision: 13, plan_revision: 6 });
  const recoveredContext = await fullContext(page, room);
  expect(recoveredContext.candidate_rehearsal?.report.metrics).toMatchObject({
    conflict_count: 0,
    critical_conflict_count: 0,
    blocking_conflict_count: 0,
    public_sidewalk_blockage_seconds: 0,
    reversing_count: 0,
    total_queue_seconds: 0,
    total_service_queue_seconds: 0,
    worker_vehicle_proximity_events: 0,
    crane_zone_violations: 0,
    vehicle_overlap_events: 0,
    completed_truck_count: 8,
    delivered_concrete_volume_cubic_yards: 80,
    concrete_volume_requirement_met: true,
  });
  await page.getByRole("button", { name: "Live plan" }).click();
  await expect(page.getByText(/264 ahead/i)).toBeVisible();
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page.getByText("No remaining risk in the candidate plan")).toBeVisible();
  await screenshot(page, "06-recovered-gate-a-plan");

  const rehearsalId = String(recoveredRehearsal.rehearsal_id);
  const requested = await executeTool(page, "request_plan_review", {
    operation_id: operationId("request-review"),
    expected_world_revision: 13,
    expected_plan_revision: 6,
    proposal_id: recoveredProposalId,
    expected_proposal_revision: recoveredProposalRevision,
    rehearsal_id: rehearsalId,
    note: "Gate A recovery is ready for superintendent review.",
  });
  expect(requested).toMatchObject({ ok: true, world_revision: 13, plan_revision: 6 });

  const reviewReady = await fullContext(page, room);
  expect(reviewReady.current_review_request?.id).toBe(String(requested.review_request_id));
  expect(reviewReady.current_approval).toBeUndefined();
  const approvedBeforeHumanClick = await page.getByText(/Approved by/i).count();
  expect(approvedBeforeHumanClick).toBe(0);
  await page.getByRole("button", { name: "Approve rehearsed plan" }).click();
  await expect(page.getByRole("button", { name: "Open shift briefing" })).toBeVisible();
  const approved = await fullContext(page, room);
  expect(approved).toMatchObject({ world_revision: 13, plan_revision: 6, approved: true });
  expect(approved.current_approval?.id).toBeTruthy();
  await screenshot(page, "07-human-approval");

  const briefing = await executeTool(page, "read_shift_briefing", {
    expected_world_revision: 13,
    expected_plan_revision: 6,
    format: "structured",
  });
  expect(briefing).toMatchObject({ ok: true, world_revision: 13, plan_revision: 6 });
  const briefingDialog = page.locator("dialog.ss-briefing-drawer");
  if (!(await briefingDialog.isVisible())) {
    await page.getByRole("button", { name: "Open shift briefing" }).click();
  }
  await expect(briefingDialog).toBeVisible();
  await expect(page.getByText("Planning and rehearsal aid.")).toBeVisible();
  await screenshot(page, "08-approved-shift-briefing");

  const pathDurationMilliseconds = Math.round(performance.now() - pathStartedAt);
  expect(pathDurationMilliseconds).toBeLessThan(150_000);
  await writeFile(
    resolve(screenshotDirectory, "golden-path-duration.json"),
    `${JSON.stringify({ duration_ms: pathDurationMilliseconds }, null, 2)}\n`,
  );

  const collaborator = await page.context().newPage();
  await collaborator.emulateMedia({ reducedMotion: "reduce" });
  await openProduct(collaborator, room);
  await collaborator.getByRole("button", { name: "Approval", exact: true }).click();
  await expect(collaborator.getByRole("button", { name: "Exact undo" })).toBeEnabled();
  await collaborator.getByRole("button", { name: "Exact undo" }).click();
  await expect(briefingDialog).not.toBeVisible();
  await expect(page.getByText("P7", { exact: true })).toBeVisible();
  const undone = await fullContext(page, room);
  expect(undone).toMatchObject({
    world_revision: 13,
    plan_revision: 7,
    plan_world_revision: 12,
    proposal_fresh: false,
    approved: false,
  });
  expect(
    undone.active_proposal?.proposal.plan.movements.every(
      (movement) => movement.route_id === "route-gate-b-north-loop",
    ),
  ).toBe(true);
  await expect(page.getByText("The site changed. This plan cannot run.")).toBeVisible();
  await expect(page.getByText("No current tool effect")).toBeVisible();
  await expect(page.locator(".ss-stale-proposal__change")).toContainText("Live site is W13");
  await expect(page.locator(".ss-stale-proposal__change")).not.toContainText("P5 is now stale");
  await screenshot(page, "09-exact-undo-restored");
  await collaborator.close();

  await openInspector(page);
  const inspector = page.getByRole("dialog", { name: "Tool & audit inspector" });
  for (const name of TOOL_NAMES)
    await expect(inspector.getByText(name, { exact: true }).first()).toBeVisible();
  await expect(inspector.getByText("read_site_state", { exact: true }).first()).toBeVisible();
});

test("keeps the spatial product usable at target widths without serious accessibility findings", async ({
  page,
}) => {
  const room = roomId("responsive");
  await installModelContextHarness(page);
  await openProduct(page, room);
  await waitForExactTools(page);

  for (const width of [375, 414, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width < 768 ? 812 : 1024 });
    await expect(page.locator(".site-workspace canvas")).toBeVisible();
    await expect(page.getByRole("button", { name: "Play rehearsal" }).first()).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
      `no horizontal page overflow at ${width}px`,
    ).toBe(true);
    if (width === 375) {
      const canvasBox = await page.locator(".ss-site-stage__canvas").boundingBox();
      const railBox = await page.locator(".ss-context-rail").boundingBox();
      const timelineBox = await page.locator(".ss-timeline").boundingBox();
      const primaryActionBox = await page.locator("#site-baseline-action").boundingBox();
      expect(canvasBox).not.toBeNull();
      expect(railBox).not.toBeNull();
      expect(timelineBox).not.toBeNull();
      expect(primaryActionBox).not.toBeNull();
      expect(railBox?.y ?? 0).toBeGreaterThan(canvasBox?.y ?? 0);
      expect(timelineBox?.y ?? 0).toBeGreaterThan(railBox?.y ?? 0);
      expect(primaryActionBox?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(1_200);
      await screenshot(page, "responsive-mobile-375");
    }
    if (width === 768) await screenshot(page, "responsive-tablet-768");
  }

  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to live site workspace" })).toBeFocused();

  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(
    accessibility.violations.filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    ),
  ).toEqual([]);
  await screenshot(page, "responsive-desktop");
});

test("states truthfully that WebMCP is unavailable while preserving the human workspace", async ({
  page,
}) => {
  await openFreshProduct(page);

  const summary = page.locator("details.ss-webmcp > summary");
  await expect(summary).toContainText(/Unavailable|Unsupported|Browser support/i);
  await summary.click();
  await expect(page.getByText("Browser support required")).toBeVisible();
  await summary.click();
  await page.getByRole("button", { name: "Site reality" }).click();
  await expect(page.getByRole("button", { name: "Keep closed" })).toBeEnabled();
  await page.getByRole("button", { name: "Approval", exact: true }).click();
  await expect(page.getByRole("button", { name: "Approve rehearsed plan" })).toBeDisabled();
  await screenshot(page, "10-unsupported-browser");
});
