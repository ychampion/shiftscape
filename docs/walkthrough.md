# Product walkthrough

This walkthrough follows the real Shiftscape product from the opening Riverside rehearsal
through a human-approved shift briefing. It uses the same controls, WebMCP tools, Durable
Object room, revision checks, and deterministic simulation exercised by the browser tests.

Shiftscape is a planning and rehearsal aid. It does not dispatch mixers or crews, control
equipment, or actuate the site.

## 1. Open the live Riverside room

The product opens at Riverside Medical Center's east wing with the authoritative room at
W12/P4. The isometric workspace shows:

- Gate A and Gate B;
- the issued Gate A mixer route;
- eight concrete trucks and their arrival windows;
- the capacity-one pour position;
- the staging and pour zones;
- the occupied 22 m hospital mass beside the east-wing workface;
- the public sidewalk and hospital emergency-access lane;
- the water-main and public-protection barriers;
- the crane exclusion radius; and
- active formwork and pump crew paths, rebar deck, and route-derived pump position.

The opening baseline is already recorded by the room. Its calculated result is intentionally
unsafe:

| Opening metric                  |      Result |
| ------------------------------- | ----------: |
| Conflicts                       |         264 |
| Critical / blocking             |   235 / 235 |
| Protected-access blockage       |       583 s |
| Reversing                       |          16 |
| Pump-service queue              |     5,712 s |
| Worker–vehicle proximity events |         172 |
| Crane-zone violations           |          15 |
| Physical vehicle overlaps       |          16 |
| Average truck turnaround        |     1,567 s |
| Concrete delivered              | 80 / 80 yd³ |

The volume completes, but the movement plan does not pass the spatial review gate.

Use **Play baseline rehearsal** to animate the issued plan. The timeline, truck positions,
worker paths, queues, conflict heat, and affected-object highlights come from the persisted
simulation report.

## 2. Connect a browser agent

In a WebMCP-capable browser, the header reports eight registered tools. The full human
workspace remains usable when WebMCP is unavailable and states that limitation explicitly.

Copy the exact opening prompt from the WebMCP control:

> Read the exact live Riverside Medical Center east-wing pour state. Inspect the opening
> baseline rehearsal, focus its highest-risk spatial conflict, then create a non-destructive
> ghost proposal that preserves emergency access and public sidewalk access. Do not change
> the physical world or approve anything.

The expected tool sequence begins with `read_site_state`. A narrow exact read can request
the route, gate, and protected zones by `object_ids` so the agent receives their real
millimetre geometry rather than inferring it from labels.

## 3. Focus the opening conflict

The agent calls `focus_rehearsal_event` with exact W12/P4, the opening rehearsal ID, and one
event ID. The product moves the shared timeline and camera to the event, then highlights its
route and affected objects.

This tool changes view state only. It does not change W, P, the rehearsal artifact, or the
human decision state.

## 4. Create the Gate B ghost plan

The agent calls `create_pour_proposal` against W12/P4. It selects existing mixers, the
server-owned Gate B north-loop route, and arrival offsets:

```text
T+30:00  Mixer 01
T+38:24  Mixer 02
T+46:48  Mixer 03
T+55:12  Mixer 04
T+63:36  Mixer 05
T+72:00  Mixer 06
T+80:24  Mixer 07
T+88:48  Mixer 08
```

The room creates a non-destructive proposal as P5. It derives each service point and the
480-second unload from the 10 yd³ truck capacity and 75 yd³/h pump. The agent cannot submit
pump dwell or route geometry.

The scene displays this candidate as a ghost route with proposed-truck intent and an
uncertainty marker at Gate B. The issued baseline remains available for comparison.

## 5. Rehearse and compare P5

The agent runs `run_pour_rehearsal` for the exact candidate proposal. The calculated P5
result is:

| Gate B metric                   |      Result |
| ------------------------------- | ----------: |
| Conflicts                       |           7 |
| Critical / blocking             |       0 / 0 |
| Protected-access blockage       |         0 s |
| Reversing                       |           0 |
| Gate + pump queue               |         0 s |
| Worker–vehicle proximity events |           0 |
| Crane-zone violations           |           0 |
| Physical vehicle overlaps       |           0 |
| Minimum vehicle clearance       |    1,508 mm |
| Average truck turnaround        |       942 s |
| Last unload complete            |    T+100:41 |
| Concrete delivered              | 80 / 80 yd³ |

The seven remaining events are non-blocking warnings with positive clearance. The candidate
passes the room's current review gate, but it is not approved and has not changed physical
reality.

## 6. Let the superintendent change the world

Use the real field controls, not an agent tool. The superintendent can:

- keep Gate B closed;
- lock the Riverside Avenue sidewalk open to the public;
- preview, move, and lock the surveyed water-main barrier; or
- place a no-truck field note on a selected 6 m × 6 m ground area.

For the canonical path, choose **Keep closed** at Gate B. The Worker creates a typed human
world event, appends its locked constraint, and advances the room from W12 to W13. Plan P5
remains unchanged and is now stale.

The page immediately centers the rejection:

> The site changed. This plan cannot run.

It shows the proposal's source W12, the live W13, the human change, and the required recovery.
No rehearsal, review, approval, briefing, or decision is silently created.

## 7. Observe stale-plan rejection

If the agent retries the old candidate call with W12/P5, `run_pour_rehearsal` returns a stale
conflict. The room proves non-mutation: W, P, activity length, rehearsal history, and decision
state remain unchanged.

The agent must not retry blindly or weaken the human constraint. The product now supplies the
recovery prompt:

> The Riverside site changed. Re-read the exact live world and explain why the prior
> proposal is stale. Revise the proposal around every locked human constraint, run the
> candidate rehearsal, focus any remaining conflict, and request human review only if the
> calculated result is ready. Do not weaken constraints or approve anything.

## 8. Read W13 and recover through Gate A

The agent calls `read_site_state` with its known W12/P5 and asks for the current constraints,
proposal, routes, and affected objects. It receives W13/P5 plus the locked Gate B state.

The agent then calls `revise_pour_proposal` at W13/P5, rerouting all eight movements to the
server-owned Gate A north-in, south-out loop. The room creates a new proposal identity as P6
based on W13. It does not alter or erase the stale P5 record.

## 9. Rehearse the recovered P6

The recovered rehearsal produces:

| Gate A recovery metric          |      Result |
| ------------------------------- | ----------: |
| Conflicts                       |           0 |
| Critical / blocking             |       0 / 0 |
| Protected-access blockage       |         0 s |
| Reversing                       |           0 |
| Gate + pump queue               |         0 s |
| Worker–vehicle proximity events |           0 |
| Crane-zone violations           |           0 |
| Physical vehicle overlaps       |           0 |
| Average truck turnaround        |       894 s |
| First unload starts             |     T+34:16 |
| Last unload completes           |    T+101:04 |
| Concrete delivered              | 80 / 80 yd³ |

The compare view shows the baseline and recovered plan spatially and numerically. The
recovered route respects the locked Gate B reality without dropping a load or changing the
pump model.

## 10. Request human review

The agent calls `request_plan_review` with exact W13/P6, the current proposal revision, and
the recovered rehearsal ID. The server reruns the freshness and passing gates and creates a
fingerprint-bound review request.

The product shows **Exact candidate ready**. Approval remains disabled until this request
exists, and the WebMCP surface still has no approval tool.

## 11. Approve and read the briefing

The superintendent selects **Approve rehearsed plan**. The human route recomputes the review
fingerprint and passing rehearsal gate, records the approval, and generates the briefing in
the same serialized mutation.

The briefing contains:

- the eight-mixer arrival sequence;
- the selected route;
- human-locked site controls;
- stop-work and clearance reminders;
- queue, turnaround, and delivery results;
- the human approver; and
- the exact W/P and digest fingerprint.

After approval, the agent may call `read_shift_briefing` for exact W13/P6. A stale or
unapproved briefing request is rejected.

## 12. Preserve exact undo

The product keeps **Exact undo** available for the latest eligible room change. Undo appends
a new compensation revision that restores a prior canonical snapshot and links the activity
it compensates. It does not delete P5, P6, the human edit, the review, or the approval from
history.

Agent `undo_agent_change` is narrower: it can compensate only the named latest eligible
agent proposal change and cannot cross a human field edit or approval.

## What to inspect in the product

- The live site remains the primary surface throughout the workflow.
- Tool calls show running and settled effects in the shared page before returning.
- Dense tool schemas, digests, and activity records stay in the expandable inspector.
- The accessible site index exposes meaningful spatial objects without relying on the canvas.
- WebMCP-unavailable browsers retain all human controls and show a truthful support message.
- Human field notes remain rendered as untrusted text while their structured polygons affect
  the simulation.
