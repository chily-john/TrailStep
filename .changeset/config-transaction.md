---
"@trailstep/cli": patch
---

Config writes now go through one transactional seam: read the three scopes tolerantly, mutate, validate the merged config with core's `parseTrailStepConfig`, write with `atomicWriteJson`, and restore captured scope bytes if a later scope write fails (rollback is best-effort and not crash-atomic). Commands no longer overwrite corrupt scope files with empty placeholders: unreadable or malformed scopes outside the target are reported as `trailstep: ignoring ...` instead of crashing raw-config commands, while a mutating command whose target scope itself is unreadable now exits non-zero, names the offending file, and leaves it untouched instead of reporting a successful write.

Behavior fixes riding on the same seam:

- `trailstep providers migrate` now keeps refused legacy `customProviders` entries in place instead of deleting them, and its diagnostics say entries were kept in place. Valid legacy entries are migrated even when a refused entry is preserved; because refused entries keep the pre-existing unparsable legacy shape, the command writes the migration without re-validating those preserved entries (the pre-state was already unparsable).
- `trailstep providers add` rejects an id that already exists in the target scope or conflicts with a legacy `customProviders.<id>` before writing, so it can no longer leave a config that fails to load.
- Agent rename rewrites references and the renamed entry in one three-scope transaction, so a failed write cannot leave references pointing at a name that was never created. Only agent-entry arrays are rewritten; unrelated `ref` keys are untouched.
- The workflow registry reads only the canonical `workflows` key; the legacy `workflowRegistry` reader is deleted, so entries written under `workflows` are no longer hidden when an old `workflowRegistry` key exists.
- `trailstep add` validates every namespace and registration name (including explicit `--name`/`--namespace`) and composes `path#export` targets without duplicating the export suffix; interactive workflow rename validates the new namespace as well as the name.
