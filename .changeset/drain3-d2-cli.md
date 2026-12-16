---
"@trailstep/cli": minor
---

CLI surface fixes from the 2026-12-14 sweep discuss set:

- `trailstep watch --json` now emits one JSON snapshot document (`{ runId, runDir, state, events }`) when watch stops, while `--jsonl` keeps streaming newline-delimited events. Usage text documents the split.
- `trailstep watch` classifies state incrementally: event bytes are tailed from the last cursor and the shared classifier result is reused while neither the trail nor `run.lock` nor its owner's pid liveness changed, so idle polls no longer rescan the accumulated trail every 50 ms and a dead lock owner still settles as crashed (exit 2).
- Stored provider registrations preserve `env.values` when `env.required`/`env.optional` declarations coexist instead of replacing the environment block.
- Bundle package entrypoint resolution now shares workflow discovery's `exports` > `module` > `main` > `./index.js` fallback so module-only and index-defaulted workflow packages resolve consistently.
- Interactive `trailstep workflows` rename overwrite now removes the colliding entry from the other scope in the same config transaction.
- Package entrypoint resolution has one shared exports resolver (nested `import`/`default`/`node` conditions included) and the dead `freshImport` bundle option is removed.
- `trailstep doctor` reports every failed deprecation scan target on stderr and exits non-zero instead of reporting a clean result.
- Provider manifest parsing uses core's `parseTrailStepProviderManifest` directly; the dead 270-line snapshot parser and unsafe cast fallback are removed. The named legacy parser remains only for stored `legacy-custom-provider` registrations.
