# ARCH-004: Published architecture is a fixed-name contract

> Status: accepted decision record

> Acceptance: accepted at human checkpoint architecture-checkpoint.
> Acceptance notes (provenance only): Accepted after the quality-review revision: provider compatibility is single-homed, the consumer-packages non-goal is restored, guarantee 2 names the review-enforced/outside-analyzed-roots limit, and resolved questions are compact.

- Origin: architect-derived

## Decision

Because consumers resolve against fixed filenames and the closed ref grammar, a rename, move or grammar change is a cross-workflow break and must change the publisher, resolver and every consumer ref map together. Publish accepted architecture to <project>/architecture/ with that fixed file set and ref grammar; the README marker owns the directory, accepted files are copied verbatim, and publication is deterministic and idempotent. Consumers resolve only declared refs and fail closed on missing, unknown, ambiguous or incomplete context. The set carries no schema version, so compatibility must be argued from those names and the grammar rather than negotiated through a manifest.

## Rationale

The publisher plans the file set and marker, copies accepted artifacts verbatim, refuses a foreign directory, and never deletes files absent from a later plan. The ref resolver has a closed grammar and typed failure codes, and the sole current downstream ref map (FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP) declares six distinct charter refs across its step entries: product purpose, important non-goals, critical product guarantees, named replaceable boundaries, credible near-term axes of variation, and determinism and durability expectations. That makes the filenames plus the grammar the durable interface, with fail-closed consumption rather than version negotiation.

## Rejected alternatives

### Add a version manifest to architecture/.

No consumer negotiates a version; the fixed names and ref grammar are the interface, and an unused version field would be a marker without a gate.

### Let consumers read arbitrary files from architecture/.

It would couple every workflow to the whole set and bypass fail-closed ref resolution.

### Publish on every draft.

Publication is an accepted-run effect after the human checkpoint; publishing drafts would overwrite a human-owned decision surface.

## Implementation consequences

- Add a file or ref family only with publisher, resolver and consumer ref-map changes in the same change.
- Keep decision files verbatim copies keyed by id; never rewrite accepted content during publication.
- Refuse to overwrite a README without the marker or any pre-existing planned target path; allow first publication into a new or empty architecture/ directory; keep accepted run artifacts on conflict.

## Migration consequences

- Renaming or moving a published file is a breaking change for every declared ref.
- Publication never deletes files absent from a later plan, so removals need an explicit decision.

## Evidence

- packages/create-flows/src/architecture-charter/approval/publish.ts — planned file set, marker, conflict checks and idempotent writes
- packages/create-flows/src/shared/architecture-context/refs.ts — charter#/decision//named-file grammar
- packages/create-flows/src/shared/architecture-context/load.ts — README sentinel and declared-ref reads
- packages/create-flows/src/shared/architecture-context/resolve.ts — unknown and ambiguous ref failures
- packages/create-flows/src/shared/architecture-context/feature-implementation-refs.ts — sole downstream ref map; six distinct charter refs across its step entries
- viking://resources/trailstep/docs/architecture/architecture-charter-workflow-orchestration.md#§5.1 — published layout and failure contract

## Related guarantees

- Architecture publishing is a fixed-name, provenance-marked contract: consumers resolve only declared refs and fail closed when the set is missing, incomplete, unknown or ambiguous.
