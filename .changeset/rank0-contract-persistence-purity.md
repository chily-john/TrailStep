---
"@trailstep/core": patch
---

Move watch-cursor and agent-session record filesystem persistence out of rank-0 contracts into the internal run-store owner.

`persistWatchCursor`, `readPersistedWatchCursor` and `writeAgentSessionRecordArtifact` are now implemented in the internal run-store artifacts owner (`project-state-store.ts`) and re-exported through the artifacts front door, `api/runs.ts` and the package root. Public names and signatures are unchanged, and the durable formats and paths (`.trailstep/mcp/.cursor/<runKey>.json` and `.trailstep/sessions/<id>/session.json`) stay byte-compatible. The rank-0 `contracts/trailstep` modules keep only the pure record shapes, parsers, serializers and path layout.
