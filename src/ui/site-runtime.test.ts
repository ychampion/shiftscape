import { describe, expect, it } from "vitest";

import { createRiversideScenario, riversideRecoveredProposal } from "../site/index.js";
import { runOperationalRobustness } from "../spatial/index.js";

import {
  createAgentCompanionUrl,
  createFreshSiteRoomUrl,
  decodeSiteWorkspaceContext,
  persistSiteRoomSession,
  resolveAgentCompanionSession,
} from "./site-runtime";

function toSnakeCase(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toSnakeCase);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key.replace(/[A-Z]/g, (character) => `_${character.toLowerCase()}`),
      toSnakeCase(child),
    ]),
  );
}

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

  it("creates and resolves an agent-only link without exposing human authority", () => {
    const roomId =
      "room-0123456789abcdef0123456789abcdef.0123456789abcdef0123456789abcdef.0123456789abcdef0123456789abcdef";
    const humanPage = {
      href: `https://shiftscape.example/?room=${roomId}&human_capability=must-not-copy#site-workspace`,
      origin: "https://shiftscape.example",
    } as Location;

    const companionUrl = createAgentCompanionUrl(humanPage, roomId);
    const parsed = new URL(companionUrl);

    expect(parsed.pathname).toBe("/companion");
    expect([...parsed.searchParams.keys()]).toEqual(["room"]);
    expect(parsed.searchParams.get("room")).toBe(roomId);
    expect(companionUrl).not.toContain("human_capability");
    expect(resolveAgentCompanionSession({ href: companionUrl } as Location)).toEqual({
      roomId,
      role: "agent",
    });
  });

  it("decodes current robustness evidence from the full room context", () => {
    const scenario = createRiversideScenario();
    const report = runOperationalRobustness(
      scenario.constrainedWorld,
      riversideRecoveredProposal.plan,
    );
    const agent = {
      id: "codex-planning-agent",
      name: "Codex planning agent",
      kind: "agent" as const,
    };
    const digest = "a".repeat(64);
    const artifact = {
      id: "robustness-1",
      proposalId: riversideRecoveredProposal.id,
      occurredAt: "2026-08-26T17:40:09.000Z",
      createdBy: agent,
      siteDigest: digest,
      worldRevision: 13,
      planRevision: 6,
      worldDigest: digest,
      planDigest: digest,
      report,
      resultDigest: digest,
    };
    const wire = {
      site_digest: digest,
      world_revision: 13,
      plan_revision: 6,
      plan_world_revision: 13,
      proposal_revision: 6,
      proposal_fresh: true,
      approved: false,
      world: toSnakeCase({
        revision: 13,
        snapshot: scenario.constrainedWorld,
        snapshotDigest: digest,
        createdAt: "2026-08-26T17:40:03.000Z",
        createdBy: {
          id: "superintendent-maya-chen",
          name: "Maya Chen",
          kind: "human",
        },
        reason: "Locked live field constraints.",
      }),
      plan: toSnakeCase({
        revision: 6,
        worldRevision: 13,
        snapshot: riversideRecoveredProposal.plan,
        snapshotDigest: digest,
        createdAt: "2026-08-26T17:40:06.000Z",
        createdBy: agent,
        reason: "Recovered from the live world.",
        kind: "proposal",
        proposalId: riversideRecoveredProposal.id,
      }),
      current_robustness: toSnakeCase(artifact),
      field_questions: [],
      locked_constraint_count: scenario.constrainedWorld.lockedConstraints.length,
      activity: [],
    } as unknown as Parameters<typeof decodeSiteWorkspaceContext>[0];

    expect(decodeSiteWorkspaceContext(wire).currentRobustness).toMatchObject({
      id: artifact.id,
      proposalId: riversideRecoveredProposal.id,
      report: { profile: "operational-v1", scenarioCount: 10 },
    });
  }, 15_000);
});
