---
"@trailstep/cli": patch
---

CLI command-surface and error-path fixes from the whole-system sweep:

- Expected operational failures (unknown run ids, unreadable or malformed run artifacts, missing `--json-file` inputs, and filesystem errors) now print a clean message and exit non-zero instead of escaping `main()` as a fatal stack trace; unexpected errors remain fatal with their cause chain preserved.
- `trailstep help`, `trailstep --help`, and `trailstep -h` print the usage text and exit 0 instead of falling through to a workflow-id error.
- `trailstep continue <run>` usage now matches its tested contract: it clears a pending cancellation marker and resumes only a waiting run, and points cancelled runs at `trailstep retry`.
- Usage text now documents `output --message`, `runs --json`, `mcp`, and `skill-check`, and `RunCommandArgs` no longer carries a discarded `workflow` field.
- `agents` commands treat config maps with own-property lookups and null-prototype working maps, so `Object.prototype` names are no longer reported as existing agents and `agents delete` refuses missing agents instead of reporting false success.
- Relative local provider paths stored by `providers add` are anchored as absolute paths and local-package registrations resolve against the project root, so a registration added from one directory keeps working from another.
