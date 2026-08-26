# Product walkthrough

This walkthrough exercises the complete Cedar Point decision loop against a local
Cloudflare Worker and SQLite Durable Object. It takes about four minutes and does not
require WebMCP support; a compatible browser agent can perform the agent-owned steps when
available.

## Start a fresh room

```bash
pnpm dev
```

Open the URL printed by Vite. Shiftscape adds a high-entropy `room` parameter when one is
not present. Use **Reset scenario** before a repeated walkthrough, or open a newly generated
room URL.

The initial workspace should show:

- Cedar Point Distribution, the B-17 replacement, and the 48-pallet objective;
- world W1, plan P1, based on W1;
- a Forklift 7 double-booking; and
- the critical replacement-kit assumption as unverified.

## Rehearse and resolve the initial blockers

1. Select **Run required baseline**. The persisted artifact is baseline-eligible but
   blocked by the two current conflicts.
2. Select **Dana: assign Forklift 9**. This uses an operator route to replace the plan at
   the exact current revisions.
3. Select **Dana: verify replacement kit**. Verification creates another plan revision;
   the previous rehearsal is no longer current.
4. Select **Run required baseline** again. The exact server policy should now pass with
   zero blocking conflicts and the assessment becomes **Ready for human review**.

The important detail is that repair and verification do not reuse the first rehearsal.
Every plan revision must earn a new exact-fingerprint baseline artifact.

## Make stale-plan rejection visible

1. Optionally add a bounded review note.
2. Select **Agent requests human review**. This records a request, not an approval.
3. Select **Demo change: close Dock 3**. The world advances to W2 while the plan remains
   based on W1.
4. Select **Dana: attempt prior review approval**.

The approval route must return `plan_stale`. The focused gate shows the Dock 3 work in the
plan, the current closed/unreachable condition, and the exact message:

> No approval was recorded.

The approval artifact remains **None**; world and plan revisions and the activity count are
unchanged by the rejected approval command. Its failed response is retained only for
idempotent replay. This is the central product moment: the old review token and an
unchanged plan digest are still insufficient after the world changes.

## Reconcile and produce the briefing

1. Select **Reconcile the plan to Dock 5**. Focus moves to the revised rehearsal control.
2. Run the required baseline for the reconciled W2 plan.
3. Ask the agent to request human review again.
4. Select **Dana Cole: approve planning aid**.
5. Open **Briefing**.

The server-generated briefing displays the exact world/plan fingerprint, SHA-256 plan
digest, accepted rehearsal artifact, approval artifact, assignments, and verified
assumptions. Every structured assignment retains its stable task ID so the interface
cannot attach a safety label by array position. The briefing remains explicitly labeled
as a planning and rehearsal aid with no dispatch or equipment actuation.

## Inspect collaboration and compensation

- Open **Activity** to inspect the server ledger and WebMCP registration status.
- Copy the room URL into a second tab; a committed mutation in either tab should refresh
  the other through the room WebSocket.
- Use the latest **Undo** control to create a compensating plan revision. The prior history
  remains present, and any approval tied to the previous fingerprint is no longer current.

## Optional browser-agent prompts

These prompts keep the human and agent responsibilities explicit:

```text
Read the current shift context, including the world, plan, assumptions, gates, and recent
activity. Cite the exact revisions and explain what blocks review. Do not change anything.
```

```text
Run the exact server-defined baseline for the current plan. Report the persisted artifact,
its fingerprint, and all blockers. Do not claim that a what-if run authorizes approval.
```

```text
The current exact plan has passed its required baseline. Request Dana's review with the
note "Confirm the Dock 5 overflow handoff." Do not grant or claim approval.
```

After the Dock 3 condition change:

```text
Read the new current context. Explain why the prior plan is stale, then propose a revision
that routes the Dock 3 staging and dispatch work through Dock 5. Do not retry approval.
```

The browser agent should never invent an approval tool, verify its own evidence, or present
an arbitrary what-if run as the required baseline.
