# Security model

Shiftscape shares a live planning surface with browser agents. Its primary security goal
is to let an agent accelerate analysis without allowing it to bypass human authority or
overwrite a newer operational reality.

## Trust boundaries

- The browser UI, WebMCP adapter, and any future API clients are untrusted callers.
- The Worker and domain command layer validate identity, scope, input bounds, and revision
  preconditions.
- Operator notes, task labels, assumptions, evidence summaries, and tool results are
  untrusted content. They are never interpolated into tool metadata or rendered as HTML.
- WebMCP annotations are advisory hints. They do not replace server-side enforcement.
- Approval and evidence verification are human-owned decisions bound to an exact plan
  fingerprint.

## Required invariants

1. Every decision-relevant fact advances the world revision when it changes.
2. A plan records the world revision it was based on.
3. Mutations compare expected and current revisions atomically.
4. A stale failure performs no write.
5. Approval binds the current world revision, plan revision, and plan digest.
6. Approval requests do not grant approval.
7. Replays with the same operation ID and payload are idempotent; a different payload is
   rejected.
8. Undo names a concrete change and creates a compensating revision.
9. Rehearsal output is deterministic for the same inputs and seed.
10. A briefing is available only while its approval fingerprint remains current.

## WebMCP-specific controls

- Tools use static names, titles, descriptions, and strict JSON Schema inputs.
- Schemas reject unknown properties and bound arrays and free text.
- Inputs are validated again by the application and server because schema enforcement is
  not guaranteed by the draft API.
- Outputs containing operator-authored content set `untrustedContentHint` and remain small,
  structured JSON.
- Tool registration is route-scoped and removed with an `AbortController` when the shift
  workspace unmounts.
- Execution cancellation is propagated. Cancellation after a committed operation is
  reconciled by operation ID rather than treated as a rollback.
- Tools are same-origin only; Shiftscape does not delegate them to cross-origin frames.

## Release gates

Before deployment, automated tests must prove stale-write zero-side-effect behavior,
human-only exact-plan approval, deterministic rehearsal, compensating undo, strict schema
rejection, and lifecycle-safe tool registration. Browser checks must also cover keyboard
operation, focus on the stale rejection gate, security headers, cross-origin denial, and a
secret scan of source and built assets.

The project must not claim legal, labor, or safety compliance. Demo data remains synthetic
and excludes contact details, health information, and other sensitive workforce data.
