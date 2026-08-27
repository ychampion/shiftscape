# WebMCP contract

Shiftscape exposes one live Riverside construction room through 11 imperative tools registered
with `document.modelContext.registerTool`. The browser tools, the human workspace, and the
agent companion all use the same Worker and Durable Object authority. There is no second
planning engine in the page.

Shiftscape is a planning and rehearsal aid. Its tools cannot dispatch work, control
equipment, actuate the site, or grant approval.

## Registered tools

| Tool                       | Purpose                                                                                   | Authoritative change |
| -------------------------- | ----------------------------------------------------------------------------------------- | -------------------- |
| `read_site_state`          | Read compact live revisions, requested sections, exact objects, and grounded page context | No                   |
| `inspect_movement_graph`   | Read a bounded directed graph neighborhood around gates, service, a node, or “this”       | No                   |
| `create_pour_proposal`     | Compose the first non-destructive ghost plan from truck IDs, edge IDs, and arrivals       | Appends P            |
| `revise_pour_proposal`     | Append a new ghost revision with bounded route or schedule changes                        | Appends P            |
| `run_pour_rehearsal`       | Calculate and persist the exact nominal rehearsal                                         | Appends evidence     |
| `run_robustness_rehearsal` | Run fixed server-owned delay and gate-closure conditions                                  | Appends evidence     |
| `focus_rehearsal_event`    | Move the shared page camera and timeline to exact evidence                                | Page view only       |
| `ask_field_question`       | Ask the superintendent for missing truth at the page-selected canonical target            | Appends a question   |
| `request_plan_review`      | Recheck exact evidence and present the candidate for human review                         | Appends review       |
| `read_shift_briefing`      | Read the current human-approved briefing                                                  | No                   |
| `undo_agent_change`        | Append compensation for the latest eligible agent proposal change                         | Appends P            |

There is no agent tool for physical edits, field answers, approval, reset, dispatch, or
actuation.

## Shared rules

### Exact revisions and idempotency

Every mutation carries:

- `operation_id` — the idempotency key for that exact route and body;
- `expected_world_revision`; and
- `expected_plan_revision`.

Proposal-dependent operations also carry `proposal_id` and
`expected_proposal_revision`. Focus and briefing reads carry exact W/P and their target
identity.

Stale inputs return a compact conflict and do not append world, plan, evidence, review,
approval, briefing, or activity state. Replaying an operation ID with the same body returns
the stored result. Reusing it for another body returns an idempotency conflict.

### Strict model-visible schemas

Every tool input uses JSON Schema draft 2020-12, `additionalProperties: false`, and bounded
identifiers, text, lists, times, and revisions. Worker Zod schemas enforce the same public
shape.

An agent never supplies:

- coordinates or route geometry;
- service distance, pump rate, capacity, or unload dwell;
- turning, reversing, or release-control metadata;
- arbitrary robustness perturbations;
- an actor identity or occurrence time;
- a field answer; or
- generated proposal, route, question, constraint, evidence, or approval IDs.

Those values are derived at the server boundary.

### Live page context is injected, not model-authored

Immediately after model input validation, Shiftscape attaches the current page context:

```json
{
  "selection": { "id": "ground-west-hardstanding", "kind": "ground-region" },
  "selected_ground_region_id": "ground-west-hardstanding",
  "focused_conflict_id": "hazard:...",
  "timeline_second": 1856,
  "visible_layer": "compare"
}
```

The Worker recognizes those IDs against the current canonical room before using them. The
model-visible tool schemas do not contain `page_context`, so a model cannot forge this
carrier. Target references such as `selected_ground_region`, `selected_object`, and
`focused_conflict` resolve only through that validated context.

### Compact results and untrusted text

All agent results serialize to at most 1,500 characters. Broad reads are split into named
sections. Exact object and graph reads report omissions instead of silently truncating
geometry.

Every tool declares `untrustedContentHint: true`. Human notes, field observations, reasons,
and review text are data. The server never parses prose into authority.

### Visible execution

Each callback follows the same sequence:

1. commit and paint a running effect;
2. call the room API;
3. load the committed room state when required;
4. commit and paint the settled result and its spatial focus; and
5. resolve the WebMCP callback.

Successful proposal, evidence, question, review, briefing, and history calls visibly affect
the shared page. Stale and rejected calls leave the rejection visible. Registration disposal
aborts outstanding work.

## `read_site_state`

Use this before dependent work and again after any revision conflict.

Inputs:

- optional known W/P revisions;
- optional `include` values for world, graph summary, constraints, plan, proposal,
  rehearsals, robustness, questions, and activity; and
- up to 12 exact `object_ids`.

When the known revisions match and no projection is requested, the tool returns a compact
`unchanged` head. Otherwise it includes only the requested bounded state plus validated page
context.

Exact objects can include gates, graph nodes and edges, ground regions, routes, zones,
barriers, crane, crews, trucks, notes, hazard episodes, raw rehearsal events, field
questions, and robustness evidence. Raw event arrays remain human-inspector evidence rather
than the primary agent read.

## `inspect_movement_graph`

This is the planning primitive. Inputs include exact W/P, an anchor, and up to two graph hops.
Anchors include the entry gates, service point, a named node, or a recognized page target such
as `selected_ground_region`.

The result returns bounded nodes and directed edges with:

- edge identity and direction;
- node continuity;
- width and turn information;
- gate association;
- current availability; and
- server-derived block reasons.

It never returns a list of complete route answers and never accepts coordinates.

## `create_pour_proposal`

The first ghost proposal contains:

- title and reason;
- exactly one movement for each canonical mixer;
- ordered `edge_ids` plus a bounded arrival second for each movement;
- short rationale lines; and
- bounded uncertainties targeting canonical objects.

The Worker deduplicates identical compositions, then the server compiles each unique edge
sequence. Validation covers directed continuity, entry/service/exit shape, edge count,
duplicate edges, turn angle, U-turns, gate state and width, barriers, protected zones, crane
clearance, locked no-truck polygons, and ground access.

Compiled routes live in the plan, not the world. Creating a proposal changes P but not W.
The server derives service distance, 480-second unload dwell, pump-metered gate release,
affected objects, identities, and uncertainty positions.

## `revise_pour_proposal`

This appends a new proposal identity and P revision. Supported changes are:

- `schedule_truck` with a complete edge composition and arrival;
- `reschedule_truck`;
- `reroute_truck` with a new edge composition; and
- `remove_truck`.

The resulting plan must still contain every required truck once. A stale P5 is never mutated
in place. Recovery at W13/P5 creates P6 from the live W13 world.

## `run_pour_rehearsal`

This runs the fixed one-second simulation for `baseline` or `candidate` and persists an exact
artifact bound to W/P and snapshot digests.

The compact result includes raw conflict interval counts, protected blockage, reversing,
gate and service queue, worker proximity, vehicle overlap, crane violations, turnaround,
completion, and delivery. The human workspace groups raw intervals into semantic hazard
episodes and keeps their member IDs in the inspector.

The settled page effect focuses the first critical episode or first remaining episode. The
recovered W13/P6 nominal result has zero episodes, blockage, reversing, queues, worker
proximity, crane violations, and physical overlaps while delivering 80/80 yd³.

## `run_robustness_rehearsal`

This accepts only the fixed `operational-v1` profile. The server constructs:

- one +300-second arrival condition for each of eight mixers; and
- two 600-second closures for each used gate, capped at 12 total conditions.

For the recovered one-gate plan, the matrix contains 10 conditions. The simulator reorders
effective arrivals, applies closures before gate headway, and uses server-derived
pump-metered entry release so trucks remain at the gate until their complete trajectories can
enter safely.

Human review requires both a passing nominal artifact and a current robust artifact. The
artifact is bound into review, approval, and briefing fingerprints. The agent cannot weaken
the condition set or submit random delays.

## `focus_rehearsal_event`

This requires exact W/P, a current rehearsal ID, and one raw event ID. It verifies membership
and returns trusted time, focus point, and affected identities. The page moves the shared
timeline and camera and highlights the episode and involved objects.

It changes page state only, so authoritative W/P and evidence remain unchanged.

## `ask_field_question`

This records one `ground_condition` or `gate_availability` question at a target resolved from
the current page selection. The server owns the question ID, exact point, target label, and
allowed typed answers.

The call does not change W or P. The page focuses the location and opens “Agent needs field
truth.” Only the superintendent can select and submit an answer. A human answer creates one
typed locked world constraint, advances W once, and marks an older proposal stale. The agent
must then reread the room and graph before replanning.

## `request_plan_review`

This requires the current proposal and nominal rehearsal identities. The server rechecks:

- proposal freshness;
- exact W/P and proposal revision;
- current nominal artifact;
- zero critical hazards, protected blockage, vehicle overlaps, negative clearance, worker
  proximity, and crane violations;
- eight completed loads and 80 yd³ delivery; and
- a current `operational-v1` artifact whose nominal and every bounded condition pass.

Success appends a fingerprint-bound review request. It does not approve the plan.

## `read_shift_briefing`

This requires exact current W/P and optional `structured` or `text` format. It succeeds only
after a human approval at that same head.

The briefing includes arrivals, compiled circulation names, locked controls, stop-work
triggers, nominal results, robustness evidence, the human approver, and digest prefixes.

## `undo_agent_change`

The target must be the latest uncompensated reversible change and belong to the planning
agent. The agent cannot cross a later human edit or approval. Compensation appends a new P;
it does not delete the original proposal, evidence, constraint, approval, or audit record.

## Agent companion

“Open with agent” opens:

```text
/companion?room=<signed-room-handle>
```

The companion constructs only the capless `SiteApiClient`, reads bounded visual context,
registers the same 11 tools, and subscribes to the same room stream. It never constructs the
human client, calls full-context or human routes, reads the superintendent local-storage key,
or renders site-reality and approval controls.

The signed handle is bearer authority for the bounded agent surface. It contains no human
capability. For meaningful separation, open it in the agent's own browser context; any
same-origin script in a compromised human browser shares that origin's storage threat model.

## Verification

```bash
pnpm eval:tools
pnpm test:e2e
pnpm test:webmcp:chrome
```

The browser tests execute all central contracts through the same registered callbacks as an
agent. The native script launches Chrome with WebMCP testing enabled, discovers the exact 11
tools with `getTools()`, executes them with `executeTool()`, verifies the separate companion
room, and captures the product states under `test-results/chrome-webmcp-native/`.
