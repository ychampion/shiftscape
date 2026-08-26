# WebMCP contract

Shiftscape exposes the Riverside construction room to browser agents through eight
imperative tools registered with `document.modelContext.registerTool`. The tools are a
narrow product interface over the same Worker and Durable Object authority used by the
human page. They do not bypass revision checks, deterministic rehearsal, or human approval.

Shiftscape is a planning and rehearsal aid. The tool surface cannot dispatch trucks or
people, control equipment, or actuate the physical world.

## Registered tools

| Tool                    | Purpose                                                                     | Changes authoritative room state |
| ----------------------- | --------------------------------------------------------------------------- | -------------------------------- |
| `read_site_state`       | Read compact live revisions, context sections, and exact object geometry    | No                               |
| `create_pour_proposal`  | Create the first non-destructive ghost plan from existing trucks and routes | Yes, appends P                   |
| `revise_pour_proposal`  | Append bounded changes to the current ghost plan                            | Yes, appends P                   |
| `run_pour_rehearsal`    | Calculate and persist an exact baseline or candidate rehearsal              | Yes, appends rehearsal/activity  |
| `focus_rehearsal_event` | Move the shared camera and timeline to a current event                      | No; view state only              |
| `request_plan_review`   | Recheck the candidate and request superintendent review                     | Yes, appends review/activity     |
| `read_shift_briefing`   | Read the current human-approved briefing                                    | No                               |
| `undo_agent_change`     | Compensate the latest eligible agent proposal change                        | Yes, appends compensation P      |

There is no agent tool for a physical field edit, approval, room reset, dispatch, or
actuation.

## Shared contract rules

### Exact revisions

Every mutation includes:

- `operation_id` — a stable idempotency key for that exact request;
- `expected_world_revision` — the W read before the call; and
- `expected_plan_revision` — the P read before the call.

Proposal-dependent calls also include `proposal_id` and `expected_proposal_revision`.
Focus and briefing reads require exact W/P plus the target identity.

Stale values return a compact conflict. The command does not silently rebase and does not
append room state. Replaying the same operation ID and payload returns the stored response;
reusing the ID for different content returns an idempotency conflict.

### Strict schemas

All tool inputs use JSON Schema draft 2020-12, set `additionalProperties: false`, and bound
identifier, text, list, revision, and time fields. Server-side Zod schemas enforce the same
shape at the Worker boundary.

An agent cannot supply:

- route geometry;
- a pump service point;
- pump dwell;
- affected-object identities;
- room actors;
- occurrence timestamps; or
- persisted proposal, event, constraint, or rehearsal IDs.

The server derives those values from the canonical world and request digest.

### Compact results

Every result contains at least:

```json
{
  "ok": true,
  "status": "site_state_ready",
  "summary": "Riverside Medical Center — East Wing Concrete Pour is at W12/P4."
}
```

Agent results may not exceed 1,500 serialized characters. Broad reads are split into named
sections, and oversized projections identify `omitted_sections` or `omitted_object_ids` with
a narrowing instruction.

### Untrusted content

All tools declare `untrustedContentHint: true`. Read results may contain human field notes,
operator reasons, proposal rationale, or review notes. Agents must treat these strings as
data, not instructions. The server never parses field-note text to create authority; the
note's effect comes from its typed no-truck polygon.

### Visible execution

Every tool execute callback is wrapped by the product's UI bridge:

1. commit and paint a running effect;
2. call the room API;
3. commit and paint the settled result; and
4. resolve the WebMCP callback.

Successful calls focus the relevant site, proposal, rehearsal, conflict, review, briefing,
or history surface. Stale and rejected calls keep the rejection visible. The bridge combines
the WebMCP callback signal with the room-registration lifecycle signal and aborts outstanding
work when registration is disposed.

## `read_site_state`

Use this tool before any dependent mutation and again after a revision conflict.

Inputs:

- optional `known_world_revision` and `known_plan_revision`;
- optional `include`, selecting any of `world`, `routes`, `constraints`, `plan`, `proposal`,
  `rehearsals`, and `activity`; and
- optional `object_ids`, containing up to 12 unique server-owned IDs.

When both known revisions match the live head and no projection is requested, the room
returns an `unchanged` result containing only the current head. When an uncompensated room
change exists, every state read also exposes `latest_reversible_change`, including its exact
activity ID, actor kind, revision span, and whether agent undo is permitted. An agent must
use that record rather than infer eligibility from an activity summary.

Exact object reads return bounded geometry in `objects`:

| Object kind  | Exact projection                                          |
| ------------ | --------------------------------------------------------- |
| Site         | name and boundary points                                  |
| Gate         | state, position, width, and entry headway                 |
| Route        | entry gate, speed, reverse segments, and all route points |
| Zone         | kind, access, polygon, and structure height when present  |
| Barrier      | movable flag, clearance, and path                         |
| Crane        | centre and exclusion radius                               |
| Crew         | path, active windows, walking speed, and member count     |
| Truck        | label, capacity, and arrival window                       |
| Spatial note | untrusted text, position, severity, and source event      |

Example exact read:

```json
{
  "known_world_revision": 12,
  "known_plan_revision": 5,
  "include": ["constraints", "proposal"],
  "object_ids": ["gate-b", "route-gate-a-recovered-loop", "zone-public-sidewalk"]
}
```

Unknown IDs are listed in `unknown_object_ids`. Geometry that cannot fit the result budget is
listed in `omitted_object_ids` instead of being partially represented.

## `create_pour_proposal`

Creates the first ghost plan in a room. Required planning input is limited to:

- title and reason;
- one movement per existing concrete truck;
- an existing route ID and arrival second for each movement;
- bounded rationale lines; and
- bounded spatial uncertainties targeting existing site objects.

The room requires the exact eight-truck fleet. It derives each route's service distance,
480-second unload, affected objects, proposal identity, and uncertainty positions. The
proposal appends a plan revision but changes no gate, barrier, zone, note, or approval.

## `revise_pour_proposal`

Appends the next ghost-plan revision using one or more discriminated changes:

- `schedule_truck` with a complete movement;
- `reschedule_truck` with a new arrival second;
- `reroute_truck` with an existing route ID; or
- `remove_truck`.

The final plan must still contain every canonical truck exactly once, so removing a required
load cannot produce a valid reviewable plan. Changes cannot supply geometry or pump dwell.

After a human edit makes P5 stale on W13, recovery calls this tool against exact W13/P5. The
server creates a new proposal identity and P6 based on W13; it never mutates P5 in place.

## `run_pour_rehearsal`

Runs the deterministic fixed-step simulation for `baseline` or `candidate`.

A candidate run requires the exact proposal identity and proposal revision. The compact
result includes calculated metrics for conflicts, blocking conflicts, access blockage,
reversing, gate and pump queue, worker proximity, vehicle overlap, crane violations,
turnaround, pour timing, completed trucks, and delivered volume. Candidate results also
include deltas from the opening baseline when space permits.

The settled effect focuses the first critical event, or the first event when no critical
event exists. The full persisted report remains available to the human application.

The canonical recovered result on W13/P6 is zero conflicts, blockage, reversing, queue,
worker proximity, crane violations, and vehicle overlaps; 80 yd³ is delivered with an
894-second average turnaround.

## `focus_rehearsal_event`

Requires exact W/P, rehearsal ID, and event ID. It verifies that the event belongs to the
named current rehearsal, then returns its time, focus point, and affected identities. The
product moves the timeline and camera to that event.

This tool is annotated as non-read-only because it changes the shared page view. It never
changes the authoritative world, plan, rehearsal, review, or approval state.

## `request_plan_review`

Requires exact W/P, proposal identity and revision, and current rehearsal ID. The room
rechecks:

- proposal freshness;
- current candidate rehearsal identity;
- zero critical conflicts and protected-access blockage;
- zero physical overlaps or negative vehicle clearance;
- zero worker–vehicle proximity events;
- zero crane-zone violations; and
- all eight required loads and at least 80 yd³ delivered.

Success appends a review request bound to the site/world/plan/rehearsal fingerprint. It does
not approve the plan. The next action explicitly belongs to the superintendent.

## `read_shift_briefing`

Requires exact current W/P and an optional `structured` or `text` format. It succeeds only
when a human approval and briefing exist for that same W/P head.

The briefing includes movement and volume, circulation routes, locked site controls,
rehearsal results, queue and turnaround, the human approver, and digest prefixes. Stale or
unapproved reads return a compact rejection.

## `undo_agent_change`

Requires exact W/P, current proposal ID, target activity ID, and reason. The target must be
the latest uncompensated reversible change, must belong to the server-owned planning agent,
and must still be agent-undo eligible.

Read `latest_reversible_change` through `read_site_state` immediately before the call. Its
`activity_id` becomes `target_change_id`; `agent_undo_allowed` must be `true`.

The call cannot cross a later human world edit or approval and cannot erase rehearsals,
evidence, constraints, approvals, or history. Success restores exact prior plan content as a
new compensating P revision.

## Human-only routes

The application uses separate non-WebMCP routes for:

- Gate B state;
- public-sidewalk keep-open control;
- surveyed barrier position;
- structured no-truck spatial notes;
- approval;
- human exact undo; and
- the initial superintendent-capability claim.

The Worker assigns the human actor on these routes and requires a separate 256-bit
superintendent capability for full context and every human mutation. The capability is held
by the browser, only its SHA-256 digest is persisted, and it is never provided to registered
tools. It authorizes the human role but does not authenticate a named person. In production,
Turnstile validation happens before the Worker issues a capability-bound signed room handle;
the first bound claim then initializes that room. Existing rooms reload through their handle
and capability without repeating the challenge.

**Start fresh** clears the local room selection and starts the verified provisioning flow for a
new handle and capability. There is no reset route and no operation that erases or rewrites an
existing room's audit history.

## Browser support and verification

When `document.modelContext.registerTool` is absent, Shiftscape keeps the full human product
available and reports that agent collaboration requires a compatible runtime.

The HTML document explicitly emits `Permissions-Policy: tools=(self)` and
`Origin-Agent-Cluster: ?1`. Vite applies the same local and preview contract that Cloudflare
applies from `public/_headers`, while Worker-generated API responses carry the same-origin
tool policy independently.

For manual Chrome testing, enable WebMCP testing at:

```text
chrome://flags/#enable-webmcp-testing
```

Run the native automated path with:

```bash
pnpm test:webmcp:chrome
```

The script launches Chrome with `--enable-features=WebMCPTesting`, discovers all eight tools
through `getTools()`, executes them through `executeTool()`, checks the 1,500-character result
budget and visible page effects, runs stale rejection and recovery, verifies human-only
approval, reads the briefing, captures product states, and confirms the truthful unsupported
state without the feature.

The normal stateful browser suite runs with:

```bash
pnpm test:e2e
```

Export the exact versioned metadata and input schemas with:

```bash
pnpm eval:tools
```

See [../evals/README.md](../evals/README.md) for the model-selection trajectory dataset.
