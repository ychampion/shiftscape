import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RoomAuthorityPolicy, RoomResult } from "./room/contracts";
import { SiteRoomEngine } from "./room/engine";
import { createRiversideWorld, riversideBaselinePlan, riversideGateBProposal } from "./site";
import { projectCompactSiteState, projectFullSiteContext } from "../worker/site-domain-adapter";
import { SITE_TOOL_NAMES } from "./webmcp/site-index";
import { App } from "./App";

vi.mock("./components/spatial/SpatialWorkspace", () => ({
  SpatialWorkspace: ({
    scene,
    viewMode,
    notePlacementEnabled,
  }: {
    readonly scene: { readonly siteName: string; readonly conflicts: readonly unknown[] };
    readonly viewMode: string;
    readonly notePlacementEnabled?: boolean;
  }) => (
    <section aria-label="Spatial construction site">
      <strong>{scene.siteName}</strong>
      <span>{viewMode} spatial view</span>
      <span>{scene.conflicts.length} projected conflicts</span>
      {notePlacementEnabled ? <span>Note placement active</span> : null}
    </section>
  ),
}));

const authorityPolicy: RoomAuthorityPolicy = {
  id: "riverside-room-authority",
  version: 1,
  actors: [
    { id: "superintendent-maya-chen", name: "Maya Chen", kind: "human" },
    { id: "codex-planning-agent", name: "Codex planning agent", kind: "agent" },
    { id: "room-system", name: "Shiftscape room", kind: "system" },
  ],
};

function unwrap<T>(result: RoomResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

async function createEngine(): Promise<SiteRoomEngine> {
  return unwrap(
    await SiteRoomEngine.create({
      authorityPolicy,
      actorId: "room-system",
      occurredAt: "2026-08-26T17:40:00.000Z",
      world: createRiversideWorld(),
      plan: riversideBaselinePlan,
    }),
  );
}

async function createEngineWithProposal(): Promise<SiteRoomEngine> {
  const engine = await createEngine();
  unwrap(
    await engine.createProposal({
      actorId: "codex-planning-agent",
      expectedWorldRevision: engine.world.revision,
      expectedPlanRevision: engine.plan.revision,
      occurredAt: riversideGateBProposal.createdAt,
      proposalId: riversideGateBProposal.id,
      title: riversideGateBProposal.title,
      plan: {
        id: riversideGateBProposal.plan.id,
        title: riversideGateBProposal.plan.title,
        routeCompositions: riversideGateBProposal.plan.composedRoutes.map((route) => ({
          id: route.id,
          name: route.name,
          edgeIds: route.edgeIds,
        })),
        movements: riversideGateBProposal.plan.movements,
      },
      rationale: riversideGateBProposal.rationale,
      affectedObjectIds: riversideGateBProposal.affectedObjectIds,
      uncertainties: riversideGateBProposal.uncertainties,
    }),
  );
  return engine;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function fullContext(engine: SiteRoomEngine) {
  const context = unwrap(engine.getContext("codex-planning-agent"));
  return {
    ok: true,
    context: projectFullSiteContext(context, engine.exportState()),
  } as const;
}

function roomFetch(
  engine: SiteRoomEngine,
  options: {
    readonly onHumanWorldEvent?: (body: Record<string, unknown>) => Promise<void>;
  } = {},
) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/human/claim") && init?.method === "POST") {
      return json({
        ok: true,
        status: "human_access_ready",
        summary: "Superintendent capability accepted.",
        world_revision: engine.world.revision,
        plan_revision: engine.plan.revision,
      });
    }
    if (url.pathname.endsWith("/context/full") || url.pathname.endsWith("/context/visual")) {
      return json(fullContext(engine));
    }
    if (url.pathname.endsWith("/context")) {
      const context = unwrap(engine.getContext("codex-planning-agent"));
      return json(projectCompactSiteState(context, ["world"], engine.exportState()));
    }
    if (url.pathname.endsWith("/human/world-events") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      await options.onHumanWorldEvent?.(body);
      return json({
        ok: true,
        status: "world_changed",
        summary: "Gate B is closed and locked into the live site.",
        world_revision: engine.world.revision,
        plan_revision: engine.plan.revision,
      });
    }
    throw new Error(`Unexpected test request: ${init?.method ?? "GET"} ${url.pathname}`);
  });
}

class QuietWebSocket extends EventTarget {
  static latest: QuietWebSocket | undefined;
  static instances: QuietWebSocket[] = [];
  readonly url: string;
  readyState = 1;
  closeCalls = 0;

  constructor(url: string | URL) {
    super();
    this.url = String(url);
    QuietWebSocket.latest = this;
    QuietWebSocket.instances.push(this);
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }

  close() {
    this.closeCalls += 1;
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent("close", { code: 1000 }));
  }
}

class TestModelContext extends EventTarget {
  readonly registrations = new Map<string, WebMCP.ModelContextTool>();

  async registerTool(
    tool: WebMCP.ModelContextTool,
    options?: WebMCP.ModelContextRegisterToolOptions,
  ): Promise<void> {
    this.registrations.set(tool.name, tool);
    options?.signal?.addEventListener(
      "abort",
      () => {
        this.registrations.delete(tool.name);
        this.dispatchEvent(new Event("toolchange"));
      },
      { once: true },
    );
    this.dispatchEvent(new Event("toolchange"));
  }

  async getTools(): Promise<WebMCP.RegisteredTool[]> {
    return [...this.registrations.values()].map((tool) => ({
      name: tool.name,
      title: tool.title ?? tool.name,
      description: tool.description,
      ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
      window,
      origin: window.location.origin,
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
    }));
  }

  ontoolchange = null;
}

function installModelContext(modelContext?: TestModelContext): void {
  Object.defineProperty(document, "modelContext", {
    configurable: true,
    value: modelContext,
  });
}

beforeEach(() => {
  QuietWebSocket.latest = undefined;
  QuietWebSocket.instances = [];
  window.localStorage.clear();
  window.history.replaceState(null, "", "/?room=riverside-app-test");
  vi.stubGlobal("WebSocket", QuietWebSocket);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async () => undefined) },
  });
});

afterEach(() => {
  cleanup();
  installModelContext(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Riverside product integration", () => {
  it("loads the real spatial operation and truthfully keeps human controls usable without WebMCP", async () => {
    const engine = await createEngine();
    vi.stubGlobal("fetch", roomFetch(engine));
    installModelContext(undefined);

    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Opening rehearsal exposes the movement risk" }),
    ).toBeVisible();
    expect(screen.getByText("Riverside Medical Center · East Wing")).toBeVisible();
    fireEvent.click(screen.getByLabelText("WebMCP: Unavailable. Open connection details"));
    expect(screen.getByText("Browser support required")).toBeVisible();
    expect(screen.getByText(/Human site controls remain available/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Site reality" }));
    expect(screen.getByRole("button", { name: "Keep closed" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Approval" }));
    expect(screen.getByText(/Planning and rehearsal aid/)).toBeVisible();
    expect(screen.queryByText(/Cedar Point|warehouse|Dock 3/i)).not.toBeInTheDocument();
  }, 15_000);

  it("opens a bounded agent companion without provisioning or loading human authority", async () => {
    const engine = await createEngine();
    const fetch = roomFetch(engine);
    vi.stubGlobal("fetch", fetch);
    installModelContext(undefined);
    window.history.replaceState(null, "", "/companion?room=riverside-app-test");

    render(<App />);

    expect(await screen.findByText("Agent companion")).toBeVisible();
    expect(screen.getByText(/no human approval authority/i)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Site reality" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approval" })).not.toBeInTheDocument();
    expect(Object.keys(window.localStorage).some((key) => key.includes("human-capability"))).toBe(
      false,
    );
    const requestedPaths = fetch.mock.calls.map(
      ([input]) => new URL(String(input), "http://local").pathname,
    );
    expect(requestedPaths.some((path) => path.endsWith("/context/visual"))).toBe(true);
    expect(requestedPaths.some((path) => path.endsWith("/context/full"))).toBe(false);
    expect(requestedPaths.some((path) => path.endsWith("/human/claim"))).toBe(false);
  }, 15_000);

  it("observes the browser's exact tool surface and resolves a call only after its page effect is visible", async () => {
    const engine = await createEngine();
    vi.stubGlobal("fetch", roomFetch(engine));
    const modelContext = new TestModelContext();
    installModelContext(modelContext);

    render(<App />);

    await screen.findByRole("heading", { name: "Opening rehearsal exposes the movement risk" });
    const webMcpSummary = await screen.findByLabelText("WebMCP: Ready. Open connection details");
    fireEvent.click(webMcpSummary);
    await waitFor(() =>
      expect(screen.getByText(`${SITE_TOOL_NAMES.length} tools registered`)).toBeVisible(),
    );
    expect([...modelContext.registrations]).toHaveLength(SITE_TOOL_NAMES.length);

    const readTool = modelContext.registrations.get("read_site_state");
    expect(readTool).toBeDefined();
    await act(async () => {
      await readTool?.execute({ include: ["world"] }, { signal: new AbortController().signal });
    });

    expect(screen.getAllByText(/is at W12\/P4/)[0]).toBeVisible();
    expect(screen.getByText(`${SITE_TOOL_NAMES.length} tools registered`)).toBeVisible();

    unwrap(
      await engine.applyWorldEvent({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: "2026-08-26T17:43:00.000Z",
        eventId: "event-remote-gate-b-closed",
        summary: "A second room participant kept Gate B closed.",
        changes: [
          {
            kind: "set_gate_state",
            constraintId: "constraint-remote-gate-b-closed",
            gateId: "gate-b",
            state: "closed",
          },
        ],
      }),
    );
    QuietWebSocket.latest?.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "room_changed",
          world_revision: 13,
          plan_revision: 4,
          operation_id: "remote-human-change",
        }),
      }),
    );

    await waitFor(() =>
      expect(screen.queryByLabelText("Latest WebMCP page effect")).not.toBeInTheDocument(),
    );
    expect(screen.getAllByText("W13")[0]).toBeVisible();
  }, 15_000);

  it("flushes a remote revision received while a stale tool call is settling", async () => {
    const engine = await createEngineWithProposal();
    const baseFetch = roomFetch(engine);
    let releaseStale: (() => void) | undefined;
    let markStaleStarted: (() => void) | undefined;
    const staleStarted = new Promise<void>((resolve) => {
      markStaleStarted = resolve;
    });
    const staleGate = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/proposals/revise")) {
        markStaleStarted?.();
        await staleGate;
        return json(
          {
            ok: false,
            status: "stale",
            summary: "The live site changed while this proposal was open.",
            error_code: "plan_stale",
            retryable: true,
            http_status: 409,
            world_revision: 13,
            plan_revision: 5,
          },
          409,
        );
      }
      return baseFetch(input, init);
    });
    vi.stubGlobal("fetch", fetch);
    const modelContext = new TestModelContext();
    installModelContext(modelContext);
    render(<App />);

    await screen.findByRole("heading", { name: "The agent proposal is a non-destructive ghost" });
    const revise = modelContext.registrations.get("revise_pour_proposal");
    if (!revise) throw new Error("Expected revise_pour_proposal.");
    const pending = revise.execute(
      {
        operation_id: "app-stale-revise-0001",
        expected_world_revision: 12,
        expected_plan_revision: 5,
        proposal_id: riversideGateBProposal.id,
        expected_proposal_revision: 5,
        reason: "Retain the current edge sequence.",
        changes: [],
      },
      { signal: new AbortController().signal },
    );
    await staleStarted;
    unwrap(
      await engine.applyWorldEvent({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 5,
        occurredAt: "2026-08-26T17:45:00.000Z",
        eventId: "event-stale-overlap-gate-b",
        summary: "Keep Gate B closed while the agent call is active.",
        changes: [
          {
            kind: "set_gate_state",
            constraintId: "constraint-stale-overlap-gate-b",
            gateId: "gate-b",
            state: "closed",
          },
        ],
      }),
    );
    QuietWebSocket.latest?.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "room_changed",
          world_revision: 13,
          plan_revision: 5,
          operation_id: "remote-overlap-change",
        }),
      }),
    );
    releaseStale?.();
    await act(async () => {
      await pending;
    });
    expect(screen.getAllByText("W13")[0]).toBeVisible();

    unwrap(
      await engine.applyWorldEvent({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 13,
        expectedPlanRevision: 5,
        occurredAt: "2026-08-26T17:46:00.000Z",
        eventId: "event-after-stale-sidewalk",
        summary: "Keep the public sidewalk open.",
        changes: [
          {
            kind: "lock_zone_access",
            constraintId: "constraint-after-stale-sidewalk",
            zoneId: "zone-public-sidewalk",
            access: "open",
            prohibitedFor: "vehicles",
          },
        ],
      }),
    );
    QuietWebSocket.latest?.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "room_changed",
          world_revision: 14,
          plan_revision: 5,
          operation_id: "remote-after-stale",
        }),
      }),
    );
    await waitFor(() => expect(screen.getAllByText("W14")[0]).toBeVisible());
  }, 20_000);

  it("clears an activity cancelled during presentation so later room changes still refresh", async () => {
    const engine = await createEngine();
    vi.stubGlobal("fetch", roomFetch(engine));
    const modelContext = new TestModelContext();
    installModelContext(modelContext);
    render(<App />);
    await screen.findByRole("heading", { name: "Opening rehearsal exposes the movement risk" });

    const read = modelContext.registrations.get("read_site_state");
    if (!read) throw new Error("Expected read_site_state.");
    const cancellation = new AbortController();
    const pending = read.execute({}, { signal: cancellation.signal });
    cancellation.abort(new DOMException("Cancelled during page presentation", "AbortError"));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    unwrap(
      await engine.applyWorldEvent({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: "2026-08-26T17:47:00.000Z",
        eventId: "event-after-cancel-gate-b",
        summary: "Remote Gate B closure after cancelled tool.",
        changes: [
          {
            kind: "set_gate_state",
            constraintId: "constraint-after-cancel-gate-b",
            gateId: "gate-b",
            state: "closed",
          },
        ],
      }),
    );
    QuietWebSocket.latest?.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "room_changed",
          world_revision: 13,
          plan_revision: 4,
          operation_id: "remote-after-cancel",
        }),
      }),
    );
    await waitFor(() => expect(screen.getAllByText("W13")[0]).toBeVisible());
  }, 15_000);

  it("refreshes the room head when a disconnected live view reconnects", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const engine = await createEngine();
    vi.stubGlobal("fetch", roomFetch(engine));
    installModelContext(undefined);
    render(<App />);
    await screen.findByRole("heading", { name: "Opening rehearsal exposes the movement risk" });
    await waitFor(() => expect(QuietWebSocket.instances.length).toBeGreaterThan(0));

    QuietWebSocket.latest?.close();
    unwrap(
      await engine.applyWorldEvent({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: "2026-08-26T17:48:00.000Z",
        eventId: "event-during-disconnect-gate-b",
        summary: "Gate B closed while this view was disconnected.",
        changes: [
          {
            kind: "set_gate_state",
            constraintId: "constraint-during-disconnect-gate-b",
            gateId: "gate-b",
            state: "closed",
          },
        ],
      }),
    );

    await waitFor(() => expect(QuietWebSocket.instances.length).toBeGreaterThan(1), {
      timeout: 3_000,
    });
    await waitFor(() => expect(screen.getAllByText("W13")[0]).toBeVisible());
  }, 15_000);

  it("keeps exactly one live subscription when online races a stale close", async () => {
    const engine = await createEngine();
    vi.stubGlobal("fetch", roomFetch(engine));
    installModelContext(undefined);
    render(<App />);
    await screen.findByRole("heading", { name: "Opening rehearsal exposes the movement risk" });
    await waitFor(() => expect(QuietWebSocket.instances).toHaveLength(1));

    const original = QuietWebSocket.instances[0];
    if (original === undefined) throw new Error("Expected the opening realtime subscription.");
    await act(() => window.dispatchEvent(new Event("online")));
    expect(QuietWebSocket.instances).toHaveLength(2);
    expect(original.closeCalls).toBe(1);

    vi.useFakeTimers();
    original.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
    expect(QuietWebSocket.instances).toHaveLength(2);
    vi.useRealTimers();
  });

  it("turns a human Gate B decision into locked site reality and centrally pins stale rejection", async () => {
    const engine = await createEngineWithProposal();
    const fetch = roomFetch(engine, {
      onHumanWorldEvent: async () => {
        unwrap(
          await engine.applyWorldEvent({
            actorId: "superintendent-maya-chen",
            expectedWorldRevision: 12,
            expectedPlanRevision: 5,
            occurredAt: "2026-08-26T17:44:00.000Z",
            eventId: "event-app-gate-b-closed",
            summary: "Keep Gate B closed for the east-wing pour.",
            changes: [
              {
                kind: "set_gate_state",
                constraintId: "constraint-app-gate-b-closed",
                gateId: "gate-b",
                state: "closed",
              },
            ],
          }),
        );
      },
    });
    vi.stubGlobal("fetch", fetch);
    installModelContext(undefined);

    render(<App />);
    await screen.findByRole("heading", { name: "The agent proposal is a non-destructive ghost" });

    fireEvent.click(screen.getByRole("button", { name: "Site reality" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep closed" }));

    expect(
      await screen.findByRole("heading", { name: "The site changed. This plan cannot run." }),
    ).toBeVisible();
    expect(screen.getAllByText(/No decision was recorded/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("W13")[0]).toBeVisible();
    expect(screen.getAllByText("P5")[0]).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Site reality" }));
    expect(screen.getByText("Locked constraint")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Approval" }));
    expect(screen.getByRole("button", { name: "Approve rehearsed plan" })).toBeDisabled();
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("/human/world-events"),
      expect.objectContaining({ method: "POST" }),
    );
  }, 15_000);
});
