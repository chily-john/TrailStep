---
---

Fix four `factory/arch` checker behaviours surfaced by the 2026-12-14 sweep:
`--ratchet --json` now emits its comparison JSON object on the no-delta path;
`--check` includes operational `ARCH-RESOLVE` and `ARCH-PARSE` findings in
its rendered diagnostics, JSON, SARIF and blocking verdict (report trees stay
non-blocking); `--explain` renders each tree's own rank ladder, band roots,
type-only families, concept roster and folder lexicon instead of the core
compatibility view; and a tree's `exclude` globs now remove tsconfig-derived
files from the analyzed graph, coverage enumeration and `--changed` mapping.

Golden wall-clock guard calibration: the production tree did not grow (still
277 files / 1174 edges); best-of-3 measured ~650 ms unloaded and ~2.5 s under
a cold parallel `pnpm verify --force`, so the bound is 4 s (documented as a
regression guard, not a benchmark) and the scorecard test timeouts are restored
to 30 s.

Empty changeset: `@trailstep/factory-arch` is private and root scripts are not
a published package, so there is no package version to bump even though the
`pnpm arch:check` / `pnpm arch:explain` CLI behaviour changed.
