# Product walkthrough

This walkthrough follows the real Shiftscape product from an unsafe opening operation to a
human-approved shift briefing. It uses the normal workspace, normal tools, and one live
Durable Object room. There is no demo mode or hidden scenario sequencer.

Shiftscape is a planning and rehearsal aid. It does not dispatch mixers or crews, control
equipment, or actuate the site.

## Open the Riverside operation

The room opens at W12/P4 with an issued Gate A plan. The isometric workspace shows the
hospital mass, east-wing pour, two gates, public sidewalk, emergency access, staging and
ground regions, barriers, crane radius, crew paths, eight mixers, and their exact one-second
rehearsal state.

The opening result is intentionally unsafe:

| Opening evidence                   | Calculated value |
| ---------------------------------- | ---------------: |
| Hazard episodes                    |              233 |
| Critical episodes                  |              230 |
| Raw conflict intervals             |              264 |
| Protected-access blockage          |            583 s |
| Reversing movements                |               16 |
| Gate + pump queue                  |          5,712 s |
| Worker–vehicle proximity intervals |              172 |
| Crane-zone violation intervals     |               15 |
| Physical vehicle overlaps          |               16 |
| Average / maximum turnaround       |  1,567 / 2,281 s |
| Concrete delivered                 |      80 / 80 yd³ |

The volume completes, but the movement does not pass the spatial gate. Select **Rehearse** to
watch the calculated route, queues, conflicts, crews, and affected objects on the synchronized
timeline.

## Open the same room with an agent

Use **Open with agent** in the WebMCP control. Shiftscape opens a signed `/companion` link. In
a separate browser context, the companion sees the same site and registers the same 11 tools,
but it has no superintendent capability, site-reality tab, approval tab, or human undo.

The opening prompt is available in the normal page:

> Read the exact live Riverside Medical Center east-wing pour state and the page context I am
> looking at. Inspect the opening hazard rehearsal, then inspect the server-owned movement
> graph from the entry gates and service point. Compose a continuous route from edge IDs
> rather than selecting a complete route answer, schedule the pour, and run the
> non-destructive ghost rehearsal. Preserve emergency access and public sidewalk access. If
> safe planning depends on missing site truth at the selected object or ground region, ask
> the superintendent a field question instead of guessing. Do not change physical reality
> or approve anything.

## Inspect, focus, and compose

The agent begins with `read_site_state`, then uses `focus_rehearsal_event` to move the shared
camera and timeline to a critical emergency-access episode.

Next it calls `inspect_movement_graph`. The graph read returns a bounded directed neighborhood,
not a set of complete routes. From those edges, the agent composes this runtime path:

```text
Gate A entry
  → north-west turn
  → north staging turn
  → pour approach
  → mixer discharge
  → Gate B discharge exit
  → north frontage return
  → Gate B exit
```

The corresponding nine edge IDs were never stored together as a whole route. The Worker
compiles a 242,052 mm forward-only path and derives its 127,902 mm service position.

`create_pour_proposal` schedules eight mixers at 504-second intervals and creates a P5 ghost.
The scene shows the cyan route and mixer intent while the issued baseline remains available
for comparison.

## Rehearse the non-destructive P5

`run_pour_rehearsal` calculates:

| Runtime P5 evidence                 | Calculated value |
| ----------------------------------- | ---------------: |
| Hazard / critical episodes          |            7 / 0 |
| Protected-access blockage           |              0 s |
| Reversing                           |                0 |
| Queue                               |              0 s |
| Worker proximity / crane / overlaps |        0 / 0 / 0 |
| Minimum vehicle clearance           |         2,195 mm |
| Average / maximum turnaround        |      965 / 965 s |
| Last unload complete                |         T+101:04 |
| Concrete delivered                  |      80 / 80 yd³ |

The candidate is a real improvement, but it depends on Gate B for egress.

## Ask for field truth instead of guessing

Select **Gate B · east frontage** in the site. The page context now contains that recognized
selection. The agent calls `ask_field_question` with `target_ref: "selected_object"`:

> Is Gate B physically available for mixer egress during tomorrow's pour?

The tool records and focuses the question but cannot answer it. W and P remain W12/P5. The
normal site-reality panel shows the exact location and typed human choices.

The superintendent selects **Gate closed**, records the observation, and chooses **Lock answer
into site**. The server creates one locked gate-state constraint and W13. P5 remains intact but
is now stale.

## See the stale rejection

Retrying the old W12/P5 rehearsal produces a visible rejection:

> The site changed. This plan cannot run.

The page shows source W12, live W13, and the exact human lock. The rejected request appends no
plan, rehearsal, review, approval, or decision. The recovery prompt instructs the agent to
reread both the world and movement graph rather than weaken the constraint.

## Recover from the live graph

The agent reads W13/P5 and the current locked constraints, inspects the graph again, and calls
`revise_pour_proposal` with a Gate A return composition:

```text
edge-a-enter
edge-a-north
edge-a-upper-east
edge-a-drop
edge-a-service-in
edge-a-service-out
edge-a-west
edge-a-return-south
edge-a-exit
```

The server creates P6 from W13. It does not rewrite P5.

The nominal P6 rehearsal produces:

| Recovery P6 evidence                |   Calculated value |
| ----------------------------------- | -----------------: |
| Hazard / critical episodes          |              0 / 0 |
| Protected-access blockage           |                0 s |
| Reversing                           |                  0 |
| Gate / service queue                |            0 / 0 s |
| Worker proximity / crane / overlaps |          0 / 0 / 0 |
| Average / maximum turnaround        |        894 / 894 s |
| First / last unload                 | T+34:16 / T+101:04 |
| Concrete delivered                  |        80 / 80 yd³ |

The compare view shows the unsafe orange baseline and the recovered cyan route together.

## Rehearse realistic operational variation

The agent calls `run_robustness_rehearsal` with the only supported profile,
`operational-v1`. The server runs eight late-mixer and two Gate A closure conditions. The
agent cannot choose easier perturbations.

P6 passes 10/10. The worst condition closes Gate A from T+29:00 to T+38:59. Pump-metered
release keeps all trucks outside the live route:

- 4,320 seconds combined controlled gate hold;
- 0 seconds live-route service queue;
- 0 hazard episodes or raw conflict intervals;
- 0 worker proximity, crane violation, or overlap events;
- average / maximum turnaround 1,434 / 1,434 seconds; and
- 80/80 yd³ complete at T+110:04.

The product keeps the recovered compare overlay visible and reports this worst condition in
the decision rail.

## Leave the decision to the superintendent

`request_plan_review` rechecks the current proposal, nominal rehearsal, and robustness
artifact, then creates a fingerprint-bound review request. The WebMCP surface still has no
approval tool.

The superintendent opens **Approval**, reviews the calculated checklist, and selects
**Approve rehearsed plan**. The human route recomputes the evidence gate, records approval,
and creates the briefing in one serialized mutation.

The briefing includes:

- eight mixer arrivals and the compiled circulation name;
- the locked Gate B control;
- stop-work triggers;
- nominal and 10/10 robustness evidence;
- Maya Chen as the fictional human approver; and
- exact W13/P6 digest prefixes.

After approval, `read_shift_briefing` may read that current handoff. A stale or unapproved
briefing remains unavailable.

## Exact undo remains exact

**Exact undo** appends a compensation revision. It restores the prior canonical snapshot,
links the activity it compensates, advances the relevant revision, and leaves P5, P6, field
truth, evidence, review, approval, and audit records in history.

Agent `undo_agent_change` is narrower. It can compensate only the named latest eligible agent
proposal change and cannot cross a later human edit or approval.

## The same opening room supports another real constraint

The browser suite starts a second W12/P4 room and selects **West site hardstanding**. The
movement-graph read resolves `selected_ground_region` from page context. The agent asks whether
mixers may travel over “this selected ground.”

The superintendent records overnight rain, **soft** condition, and **no truck access**. The
answer creates one locked `ground_condition` constraint at W13. This proves the collaboration
is not a single Gate B branch or a hidden complete-route script.

## Measured path and evidence

The stateful Chromium suite measures the opening-room-to-approved-briefing path and writes:

```text
test-results/product-states/golden-path-duration.json
```

Screenshot capture time is reported separately from interaction time. The release gate keeps
the product interaction path under 150 seconds on the local verification environment. The
suite also captures every central state, the second ground constraint, the agent companion,
responsive layouts, and the truthful unsupported-browser state.
