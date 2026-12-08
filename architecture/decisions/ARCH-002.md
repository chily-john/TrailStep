# ARCH-002: Separate write and read lanes with one writer per artifact format

> Status: accepted decision record

> Acceptance: accepted at human checkpoint architecture-checkpoint.
> Acceptance notes (provenance only): Accepted after the quality-review revision: provider compatibility is single-homed, the consumer-packages non-goal is restored, guarantee 2 names the review-enforced/outside-analyzed-roots limit, and resolved questions are compact.

- Origin: architect-derived

## Decision

Execution owns writes to run state and step artifacts; evidence owns a read-only projection. Execution must never import evidence, and evidence must never write run artifacts. Each artifact format has one owning writer module, while observation uses the side-effect-free classifier and the evidence lane. Cross-process mutation happens only through explicit control doors such as cancel, answer, resume and archive/restore/pin/delete, never through a reader.

## Rationale

Source assigns a writer to each artifact family and makes the classifier side-effect free, while evidence imports no writer. The run directory is nonetheless an ordinary path and inspect access is resolver policy, so the defensible guarantee is per-format ownership plus a read-only observer lane, not a directory-wide single-writer capability.

## Rejected alternatives

### Give the evidence lane its own writable cache or index inside the run directory.

A second writer would break per-format ownership and make observers mutate the run they observe.

### Enforce read-only access by wrapping runDir.

The path type cannot enforce access across control doors and external tooling; ownership belongs in module boundaries and review.

## Implementation consequences

- A new artifact names its writer, its reader lane, and whether it is hot or versioned before it is added.
- Evidence modules may import run-store readers and contracts, never writers or execution.
- The classifier stays side-effect free so every local surface can call it.

## Migration consequences

- The wait answer is the one artifact whose owning writer is the answer/read surface and whose reader is execution; cancel writes through the event owner (appendEvent), so it does not create a second artifact-format owner.
- MCP watch cursors live outside the run directory, so observation does not write run state.

## Evidence

- packages/core/src/internal/run-store/artifacts/event-log.ts — appendEvent and readRunEvents
- packages/core/src/internal/run-store/artifacts/json-store.ts — atomicWriteJson and state writers
- packages/core/src/internal/execution/run-workflow/scheduler/track-state.ts — persistTrack and persistBranch
- packages/core/src/internal/run-store/summaries/classify-run-state.ts — side-effect-free classifier
- factory/arch/src/arch/manifest.ts — execution/evidence forbidden peer pair
- viking://resources/trailstep/docs/architecture/codebase-architecture.md#§1.2 — churn classes for public versus internal surfaces
- viking://resources/trailstep/docs/architecture/codebase-architecture.md#§8.1 — rank layers and the write-path/read-path separation
- viking://resources/trailstep/docs/architecture/codebase-architecture.md#§9 — exactly one module appends each artifact format (X-1)

## Related guarantees

- A run can be resumed without repeating completed work: resume replays persisted prompt and agent outputs, replays completed parallel branches, and fails closed when a recorded output is missing.
- Every local surface observes one run through core: the CLI, MCP server and dashboard derive status from the core run-state classifier or its summaries. Routing evidence-level queries through the shared evidence read lane rather than a surface-private reader is the target contract; that routing rule is review-enforced today and outside the analyzed roots (ARCH-006).
- The versioned read contract is the RunEvidence projection; the hot run directory is runtime state for the writing CLI version, with no cross-version or byte-stable promise, and restore/listing fail closed.

## Rule references

- G1
- G2
- G3
- G4
- G8
- X-1
