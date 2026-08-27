import { describe, expect, it, vi } from "vitest";

import { HumanSiteApiClient, SiteApiClient } from "./site-api-client.js";

const options = { signal: new AbortController().signal };

class FakeWebSocket extends EventTarget {
  readonly url: string;
  readonly close = vi.fn();

  constructor(url: string) {
    super();
    this.url = url;
  }
}

describe("SiteApiClient", () => {
  it("serialises exact geometry reads as repeated singular object_id query fields", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return Response.json({ ok: true, status: "site_state_ready", summary: "Objects ready." });
    });
    const client = new SiteApiClient({ roomId: "riverside", fetch: fetchMock });

    await client.readSiteState(
      {
        object_ids: ["gate-a", "route-gate-a-baseline", "zone-public-sidewalk"],
      },
      options,
    );

    const parsed = new URL(String(fetchMock.mock.calls[0]?.[0]), "http://local.test");
    expect(parsed.searchParams.getAll("object_id")).toEqual([
      "gate-a",
      "route-gate-a-baseline",
      "zone-public-sidewalk",
    ]);
    expect(parsed.searchParams.has("object_ids")).toBe(false);
  });

  it("sends strict snake_case proposal payloads to the separate site room", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return Response.json({
        ok: true,
        status: "proposal_created",
        summary: "Ghost proposal created.",
        world_revision: 12,
        plan_revision: 5,
      });
    });
    const client = new SiteApiClient({ roomId: "riverside east", fetch: fetchMock });

    await client.createPourProposal(
      {
        operation_id: "agent-op-0001",
        expected_world_revision: 12,
        expected_plan_revision: 4,
        title: "Separated route",
        reason: "Protect the public and emergency routes.",
        movements: [
          {
            truck_id: "truck-01",
            edge_ids: ["edge-gate-a-in", "edge-service-approach"],
            scheduled_arrival_second: 180,
          },
        ],
        rationale: ["Use the protected route."],
        uncertainties: [],
      },
      options,
    );

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/site-rooms/riverside%20east/proposals/create");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      operation_id: "agent-op-0001",
      expected_world_revision: 12,
      expected_plan_revision: 4,
      movements: [
        {
          truck_id: "truck-01",
          edge_ids: ["edge-gate-a-in", "edge-service-approach"],
          scheduled_arrival_second: 180,
        },
      ],
    });
  });

  it("preserves the public top-level robustness projection", async () => {
    const robustnessResult = {
      ok: true,
      status: "robustness_ready",
      summary: "All bounded operational conditions passed.",
      world_revision: 13,
      plan_revision: 6,
      robustness: {
        robust: true,
        passed_scenario_count: 10,
        scenario_count: 10,
      },
    } as const;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return Response.json(robustnessResult);
    });
    const client = new SiteApiClient({ roomId: "riverside", fetch: fetchMock });

    const result = await client.runRobustnessRehearsal(
      {
        operation_id: "agent-robustness-0001",
        expected_world_revision: 13,
        expected_plan_revision: 6,
        proposal_id: "proposal-1",
        expected_proposal_revision: 6,
        profile: "operational-v1",
      },
      options,
    );

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/site-rooms/riverside/rehearsals/robustness");
    expect(result).toEqual(robustnessResult);
    expect(result).not.toHaveProperty("details");
  });

  it("validates focus by GET without creating a server mutation", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return Response.json({
        ok: true,
        status: "event_ready",
        summary: "Event is current and ready to focus.",
        world_revision: 12,
        plan_revision: 5,
      });
    });
    const client = new SiteApiClient({ roomId: "riverside", fetch: fetchMock });

    await client.focusRehearsalEvent(
      {
        expected_world_revision: 12,
        expected_plan_revision: 5,
        rehearsal_id: "rehearsal-1",
        event_id: "event-1",
      },
      options,
    );

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(init?.method).toBe("GET");
    expect(init?.body).toBeUndefined();
    const parsed = new URL(String(url), "http://local.test");
    expect(parsed.pathname).toBe("/api/site-rooms/riverside/rehearsals/events/focus");
    expect(parsed.searchParams.get("event_id")).toBe("event-1");
    expect(parsed.searchParams.has("operation_id")).toBe(false);
  });

  it("keeps human authority on explicit human-only paths", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return Response.json({
        ok: true,
        status: "world_changed",
        summary: "Gate B locked closed.",
        world_revision: 13,
        plan_revision: 5,
      });
    });
    const client = new HumanSiteApiClient({ roomId: "riverside", fetch: fetchMock });
    await client.applyLockedWorldEvent(
      {
        operation_id: "human-op-0001",
        expected_world_revision: 12,
        expected_plan_revision: 5,
        edit: {
          kind: "set_gate_state",
          gate_id: "gate-b",
          state: "closed",
          reason: "Keep the public frontage protected.",
        },
      },
      options,
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/site-rooms/riverside/human/world-events");
  });

  it("returns bounded retryable network failures while preserving AbortError", async () => {
    const offline = new SiteApiClient({
      roomId: "riverside",
      fetch: async () => {
        throw new TypeError("connection refused with implementation details");
      },
    });
    await expect(offline.readSiteState({}, options)).resolves.toEqual({
      ok: false,
      status: "error",
      summary: "The site room could not be reached. Retry after connectivity is restored.",
      error_code: "network_error",
      retryable: true,
    });

    const aborted = new SiteApiClient({
      roomId: "riverside",
      fetch: async () => {
        throw new DOMException("Stopped", "AbortError");
      },
    });
    await expect(aborted.readSiteState({}, options)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects oversized agent output but allows the richer full-context endpoint", async () => {
    const oversized = {
      ok: true,
      status: "site_state_ready",
      summary: "Context ready.",
      world_revision: 12,
      plan_revision: 4,
      detail: "x".repeat(1_600),
    };
    const client = new SiteApiClient({
      roomId: "riverside",
      fetch: async () => Response.json(oversized),
    });
    await expect(client.readSiteState({}, options)).resolves.toMatchObject({
      ok: false,
      error_code: "response_too_large",
    });

    const fullContext = {
      ok: true,
      context: {
        site_digest: "s".repeat(64),
        world_revision: 12,
        plan_revision: 4,
        plan_world_revision: 12,
        proposal_fresh: true,
        approved: false,
        world: { detail: "w".repeat(1_600) },
        plan: {},
        locked_constraint_count: 0,
        activity: [],
      },
    };
    const fullClient = new SiteApiClient({
      roomId: "riverside",
      fetch: async () => Response.json(fullContext),
    });
    await expect(fullClient.readFullContext({}, options)).resolves.toEqual(fullContext);
  });

  it("connects to the same room stream, parses committed heads, and closes on abort", () => {
    let socket: FakeWebSocket | undefined;
    const client = new SiteApiClient({
      roomId: "riverside",
      webSocket: (url) => {
        socket = new FakeWebSocket(url);
        return socket as unknown as WebSocket;
      },
    });
    const controller = new AbortController();
    const onMessage = vi.fn();
    client.connect(onMessage, { signal: controller.signal });

    expect(new URL(socket?.url ?? "http://missing").pathname).toBe(
      "/api/site-rooms/riverside/stream",
    );
    socket?.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "room_changed",
          world_revision: 13,
          plan_revision: 5,
          operation_id: "human-op-0001",
        }),
      }),
    );
    expect(onMessage).toHaveBeenCalledWith({
      type: "room_changed",
      world_revision: 13,
      plan_revision: 5,
      operation_id: "human-op-0001",
    });

    controller.abort();
    expect(socket?.close).toHaveBeenCalledWith(1000, "Site room subscription cancelled.");
  });

  it("authenticates a superintendent stream in the WebSocket protocol, never the URL", () => {
    let streamUrl = "";
    let streamProtocols: string | readonly string[] | undefined;
    const humanCapability = "a".repeat(64);
    const client = new SiteApiClient({
      roomId: "riverside",
      humanCapability,
      webSocket: (url, protocols) => {
        streamUrl = url;
        streamProtocols = protocols;
        return new FakeWebSocket(url) as unknown as WebSocket;
      },
    });
    const controller = new AbortController();
    client.connect(vi.fn(), { signal: controller.signal });

    expect(streamUrl).not.toContain(humanCapability);
    expect(streamProtocols).toEqual([`shiftscape-human.${humanCapability}`]);
    controller.abort();
  });
});
