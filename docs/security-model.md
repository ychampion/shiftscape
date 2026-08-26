# Security model

Shiftscape shares a live planning surface with browser agents. Its primary security goal
is to let an agent accelerate analysis without allowing its WebMCP tools to bypass
operator review or overwrite a newer operational reality.

## Trust boundaries

- The browser UI, WebMCP adapter, and any future API clients are untrusted callers.
- The Worker and domain command layer validate room scope, origin, input bounds, operation
  identity, and revision preconditions. They derive fixed demo actors and timestamps rather
  than accepting them from callers, and the engine checks those actors against the room's
  server-owned authority policy on commands and hydration.
- Operator notes, task labels, assumptions, evidence summaries, and tool results are
  untrusted content. They are never interpolated into tool metadata or rendered as HTML.
- WebMCP annotations are advisory hints. They do not replace server-side enforcement.
- Approval and evidence verification are operator-control decisions bound to an exact plan
  fingerprint and unavailable through the WebMCP tool surface.

## Capability-room boundary

The current release has no accounts, sessions, roles, or cryptographic proof of human
identity. The UI generates a high-entropy room identifier by default, and that identifier
acts as a bearer-like capability: anyone who has the room URL can read the room and use its
operator controls. Caller-supplied room identifiers are accepted for development and may
be predictable. Rooms should be shared only with intended collaborators and must not be
used for sensitive or production workforce data.

Separating `/human/*` routes from agent routes prevents a registered WebMCP tool from
granting its own approval. It does not protect those routes from a person, browser
extension, or script that already controls the same origin and knows the room capability.
A production deployment for real operations requires an identity provider, user-specific
authorization, and room membership enforcement in front of these endpoints.

## Required invariants

1. Every decision-relevant fact advances the world revision when it changes.
2. A plan records the world revision it was based on.
3. Mutations compare expected and current revisions atomically.
4. A stale command does not change world, plan, rehearsal, approval, or activity state.
   Its failure response may be retained only for idempotent replay.
5. Approval binds the current world revision, plan revision, rehearsal artifact, and plan
   digest.
6. Approval requests do not grant approval.
7. Replays with the same operation ID and payload are idempotent; a different payload is
   rejected.
8. Undo names a concrete change and creates a compensating revision. Agent undo is
   limited to the latest uncompensated draft authored by that agent; system actors cannot
   undo, while broad compensation authority is reserved for human actors.
9. Rehearsal output is deterministic for the same inputs and seed.
10. A briefing is available only while its approval fingerprint remains current.
11. Only a passing rehearsal that matches the persisted server baseline policy can unlock
    review or approval.
12. A caller-defined what-if rehearsal can never become approval evidence.
13. Critical new evidence reopens a verified assumption until an operator verifies it
    again.
14. Server-owned Cedar Point safety and demand operations, including transitive
    prerequisites, cannot be omitted, renamed, shortened below baseline work, reduced below
    baseline quantity, moved outside server-approved operating zones, split from a linked
    same-zone handoff, or detached from required capability and dependency relationships.
15. Generic plan replacement cannot attach evidence, mark an assumption verified, complete
    a checkpoint, erase existing lifecycle provenance, or carry prior provenance onto
    changed assumption/checkpoint meaning. Those transitions require their dedicated
    commands; persisted adjacent revisions must match the exact activity type, structured
    assumption/checkpoint subject, authority-policy actor, and occurrence time.
16. A successful command-produced state transition must pass full state hydration before
    the Worker may persist or broadcast it. Initial and reset states are constructed through
    the same strict domain schemas before direct persistence.

## HTTP and storage controls

- Mutating requests and WebSocket upgrades require an exact same-origin `Origin` header;
  cross-site browser requests are rejected.
- Requests must be JSON and the actual streamed body is capped at 64 KiB, independent of
  the declared content length.
- Unknown routes, query keys, and input properties are rejected.
- Durable Object commands are serialized. State and the corresponding idempotency result
  are persisted atomically before a room update is broadcast.
- Every changed engine state produced by a normal room command is fully rehydrated before
  persistence. Initial and reset states are schema-constructed directly. An invalid derived
  command state is rejected, only its deterministic operation failure is retained, and no
  room update is broadcast.
- Hydration verifies lifecycle provenance across adjacent plan revisions. A `plan_revised`
  activity cannot smuggle verification or checkpoint completion, and dedicated lifecycle
  activities must name and match the exact changed assumption/evidence/checkpoint, persisted
  actor, and timestamp. Every actor-bearing record must match the static server authority
  policy, and hydration rejects a persisted policy that differs from that server policy.
- Exact operation retries return their stored response; mismatched reuse returns a conflict.
- Capability rooms are isolated by Durable Object name and do not share state.
- Security headers disallow framing, cross-origin resources, ambient device permissions,
  and arbitrary script, connection, form, or object origins.

## WebMCP-specific controls

- Tools use static names, titles, descriptions, and strict JSON Schema inputs.
- Schemas reject unknown properties and bound arrays and free text.
- Inputs are validated at the Worker route and domain command boundaries because browser
  schema enforcement is not a trust boundary. The adapter only forwards typed data.
- Outputs containing operator-authored content set `untrustedContentHint` and remain small,
  structured JSON.
- Tool registration is room-lifecycle-scoped and removed with an `AbortController` when
  the workspace unmounts or changes room.
- Execution cancellation is propagated. A caller can safely reconcile an uncertain
  outcome by retrying the exact payload with the same operation ID; the current client
  does not perform that retry automatically.
- Tools are same-origin only; Shiftscape does not delegate them to cross-origin frames.
- HTTPS evidence links remain inert provenance strings; Shiftscape does not fetch them.

## Residual risks

- Room capability leakage grants the receiver operator-level access to that room.
- There is no application-level rate limit or bot challenge in source; deployment must add
  Cloudflare rate limiting appropriate to the public origin.
- Room state has no user-facing retention or deletion workflow. Demo reset restores the
  scenario but intentionally retains idempotency records, so it is not a data-erasure
  operation.
- Same-origin compromise, a malicious extension, or arbitrary script execution defeats the
  UI/tool-surface separation.
- State validation is not cryptographic log integrity. Privileged storage access could
  rewrite an otherwise self-consistent history using an authorized identity; production
  use would require access controls and an external append-only audit trail.
- WebMCP remains a draft. Browser behavior and advisory annotations can change and must be
  retested against the deployment target.
- Shiftscape has not had an external security audit and is not suitable for production
  workforce or safety-critical data in its current form.

## Release gates

Before deployment, automated tests must prove stale-write zero-side-effect behavior,
operator-route exact-plan approval, deterministic baseline rehearsal, agent-scoped and
operator compensating undo, strict schema rejection, idempotent replay, and lifecycle-safe
tool registration. Browser
checks must also cover keyboard operation, focus on the stale rejection gate, realtime
refresh, security headers, cross-origin denial, and a secret scan of source and built
assets. Public deployment must add origin-level abuse controls and complete a manual test
in the target WebMCP-enabled browser. Any deployment that accepts non-demo data must also
define retention, deletion, and backup policies.

The project must not claim legal, labor, safety, or identity compliance. Demo data remains
synthetic and excludes contact details, health information, and other sensitive workforce
data.
