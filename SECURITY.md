# Security policy

Shiftscape treats browser agents as untrusted clients of the same validated room boundary
used by the human interface. Agent tools can create and rehearse non-destructive proposals,
but they cannot edit physical site state, approve work, reset a room, dispatch people or
vehicles, or actuate equipment.

Shiftscape is a planning and rehearsal aid. Field conditions and superintendent authority
remain decisive.

## Reporting a vulnerability

Do not open a public issue for a suspected vulnerability, leaked credential, or report that
contains sensitive reproduction data.

The repository is currently private, the application is not deployed, and there is no
external reporting channel. Publication is therefore a release gate:

1. enable GitHub private vulnerability reporting in an owner-controlled session;
2. verify that **Report a vulnerability** is available to an unaffiliated reporter; and
3. only then make the repository or application externally available.

If that channel cannot be enabled and verified, keep the repository private and do not
release the application.

Once private reporting is available, include the affected revision, a concise reproduction,
impact, and any suggested mitigation. Do not test against systems or data you do not own.

## Current controls

- Every mutation requires exact world and plan revisions plus an idempotency key.
- Proposal-dependent calls also require the exact proposal identity and revision.
- Stale commands do not change world, plan, rehearsal, review, approval, briefing, or audit
  state.
- Agents submit existing truck IDs, ordered directed edge IDs from the bounded movement
  graph, and arrival times. The server compiles route geometry, validates every spatial
  constraint, and derives the 480-second unload at the 75 yd³/h capacity-one pump.
- Physical site edits and approval are available only through separate human routes.
- Full context and human routes require a separate 256-bit superintendent capability; only
  its SHA-256 digest is stored, and WebMCP tools never receive the secret.
- Production provisioning validates Turnstile before issuing an HMAC-signed room handle bound
  to that capability. Every room route verifies the handle before Durable Object lookup, so
  arbitrary room IDs allocate no SQLite database.
- Review and approval bind exact site, world, plan, and rehearsal digests.
- WebMCP has no field-edit, approval, reset, dispatch, or actuation tool.
- Field notes and operator text are untrusted data and every WebMCP tool declares
  `untrustedContentHint`.
- SQLite state and idempotency results commit atomically in the room's Durable Object.
- Undo appends a digest-linked compensating revision; it never rewrites history.
- Same-origin checks, bounded JSON bodies, strict schemas, and compact agent results limit the
  HTTP and tool boundaries.
- Site-room access is rate limited, with a tighter signed-handle issuance limit before Durable
  Object allocation. Production provisioning requires a server-validated, single-use
  Cloudflare Turnstile token and a separate room-handle signing secret. Rate keys combine
  isolated hashed room/surface buckets with Cloudflare
  source buckets, and use separate provisioning principal/source buckets. Per-room agent
  state and operation ceilings reserve capacity for human decisions.

## Current limitations

The room ID grants access to the bounded agent surface. Human authority requires a separate
browser-held superintendent capability, but that secret identifies a role rather than a named
person. The current product has no account identity, invitation, revocation, recovery, or
multi-device transfer. A compromised same-origin application can use the capability held by
that browser. Do not add real operational, workforce, or patient information to a room.

The product has not received an external security audit. Account-backed identity, explicit
organization authorization, room revocation, and retention controls are required before real
operational use.

Read [docs/security-model.md](docs/security-model.md) for the complete boundary and release
gates.
