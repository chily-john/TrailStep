---
"@trailstep/trailtest": minor
---

Add Phase A4/A5 test-hygiene helpers to the public surface:

- `tmpDir(prefix?)` creates a disposable directory under the OS tmpdir and registers it for automatic cleanup when the current Vitest test file finishes or the process exits; `tmpProject`/`tmpGitRepo` now register through the same cleanup path.
- `withEnv(overrides, run)` applies temporary environment overrides and restores every touched key (including absent keys) after the sync or async callback settles.
- `SlowTestReporter` is a compact Vitest reporter that writes tests slower than a configurable threshold to stderr without touching stdout or failing the run; `DEFAULT_SLOW_TEST_THRESHOLD_MS` (2000 ms) and `SLOW_TEST_THRESHOLD_ENV` (`TRAILSTEP_SLOW_TEST_THRESHOLD_MS`) expose the default and override seam.
