import { describe, expect, it, vi } from "vitest";

import { HumanShiftApiClient, ShiftApiClient } from "./shift-api-client";

describe("ShiftApiClient", () => {
  it("passes snake_case payloads and AbortSignals through to the room API", async () => {
    const signal = new AbortController().signal;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return Response.json(
        {
          ok: false,
          error: { code: "revision_conflict", resource: "world", actual: 2 },
        },
        { status: 409 },
      );
    });
    const client = new ShiftApiClient({
      roomId: "cedar-point",
      fetch: fetchMock,
    });

    const result = await client.attachShiftEvidence(
      {
        operation_id: "client-0001",
        expected_world_revision: 1,
        expected_plan_revision: 1,
        assumption_id: "replacement-kit-on-site",
        evidence_summary: "Kit photographed in the maintenance cage.",
      },
      { signal },
    );

    expect(result).toMatchObject({ ok: false, error: { code: "revision_conflict" } });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/rooms/cedar-point/assumptions/evidence");
    expect(init?.signal).toBe(signal);
    expect(JSON.parse(String(init?.body))).toEqual({
      operation_id: "client-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      assumption_id: "replacement-kit-on-site",
      evidence_summary: "Kit photographed in the maintenance cage.",
    });
  });

  it("wraps non-JSON server failures as structured results", async () => {
    const client = new ShiftApiClient({
      roomId: "cedar-point",
      fetch: async () => new Response("gateway failure", { status: 502 }),
    });

    await expect(
      client.readShiftContext({}, { signal: new AbortController().signal }),
    ).resolves.toEqual({
      ok: false,
      error: { code: "invalid_server_response", http_status: 502 },
    });
  });

  it("fails typed context reads safely when a success payload is incomplete", async () => {
    const client = new ShiftApiClient({
      roomId: "cedar-point",
      fetch: async () => Response.json({ ok: true }),
    });

    await expect(client.readContext({}, { signal: new AbortController().signal })).resolves.toEqual(
      {
        ok: false,
        error: { code: "invalid_server_response" },
      },
    );
  });

  it("keeps human-only actions on explicit human routes", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return Response.json({ ok: true });
    });
    const client = new HumanShiftApiClient({
      roomId: "cedar-point",
      fetch: fetchMock,
    });

    await client.grantApproval(
      {
        operation_id: "human-0001",
        expected_world_revision: 2,
        expected_plan_revision: 4,
        request_id: "approval-request-1",
        plan_digest: "a".repeat(64),
        note: "Reviewed against the current baseline rehearsal.",
      },
      { signal: new AbortController().signal },
    );

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/rooms/cedar-point/human/approvals/grant");

    await client.undoLastPlanChange(
      {
        operation_id: "human-undo-0001",
        expected_world_revision: 2,
        expected_plan_revision: 4,
        target_change_id: "activity-3",
        reason: "Restore the preceding approved planning baseline.",
      },
      { signal: new AbortController().signal },
    );

    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/rooms/cedar-point/human/plan/undo");
  });
});
