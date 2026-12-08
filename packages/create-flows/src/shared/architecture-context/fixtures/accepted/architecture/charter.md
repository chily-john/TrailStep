# TrailStep — Accepted Architecture Charter

> Status: accepted as the working architecture.

## Product purpose

TrailStep is a local, TypeScript-first workflow harness for AI coding agents. The
purpose section is present so a test can prove the strategy prompt does not leak
it when the step did not declare it.

## Important non-goals

- No hosted or multi-tenant service.

## Critical product guarantees

- Run continuity is a disk read: a run parked on a durable wait is continued from
  its run directory without the original in-memory session.
- One supported import path per package: consumers import a package root only.
- Typed authoring and provider neutrality: changing the provider target does not
  change a workflow's steps or branch structure.

## Named replaceable boundaries

### @trailstep/core public namespace

- Ownership: `@trailstep/core` owns the single public name list in `src/index.ts`
  and the `api/<owner>.ts` seams over `internal/**`.
- Dependency and change implications: adding a public capability means adding a
  name plus an owner seam.

### Run store and durable artifacts

- Ownership: core's run-store capability owns the run-directory layout, event
  trail, step artifacts, wait answers and state family.
- Dependency and change implications: no consumer may keep a second authoritative
  run-status store.

## Determinism and durability expectations

- Determinism is bounded to identity and schema, not to reproducible bytes.

## Credible near-term axes of variation

- Provider target: pi, claude, codex or gemini.

## Related decision records

- ARCH-001
- ARCH-006
