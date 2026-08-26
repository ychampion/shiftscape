import { describe, expect, it } from "vitest";

import { createFreshSiteRoomUrl, persistSiteRoomSession } from "./site-runtime";

describe("site room lifecycle", () => {
  it("starts over without reusing a prior room identity before secure provisioning", () => {
    const values = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => {
        values.delete(key);
      },
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const location = {
      href: new URL("?room=room-prior#site-workspace", window.location.href).toString(),
    } as Location;

    const next = new URL(createFreshSiteRoomUrl(location, storage));

    expect(next.searchParams.has("room")).toBe(false);
    expect(next.hash).toBe("#site-workspace");
    expect(values.has("shiftscape.capability-room")).toBe(false);

    const session = persistSiteRoomSession(location, storage, "room-signed.handle", "a".repeat(64));
    expect(session.roomId).toBe("room-signed.handle");
    expect(values.get("shiftscape.capability-room")).toBe("room-signed.handle");
    expect(values.get("shiftscape.human-capability.room-signed.handle")).toBe("a".repeat(64));
  });
});
