# ARCH-007: Core public surface is compatibility-managed

> Status: accepted decision record

> Acceptance: accepted at human checkpoint architecture-checkpoint.
> Acceptance notes (provenance only): Accepted after the quality-review revision: provider compatibility is single-homed, the consumer-packages non-goal is restored, guarantee 2 names the review-enforced/outside-analyzed-roots limit, and resolved questions are compact.

- Origin: user-product

## Decision

Core's package entry is a curated public surface for the in-repo consumer packages: a name stays exported only when it has a documented low-level role and at least one consumer outside core (C-2), and names without an external consumer are removed through C-4 rather than kept indefinitely. Additive names are cheap; removal is a deliberate compatibility event, not an incidental cleanup. A stable third-party library API is not a product commitment; the consumer-packages non-goal states that.

## Rationale

Core exposes one package entry and an explicit index, so the surface is curated by construction. The product context names C-4 as the removal path for names without a consumer, and the consumer-packages non-goal keeps the supported set to in-repo packages. Without that rule the surface only grows, and the low-level role becomes impossible to state.

## Rejected alternatives

### Freeze every existing export.

It would preserve names with no consumer and make the low-level role impossible to state.

### Remove exports opportunistically.

External consumers exist across CLI, MCP and content packages; removal needs the C-4 path.

## Implementation consequences

- A new export needs a documented role and a consumer; api owner modules and index.ts stay in sync.
- The deprecation manifest is the reporting surface for removals, and doctor consumes it.

## Migration consequences

- Removal follows C-4; additive names do not need a migration.
- Consumer detection remains review-assisted while the delegated unbacked-export rule is unwired; wiring it is an enforcement change, not a charter change.

## Evidence

- packages/core/src/index.ts — explicit package table of contents
- packages/core/src/api/ — owner modules over internal capabilities
- packages/core/src/deprecations/deprecation-manifest.ts — removal reporting surface
- packages/cli/src/internals/commands/doctor/doctor-command.ts — deprecation consumer
- knip.jsonc — delegated unbacked-export configuration
- viking://resources/trailstep/docs/architecture/codebase-architecture.md#§11.2 C-4 — public contraction rule

## Related guarantees

_None recorded._

## Rule references

- C-2
- C-4
