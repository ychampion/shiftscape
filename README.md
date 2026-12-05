# Shiftscape

> **No longer maintained.** This repository is archived and kept as a showcase. It is
> read-only: issues and pull requests are closed, but you are welcome to fork it under the
> Apache-2.0 licence.

Spatial construction-shift rehearsal for people and browser agents.

Shiftscape gives a construction superintendent and a WebMCP-capable agent the same live,
versioned site. Together they can inspect tomorrow's operation, compose a route from the
site's movement graph, rehearse it, resolve missing field truth, reject stale work, and leave
with a human-approved shift briefing.

The included operation is Riverside Medical Center's fictional east-wing concrete pour.
Eight 10 yd³ mixers must deliver 80 yd³ through a constrained urban site while preserving the
public sidewalk, hospital emergency access, worker paths, barrier clearances, and the tower
crane exclusion zone.

> Shiftscape is a planning and rehearsal aid. It does not dispatch workers or trucks, control
> equipment, or actuate a physical system. Field conditions and superintendent authority
> remain decisive.

No hosted instance has been published from this repository yet.

## What is real in the current product

- A React Three Fiber isometric site built from the exact server-owned world: gates, graph
  edges, ground regions, routes, structures, zones, barriers, crane, crews, and mixer state.
- A directed movement graph with 15 nodes, 19 edges, and three typed ground regions. The
  issued baseline is the only complete route stored in the opening world.
- Agent plans composed from ordered edge IDs. The server compiles geometry and rejects broken
  continuity, illegal turns, closed gates, barriers, protected zones, soft/no-truck ground,
  and insufficient clearance.
- A deterministic one-second movement simulation that calculates raw conflict intervals,
  semantic hazard episodes, blockage, queues, reversing, clearances, turnaround, and delivery.
- Human-only field answers and physical edits. A verified answer becomes one typed locked
  constraint, advances the world revision, and makes older proposals stale.
- A fixed `operational-v1` robustness rehearsal covering eight five-minute mixer delays and
  two ten-minute gate closures. Agents cannot submit arbitrary perturbations.
- A SQLite-backed Durable Object room with exact W/P preconditions, server-derived actors,
  idempotency, append-only evidence, human-only approval, and compensating undo.
- A signed `/companion` room link for a separate agent browser. It shares the live site but
  never loads the superintendent capability or human controls.

## A route that did not exist beforehand

The opening world contains one whole route: the unsafe issued Gate A baseline. During the
verified browser flow, the agent composes this cross-site candidate at runtime:

```text
edge-a-enter
edge-a-north
edge-a-upper-east
edge-a-drop
edge-a-service-in
edge-b-service-out
edge-b-return-north
edge-b-return-east
edge-b-exit
```

It enters through Gate A, serves the pump, and exits through Gate B. It is not equal to a
stored complete route or either server test fixture. The server compiles it to a 242,052 mm
forward-only route with the discharge point at 127,902 mm.

When the superintendent confirms Gate B is closed, the world advances from W12 to W13. The
P5 cross-site proposal remains immutable and becomes stale. Recovery requires another graph
read and a new P6 composition that returns through Gate A without weakening the field lock.

## Calculated Riverside results

These values come from the current simulation and are locked by tests:

| Metric                             | Issued baseline P4 | Runtime-composed P5 | Gate A recovery P6 |
| ---------------------------------- | -----------------: | ------------------: | -----------------: |
| Hazard episodes                    |                233 |                   7 |                  0 |
| Critical episodes                  |                230 |                   0 |                  0 |
| Raw conflict intervals             |                264 |                   7 |                  0 |
| Protected-access blockage          |              583 s |                 0 s |                0 s |
| Reversing movements                |                 16 |                   0 |                  0 |
| Total queue                        |            5,712 s |                 0 s |                0 s |
| Worker–vehicle proximity intervals |                172 |                   0 |                  0 |
| Crane-zone violation intervals     |                 15 |                   0 |                  0 |
| Physical vehicle overlaps          |                 16 |                   0 |                  0 |
| Minimum vehicle clearance          |          −2,891 mm |            2,195 mm |              clear |
| Average / maximum turnaround       |    1,567 / 2,281 s |         965 / 965 s |        894 / 894 s |
| Last unload complete               |           T+100:35 |            T+101:04 |           T+101:04 |
| Concrete delivered                 |        80 / 80 yd³ |         80 / 80 yd³ |        80 / 80 yd³ |

The server derives a 480-second unload for each 10 yd³ mixer from the capacity-one pump's
75 yd³/h rate. Agent inputs cannot alter the rate, discharge capacity, service point, or
dwell.

The recovered P6 also passes all 10 `operational-v1` conditions. Its worst condition closes
Gate A around the first delivery: all trucks remain outside at the controlled gate for a
combined 4,320 seconds, live-route service queue remains 0 seconds, all safety episode counts
remain zero, and the full 80 yd³ completes at T+110:04.

## WebMCP collaboration

Shiftscape registers 11 imperative tools through `document.modelContext`:

1. `read_site_state`
2. `inspect_movement_graph`
3. `create_pour_proposal`
4. `revise_pour_proposal`
5. `run_pour_rehearsal`
6. `run_robustness_rehearsal`
7. `focus_rehearsal_event`
8. `ask_field_question`
9. `request_plan_review`
10. `read_shift_briefing`
11. `undo_agent_change`

The page injects its current selection, selected ground region, focused conflict, timeline
position, and visible layer after model input validation. A person can point at an area and
ask the agent to plan around “this” without translating the selection into an internal ID.

Every call shows a running and settled effect in the shared page. Agent results are capped at
1,500 serialized characters. The tool surface has no field-edit, field-answer, approval,
reset, dispatch, or actuation capability.

See [docs/webmcp.md](docs/webmcp.md) for the contracts and
[evals/README.md](evals/README.md) for the tool-trajectory dataset.

## Authority and collaboration

One Cloudflare Durable Object owns each room. It serializes mutations, verifies exact world
and plan revisions, compiles graph routes, persists state and idempotency results atomically,
and broadcasts committed heads over server-to-client WebSockets.

The first superintendent browser creates a local 256-bit capability. Provisioning returns an
HMAC-signed room handle bound to that capability's fingerprint. The URL contains only the
signed room handle; the human secret stays in browser storage and capability headers. The
agent companion uses the signed handle alone and can reach only bounded agent routes.

The room caches a successfully hydrated canonical engine while its persisted JSON is
unchanged. Each committed state also has a separately stored trusted checkpoint digest. A
cache miss with an unchanged checkpoint performs bounded structural and digest validation;
any persisted-byte mismatch or missing checkpoint fails closed before the room can be used.
Offline engine hydration can still run full deterministic replay for forensic validation, but
the live room never ratchets altered or rolled-back bytes into a new checkpoint.

Realtime views are capped at eight per room. Agent companions may occupy at most six, leaving
two slots for superintendent browsers authenticated in the WebSocket protocol; the human
capability never enters the URL.

Read [docs/architecture.md](docs/architecture.md) and
[docs/security-model.md](docs/security-model.md) for the detailed boundaries.

## Local development

Requirements:

- Node.js 22.12 or newer;
- pnpm 11.23.0 through Corepack; and
- a current Chromium browser.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

Open the URL printed by Vite. Local development uses an explicit development-only
provisioning grant. Production provisioning fails closed until `TURNSTILE_SITE_KEY`, the
`TURNSTILE_SECRET_KEY` Worker secret, and an independent `ROOM_HANDLE_SECRET` of at least 32
characters are configured. Never commit those values, and use synthetic site data only.

## Verification

Run the source, Worker, bundle, browser-listing, and Cloudflare dry-run checks:

```bash
pnpm check
```

Run the stateful product paths in Chromium:

```bash
pnpm exec playwright install chromium
pnpm test:e2e
```

The browser suite covers the complete W12/P4 → W13/P6 path, a second selected-ground field
condition, a separate agent companion browser context, responsive layouts, accessibility,
and the unsupported-WebMCP state. Central screenshots are written to
`test-results/product-states/` and are intentionally not committed.

Verify the browser-native registration and execution surface in Chrome with WebMCP testing
enabled:

```bash
pnpm test:webmcp:chrome
```

Export the exact tool metadata used by the page:

```bash
pnpm eval:tools
```

## Deployment

Cloudflare Workers, Static Assets, and the `SiteRoom` Durable Object are the canonical
production topology. The deployed Cloudflare URL is also the URL to open in ChatGPT's in-app
browser or a WebMCP-enabled Chrome session; maintaining a second application copy would split
the room authority and is not part of the release design.

Deployment is owner-controlled and has not been performed. Read
[docs/deployment.md](docs/deployment.md), complete its account and security gates, and run
`pnpm verify:release` before any external release.

## Current boundaries

- Riverside and every person, organization, and site condition in this repository are
  fictional.
- The current product has role capabilities, not account-backed identity, invitation,
  revocation, recovery, retention, or tenant administration.
- The agent companion handle is a bearer capability for the bounded agent surface.
- The model does not ingest telematics, survey feeds, batch-age sensors, emergency dispatch,
  or other live systems.
- Raw operator text is untrusted data. Structured fields, not prose interpretation, create
  authority.
- Undo appends a compensating revision. It never deletes audit history.

Report security issues according to [SECURITY.md](SECURITY.md). Development guidance is in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Development

Shiftscape is built with OpenAI Codex as an engineering collaborator. Product decisions,
contracts, implementation, and release verification remain subject to human review.

## License

Licensed under the [Apache License 2.0](LICENSE).
