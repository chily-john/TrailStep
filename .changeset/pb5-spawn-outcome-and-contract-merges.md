---
"@trailstep/core": patch
---

Give the working-agent spawn outcome one home and collapse three duplicate contract pairs.

The spawn primitive moves beside the termination it composes, into the `agent-process` family
(`spawn-outcome.ts`), and both target families reach it through the `agent-process` door instead of
the custom-provider door. The spawn-failure shape is now pinned by tests: the primitive reports the
OS condition (ENOENT, E2BIG) or a non-zero exit, and `spawnManifestPhase` classifies it into
`agent_provider_spawn_error` / `agent_provider_timeout` with the same codes, messages and `details`
members as before.

Three contract duplicates now have one declaration each:

- `RunContextEvent` is `Event` (same closed union), so an event type added to the trail can no longer
  be missing from what a step may emit.
- `RunContextWorkingAgentProcessRequest` / `Result` / `Runner` are the working-agent process contract.
  The narrower copy hid `progress` and `stderr`, yet host runners were already handed a request
  carrying `progress`; the types now say what the runtime does.
- The four `*UnsupportedVersionResult` evidence types share `UnsupportedVersionResult<TDiagnostic>`
  (`KindedUnsupportedVersionResult<T>` for envelopes that declare a `kind`). Every public type name,
  and its structural shape, is unchanged.
