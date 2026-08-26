# Security policy

Shiftscape treats browser agents as another client of the application, not as a trusted
execution boundary. WebMCP tools use the same validation, authorization, revision checks,
and audit path as human UI actions.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting for this repository. Do not open a
public issue for suspected vulnerabilities, leaked credentials, or reports that include
sensitive reproduction data.

Include the affected revision, a concise reproduction, impact, and any suggested
mitigation. Avoid testing against data or systems you do not own.

## Current security boundaries

- Agents can draft, rehearse, inspect, and request review; they cannot grant approval.
- Every mutation is checked against explicit world and plan revisions.
- Stale writes fail without changing state.
- Undo appends a compensating revision; history is not rewritten.
- User-authored text is treated as untrusted data in the UI and WebMCP output.
- Shiftscape is a planning and rehearsal aid. It does not actuate real-world systems.

The project is still under active development and has not yet had an external security
audit. See [docs/security-model.md](docs/security-model.md) for the design and release
gates.
