# Security policy

Shiftscape treats browser agents as another client of the application, not as a trusted
execution boundary. WebMCP tools and operator controls use the same validation, room
scope, revision checks, and audit path.

## Reporting a vulnerability

Do not open a public issue for suspected vulnerabilities, leaked credentials, or reports
that include sensitive reproduction data. The repository is currently private, is not
accepting external security testing, and has no external reporting channel.

Publication is therefore a release gate: change visibility in a controlled owner session,
immediately enable GitHub private vulnerability reporting, verify that **Report a
vulnerability** is available, and only then announce the project or invite external use.
If that channel cannot be enabled and verified, return the repository to private and do
not launch. Once enabled, use that channel.

Include the affected revision, a concise reproduction, impact, and any suggested
mitigation. Avoid testing against data or systems you do not own.

## Current security boundaries

- Agents can draft, rehearse, inspect, and request review through WebMCP; that tool surface
  cannot verify assumptions or grant approval.
- Every mutation is checked against explicit world and plan revisions.
- Stale commands leave world, plan, rehearsal, approval, and activity state unchanged. A
  failed response may still be retained for idempotent replay.
- Approval requires a passing current server-defined baseline rehearsal.
- Agent undo is limited to the latest eligible agent-authored draft and cannot reverse
  evidence or operator verification. Operator undo appends a compensating revision;
  history is not rewritten.
- Protected safety and demand work, including transitive prerequisites, retains its
  server-authored label, baseline minimum duration and quantity, required checkpoints,
  skills, dependency edges, qualified operator, approved operating zone, linked same-zone
  handoff, and baseline equipment kind.
- Generic plan replacement cannot attach evidence, forge human verification, complete a
  checkpoint, erase lifecycle provenance, or carry it onto changed text or labels.
  Hydration checks dedicated transition type, exact assumption/checkpoint subject,
  server-authorized actor, and occurrence time before persistence.
- User-authored text is treated as untrusted data in the UI and WebMCP output.
- Shiftscape is a planning and rehearsal aid. It does not actuate real-world systems.

The current project uses shareable capability-room URLs and does not authenticate people.
Anyone with a room URL can use that room's operator controls. Do not place sensitive or
real operational data in a room. This boundary and other residual risks are documented in
[docs/security-model.md](docs/security-model.md).

The project is still under active development and has not yet had an external security
audit. See [docs/security-model.md](docs/security-model.md) for the design and release
gates.
