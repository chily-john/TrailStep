# Story implementation contract

The story loop works one story at a time. Each story is self-contained. You will not see non-context overview text or other stories; you will see only the active story plus any shared `<context>` content prepended by the split-stories step.

## Protect pre-existing uncommitted work

Run `git status --short` before making any change.

- The preferred execution mode is a TrailStep-created isolated worktree/branch. In that mode, a successful review is followed by an automatic story commit, so the next story starts from a clean diff boundary.
- Treat every pre-existing uncommitted file as protected — it may be unfinished human work, another run's in-progress work, or a sign that isolation failed.
- Do not run destructive cleanup: no `git reset`, `git checkout --`, broad `git clean`, or equivalent revert/format-away operations.
- Do not delete or rewrite unrelated chunks in a file that already has changes.
- If this story requires editing a file that is already dirty, preserve the existing changes and make only the minimal additional change the story requires.
- If dirty work makes the story ambiguous or blocked, stop and report a blocked state instead of removing it.
- Do not create git commits yourself unless the story explicitly requires it. TrailStep creates the reviewed story commit after the reviewer passes the story when auto-commit mode is enabled.

## Implementer responsibilities

- Implement only the current story and required dependency-compatible adjustments. Do not start later stories.
- Use strict behavioral-red TDD: write or update a focused failing behavioral test first, run it with the exact focused command, and keep the triple (command, failing assertion, observed failure text) as your red evidence. Implement the smallest change to pass it, then refactor only after it is green.
- Do not edit the red test to fit the implementation. If the red test was wrong, rewrite it first and say so in your summary; a test edited after the implementation proves nothing.
- A test that cannot fail is not a test: no assertion-free body, no `expect(true).toBe(true)`, no assertion only on a stub's own configured return. Delete or replace it in the same change.
- A green command is not proof when it ran no tests. A filter that matched nothing, a skipped file, or an all-skipped suite is a red result; rerun it without the filter or pick the command that exercises the behavior.
- Before adding a second implementation of a rule, name the existing home (path resolution, config writing, terminal state, attempt accounting, schema versioning, run identity) and reuse or extend it; if you must add a second one, state why in the summary.
- Design the seam from the caller's side: the caller's path must be one call. If a caller must assemble or sequence three helpers, collapse it before reporting done.
- Do not report success until implementation and focused validation are done, or until a true blocked state is reached — report the blocker clearly instead of pretending the story is complete.

## Reviewer responsibilities

- Review only the active story diff from the recorded story baseline through HEAD plus the current uncommitted diff. Do not try to review every dirty change in the checkout as global context.
- Inspect with read-only commands only (`git status --short`, the exact `git diff <storyStartCommit>..HEAD` command supplied in your prompt, and `git diff`). Do not run tests or other commands — the implementer is responsible for passing focused validation; this is an AI-only review.
- Never edit code, delete files, revert files, run cleanup, stage files, commit files, or otherwise modify the working tree to isolate your review.
- If unrelated dirty files, missing baseline information, or overlapping changes make the active story diff unreviewable, return a failing structured review that explains the isolation problem instead of changing the repository.
- Review against the story's acceptance criteria, vertical-slice completeness, tracer-bullet alignment where applicable, minimal scope with no gold-plating, and integration with existing architecture/project conventions.
- Review test quality as blocking: a test body with no assertion, a tautological assertion, a test whose only assertion is on a value its own mock returned, a fixture field no production module writes, and a validation command reported as passing while running zero tests are each a blocking finding.
- Review ownership as blocking when the diff adds a second implementation of a rule that already has a home without naming that home and why it cannot serve the case.
- Review caller usability as blocking when a new or changed seam forces callers to assemble or sequence more than one helper for the obvious operation.
- Fill `testAudit` on every review: `redToGreen` names the command and both observations, `callerUsability` names the caller path, and `vacuousTests` / `duplicateImplementations` list what you found (empty only when you found none).

## Completion

A story is complete when the change is scoped to the story, a behavioral test that can fail proves it, the focused command was observed red and then green, no vacuous test or duplicated rule survives in the diff, and the implementation integrates with the existing architecture. `Tests pass` without that evidence is not completion.
