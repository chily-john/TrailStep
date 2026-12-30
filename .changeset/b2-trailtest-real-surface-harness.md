---
"@trailstep/trailtest": minor
---

Add the real-surface testing harness to the public surface:

- `runSpawnedCli` spawns a built CLI entry with bounded timeout/output and safe process-group cleanup, returning `{code, signal?, stdout, stderr, json?}` or rejecting with a structured `SpawnedCliError`.
- `waitFor`, `readPendingWait`, and `answerPendingWait` wrap core's public wait-request/answer APIs for real runs, including `waitId`/`branchId` lookup and schema-validated answer persistence.
- `createStubAgentRunner` and `stubProviderConfig` expose the reusable canned-provider helpers now used by `runWorkflowWithStubs`.
- `runSurfaceSmoke` runs the layer-safe CLI/workflow/core smoke in an isolated temp project (fixture run, machine JSON with quiet stderr, and a wait -> answer -> continue roundtrip).
