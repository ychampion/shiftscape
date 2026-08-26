# Shiftscape

Spatial construction-shift rehearsal for people and browser agents.

Shiftscape gives a construction superintendent and a WebMCP-capable agent the same live,
versioned site to rehearse tomorrow's concrete-pour movements before anyone enters the
work zone. The product combines a React Three Fiber site workspace, deterministic movement
simulation, human-locked field constraints, revision-safe proposals, and a human-approved
shift briefing.

The included operation is Riverside Medical Center's east-wing pour: eight 10 yd³ concrete
mixers must deliver 80 yd³ through a constrained urban site while the plan protects the
public sidewalk, hospital emergency access, worker paths, barriers, and the crane exclusion
zone. The canonical world also contains the occupied 22 m hospital mass, the east-wing
formwork and rebar deck, and the pump position derived from the selected route's service
geometry.

> Shiftscape is a planning and rehearsal aid. It does not dispatch workers or trucks,
> control equipment, or actuate any physical system. Field conditions and superintendent
> authority remain decisive.

The repository is currently private and the application has not been deployed.

## What the product does

- Projects the exact server-owned site into an interactive isometric Three.js workspace.
- Animates truck movement, worker paths, ghost proposal routes, queues, uncertainty markers,
  conflict heat, and before/after plan overlays.
- Calculates conflicts and performance from route and site geometry on a fixed one-second
  timestep.
- Lets the superintendent close Gate B, keep the public sidewalk open, move and lock the
  water-main barrier, or place a structured no-truck field note directly in the site.
- Makes every physical edit a typed locked constraint and a new world revision.
- Rejects an agent proposal when its source world is no longer current, without silently
  rebasing or recording a decision.
- Leaves approval human-only and binds the resulting briefing to the exact site, world,
  plan, and rehearsal fingerprint.
- Preserves append-only history and implements undo as an exact compensating revision.

## Current rehearsal results

The versioned golden tests reproduce these metrics from the canonical Riverside world and
plans:

| Metric                          | Issued baseline P4 | Gate B ghost P5 | Gate A recovery P6 |
| ------------------------------- | -----------------: | --------------: | -----------------: |
| Calculated conflicts            |                264 |               7 |                  0 |
| Critical / blocking conflicts   |          235 / 235 |           0 / 0 |              0 / 0 |
| Protected-access blockage       |              583 s |             0 s |                0 s |
| Reversing movements             |                 16 |               0 |                  0 |
| Total queue time                |            5,712 s |             0 s |                0 s |
| Worker–vehicle proximity events |                172 |               0 |                  0 |
| Crane-zone violations           |                 15 |               0 |                  0 |
| Physical vehicle overlaps       |                 16 |               0 |                  0 |
| Average truck turnaround        |            1,567 s |           942 s |              894 s |
| Delivered concrete              |        80 / 80 yd³ |     80 / 80 yd³ |        80 / 80 yd³ |

The world defines a capacity-one pump at 75 yd³/h. The server therefore derives a 480-second
unload for every 10 yd³ mixer; agents cannot provide or shorten pump dwell. The baseline's
five-minute mixer cadence creates 5,712 seconds of pump-service queue. The passing plans
space arrivals by 504 seconds and retain all eight required loads.

The Gate B plan is a valid spatial improvement before field reality changes. When the
superintendent locks Gate B closed, the world advances from W12 to W13 while the proposal
remains P5 and becomes stale. The agent must read W13 and rebuild the route through Gate A
as P6 before another rehearsal or review request can succeed.

## WebMCP collaboration

Shiftscape registers exactly eight domain tools through `document.modelContext`:

1. `read_site_state`
2. `create_pour_proposal`
3. `revise_pour_proposal`
4. `run_pour_rehearsal`
5. `focus_rehearsal_event`
6. `request_plan_review`
7. `read_shift_briefing`
8. `undo_agent_change`

These tools operate on the same room and command boundary as the human interface. They can
read exact object geometry, create non-destructive ghost plans, run and focus rehearsals,
request review, read a current approved briefing, and compensate an eligible agent change.
They cannot modify physical site state, approve a plan, reset a room, or dispatch work.

Every call visibly changes or focuses the shared page before its result settles. Agent
outputs are capped at 1,500 serialized characters, so `read_site_state` supports bounded
sections and up to 12 exact `object_ids` for geometry reads.

See [docs/webmcp.md](docs/webmcp.md) for the contracts and
[evals/README.md](evals/README.md) for the tool-trajectory dataset.

## Architecture

The Cloudflare target uses one SQLite-backed Durable Object per provisioned room. The room
serializes mutations, applies exact W/P revision preconditions, validates and replays its
append-only state, stores state and idempotency results atomically, and broadcasts committed
heads to connected browsers over hibernatable WebSockets.

The first superintendent browser creates a local 256-bit capability and completes the
production Turnstile check. The Worker then issues an HMAC-signed room handle bound to a
fingerprint of that capability. Every room route verifies the handle before Durable Object
lookup, and the first bound `human/claim` allocates and seeds the room. Only the capability's
SHA-256 digest is stored. Full-context reads and human field, approval, and undo routes require
the separate capability header; registered WebMCP tools never receive it. Hashed room/surface
and Cloudflare-source access keys, plus separate provisioning-principal/source keys, isolate
abuse controls before provisioning. Bounded agent state and operation capacity preserve
headroom for human decisions.

The React application reads full room context for the human workspace. The WebMCP adapter
uses compact projections from the same authority boundary. Neither the UI nor the tool
registration owns a second planning engine.

Read [docs/architecture.md](docs/architecture.md) and
[docs/security-model.md](docs/security-model.md) for the full design.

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

Open the URL printed by Vite. Shiftscape creates a separate 256-bit superintendent capability
in local storage, obtains a signed room handle, and adds it to the page URL as `?room=...`.
The URL routes the bounded agent surface; it cannot call full-context or human mutation routes.
This is role authority, not an authenticated user account. Local Vite development enables an
explicit development-only provisioning grant. Production fails closed until
`TURNSTILE_SITE_KEY`, the `TURNSTILE_SECRET_KEY` Worker secret, and an independent
`ROOM_HANDLE_SECRET` of at least 32 characters are configured. Set secrets with
`wrangler secret put`; never commit them. Use synthetic data only.

## Verification

Run the complete source, Worker, browser-listing, bundle, and dry-run deployment checks:

```bash
pnpm check
```

Run the stateful browser flows against isolated Worker rooms:

```bash
pnpm exec playwright install chromium
pnpm test:e2e
```

Run the native WebMCP path in Chrome with the testing feature enabled:

```bash
pnpm test:webmcp:chrome
```

That script discovers the eight registered tools through `document.modelContext.getTools()`,
executes the stale-recovery path through `executeTool()`, checks the unsupported-browser
state without the feature flag, captures the central product states, and writes local
evidence under `test-results/chrome-webmcp-native/`.

To inspect the tool metadata used by the application:

```bash
pnpm eval:tools
```

## Project boundaries

- The Riverside site and names are fictional; no real project or workforce data is included.
- Human routes require a separate browser-held superintendent capability, while the room ID
  grants access to the bounded agent surface. Neither capability proves a named person's
  identity, and the current product has no invitation, revocation, recovery, or account model.
- Field notes and operator text are untrusted content. The UI renders them as data, and every
  WebMCP tool carries `untrustedContentHint`.
- Approval requires a fresh proposal, a current passing rehearsal, and an agent review request
  that all reference the same fingerprint.
- Undo appends a compensating revision. It never deletes audit history or rewrites an earlier
  world or plan revision.

Report security issues according to [SECURITY.md](SECURITY.md). Development guidance is in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Development

Shiftscape is built with OpenAI Codex as an engineering collaborator. Product decisions,
contracts, implementation, and verification remain subject to normal human review.

## License

Licensed under the [Apache License 2.0](LICENSE).
