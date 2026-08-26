import { afterEach, describe, expect, it, vi } from "vitest";

import { acquireSiteProvisioningToken, provisionSiteRoom } from "./site-provisioning";

afterEach(() => {
  vi.unstubAllGlobals();
  delete window.turnstile;
  document.getElementById("shiftscape-provisioning-challenge")?.remove();
});

describe("site provisioning", () => {
  it("uses the explicit development grant without loading a remote challenge", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ ok: true, provider: "development", action: "shiftscape_room" }),
      ),
    );

    await expect(acquireSiteProvisioningToken(new AbortController().signal)).resolves.toBe(
      "local-development",
    );
  });

  it("collects a Turnstile token for production room creation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          ok: true,
          provider: "turnstile",
          action: "shiftscape_room",
          site_key: "public-site-key",
        }),
      ),
    );
    const container = document.createElement("div");
    container.id = "shiftscape-provisioning-challenge";
    document.body.append(container);
    const remove = vi.fn();
    window.turnstile = {
      render: (_container, options) => {
        expect(options.sitekey).toBe("public-site-key");
        expect(options.action).toBe("shiftscape_room");
        queueMicrotask(() => options.callback("verified-token"));
        return "widget-1";
      },
      remove,
    };

    await expect(acquireSiteProvisioningToken(new AbortController().signal)).resolves.toBe(
      "verified-token",
    );
    expect(remove).toHaveBeenCalledWith("widget-1");
  });

  it("exchanges the verified grant for a capability-bound room handle", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ ok: true, provider: "development", action: "shiftscape_room" }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          status: "room_handle_issued",
          room_id: `room-${"a".repeat(32)}.${"b".repeat(32)}.${"c".repeat(32)}`,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(provisionSiteRoom("d".repeat(64), new AbortController().signal)).resolves.toMatch(
      /^room-/,
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/provisioning",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "X-Shiftscape-Human-Capability": "d".repeat(64),
        }),
        body: JSON.stringify({ provisioning_token: "local-development" }),
      }),
    );
  });
});
