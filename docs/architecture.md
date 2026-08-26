# Architecture

Shiftscape is a version-controlled rehearsal room for an operational shift. A browser
agent accelerates drafting and analysis through WebMCP; the application owns state,
deterministic checks, and decision authority. An operator approves one exact plan
fingerprint.

## System boundary

```text
Browser agent ─ document.modelContext tools ─┐
                                            ├─ exact-revision HTTP commands
Human operator ──────── UI controls ────┘                 │
                                                                  ▼
                                                       Cloudflare Worker
                                                                  │
                                                                  ▼
                                                ShiftRoom Durable Object
                                                ├─ ShiftEngine authority
                                                ├─ deterministic rehearsal
                                                ├─ approval/briefing gates
                                                ├─ SQLite state + idempotency
                                                └─ committed-head WebSocket fan-out
```

The UI and WebMCP adapter never implement separate business rules. Both call the same
command/query boundary, and the Worker treats both as untrusted clients. Operator routes
derive the operator actor and timestamp at the server boundary; agent routes derive the
planning-agent actor and timestamp there as well.

That separation is a tool-surface control, not an identity system. A room identifier is a
shareable capability. There are no user accounts or cryptographic assertions that a
caller is a particular person in the current release.

## Core model

- **Shift:** the operational period being prepared.
- **World snapshot:** the decision-relevant facility facts at one immutable revision.
- **Plan:** a versioned sequence of assignments, dependencies, checkpoints, assumptions,
  and contingencies.
- **Rehearsal:** a persisted deterministic artifact and time-ordered trace against exact
  world and plan revisions, a named scenario, and a seed.
- **Approval:** an operator decision bound to an exact world revision, plan revision,
  rehearsal artifact, and SHA-256 plan digest.
- **Briefing:** the approved, readable handoff generated from that fingerprint.

The derived stale condition is intentionally strict:

```text
plan.basedOnWorldRevision !== currentWorldRevision
```

No “safe” change bypass exists. A newer world requires explicit reconciliation and a new
plan revision.

## Persistence and idempotency

One SQLite-backed Durable Object owns each capability room. It serializes commands, stores
the complete immutable engine state, retains operation results for exact idempotent replay,
and appends audit events. State and the successful operation record commit in one storage
transaction before any update is broadcast.

Reusing an operation ID with the identical route and payload returns the stored response.
Reusing it with different content returns an idempotency conflict. Resetting a demo room
does not erase those historical operation records, so a delayed retry cannot replay an old
mutation into a fresh scenario.

Durable Object storage is the only authoritative store in the first release. D1, KV, R2,
queues, vector databases, and a server-side model are intentionally absent. They can be
introduced later for distinct workloads without moving revision authority out of the room.

## Deterministic rehearsal

The rehearsal engine uses explicit inputs and a seed. It checks:

- staff and asset double-booking;
- required skills and checkpoints;
- zone availability, reachability, and capacity;
- dependency order and timing;
- deadlines and complete demand allocation; and
- unresolved critical assumptions.

The model may suggest a plan, but it does not decide whether the plan passes these checks.
Approval requires a passing artifact from the room's exact server-defined baseline policy.
Caller-defined what-if scenarios are persisted for analysis but are never
baseline-eligible and cannot unlock approval.

The Cedar Point fixture also owns a protected obligation policy. Agent-authored proposals
must retain the critical replacement-kit assumption, safety checkpoint, exact baseline
operation labels, safety and demand roots, their transitive prerequisites, baseline minimum
durations and quantities, approved fulfillment zones, linked same-zone handoffs, and
required capability semantics. The Worker projects these authoritative obligations into
room context so the UI never infers protection from agent-authored task fields. These are
authorization inputs, not optional plan decoration.

Plan content and lifecycle authority are separate. Full-plan draft commands may change
planning structure, but they cannot attach assumption evidence, manufacture human
verification, complete checkpoints, erase provenance already recorded, or reuse that
provenance after changing the verified text or completed checkpoint label. Dedicated
commands append those transitions, and state hydration checks every adjacent plan revision
against its exact reversible activity, structured assumption/checkpoint subject,
server-authorized actor, and timestamp before the room can persist it. The Worker's static
authority policy is also compared with the persisted version during hydration.

## Operator authority

Agents may read context, draft and revise plans, run rehearsals, inspect conflicts, attach
evidence, undo their named latest eligible draft, and request approval. Agent undo cannot
cross a later evidence, human-verification, checkpoint, operator-change, or compensation
boundary. System actors cannot undo; broad compensation is human-only. The WebMCP surface
exposes no assumption-verification or approval-granting tool.
The operator review surface shows the exact revisions, gates, and fingerprint before the
Worker records approval.

Same-origin operator endpoints are intentionally separate from agent-facing endpoints.
Because there is no login system yet, anyone with the capability-room URL can operate
those controls; applications that need user-specific authorization must add an identity
layer before using Shiftscape with real operational data.

## Explicit non-goals

- real-world actuation, dispatch, or takeover;
- payroll, HR, or labor-law compliance;
- embedded chat or a server-side agent orchestrator;
- live IoT or external workforce integrations;
- 3D digital twins, route optimization, or generic scheduling;
- CRDT plan merging or arbitrary history rewriting; and
- cross-origin tool delegation.

These cuts keep the product centered on the difficult part: proving that people and agents
are making decisions against the same current reality.
