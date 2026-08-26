# Architecture

Shiftscape is a spatial rehearsal room for one construction operation: Riverside Medical
Center's east-wing concrete pour. A superintendent and a browser agent work from the same
versioned physical world, but authority remains split deliberately. The agent can read,
propose, rehearse, focus, and request review. Only the human surface can change field reality
or approve the resulting plan.

Shiftscape is a planning and rehearsal aid. It does not actuate equipment, dispatch people,
or control trucks.

## System boundary

```text
Browser agent ── document.modelContext ── eight WebMCP tools ─┐
                                                              │
Human operator ─ React controls + R3F site workspace ─────────┤
                                                              ▼
                                                   Cloudflare Worker
                                                    same-origin API
                                                              │
                                                              ▼
                                                  SiteRoom Durable Object
                                                  ├─ room command queue
                                                  ├─ SiteRoomEngine authority
                                                  ├─ deterministic simulation
                                                  ├─ SQLite state + operations
                                                  └─ WebSocket revision fan-out
```

The UI and the WebMCP adapter are clients of the same Worker routes. Both send untrusted
inputs to the Durable Object. The Worker derives actor identity from the route, derives
server-owned movement fields, and validates the resulting transition before persistence.

The HMAC-signed room handle routes a bounded agent surface and is verified before Durable
Object lookup. The first superintendent browser separately claims human authority with the
locally generated 256-bit capability to which that handle was bound; the Durable Object stores
only its SHA-256 digest. Full context and human mutations require that capability header, and
the WebMCP client is constructed without it. This is cryptographic role authority, not proof
that the holder is a particular person. There are no accounts, invitations, revocation, or
capability-recovery flows.

## Canonical spatial world

`src/site/riverside.ts` defines a 112 m × 85 m synthetic urban construction site with:

- Gate A and Gate B, including entry headways;
- three server-owned truck routes with millimetre geometry;
- a pour zone, staging area, public sidewalk, emergency-access lane, and welfare area;
- the occupied hospital footprint as a canonical 22 m `existing_structure` zone;
- a movable water-main barrier and fixed public-protection barrier;
- a tower crane and 12 m exclusion radius;
- formwork and pump crew paths with active time windows;
- eight 10 yd³ mixers with arrival windows; and
- a capacity-one pump planned at 75 yd³/h for an 80 yd³ pour.

Coordinates are integer millimetres. Time is an integer offset from the rehearsal start.
The fixed timestep is one second and the current horizon is 7,200 seconds.

The server owns route geometry and derives two fields that an agent cannot submit:

- the service distance along each selected route; and
- the unload duration from truck capacity and pump rate.

For the current 10 yd³ trucks and 75 yd³/h pump, every unload is 480 seconds. The engine
rejects a persisted plan whose dwell differs from that derivation.

## Deterministic rehearsal

`src/spatial/simulation.ts` calculates movement from the exact world and plan. It does not
load canned conflict records. The report contains time-ordered events, truck run summaries,
and metrics for:

- route, barrier, and locked no-truck-area conflicts;
- emergency-access and public-sidewalk blockage duration;
- reverse-segment traversal;
- gate queue and capacity-one pump-service queue;
- worker–vehicle proximity and minimum clearance;
- crane exclusion-zone violations and duration;
- vehicle–vehicle proximity, physical overlaps, and minimum clearance;
- truck turnaround and completed-load timing; and
- delivered versus required concrete volume.

Queue placement is part of the spatial result. A truck waiting for the pump remains at a
deterministic point on its route rather than occupying the single discharge position.
The React Three Fiber projection extrudes the canonical hospital height, renders formwork
and rebar over the pour polygon, and places the pump from the plan's server-derived service
distance. Those physical cues are projections of room state and plan geometry, not an
independent decorative scene model.

The room records a rehearsal artifact with exact world, plan, and result digests. During
hydration, the engine reruns the simulation and rejects state when the reproduced report no
longer matches the persisted artifact.

### Passing gate

A candidate can reach human review only when the current rehearsal has:

- zero critical conflicts;
- zero protected-access blockage;
- zero physical vehicle overlaps or negative vehicle clearance;
- zero worker–vehicle proximity events;
- zero crane-zone violations; and
- all eight trucks completed with at least 80 yd³ delivered.

Warnings with positive clearance may remain visible, but they cannot satisfy review if any
blocking condition above is present.

## Revision model

The room keeps separate append-only world and plan histories.

- **World revision (W):** physical site state, locked constraints, and spatial notes.
- **Plan revision (P):** truck, route, and arrival decisions.
- **Proposal:** a non-destructive candidate bound to its source W and parent P.
- **Rehearsal:** a deterministic artifact bound to exact W/P snapshots and their digests.
- **Review request:** an agent request bound to the current passing rehearsal fingerprint.
- **Approval:** a human decision bound to that exact review request.
- **Briefing:** a human-approved handoff bound to the approval fingerprint.

Proposal freshness is strict:

```text
proposal.baseWorldRevision === currentWorldRevision
proposal.plan.revision === currentPlanRevision
```

There is no automatic safe rebase. A human field edit advances W and leaves P unchanged,
making the active proposal visibly stale. A stale mutation returns a conflict and does not
append plan, rehearsal, review, approval, briefing, or activity state.

The canonical recovery is:

```text
opening W12/P4
  → agent creates Gate B proposal P5 on W12
  → human closes Gate B, producing W13 while P5 remains
  → P5 is rejected as stale
  → agent reads W13/P5 and revises through Gate A as P6
  → candidate rehearsal passes on W13/P6
  → agent requests review
  → superintendent approves the exact fingerprint
```

The review fingerprint is SHA-256 over the site definition digest, world revision and
snapshot digest, plan revision and snapshot digest, rehearsal ID, and rehearsal result
digest.

## Human field edits

The human UI exposes four typed physical edits:

- set Gate B open or closed;
- lock the Riverside Avenue sidewalk open and prohibit vehicle access;
- move and lock the water-main barrier to a surveyed polyline; and
- place a note that becomes a structured 6 m × 6 m no-truck polygon.

The server converts the selected edit into a world event with stable event and constraint
identities. It appends the new world snapshot only after the event reproduces that snapshot.
Agent tools cannot call these routes.

## Human approval and briefing

`request_plan_review` is agent-callable, but it only creates a review request after the room
rechecks W, P, proposal revision, rehearsal identity, and the passing gate. The WebMCP
surface has no approval tool.

The human approval route rechecks the current review fingerprint and rehearsal result.
Approval and briefing generation happen in the same serialized mutation. The briefing
includes the current mixer count and volume, route names, locked-constraint count, rehearsal
summary, queue and turnaround metrics, human approver, and digest prefixes.

## Exact undo

Undo never rewrites history. It appends a compensation record whose snapshot is an exact
restamp of a prior canonical world or plan:

- an agent may compensate only its named latest eligible proposal change;
- an agent cannot cross a later human world edit or approval;
- only a human may compensate physical site state; and
- system actors cannot compensate room decisions.

The compensation stores the activity it reverses, the source revision, and the source
snapshot digest. Hydration verifies that link and the restored content.

## Durable Object persistence

Each room identifier maps to one `SiteRoom` Durable Object. The object uses SQLite tables
for:

- the bound room identity and superintendent-capability digest;
- the complete serialized room state; and
- operation ID, route, payload hash, response status, and response body.

Production room creation begins outside the Durable Object. A rate-limited provisioning request
passes a server-side Turnstile Siteverify check bound to the `shiftscape_room` action and exact
request hostname. The Worker returns an HMAC-signed room handle bound to the superintendent
capability fingerprint. Every site-room route verifies that handle before `getByName`, so an
arbitrary or forged room ID allocates no empty SQLite database. The bound `human/claim` is then
the only route that migrates the schema and seeds a new room. One Worker rate-limit binding
isolates access by a capability-independent hashed room/surface key and separately bounds the
Cloudflare source. A tighter binding checks both a hashed capability principal and Cloudflare
source before Turnstile verification and signed-handle issuance.

Mutations execute through an in-object promise queue. After a successful command, the room
hydrates and validates the candidate state, then writes state and the idempotent operation
result in one `transactionSync` transaction. Only after commit does it broadcast the new W/P
head over hibernatable WebSockets.

Replaying an operation ID with the same route and payload returns the stored response.
Reusing that ID for different content returns an idempotency conflict. Schema-invalid requests
are not retained. Other accepted mutation attempts retain their response for deterministic
retry but do not persist changed room state when rejected. Exact duplicate rehearsals reuse
the existing artifact rather than growing history.

Each room bounds history, proposals, rehearsals, decisions, activity, and idempotency records.
Agent routes may consume at most 384 stored operations, preserving 128 of the 512 total slots
for human decisions. Lower agent-only state ceilings also retain human headroom inside the
global activity, plan-history, and proposal-history bounds; an unrelated agent-only ceiling
does not reject a human mutation.

The Durable Object is the only authoritative data store in the current architecture. There
is no D1, KV, R2, queue, vector database, or server-side model dependency.

## Read models and rendering

The human application loads full context and projects it through a canonical site adapter
into React Three Fiber. The scene shows world geometry, baseline and proposal routes,
animated mixers and workers, queues, conflict heat, uncertainty markers, selection, and
agent focus.

The WebMCP surface receives compact projections with a strict 1,500-character result budget.
`read_site_state` can request named sections and up to 12 `object_ids`; exact object
projections include geometry for routes, zones, barriers, gates, crews, the crane, trucks,
and spatial notes. Oversized sections or objects are explicitly listed as omitted.

An accessible DOM index mirrors the meaningful site objects and events. The Three.js canvas
is not the only way to inspect the operation.

## Realtime collaboration

Committed mutations broadcast only a small `room_changed` message containing the new world
revision, plan revision, and operation ID. Connected clients then reread authoritative full
context. The WebSocket is server-to-client only; inbound messages are closed with a policy
violation.

## Deployment status

Cloudflare Workers and Durable Objects are the configured production target. The repository
is private and no hosted instance exists yet. `wrangler deploy --dry-run` is part of the
verification pipeline; an actual deployment remains a separate owner-controlled release
step.
