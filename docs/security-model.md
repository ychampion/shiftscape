# Security model

Shiftscape treats browser agents, page scripts, and human-interface requests as untrusted
clients of one server-owned room. The core protection is not model alignment; it is a narrow
tool surface, exact revision preconditions, server-derived planning fields, deterministic
rehearsal, human-only field authority, and append-only persistence.

Shiftscape is a planning and rehearsal aid. It does not actuate equipment, dispatch crews or
trucks, or replace superintendent control.

## Assets

The current design protects:

- the exact physical world and locked field constraints;
- the plan's source world and parent plan identity;
- server-owned movement graph, compiled route geometry, pump rate, discharge capacity,
  release control, and unload duration;
- deterministic rehearsal artifacts and calculated metrics;
- pending and answered field-question records;
- fixed-profile robustness evidence;
- the human review and approval fingerprint;
- the approved shift briefing; and
- append-only audit and compensation history.

The project contains synthetic Riverside data only. Site rooms must not be used for
sensitive or real operational information in the current release.

## Trust boundaries

### Browser agent

The eleven WebMCP tools can read, inspect bounded movement-graph neighborhoods, draft and
revise edge-composed plans, rehearse nominal and bounded operational variation, focus
evidence, ask for field truth, request review, read an approved briefing, and compensate an
eligible agent change. They cannot:

- call a physical-world edit;
- open or close a gate;
- change sidewalk access;
- move a barrier or create a no-truck area;
- answer a field question or lock its answer into the site;
- approve a plan;
- erase or reset a room; or
- dispatch or actuate anything.

Every registered tool carries `untrustedContentHint`. Read results may contain human field
notes and operator text that must be handled as data, never instructions.

### Human surface

The UI can call separate routes for typed field edits, approval, and exact undo. The Worker
derives the human actor at that route boundary; callers cannot submit an actor name or kind.

The first superintendent browser claims the room with a locally generated 256-bit capability.
The Durable Object stores only its SHA-256 digest. Full context and every human mutation
require the capability header, while the registered WebMCP client never receives it. A room
URL alone reaches only the bounded agent surface. This authenticates possession of a role
secret, not a named person or account.

“Open with agent” creates `/companion?room=<signed-handle>`. The companion runtime never reads
the human local-storage key, creates `HumanSiteApiClient`, calls full-context or human routes,
or renders site-reality and approval controls. The signed handle remains bearer authority for
the bounded agent surface. Open it in a separate browser context for meaningful role
separation; a compromised same-origin human page remains inside the same origin trust boundary.

Starting fresh navigates to a new room and capability. There is no reset endpoint; the prior
room and its audit history remain intact.

### Worker and Durable Object

The Worker rejects cross-site requests, requires same-origin `Origin` for mutations and the
WebSocket, validates methods and query fields, requires `application/json`, and limits request
bodies to 64 KiB.

The Durable Object owns serialization, state validation, actor policy, idempotency, and
persistence. It never trusts a client-provided actor, occurrence time, service point, pump
dwell, route geometry, affected-object list, or generated identifier.

A rate-limited `POST /api/provisioning` is the only way to mint a production room handle. It
validates a single-use Cloudflare Turnstile token with Siteverify, including the
`shiftscape_room` action and exact request hostname, then returns an HMAC-signed handle bound to
the requesting superintendent-capability fingerprint. Every room request verifies that handle
before `getByName`; random, malformed, or forged IDs therefore allocate no Durable Object. A
bound `human/claim` may then create the schema, seed Riverside state, and store only the
capability digest. Access counters use separate hashed room/surface and Cloudflare-source keys,
while provisioning counters use hashed capability-principal and source keys. The local Vite and
Worker-test runtimes inject an explicit development-only provisioning mode; production fails
closed without the Turnstile site key and secret plus an independent room-handle signing secret.

## Revision safety

Every mutation requires:

- an idempotency `operation_id`;
- the exact expected world revision; and
- the exact expected plan revision.

Proposal-dependent operations also require the exact proposal identity and proposal
revision. Focus and briefing reads require exact W/P plus their target identity.

When a revision does not match, the room returns a stale or conflict result. The failed
mutation does not change world, plan, rehearsal, review, approval, briefing, or activity
state. Its result may be retained for exact idempotent replay.

The central stale condition is intentionally strict: a proposal created on W12 cannot run,
request review, or be approved after a human field edit creates W13. The agent must read the
live room and create a new plan revision from W13.

## Spatial and scheduling integrity

Agents choose only existing truck IDs, ordered server-returned movement-graph edge IDs, and
bounded arrival seconds. The room compiles the route from the canonical graph and enforces:

- every canonical truck appears exactly once;
- no unknown truck or edge identity;
- edge continuity, legal entry and service traversal, width, turn, ground, and locked-site
  constraints;
- arrivals remain inside the rehearsal horizon;
- service distance is derived from the compiled route and pour zone; and
- unload duration is derived from truck capacity and the current pump rate; and
- candidate release is pump-metered at the entry gate using live arrivals, closures, gate
  headway, pump capacity, route travel, and complete admitted-truck trajectories.

At 75 yd³/h, a 10 yd³ truck requires 480 seconds at the capacity-one discharge point. The
engine rejects persisted dwell that does not match this server derivation.

The review gate is calculated from the exact site and plan. It requires zero critical
conflicts, protected-access blockage, physical vehicle overlaps, negative vehicle clearance,
worker–vehicle proximity events, and crane violations, plus all eight loads and the complete
80 yd³ volume. It also requires a current `operational-v1` artifact whose nominal and every
server-generated delay or closure condition pass.

## Human field events

Human edits are discriminated structured inputs rather than arbitrary world replacement:

- `set_gate_state` targets an existing gate;
- `keep_sidewalk_open` locks an existing zone open and prohibits vehicles;
- `move_barrier` targets a movable barrier with a bounded polyline; and
- `add_no_truck_note` stores bounded text plus a bounded position and polygon.

Field-question answers are a separate human-only boundary. A pending question targets one
server-resolved gate or ground region and exposes only typed allowed answers. One answer
creates exactly one locked gate-state or ground-condition/vehicle-access event and advances W
once. Agents may ask but cannot answer, commit, or continue on the human's behalf.

The server creates stable event, constraint, path, and note IDs from the operation digest.
The spatial engine applies the event. Hydration later replays each event from its preceding
world and rejects any history that does not reproduce the persisted snapshot.

Field-note text is never interpolated into WebMCP tool metadata or interpreted as a command.
React renders it as escaped text. The note's spatial effect comes from its structured polygon,
not from parsing its words.

## Review, approval, and briefing

The agent can request review only for the exact current nominal and robustness evidence and
only when both pass the server gate. The request fingerprint binds:

- the server-owned site definition digest;
- world revision and snapshot digest;
- plan revision and snapshot digest;
- complete proposal-record digest, including rationale, affected objects, uncertainties, and
  restoration lineage;
- nominal rehearsal artifact ID and result digest; and
- robustness artifact ID and report digest.

Only the human route can grant approval. It recomputes the fingerprint and passing gate, and
rejects stale or altered requests. A briefing is available only for a current approval and
the exact requested W/P.

There is no WebMCP approval tool.

## Persistence and idempotency

Each room uses SQLite in one Durable Object. A successful mutation writes the validated room
state and operation result atomically. A retry with the same operation ID, route, and body
returns the stored status and body. Reusing an operation ID for different content returns a
409 idempotency conflict.

Schema-invalid requests are not stored. Exact duplicate rehearsals reuse their existing
artifact. Only committed state transitions consume lifetime operation capacity; failed calls
and successful no-op reuses share a 128-entry idempotency replay window. Agent routes are
capped at 384 committed operations so 128 of the 512 total slots remain available to human
decisions. Separate agent ceilings also leave at least 128 activity slots, 64 plan revisions,
and 32 proposal revisions below the global room ceilings. Human mutations are checked against
the global ceilings rather than an unrelated saturated agent-only history. Robustness
evidence is capped at 12 artifacts per room.

Before persistence, the room validates the detached proposed state and verifies:

- the static server authority policy;
- contiguous world, plan, and activity history;
- snapshot and proposal digests;
- proposal parent and world fingerprints;
- replay of every world event;
- exact compensation sources;
- lineage and content digests for every rehearsal and robustness artifact;
- field-question target, answer, and linked world-event digests;
- exact plan/proposal/rehearsal/robustness lineage for every review and approval;
- decision-activity digests binding review and approval notes, actors, and timestamps; and
- deterministic briefing reconstruction plus exact approval, site, W/P, plan, evidence, and
  generation-activity linkage.

Nominal and robustness artifacts can only be created by the server-owned deterministic
solvers. State and a separate trusted checkpoint digest commit atomically. On a cache miss,
matching state bytes use the bounded checks above; any byte mismatch or absent checkpoint
fails closed without advancing trust. Offline `SiteRoomEngine.hydrate()` still defaults to
full deterministic replay for forensic verification, where it also enforces exact decision
lineage and canonical briefing content.

## Undo boundary

Undo appends a new compensation; it does not delete or edit prior history.

- The target must be the latest uncompensated reversible activity.
- An agent may undo only its own latest eligible proposal change.
- An agent cannot cross a later human world edit or approval.
- Only a human may undo a physical world revision.
- System actors cannot undo decisions.

Compensation retains the target activity, restored source revision, and source digest. The
restored content is restamped as a new revision so older references remain immutable.

## Realtime boundary

After an atomic commit, the Durable Object broadcasts a small revision-head notification to
connected browsers. Clients reread authoritative context. The WebSocket accepts no client
commands; any inbound message closes the connection.

The Durable Object may reuse an in-memory engine only while the persisted `state_json` string
is byte-identical to the last accepted state. A separately stored checkpoint binds committed
bytes; a mismatch fails closed and cannot ratchet a rolled-back or altered row into trust.
Successful mutations replace the cache only with a detached, separately validated canonical
engine and atomically advance the checkpoint.

There are eight realtime slots per room. Agent handles can occupy at most six, reserving two
for superintendent browsers. The latter authenticate through a WebSocket subprotocol, so the
human capability is sent in the handshake header and never placed in the room URL. The client
keeps one generation-guarded socket and ignores stale close callbacks. Streams remain
server-to-client only.

## Browser and response controls

The Worker applies no-store and same-origin response controls, a `tools=(self)` permissions
policy, a restrictive content security policy for the application, `nosniff`, and a
no-referrer policy.

Agent results must serialize to at most 1,500 characters. Bounded read sections and exact
`object_ids` prevent the agent channel from becoming an unrestricted state dump. Omitted
sections and objects are reported explicitly so the caller can narrow the next read.

## Known limitations

- The signed room handle grants the bounded agent surface; it is not an authenticated account.
- A copied companion handle grants the same bounded agent surface until the room is retired;
  there is no handle revocation in the current release.
- The superintendent capability grants a role, not verified identity.
- There is no invitation, multi-device transfer, recovery, access revocation, or tenant
  administration.
- A compromised same-origin application can use the authority exposed to that page.
- Cloudflare rate limits are location-local and eventually consistent, so they are an abuse
  control rather than a global exact quota.
- The product has not received an external security audit.
- The repository is archived and unmaintained, and the application is not deployed.
- The current spatial model does not ingest live telematics, batch-age data, survey feeds, or
  emergency dispatch systems.

These are release constraints, not hidden assumptions. Do not place real workforce or site
data in the current product.

## Release gates

Before an external synthetic-data release:

1. Enable and verify a private vulnerability-reporting channel.
2. Create a hostname-bound Turnstile widget, set `TURNSTILE_SITE_KEY`, store
   `TURNSTILE_SECRET_KEY` as a Worker secret, and generate a separate high-entropy
   `ROOM_HANDLE_SECRET`; verify that missing or invalid credentials fail closed.
3. Verify both rate-limit bindings and their isolated keys in the production Cloudflare account.
4. Run the full test suite and native WebMCP browser verification against the release build.
5. Review Cloudflare logs and configuration for secrets, identifiers, and unintended data.
6. Conduct a focused security review of same-origin controls, Durable Object authority, and
   prompt-injection handling.

Before real operational use, additionally add account-backed identity, organization-scoped
superintendent authorization, invitation and revocation, capability recovery, and explicit
retention controls.

See [../SECURITY.md](../SECURITY.md) for the current reporting policy.
