# Feature workflow methodology

## Planning principles

- Start from observable behavior and user value.
- Preserve uncertainty explicitly; do not invent missing product decisions.
- Prefer the smallest vertical slice that proves a complete path through the system.
- Slice by integration-visible value and risk, not by numeric story budgets.
- Split a story when it contains separable user-visible/integration-visible outcomes, independent risk seams, or hard dependency boundaries that can each be proven by distinct behavioral tests.
- Bundle work into the same story when splitting would create micro-stories, docs/package-metadata-only tasks, duplicate validation-only paths, or horizontal setup/refactor/test-only tasks that are not independently observable.
- Use tracer bullets to de-risk integration seams early with thin end-to-end behavior.
- Every implementation story must begin with a behavioral red test that fails for the right reason.
- A red test is red only when its failing assertion is caused by missing production behavior after the production code path runs. Record the command, the assertion that failed, and the observed failure text; `the test fails` without that triple is not red.
- A test that asserts a tautology (`expect(true).toBe(true)`), declares no assertion, or asserts only a value its own stub configured is not a test. Delete it or replace it with the assertion the production behavior could break.
- A passing command is not evidence when it ran no tests: a filter matching nothing, a skipped test file, or an all-skipped suite is a validation failure.
- The green phase must not edit the red test to fit the implementation. If the red test was wrong, say so, state the behavior it should have asserted, and rewrite the test before changing production code.
- A fixture may not invent a shape no producer writes. When a fixture supplies a field, name the production module that writes it; when no producer exists, fix the production shape instead of the fixture.
- Before adding a second implementation of a rule, name the existing home: path resolution, config writing, terminal state, attempt accounting, schema versioning and run identity each have exactly one.
- Design the seam from the caller's side: the caller's path must be one call. If a caller must assemble or sequence three helpers, the seam is wrong.
- The green phase should add only enough production code to pass the focused red test.
- Refactor only after focused tests pass, and keep refactors scoped to the feature.
- Dependencies are hard dependencies only: story B depends on story A when B cannot pass its own tests until A is complete.

## Review scoring

Score on a 1-5 integer scale:

- 5: excellent; strongly aligned with TDD, cost-aware vertical slicing, tracer-bullet risk reduction, dependency clarity, and local architecture.
- 4: good; acceptable with only minor non-blocking improvements.
- 3: incomplete; useful but needs material changes before continuing.
- 2: poor; misses core methodology or important requirements.
- 1: unusable; unsafe, incoherent, or not traceable to the feature.

Scores of 4 or 5 pass. Scores below 4 must list specific `requiredImprovements` so the next attempt can address them directly.
A passing score is not enough on its own: the review must also carry a complete `testAudit` (the focused command with its red and green observations, the caller path, no vacuous test, no duplicated rule), or it fails at any score.
