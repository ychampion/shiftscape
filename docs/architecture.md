# Architecture

Shiftscape is a version-controlled rehearsal room for an operational shift. The browser
agent accelerates drafting and analysis through WebMCP; the application owns state,
deterministic checks, and authority. A human approves an exact plan fingerprint.

## System boundary

```text
Browser agent ── document.modelContext tools ─┐
                                              ├─ React shift workspace
Human operator ───────────── UI actions ──────┘          │
                                                        ▼
                                             shared API commands
                                                        │
                                                        ▼
                                            Cloudflare Worker
                                                        │
                                                        ▼
                                      ShiftRoom Durable Object
                                      ├─ revision command layer
                                      ├─ deterministic rehearsal
                                      ├─ approval and briefing gates
                                      ├─ SQLite snapshots and ledger
                                      └─ same-room update fan-out
```

The UI and WebMCP adapter never implement separate business rules. Both call the same
command/query boundary, and the Worker treats both as untrusted clients.

## Core model

- **Shift:** the operational period being prepared.
- **World snapshot:** the decision-relevant facility facts at one immutable revision.
- **Plan:** a versioned sequence of assignments, dependencies, checkpoints, assumptions,
  and contingencies.
- **Rehearsal:** deterministic checks and a time-ordered trace against exact world and plan
  revisions.
- **Approval:** a human decision bound to an exact world revision, plan revision, and plan
  digest.
- **Briefing:** the approved, readable handoff generated from that fingerprint.

The derived stale condition is intentionally strict:

```text
plan.basedOnWorldRevision !== currentWorldRevision
```

No “safe” change bypass exists. A newer world requires explicit reconciliation and a new
plan revision.

## Persistence

One SQLite-backed Durable Object owns each shift room. It serializes commands, stores full
snapshots for fast reads, records compact forward/inverse change metadata for comparison
and undo, and appends audit events. Data is persisted before any update is broadcast.

Durable Object storage is the only authoritative store in the first release. D1, KV, R2,
queues, vector databases, and a server-side model are intentionally absent. They can be
introduced later for distinct workloads without moving revision authority out of the room.

## Deterministic rehearsal

The rehearsal engine uses explicit inputs and a seed. It checks:

- staff and asset double-booking;
- required skills and checkpoints;
- zone availability, reachability, and capacity;
- dependency order and timing;
- deadlines and carrier cutoffs; and
- unresolved critical assumptions.

The model may suggest a plan, but it does not decide whether the plan passes these checks.

## Human authority

Agents may read context, draft and revise plans, run rehearsals, inspect conflicts, attach
evidence, undo a named reversible change, and request approval. They cannot verify their
own evidence or approve a plan. The human review surface shows the exact diff, gates, and
fingerprint before recording approval.

## Explicit non-goals

- real-world actuation or dispatch;
- payroll, HR, or labor-law compliance;
- embedded chat or a server-side agent orchestrator;
- live IoT or external workforce integrations;
- 3D digital twins, route optimization, or generic scheduling;
- CRDT plan merging or arbitrary history rewriting; and
- cross-origin tool delegation.

These cuts keep the product centered on the difficult part: proving that people and agents
are making decisions against the same current reality.
