import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  RehearsalArtifact,
  RoomContext,
  ShiftActivityEntry,
  ShiftApprovalArtifact,
  ShiftApprovalRequest,
  ShiftConflict,
  ShiftPlanRevision,
  ShiftWorldRevision,
} from "./api/contracts";
import { App } from "./App";

const digest = "a".repeat(64);
const requestedReview: ShiftApprovalRequest = {
  id: "approval-request-1",
  world_revision: 1,
  plan_revision: 3,
  plan_digest: digest,
  rehearsal_artifact_id: "rehearsal-artifact-2",
  requested_at: "2026-09-15T23:20:00-04:00",
  requested_by: { id: "planner", name: "Shift Planner Agent", kind: "agent" },
  note: "Supervisor review requested.",
};

function approval(
  worldRevision: number,
  planRevision: number,
  id = "approval-artifact-1",
): ShiftApprovalArtifact {
  return {
    id,
    request_id: `request-${id}`,
    world_revision: worldRevision,
    plan_revision: planRevision,
    plan_digest: digest,
    rehearsal_artifact_id: `rehearsal-${id}`,
    approved_at: "2026-09-15T23:30:00-04:00",
    approved_by: { id: "dana-cole", name: "Dana Cole", kind: "human" },
    note: "Approved after current-fingerprint review.",
  };
}

const initialConflicts: readonly ShiftConflict[] = [
  {
    id: "duplicate-forklift-7",
    code: "duplicate_asset_booking",
    severity: "blocking",
    message: "Forklift 7 is double-booked for overlapping Dock 2 and Dock 3 staging tasks.",
    task_ids: ["stage-dock-2", "stage-dock-3"],
    resource_ids: ["forklift-7"],
  },
  {
    id: "unverified-kit",
    code: "unverified_critical_assumption",
    severity: "blocking",
    message: "Critical replacement-kit-on-site assumption is unverified.",
    task_ids: [],
    resource_ids: ["replacement-kit-on-site"],
  },
];

function world(revision = 1, dock3Closed = false): ShiftWorldRevision {
  return {
    revision,
    snapshot: {
      shift: {
        id: "cedar-point-night",
        name: "Cedar Point Distribution night shift",
        site_name: "Cedar Point Distribution",
        timezone: "America/New_York",
        start_at: "2026-09-15T22:00:00-04:00",
        end_at: "2026-09-16T06:00:00-04:00",
        people: [
          {
            id: "dana-cole",
            name: "Dana Cole",
            skills: ["shift-supervision"],
            availability: [
              {
                start_at: "2026-09-15T22:00:00-04:00",
                end_at: "2026-09-16T06:00:00-04:00",
              },
            ],
          },
        ],
        assets: [
          {
            id: "forklift-7",
            name: "Forklift 7",
            kind: "forklift",
            availability: [
              {
                start_at: "2026-09-15T22:00:00-04:00",
                end_at: "2026-09-16T06:00:00-04:00",
              },
            ],
          },
          {
            id: "forklift-9",
            name: "Forklift 9",
            kind: "forklift",
            availability: [
              {
                start_at: "2026-09-15T22:00:00-04:00",
                end_at: "2026-09-16T06:00:00-04:00",
              },
            ],
          },
          {
            id: "sorter-b-17",
            name: "Sorter belt B-17",
            kind: "sorter",
            availability: [
              {
                start_at: "2026-09-15T22:00:00-04:00",
                end_at: "2026-09-16T06:00:00-04:00",
              },
            ],
          },
        ],
        zones: [
          { id: "dock-2", name: "Dock 2", capacity: 8, closed: false, reachable: true },
          {
            id: "dock-3",
            name: "Dock 3",
            capacity: 8,
            closed: dock3Closed,
            reachable: !dock3Closed,
          },
          { id: "dock-5", name: "Dock 5", capacity: 10, closed: false, reachable: true },
        ],
        demands: [
          {
            id: "outbound-48",
            description: "48 outbound pallets",
            quantity: 48,
            destination_zone_id: "dock-5",
            deadline: "2026-09-16T02:00:00-04:00",
          },
        ],
      },
      operational_notes: ["Sorter B-17 replacement is required before outbound dispatch."],
    },
    created_at: "2026-09-15T21:00:00-04:00",
    created_by: { id: "feed", name: "Cedar Point condition feed", kind: "system" },
    reason: dock3Closed ? "Dock 3 closed." : "Initial Cedar Point conditions.",
  };
}

function plan(
  revision = 1,
  worldRevision = 1,
  options: {
    readonly forklift9?: boolean;
    readonly verified?: boolean;
    readonly rerouted?: boolean;
  } = {},
): ShiftPlanRevision {
  const stageZone = options.rerouted ? "dock-5" : "dock-3";
  return {
    revision,
    world_revision: worldRevision,
    snapshot: {
      id: "cedar-point-plan",
      title: "B-17 replacement and 48-pallet outbound plan",
      objective: "Replace Sorter B-17 and dispatch 48 outbound pallets through Docks 2, 3, and 5.",
      tasks: [
        {
          id: "stage-dock-2",
          title: "Stage outbound wave 1",
          start_at: "2026-09-15T22:20:00-04:00",
          end_at: "2026-09-15T23:00:00-04:00",
          zone_id: "dock-2",
          assignee_ids: ["dana-cole"],
          asset_ids: ["forklift-7"],
          required_skills: [],
          required_checkpoint_ids: [],
          depends_on_task_ids: [],
        },
        {
          id: "stage-dock-3",
          title: "Stage outbound wave 2",
          start_at: "2026-09-15T22:40:00-04:00",
          end_at: "2026-09-15T23:20:00-04:00",
          zone_id: stageZone,
          assignee_ids: ["dana-cole"],
          asset_ids: [options.forklift9 ? "forklift-9" : "forklift-7"],
          required_skills: [],
          required_checkpoint_ids: [],
          depends_on_task_ids: [],
        },
        {
          id: "dispatch-dock-3",
          title: "Dispatch outbound wave 2",
          start_at: "2026-09-16T00:30:00-04:00",
          end_at: "2026-09-16T01:15:00-04:00",
          zone_id: stageZone,
          assignee_ids: ["dana-cole"],
          asset_ids: [],
          required_skills: [],
          required_checkpoint_ids: [],
          depends_on_task_ids: ["stage-dock-3"],
          demand_id: "outbound-48",
          quantity: 16,
        },
      ],
      assumptions: [
        options.verified
          ? {
              id: "replacement-kit-on-site",
              text: "The B-17 replacement kit is on site.",
              critical: true,
              status: "verified",
              evidence: [],
              verification: {
                verified_at: "2026-09-15T22:15:00-04:00",
                verified_by: { id: "dana-cole", name: "Dana Cole", kind: "human" },
                evidence: "Dana inspected the sealed replacement kit.",
              },
            }
          : {
              id: "replacement-kit-on-site",
              text: "The B-17 replacement kit is on site.",
              critical: true,
              status: "unverified",
              evidence: [],
            },
      ],
      checkpoints: [
        {
          id: "maintenance-brief",
          label: "Maintenance safety brief",
          status: "completed",
          completed_at: "2026-09-15T21:50:00-04:00",
          completed_by: { id: "dana-cole", name: "Dana Cole", kind: "human" },
          evidence: "Brief completed.",
        },
      ],
    },
    created_at: "2026-09-15T21:05:00-04:00",
    created_by: { id: "planner", name: "Shift Planner Agent", kind: "agent" },
    reason: "Fixture projection returned by the mocked room API.",
  };
}

function rehearsal(
  worldRevision: number,
  planRevision: number,
  conflicts: readonly ShiftConflict[],
  id = "rehearsal-artifact-1",
): RehearsalArtifact {
  return {
    id,
    run_id: `run-${id}`,
    result_digest: "b".repeat(64),
    world_revision: worldRevision,
    plan_revision: planRevision,
    scenario: {
      id: "cedar-point-baseline",
      name: "Cedar Point no-disruption baseline",
      disruptions: [],
    },
    seed: 2_026_091_5,
    actor: { id: "planner", name: "Shift Planner Agent", kind: "agent" },
    occurred_at: "2026-09-15T22:20:00-04:00",
    rehearsal_policy_id: "cedar-point-baseline-policy",
    rehearsal_policy_version: 1,
    baseline_eligible: true,
    metrics: {
      task_count: 3,
      completed_tasks: conflicts.length === 0 ? 3 : 1,
      blocked_tasks: conflicts.length === 0 ? 0 : 2,
      late_minutes: 0,
      deadline_breaches: 0,
      blocking_conflicts: conflicts.length,
    },
    trace: [],
    global_blockers: conflicts,
  };
}

function activity(planRevision: number): readonly ShiftActivityEntry[] {
  return [
    {
      id: "activity-1",
      sequence: 1,
      occurred_at: "2026-09-15T21:00:00-04:00",
      actor: { id: "feed", name: "Cedar Point condition feed", kind: "system" },
      type: "engine_initialized",
      summary: "Cedar Point room initialized.",
      world_revision: 1,
      plan_revision: planRevision,
    },
  ];
}

function context(
  options: {
    readonly worldRevision?: number;
    readonly planRevision?: number;
    readonly planWorldRevision?: number;
    readonly status?: RoomContext["assessment"]["status"];
    readonly conflicts?: readonly ShiftConflict[];
    readonly forklift9?: boolean;
    readonly verified?: boolean;
    readonly rerouted?: boolean;
    readonly dock3Closed?: boolean;
    readonly artifact?: RehearsalArtifact;
    readonly approvalRequest?: ShiftApprovalRequest;
    readonly approval?: ShiftApprovalArtifact;
  } = {},
): RoomContext {
  const worldRevision = options.worldRevision ?? 1;
  const planRevision = options.planRevision ?? 1;
  const planWorldRevision = options.planWorldRevision ?? worldRevision;
  const conflicts = options.conflicts ?? initialConflicts;
  const currentPlan = plan(planRevision, planWorldRevision, options);
  return {
    ok: true,
    room_id: "component-room",
    world_revision: worldRevision,
    plan_revision: planRevision,
    plan_world_revision: planWorldRevision,
    plan_digest: digest,
    assessment: {
      status: options.status ?? "blocked",
      world_revision: worldRevision,
      plan_revision: planRevision,
      plan_world_revision: planWorldRevision,
      conflicts,
      ...(options.artifact === undefined ? {} : { rehearsal: options.artifact }),
      ...(options.approval === undefined ? {} : { approval: options.approval }),
    },
    rehearsal_policy: {
      id: "cedar-point-baseline-policy",
      version: 1,
      scenario: {
        id: "cedar-point-baseline",
        name: "Cedar Point no-disruption baseline",
        disruptions: [],
      },
      seed: 2_026_091_5,
    },
    world: world(worldRevision, options.dock3Closed),
    plan: currentPlan,
    protected_task_obligations: currentPlan.snapshot.tasks.map((task) => ({
      task_id: task.id,
      baseline_title: task.title,
      reasons: task.id.startsWith("dispatch-") ? (["demand"] as const) : (["dependency"] as const),
      minimum_duration_minutes: Math.round(
        (Date.parse(task.end_at) - Date.parse(task.start_at)) / 60_000,
      ),
      allowed_zone_ids: task.zone_id ? [task.zone_id] : [],
      colocated_with_task_ids: [],
      required_asset_kinds: [],
      required_skills: task.required_skills,
      required_checkpoint_ids: task.required_checkpoint_ids,
      depends_on_task_ids: task.depends_on_task_ids,
      requires_zone: task.zone_id !== undefined,
      requires_assignee: task.assignee_ids.length > 0,
    })),
    assumptions: currentPlan.snapshot.assumptions,
    ...(options.artifact === undefined ? {} : { latest_rehearsal_artifact: options.artifact }),
    ...(options.approvalRequest === undefined ? {} : { approval_request: options.approvalRequest }),
    ...(options.approval === undefined ? {} : { approval: options.approval }),
    activity: activity(planRevision),
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function apiResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mutation(contextPayload: RoomContext, result: unknown = {}): unknown {
  return {
    ok: true,
    operation_id: "component-operation",
    result,
    context: contextPayload,
  };
}

class MockWebSocket {
  static readonly OPEN = 1;
  static instances: MockWebSocket[] = [];
  readonly url: string;
  readonly listeners = new Map<string, Set<EventListener>>();
  readyState = MockWebSocket.OPEN;

  constructor(url: string | URL) {
    this.url = String(url);
    MockWebSocket.instances.push(this);
    queueMicrotask(() => this.emit("open", new Event("open")));
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const callback: EventListener =
      typeof listener === "function" ? listener : (event) => listener.handleEvent(event);
    const callbacks = this.listeners.get(type) ?? new Set<EventListener>();
    callbacks.add(callback);
    this.listeners.set(type, callbacks);
  }

  close(): void {
    this.readyState = 3;
    this.emit("close", new Event("close"));
  }

  serverMessage(data: unknown): void {
    this.emit("message", new MessageEvent("message", { data: JSON.stringify(data) }));
  }

  private emit(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function bodyOf(call: readonly unknown[]): Record<string, unknown> {
  const init = call[1] as RequestInit;
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("authoritative shift room UI", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?room=component-room");
    window.localStorage.clear();
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders the Cedar Point plan and blockers from RoomContext without WebMCP support", async () => {
    const fetchMock = vi.fn(async () => apiResponse(context()));
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Cedar Point Distribution" })).toBeVisible();
    expect(screen.getByText(/Forklift 7 is double-booked/)).toBeVisible();
    expect(screen.getByText(/replacement-kit-on-site assumption is unverified/)).toBeVisible();
    expect(screen.getByText("48 pallets")).toBeVisible();
    expect(screen.getByText(/Task stage-dock-2/)).toBeInTheDocument();
    expect(screen.getAllByText(/protected requirements currently met/)).toHaveLength(3);
    expect(screen.getAllByText("Required prerequisite")).toHaveLength(2);
    expect(screen.getByText("Audit contract for Stage outbound wave 1")).toBeVisible();
    expect(screen.getByText("Audit contract for Stage outbound wave 2")).toBeVisible();
    const controlsHeading = screen.getByRole("heading", { name: "Decision controls" });
    const planHeading = screen.getByRole("heading", {
      name: "B-17 replacement and 48-pallet outbound plan",
    });
    expect(
      controlsHeading.compareDocumentPosition(planHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(screen.getByRole("button", { name: "Run required baseline" })).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/rooms/component-room/context"),
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("does not infer server protection from an agent-authored checkpoint field", async () => {
    const base = context();
    const firstTask = base.plan?.snapshot.tasks[0];
    if (!base.plan || !firstTask) throw new Error("Expected the component plan fixture.");
    const injected: RoomContext = {
      ...base,
      plan: {
        ...base.plan,
        snapshot: {
          ...base.plan.snapshot,
          tasks: [
            ...base.plan.snapshot.tasks,
            {
              ...firstTask,
              id: "agent-decorated-task",
              title: "Agent-decorated checkpoint task",
              required_checkpoint_ids: ["maintenance-brief"],
            },
          ],
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => apiResponse(injected)),
    );

    render(<App />);

    const heading = await screen.findByRole("heading", { name: "Agent-decorated checkpoint task" });
    const task = heading.closest("li");
    expect(task).not.toBeNull();
    expect(task).toHaveTextContent("Additional draft task");
    expect(task).not.toHaveTextContent("Server-protected baseline work");
  });

  it("does not let an older room refresh overwrite a newer mutation context", async () => {
    const initial = context();
    const updated = context({
      planRevision: 2,
      forklift9: true,
      conflicts: [initialConflicts[1] as ShiftConflict],
      artifact: rehearsal(1, 2, [initialConflicts[1] as ShiftConflict]),
    });
    const olderRefresh = deferred<Response>();
    let contextReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/context")) {
        contextReads += 1;
        return contextReads === 1 ? apiResponse(initial) : olderRefresh.promise;
      }
      if (path.endsWith("/simulations/run")) return apiResponse(mutation(updated));
      return apiResponse({ ok: false, error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await screen.findByRole("button", { name: "Run required baseline" });
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    act(() => MockWebSocket.instances[0]?.serverMessage({ type: "room_changed" }));
    await waitFor(() => expect(contextReads).toBe(2));

    fireEvent.click(screen.getByRole("button", { name: "Run required baseline" }));
    expect(await screen.findByText("Authoritative plan P2")).toBeVisible();
    expect(screen.getByRole("button", { name: "Run required baseline" })).toBeEnabled();

    await act(async () => {
      olderRefresh.resolve(apiResponse(initial));
      await olderRefresh.promise;
    });
    expect(screen.getByText("Authoritative plan P2")).toBeVisible();
  });

  it("clears a failed briefing request while the next approved fingerprint loads and succeeds", async () => {
    const firstApproval = approval(1, 3);
    const nextApproval = approval(2, 4, "approval-artifact-2");
    const firstApproved = context({
      planRevision: 3,
      forklift9: true,
      verified: true,
      status: "approved",
      conflicts: [],
      artifact: rehearsal(1, 3, []),
      approval: firstApproval,
    });
    const nextApproved = context({
      worldRevision: 2,
      planRevision: 4,
      planWorldRevision: 2,
      forklift9: true,
      verified: true,
      rerouted: true,
      status: "approved",
      conflicts: [],
      artifact: rehearsal(2, 4, [], "rehearsal-artifact-2"),
      approval: nextApproval,
    });
    const nextBriefing = deferred<Response>();
    let contextReads = 0;
    let briefingReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/context")) {
        contextReads += 1;
        return apiResponse(contextReads === 1 ? firstApproved : nextApproved);
      }
      if (path.endsWith("/briefing/read")) {
        briefingReads += 1;
        if (briefingReads === 1) {
          return apiResponse({ ok: false, error: { code: "temporary_briefing_failure" } }, 503);
        }
        return nextBriefing.promise;
      }
      return apiResponse({ ok: false, error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Briefing" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("temporary_briefing_failure");

    act(() => MockWebSocket.instances[0]?.serverMessage({ type: "room_changed" }));
    expect(await screen.findByText("Approved by Dana Cole · W2 / P4")).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByText("Loading the approved server briefing…")).toBeVisible();

    await act(async () => {
      nextBriefing.resolve(
        apiResponse({
          ok: true,
          operation_id: "briefing-read-2",
          result: {
            title: "Fresh approved briefing",
            fingerprint: {
              world_revision: 2,
              plan_revision: 4,
              plan_digest: digest,
            },
            shift_window: "Night shift",
            objective: "Fresh approved objective",
            assignments: [{ task_id: "dispatch-dock-5", text: "Dana Cole — oversee Dock 5" }],
            verified_assumptions: ["Replacement kit verified"],
            approval: "Approved by Dana Cole.",
            rendered_text: "Fresh approved briefing",
          },
        }),
      );
      await nextBriefing.promise;
    });
    expect(await screen.findByText("Fresh approved objective")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("sends exact server revisions through baseline, human repair, verification, and agent review", async () => {
    const blockedArtifact = rehearsal(1, 1, initialConflicts);
    const afterFirstBaseline = context({ artifact: blockedArtifact });
    const afterForklift = context({
      planRevision: 2,
      forklift9: true,
      conflicts: [initialConflicts[1] as ShiftConflict],
    });
    const afterVerification = context({
      planRevision: 3,
      forklift9: true,
      verified: true,
      status: "rehearsal_required",
      conflicts: [],
    });
    const acceptedArtifact = rehearsal(1, 3, [], "rehearsal-artifact-2");
    const ready = context({
      planRevision: 3,
      forklift9: true,
      verified: true,
      status: "ready",
      conflicts: [],
      artifact: acceptedArtifact,
    });
    const requested = context({
      planRevision: 3,
      forklift9: true,
      verified: true,
      status: "ready",
      conflicts: [],
      artifact: acceptedArtifact,
      approvalRequest: requestedReview,
    });
    let current = context();
    let rehearsalRuns = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/context")) return apiResponse(current);
      if (path.endsWith("/simulations/run")) {
        rehearsalRuns += 1;
        current = rehearsalRuns === 1 ? afterFirstBaseline : ready;
        return apiResponse(mutation(current));
      }
      if (path.endsWith("/human/plan/replace")) {
        current = afterForklift;
        return apiResponse(mutation(current));
      }
      if (path.endsWith("/human/assumptions/verify")) {
        current = afterVerification;
        return apiResponse(mutation(current));
      }
      if (path.endsWith("/approval-requests/request")) {
        current = requested;
        return apiResponse(mutation(current, requestedReview));
      }
      return apiResponse({ ok: false, error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Run required baseline" }));
    expect(await screen.findByTestId("rehearsal-artifact")).toHaveTextContent("Blocked2");

    fireEvent.click(screen.getByRole("button", { name: "Dana Cole: assign Forklift 9" }));
    await waitFor(() => expect(screen.getByText(/resolved with Forklift 9/)).toBeVisible());
    const replaceCall = fetchMock.mock.calls.find(([input]) =>
      String(input).endsWith("/human/plan/replace"),
    );
    expect(replaceCall).toBeDefined();
    expect(bodyOf(replaceCall as unknown[])).toMatchObject({
      expected_world_revision: 1,
      expected_plan_revision: 1,
      plan: {
        tasks: expect.arrayContaining([
          expect.objectContaining({ task_id: "stage-dock-3", asset_ids: ["forklift-9"] }),
        ]),
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Dana Cole: verify replacement kit" }));
    await waitFor(() => expect(screen.getByText(/verified by Dana Cole/)).toBeVisible());
    const verifyCall = fetchMock.mock.calls.find(([input]) =>
      String(input).endsWith("/human/assumptions/verify"),
    );
    expect(bodyOf(verifyCall as unknown[])).toMatchObject({
      expected_world_revision: 1,
      expected_plan_revision: 2,
      assumption_id: "replacement-kit-on-site",
    });

    fireEvent.click(screen.getByRole("button", { name: "Run required baseline" }));
    expect(await screen.findByText("Ready for human review")).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Review note/), {
      target: { value: `  ${"n".repeat(500)}  ` },
    });
    fireEvent.click(screen.getByRole("button", { name: "Simulate agent review request" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /close Dock 3/i })).toBeVisible(),
    );
    const reviewProof = screen.getByLabelText("Exact approval review fingerprint");
    expect(reviewProof).toHaveTextContent("W1 / P3");
    expect(reviewProof).toHaveTextContent(digest);
    expect(reviewProof).toHaveTextContent(requestedReview.rehearsal_artifact_id);
    expect(reviewProof).toHaveTextContent(requestedReview.id);

    const requestCall = fetchMock.mock.calls.find(([input]) =>
      String(input).endsWith("/approval-requests/request"),
    );
    expect(bodyOf(requestCall as unknown[])).toMatchObject({
      expected_world_revision: 1,
      expected_plan_revision: 3,
      plan_digest: digest,
      note: "n".repeat(500),
    });
  });

  it("focuses the concrete stale gate and proves the rejected approval leaves approval unchanged", async () => {
    const acceptedArtifact = rehearsal(1, 3, [], "rehearsal-artifact-2");
    const requested = context({
      planRevision: 3,
      forklift9: true,
      verified: true,
      status: "ready",
      conflicts: [],
      artifact: acceptedArtifact,
      approvalRequest: requestedReview,
    });
    const stale = context({
      worldRevision: 2,
      planRevision: 3,
      planWorldRevision: 1,
      forklift9: true,
      verified: true,
      status: "stale",
      conflicts: [],
      dock3Closed: true,
    });
    const reconciled = context({
      worldRevision: 2,
      planRevision: 4,
      planWorldRevision: 2,
      forklift9: true,
      verified: true,
      rerouted: true,
      status: "rehearsal_required",
      conflicts: [],
    });
    let current = requested;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/context")) return apiResponse(current);
      if (path.endsWith("/demo/dock-3/close")) {
        current = stale;
        return apiResponse(mutation(stale));
      }
      if (path.endsWith("/human/approvals/grant")) {
        return apiResponse(
          {
            ok: false,
            operation_id: "stale-attempt",
            error: {
              code: "plan_stale",
              plan_world_revision: 1,
              current_world_revision: 2,
            },
            context: {
              world_revision: 2,
              plan_revision: 3,
              plan_world_revision: 1,
              assessment_status: "stale",
            },
          },
          409,
        );
      }
      if (path.endsWith("/human/plan/replace")) {
        current = reconciled;
        return apiResponse(mutation(reconciled));
      }
      return apiResponse({ ok: false, error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /close Dock 3/i }));
    expect(
      await screen.findAllByText("Requires a reachable operating zone — unmet: Dock 3 is closed"),
    ).toHaveLength(2);
    fireEvent.click(
      await screen.findByRole("button", { name: "Dana Cole: attempt prior review approval" }),
    );

    const gateHeading = await screen.findByRole("heading", { name: "Approval rejected" });
    const gate = gateHeading.closest("section");
    await waitFor(() => expect(gate).toHaveFocus());
    expect(screen.getByText("No approval was recorded.")).toBeVisible();
    expect(screen.getByText(/Stage outbound wave 2; Dispatch outbound wave 2/)).toBeVisible();
    expect(gate).toHaveTextContent("Closed · unreachable");
    expect(gate).toHaveTextContent("Approval artifact");
    expect(gate).toHaveTextContent("None");
    expect(gate).toHaveTextContent("Decision state");
    expect(gate).toHaveTextContent("Unchanged");

    const approvalCall = fetchMock.mock.calls.find(([input]) =>
      String(input).endsWith("/human/approvals/grant"),
    );
    expect(bodyOf(approvalCall as unknown[])).toMatchObject({
      expected_world_revision: 2,
      expected_plan_revision: 3,
      request_id: requestedReview.id,
      plan_digest: requestedReview.plan_digest,
    });

    fireEvent.click(screen.getByRole("button", { name: "Reconcile the plan to Dock 5" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run required baseline" })).toHaveFocus(),
    );
    const reconcileCall = fetchMock.mock.calls
      .filter(([input]) => String(input).endsWith("/human/plan/replace"))
      .at(-1);
    expect(bodyOf(reconcileCall as unknown[])).toMatchObject({
      expected_world_revision: 2,
      expected_plan_revision: 3,
      plan: {
        tasks: expect.arrayContaining([
          expect.objectContaining({ task_id: "stage-dock-3", zone_id: "dock-5" }),
          expect.objectContaining({ task_id: "dispatch-dock-3", zone_id: "dock-5" }),
        ]),
      },
    });
  });
});
