# Architecture

Shiftscape is one spatial planning product with two browser roles and one authoritative room.
The React workspace, WebMCP callbacks, Worker routes, Durable Object, simulation, and briefing
all operate on the same canonical site and revision model.

```text
Superintendent workspace ── human capability header ─┐
                                                     ├─ Worker boundary ─ SiteRoom Durable Object
Agent companion / WebMCP ─ signed room handle only ──┘                     │
                                                                            ├─ movement graph compiler
                                                                            ├─ deterministic simulation
                                                                            ├─ robustness matrix
                                                                            └─ SQLite state + idempotency
```

The UI is a projection, not an authority. The Durable Object is the only current data store.
There is no D1, KV, R2, queue, vector database, model service, or hidden route planner.

## Runtime components

### Human workspace

The main React application loads full room context through a capability-bearing
`HumanSiteApiClient`. It projects the world and plans into:

- an isometric React Three Fiber site;
- a synchronized timeline and movement animation;
- baseline/proposal/compare overlays;
- semantic hazard episodes and heat;
- selected objects, ground regions, constraints, and field questions;
- human site-reality and approval controls; and
- a secondary inspector containing raw events, tool payloads, fingerprints, and audit.

The page owns ephemeral context—selection, focused conflict, timeline, and visible layer—but
never owns a second world or plan.

### Agent companion

`/companion?room=<signed-handle>` uses the same product shell and site projection with a
strictly smaller runtime:

- capless `SiteApiClient` only;
- bounded visual context only;
- the same 11 WebMCP tools;
- the same server-to-client room stream; and
- no provisioning, full-context, site-reality, approval, or human undo code path.

Agent proposals and rehearsals appear live in the human page. Human field changes appear in
the companion and invalidate stale agent work.

### Worker boundary

The Worker:

- parses the room route and HTTP method;
- enforces same-origin mutation and WebSocket boundaries;
- verifies the HMAC-signed room handle before Durable Object lookup;
- applies separate agent, human, room, source, and provisioning rate-limit scopes;
- checks Turnstile only for production provisioning;
- validates body size, content type, query fields, and strict Zod schemas; and
- invokes one typed Durable Object route.

The Worker maps public snake-case contracts to domain commands. It does not calculate route
geometry or simulation results.

### SiteRoom Durable Object

One Durable Object owns one room. Its responsibilities are:

- room binding and superintendent capability digest;
- server-owned actors and role policy;
- serialized command execution;
- exact W/P and proposal preconditions;
- movement-graph route compilation;
- field-question creation and answer authority;
- deterministic nominal and robustness evidence;
- review, approval, briefing, and undo rules;
- append-only state validation;
- atomic SQLite state/idempotency writes; and
- small committed-head WebSocket broadcasts.

The object caches a successfully hydrated `SiteRoomEngine` while the persisted `state_json`
string remains identical. Every call still reads the persisted row. Each atomic state commit
also updates a separate trusted checkpoint digest in room metadata. A cache miss whose bytes
match that checkpoint runs schema, authority, lineage, event, and content-digest validation;
a mismatch or missing checkpoint fails closed. The live room never accepts rollback or
out-of-band replacement as a new trusted head. Successful mutations execute on a detached
engine, validate into a fresh canonical engine, and update state plus checkpoint in the same
SQLite transaction before the cache is replaced.

## Canonical Riverside world

`src/site/riverside.ts` defines a fictional 120-minute concrete-pour operation:

- site bounds and an occupied 22 m hospital mass;
- Gate A and Gate B with widths and entry headways;
- a 15-node, 19-edge directed movement graph;
- three typed ground regions;
- pour, staging, sidewalk, emergency-access, welfare, and structure zones;
- two barriers;
- one crane with a 12 m exclusion radius;
- two crew paths and active windows;
- eight 10 yd³ mixers and arrival windows; and
- an 80 yd³ pour served by one 75 yd³/h discharge position.

Coordinates are integer millimetres. Time is an integer offset from the shift start. The
simulation step is one second and the horizon is 7,200 seconds.

The opening world stores one whole truck route: the issued Gate A baseline. Candidate routes
are compiled into plans from graph edges and never appended to the physical world.

## Movement graph and route compiler

The graph separates planning choices from server-derived geometry.

Agent input:

```ts
{
  truck_id: "truck-01",
  edge_ids: ["edge-a-enter", "edge-a-north", "..."],
  scheduled_arrival_second: 1800
}
```

Server output inside the plan:

```ts
{
  id: "route-<operation-digest>-1",
  edgeIds: ["..."],
  points: [{ x: 0, z: 15000 }, "..."],
  entryGateId: "gate-a",
  nominalSpeedMmPerSecond: 500,
  reverseSegmentIndexes: [],
  serviceAtDistanceMm: 127902
}
```

Compilation validates:

1. known unique edge IDs within the bounded count;
2. directed continuity and no zero-length segments;
3. one legal gate entry, the required service node, and a legal exit;
4. maximum turn angle and no implicit U-turn;
5. gate width and current state;
6. edge width, barriers, protected zones, crane exclusion, locked polygons, and ground access;
7. stable route identity and derived service distance; and
8. semantic equality during hydration replay.

Identical compositions inside one plan share one compiled route. Route IDs are derived from
the operation digest and composition order, so persistence is deterministic.

## Server-derived movement control

Candidate plans include one explicit server-owned control:

```ts
gateReleaseControl: {
  kind: "pump_metered",
  holdAt: "entry_gate"
}
```

Tools cannot set, remove, or tune it. For each mixer, the simulator derives release from:

- effective supplier arrival;
- gate headway;
- temporary closure windows;
- pump capacity and rate;
- route travel to the service point; and
- exact already-admitted mixer trajectories.

If a candidate trajectory would physically overlap an admitted truck, release advances in
one-second steps, respecting closures, until the path is clear. The delay is reported as gate
queue. A truck is never hidden in an abstract service queue while occupying the live route.

The issued baseline intentionally omits this candidate control, preserving the unsafe
opening evidence.

## Deterministic nominal rehearsal

`src/spatial/simulation.ts` builds exact truck runs, then evaluates each one-second timestep
against world geometry. It calculates:

- route, barrier, locked polygon, and ground violations;
- emergency-access and public-sidewalk blockage;
- gate and pump-service queues;
- reversing traversal;
- worker–vehicle proximity and minimum clearance;
- crane-zone entry and duration;
- vehicle–vehicle proximity and physical overlap;
- turnaround, pour idle time, and completion; and
- delivered versus required volume.

`SimulationReport.events` retains raw time intervals for forensic evidence. The simulator
does not load canned conflict records.

### Semantic hazard episodes

The primary product groups raw intervals by hazard kind plus the exact sorted entity set.
Intervals separated by at most five uncovered seconds remain one episode. Severity changes do
not split the episode.

Each `HazardEpisode` stores:

- stable semantic ID;
- start/end/span and actual exposure seconds;
- critical/warning severity;
- member raw event IDs;
- peak event and focus point; and
- minimum clearance when applicable.

Every raw event belongs to exactly one episode. The scene, decision rail, accessible index,
and comparison strip use episodes. The inspector retains raw event details.

## Operational robustness

`operational-v1` is fixed and deterministic:

- +300 seconds for each of at most eight movements; and
- an opening and mid-sequence 600-second closure for each used gate;
- deduplicated, stably sorted, and capped at 12 conditions.

Each condition reruns the same movement simulator with internal options. Exogenous supplier
delay does not count as gate queue. Temporary rehearsal closures do not become permanent
world constraints.

The artifact contains nominal evidence, all compact condition summaries, and one full worst
case. Worst-case selection is deterministic: failures first, then critical episodes,
blockage, overlap, worker exposure, crane violations, incomplete delivery, late completion,
queue, and stable scenario ID.

Robustness passes only when nominal and every generated condition pass.

## Revision and evidence model

The room maintains separate append-only histories:

- **W** — physical world, locked constraints, and spatial notes;
- **P** — truck schedules and compiled candidate routes;
- **proposal** — non-destructive candidate bound to source W and parent P;
- **nominal rehearsal** — exact simulation artifact bound to W/P;
- **robustness artifact** — fixed-profile matrix bound to W/P and proposal digest;
- **review request** — agent request bound to current nominal and robustness evidence;
- **approval** — human decision bound to that review fingerprint; and
- **briefing** — approved handoff bound to the approval.

Freshness is strict:

```text
proposal.baseWorldRevision === live W
proposal.plan.revision === live P
```

There is no automatic rebase.

The verified recovery path is:

```text
W12/P4 unsafe issued baseline
  → inspect graph and compose a new Gate A-in / Gate B-out P5
  → nominal P5 passes
  → agent asks whether Gate B is physically available
  → superintendent answers “closed,” creating one locked constraint and W13
  → old P5 rehearsal call is rejected without mutation
  → agent rereads W13 and the graph, then composes Gate A-return P6
  → nominal P6 passes
  → operational-v1 passes 10/10
  → agent requests review
  → superintendent approves exact evidence
  → briefing is generated
  → exact undo appends compensation without deleting history
```

## Field questions

The agent may ask only one of two bounded question kinds:

- `gate_availability`; or
- `ground_condition`.

The target must resolve from live page context to a canonical gate or ground region. Asking a
question changes neither W nor P. It appends a server-identified pending question with exact
location and typed answer choices.

Only the human capability route can answer. The answer produces exactly one structured world
event:

- gate availability → locked gate state; or
- ground condition → locked condition plus vehicle access.

The resulting W+1 state, question answer, constraint, activity, and undo linkage are persisted
atomically and replayed on hydration.

## Review, approval, and briefing fingerprints

Human review requires current nominal and robustness artifacts. The fingerprint binds:

- site definition digest;
- world revision and snapshot digest;
- plan revision and snapshot digest;
- proposal identity and digest;
- the complete proposal-record digest, including rationale, affected objects, uncertainties,
  and restoration lineage;
- nominal artifact ID and result digest; and
- robustness artifact ID and report digest.

The human approval route recomputes every gate. Approval and briefing are created in one
serialized mutation. The WebMCP surface has no approval route.

## Persistence and exact undo

SQLite stores:

- bound room metadata and superintendent-capability digest;
- the trusted digest of the last deterministically accepted room state;
- the complete serialized room state; and
- operation ID, route, request hash, response status, response body, and time.

Mutations execute through an in-object promise queue on a detached canonical engine. The
candidate is schema-, authority-, lineage-, event-, and digest-validated; new nominal and
robustness evidence comes only from the server-owned deterministic solvers. The transaction
writes state, its trusted checkpoint, and the idempotent response together. A checkpoint
mismatch later fails closed without advancing the checkpoint. Broadcast occurs only after
commit.

Undo is compensation:

- it targets the latest uncompensated reversible activity;
- an agent may compensate only its eligible proposal change;
- an agent cannot cross a later human world edit or approval;
- only a human may compensate physical state; and
- no earlier record is deleted or rewritten.

## Capacity and realtime behavior

Room histories, proposals, rehearsals, robustness artifacts, questions, decisions, activity,
and operations are bounded. Agent routes are limited below global ceilings so human field and
approval decisions retain headroom.

Only committed state transitions count toward the 512-operation lifetime ceiling (384 agent,
128 human). Failed requests and successful no-op artifact reuses share a 128-entry replay
window, preventing either class from exhausting mutation capacity. Robustness history is
capped at 12 artifacts.

After commit, the room sends only:

```json
{
  "type": "room_changed",
  "world_revision": 13,
  "plan_revision": 6,
  "operation_id": "..."
}
```

Clients then read authoritative context. The WebSocket is server-to-client only. A local
tool or human mutation suppresses its own duplicate refresh because its settled path already
loads the committed state; other connected browsers still refresh immediately.

Each room admits eight live views. Agent-only handles may occupy at most six; two slots remain
reserved for superintendent views authenticated through a WebSocket subprotocol rather than
the URL. Client reconnects use generation tokens so late callbacks cannot multiply sockets.

Persisted room state is format version 2. Because no production version-1 room was deployed,
the pre-release policy is to reject version-1 local state rather than fabricate the new
robustness, field-question, or full-proposal approval evidence.

Schema migrations run before any request to an existing room. Legacy operation rows are
conservatively counted as state-changing, and an existing state row without a trusted
checkpoint is rejected rather than silently adopted. No production room depends on that
pre-release state shape.

## Deployment status

Cloudflare Workers plus SQLite Durable Objects are the configured target. The application is
not deployed from this repository. `wrangler deploy --dry-run` is part of verification; an
actual deployment is an owner-controlled release action.
