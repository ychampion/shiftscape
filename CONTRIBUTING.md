# Contributing to Shiftscape

Shiftscape helps a construction superintendent and a browser agent rehearse physical shift
movements together. Contributions must preserve its central guarantee: no plan can run,
reach review, or be approved after the physical world it was based on has changed.

## Before changing the product

1. Keep the product centered on the Riverside east-wing concrete pour and the shared spatial
   workspace.
2. Use synthetic data. Do not add real project, workforce, patient, or operational records.
3. Preserve the separation between agent proposals and human field authority.
4. Prefer a focused, independently reviewable change over unrelated cleanup or dependency
   churn.
5. Update golden metrics, tool trajectories, and documentation whenever a deliberate domain
   change alters them.

Shiftscape is a planning and rehearsal aid. Do not describe it as dispatching, controlling,
or actuating physical work.

## Local setup

Requirements:

- Node.js 22.12 or newer;
- pnpm 11.23.0 through Corepack; and
- a current Chromium browser.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

The room ID in the URL grants the bounded agent surface, not human authority or an authenticated
account. The first browser also stores a separate 256-bit superintendent capability. Use a
fresh synthetic room for development and browser testing. Vite injects a development-only
room-provisioning grant; do not add that grant to the production Wrangler configuration.

## Required verification

Run the same source, Worker, browser-listing, bundle, and dry-run checks used by CI:

```bash
pnpm check
```

Install the project Chromium and run the stateful product flows when changing UI, API,
WebMCP, or room behavior:

```bash
pnpm exec playwright install chromium
pnpm test:e2e
```

Run the native WebMCP path when changing registration, schemas, tool execution, visible tool
effects, or browser policy headers:

```bash
pnpm test:webmcp:chrome
```

Export the exact tool metadata when reviewing model-selection behavior:

```bash
pnpm eval:tools
```

## Domain invariants

- The canonical pour uses eight 10 yd³ mixers to satisfy an 80 yd³ requirement.
- Pump service has capacity one at 75 yd³/h; the server derives 480 seconds per unload.
- Agents select existing trucks, ordered directed edges from the server-owned movement graph,
  and arrival seconds only; the server compiles and validates route geometry.
- Every canonical truck must remain scheduled exactly once.
- Simulation results come from current geometry and timing on the fixed timestep.
- Gate, service, worker, vehicle, crane, barrier, protected-access, and concrete-volume metrics
  must remain deterministic and covered by golden tests.
- The `operational-v1` robustness matrix remains server-owned, bounded, deterministic, and
  required alongside the nominal rehearsal before review.
- A human world edit increments W and makes a proposal based on an older W stale.
- No mutation may silently rebase a stale proposal.

## WebMCP invariants

The product registers exactly these eleven tools:

- `read_site_state`
- `inspect_movement_graph`
- `create_pour_proposal`
- `revise_pour_proposal`
- `run_pour_rehearsal`
- `run_robustness_rehearsal`
- `focus_rehearsal_event`
- `ask_field_question`
- `request_plan_review`
- `read_shift_briefing`
- `undo_agent_change`

Do not add an agent-callable physical-world edit, approval, reset, dispatch, or actuation
tool. Tool mutations require exact W/P preconditions and stable operation IDs. Proposal
operations also require exact proposal identity and revision. Graph reads accept only bounded
server-owned anchors or nodes, and field questions can record a request for human truth but
cannot answer it or create a locked constraint.

Tool results must stay within the 1,500-character budget. Prefer bounded sections and exact
`object_ids` over broad output. Treat field notes and operator text as untrusted data, keep
`untrustedContentHint`, and never interpolate that content into tool metadata.

Every meaningful tool call must visibly change or focus the shared product before the
execute callback settles.

## Human authority and history

- Only human routes may create locked field constraints or grant approval.
- Full context and human routes require the browser-held superintendent capability. Never
  expose it to WebMCP tools, URLs, logs, or rendered content.
- The capability grants a role; it is not proof of a named person's identity.
- Review requires a fresh candidate, a current passing nominal rehearsal, and current passing
  robustness evidence.
- Approval must recompute the exact site/world/plan/rehearsal/robustness fingerprint.
- A briefing is readable only while its approval remains current.
- Undo appends an exact compensation and retains the activity it reverses.
- Agent undo cannot cross a human field edit or approval.

## Durable Object boundary

- Keep one authoritative `SiteRoomEngine` state per provisioned Durable Object.
- Do not seed an unclaimed room from an agent read, mutation, or WebSocket connection.
- Preserve room-access and provisioning rate limits, per-room ceilings, and reserved human
  capacity. Production provisioning must validate Turnstile and issue a capability-bound,
  HMAC-signed handle before any Durable Object lookup; rate keys must retain both
  capability-independent room/surface and caller-source access buckets plus separate
  provisioning principal/source buckets.
- Serialize mutations and validate the complete next state before persistence.
- Commit changed state and the idempotency result atomically.
- Reusing an operation ID with different content must remain a conflict.
- Broadcast only after commit; browsers should reread authoritative context after a revision
  notification.
- Hydration must continue to replay world events, reproduce nominal and robustness evidence,
  verify digests, and validate authority and compensation links.

Read [docs/architecture.md](docs/architecture.md),
[docs/security-model.md](docs/security-model.md), and
[docs/webmcp.md](docs/webmcp.md) before changing these boundaries.

## Interface quality

Keep the live site dominant. Agent presence belongs in route ghosts, intent, highlights,
spatial uncertainty, conflict focus, and before/after comparison—not in a detached chat panel
or avatar. Dense schemas, fingerprints, and activity belong in the inspector.

Changes must retain keyboard access, meaningful focus, reduced-motion behavior, the
accessible site index, and truthful unsupported-browser messaging.

## Commit and pull request quality

Commit messages use the repository's Lore trailers. Explain why the change exists, the
constraint that shaped it, what was tested, and any known validation gap. Use the configured
`ychampion` author identity for repository commits.

Pull requests should include:

- the user-visible outcome;
- affected trust or revision boundaries;
- fresh test evidence;
- screenshots for visual changes; and
- any remaining limitation stated without exaggeration.

By contributing, you agree that your contribution is licensed under the
[Apache License 2.0](LICENSE).
