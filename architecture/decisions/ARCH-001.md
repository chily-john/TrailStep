# ARCH-001: Versioned evidence boundary and hot-run durability

> Status: accepted decision record

> Acceptance: accepted at human checkpoint architecture-checkpoint.
> Acceptance notes (provenance only): Accepted after the quality-review revision: provider compatibility is single-homed, the consumer-packages non-goal is restored, guarantee 2 names the review-enforced/outside-analyzed-roots limit, and resolved questions are compact.

- Origin: user-product

## Decision

Treat the derived RunEvidence projection as the versioned read contract and the run directory as hot runtime state. A hot run directory is readable by the CLI version that wrote it; the durable compatibility promise covers the RunEvidence projection and the published architecture set; restore and listing fail closed rather than trusting a malformed or foreign artifact. Do not promise byte-stable historical run artifacts or a cross-version reader for hot state.

## Rationale

The product context narrows durability to the evidence projection and the published architecture set while calling a hot run directory runtime state; this is a deliberate boundary, not an observation that the code happens to lack fields. Source confirms that RunEvidence dispatches on kind and version and rejects unsupported versions, while state.json, track.json and branch files have no version gate. That keeps the compatibility promise where the product can enforce it. The §9 data-outlives-code principle covers both durable surfaces: the X-2/X-3 version-and-upgrade obligations apply to the RunEvidence projection, the versioned payload, while the published architecture set's compatibility contract is its fixed filenames and ref grammar (ARCH-004). Hot run artifacts are explicitly outside those obligations rather than silently exempt.

## Rejected alternatives

### Version every file in the run directory.

A schema version on hot state would imply a cross-version reader and a migration path the runtime does not provide, and it would slow the write path.

### Treat the whole run directory as durable with no versioned projection.

Consumers would depend on internal hot files, making every write-shape change a compatibility break.

## Implementation consequences

- Evidence changes bump the RunEvidence schemaVersion or projectorRevision, never a hot artifact field.
- Restore and run listing fail closed on malformed or foreign artifacts instead of synthesizing state.
- New hot fields stay additive within the writing CLI version; they do not create a compatibility promise.

## Migration consequences

- No run-artifact migration path is introduced; an unsupported evidence version returns unsupported-version.
- The published architecture set is a separate fixed-name contract, not part of run-evidence versioning.

## Evidence

- packages/core/src/contracts/evidence/evidence.types.ts — RunEvidence kind, schemaVersion 1 and projectorRevision
- packages/core/src/contracts/evidence/evidence.schema.ts — parseRunEvidence dispatches on kind/version and rejects unsupported versions
- packages/core/src/internal/run-store/artifacts/json-store.ts — unversioned hot state and atomic writes
- packages/core/src/internal/execution/run-workflow/scheduler/scheduler.types.ts — track and branch state have no version field
- packages/core/src/internal/run-store/lifecycle/archive.ts — archive manifest and restore behavior
- viking://resources/trailstep/docs/architecture/codebase-architecture.md#§9 — data-outlives-code principle; the X-2/X-3 version/upgrade obligations apply to the RunEvidence projection, the published set's contract is its fixed filenames and ref grammar (ARCH-004), and hot run artifacts are outside those obligations

## Related guarantees

- A run can be resumed without repeating completed work: resume replays persisted prompt and agent outputs, replays completed parallel branches, and fails closed when a recorded output is missing.
- The versioned read contract is the RunEvidence projection; the hot run directory is runtime state for the writing CLI version, with no cross-version or byte-stable promise, and restore/listing fail closed.
