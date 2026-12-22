---
"@trailstep/core": minor
"@trailstep/cli": minor
---

Storage archives now use standard gzip-compressed tar payloads at `<runsRoot>/.archive/<runId>.tar.gz`, written atomically with a sidecar manifest that records `payloadFormat: "tar.gz"` under archive manifest schema version 2. Restore extracts through staging with path-safety validation (rejecting absolute paths, `..` traversal, duplicates, symlinks/hardlinks, and device/FIFO/other entry types) and cleans staging on failure while preserving the no-overwrite refusal. The legacy JSON/base64 `.json.gz` payload writer, reader, fixtures and compatibility path were removed; legacy schema version 1 manifests are reported as unsupported and are not restorable. `@trailstep/core` adds the `tar` dependency for the archive codec, and CLI storage docs describe the new archive format.

