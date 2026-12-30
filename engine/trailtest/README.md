# @trailstep/trailtest

Testing utilities for TrailStep workflows and packages.

Install it as a development dependency alongside `@trailstep/core`:

```bash
npm install --save-dev @trailstep/trailtest @trailstep/core
```

Use the equivalent command for your package manager if you use `pnpm`, `yarn`, or `bun`.

## What this package is for

Use `@trailstep/trailtest` to test workflows without spawning a real coding agent:

- `runWorkflowWithStubs(workflow, input, options)` runs a workflow with canned agent-step outputs keyed by step id. Unstubbed agent steps fail loudly.
- `stubSubWorkflow(id, output)` builds a minimal stand-in sub-workflow that immediately returns `output`.
- `expectEventSequence(events, expected)` asserts that an ordered subsequence of event types appears in the run's event stream.
- `fakeOutputFileHandler(routes)` builds a working-agent process runner that answers matching `outputFile` steps from canned outputs, including failing exit codes. It handles working-agent requests only; interactive sessions are not scripted by this helper.
- `createStubAgentRunner(routes, options?)` wraps `fakeOutputFileHandler` as the reusable canned-provider runner (with an optional `onRequest` observer), and `stubProviderConfig(options?)` builds the matching minimal stub-provider TrailStep config (`customProviders` + default agent mapping). `runWorkflowWithStubs` uses both.
- `runSpawnedCli({cliEntry, args, cwd, env?, timeoutMs?, json?})` spawns `node <cliEntry>` with bounded timeout/output and process-group cleanup, returning `{code, signal?, stdout, stderr, json?}`. Failures reject with `SpawnedCliError` carrying structured `reason`, partial output, and exit code.
- `waitFor(predicate, options?)` polls a predicate until truthy within a bounded timeout. `readPendingWait({runDir, waitId?, branchId?, timeoutMs?})` resolves a pending wait and reads its schema-bearing request through core APIs; `answerPendingWait({runDir, waitId?, branchId?, answer})` persists an answer validated by core and rejects schema-invalid answers before writing.
- `runSurfaceSmoke({cliEntry, cwd?})` runs a layer-safe CLI/workflow/core smoke in an isolated temp project: fixture CLI run, machine JSON stdout with quiet stderr, and a real wait -> CLI answer -> CLI continue roundtrip. It imports no MCP or CLI modules and creates no repo artifacts.
- `tmpDir(prefix?)` creates an auto-cleaned temporary directory under the OS tmpdir.
- `tmpProject(prefix?)` creates an auto-cleaned temporary project directory.
- `tmpGitRepo(prefix?)` and `initGitRepoInto(root, options?)` create disposable git worktrees for workflow preflight and git-dependent tests.
- `withEnv(overrides, run)` applies temporary environment overrides and restores every touched key (including absent keys) after the sync or async callback settles.
- `cleanupTmpProjects()` removes sandbox directories created through `tmpDir`/`tmpProject`/`tmpGitRepo` before the test process exits or the current Vitest test file finishes.
- `assertProviderManifestContract(provider, expectation)` asserts the shared provider-manifest invariants through `@trailstep/core`'s parser and hygiene argv builder; provider packages supply only their expected capabilities and argv rendering.
- `discoverStepIds(packageRoot)` scans `src/**/*.ts` (excluding `*.test.ts`) for `step()` calls, returns every statically readable `step({ id })` site and reports dynamic ids as unreadable; same-file top-level `const` string ids are resolved. It parses with the `typescript` compiler, which must be installed at runtime (for example alongside `@trailstep/trailtest`): the helper resolves `typescript` from the scanned project root first, then falls back to the location of `@trailstep/trailtest`.
- `SlowTestReporter` is a compact Vitest reporter that writes tests slower than a threshold (default 2000 ms) to stderr at the end of the run; override the threshold with the exported `SLOW_TEST_THRESHOLD_ENV` (`TRAILSTEP_SLOW_TEST_THRESHOLD_MS`) or pass `thresholdMs`; `DEFAULT_SLOW_TEST_THRESHOLD_MS` is 2000 ms. The shared Vitest config wires it alongside the default reporter without failing tests or touching stdout machine output.
- `runWorkflow` is re-exported from `@trailstep/core` so test files can import the runtime entrypoint beside the other testing helpers.
- `trailtestPackageMarker` is the exported `@trailstep/trailtest` package-name marker.

For workflow authoring guidance, see [Authoring workflows](https://github.com/chily-john/trailstep/blob/main/engine/authoring/README.md).
