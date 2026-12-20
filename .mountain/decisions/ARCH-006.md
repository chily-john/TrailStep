# ARCH-006: Manifest-owned mechanical rules and a core-scoped verdict

> Status: accepted decision record

> Acceptance: accepted at human checkpoint architecture-checkpoint.
> Acceptance notes (provenance only): Accepted after the quality-review revision: provider compatibility is single-homed, the consumer-packages non-goal is restored, guarantee 2 names the review-enforced/outside-analyzed-roots limit, and resolved questions are compact.

- Origin: architect-derived

## Decision

Mechanical architecture obligations are the checker manifest's rule ids; the charter cites ids and does not restate their semantics. The enforceable verdict is the analyzed packages/core/src tree under the manifest's rules, not a claim that every file is grouped or every rule is wired. Packages outside that root, report rules whose blocking force lives elsewhere, review-only rules, and delegated tools are outside the architecture checker's blocking verdict until deliberately changed. The evidence-lane routing guarantee is review-enforced, not checked: the surfaces are outside the analyzed root and the evidence group is not a declared group root, so the execution-to-evidence separation is not mechanically measured. Every other package is unchecked by this checker.

## Rationale

The manifest declares rules, severities and ranks, and the checker's core tsconfig defines the analyzed root; CI separates the changed-file gate and full-tree check from scorecard telemetry. Rule semantics already have a home; duplicating thresholds or severity tables in the charter would create a second source that drifts. A core-scoped verdict is the only claim the checker can support.

## Rejected alternatives

### Claim a whole-repo architecture verdict.

The checker analyzes packages/core/src; other packages and workspace shape are covered by separate guards at most.

### Duplicate rule prose in the charter.

Two sources would drift; ids keep semantics in the manifest and docs.

### Turn every rule strict immediately.

Some rules are review-owned or delegated; promoting them without implementation would fake enforcement.

## Implementation consequences

- Cite rule ids in decisions; change severity or scope in the manifest and CI, not in prose.
- A boundary may name manifest groups so the coverage denominator is explicit.
- A core verdict is reported as core-scoped, never as a repository-wide claim.
- Size, folder-shape, ambient-parameter, naming and test-locality obligations are cited by id here; their thresholds and owners stay with the manifest, Biome or the doc that owns them.
- A delegated rule is unchecked because its tool is not wired, not because no checker exists; G7 is delegated to knip, which is configured but not wired (no package script or CI step), so a core verdict does not include it.

## Migration consequences

- Widening the analyzed root or promoting a rule is a manifest and CI change with its own migration.
- A rule that becomes strict must have an implementation before the charter can rely on it.

## Evidence

- factory/arch/src/arch/manifest.ts — rules, severities and ranks
- packages/core/tsconfig.json — include: src/**/*.ts defines the analyzed root
- factory/arch/src/arch/rules/run-rules.ts — strict, metric, Biome-owned and review rule sets
- .github/workflows/ci.yml — changed gate, full-tree check and scorecard telemetry
- package.json — arch:check, verify and verify:quick wiring
- knip.jsonc — delegated unbacked-export check with no package script
- .trailstep/arch/architecture-scorecard.json — generated report-only scorecard and ungrouped metrics
- viking://resources/trailstep/docs/architecture/codebase-architecture.md#§2.2 — scorecard and re-measurement
- viking://resources/trailstep/docs/architecture/codebase-architecture.md#§13 — current enforcement and migration gates

## Related guarantees

- Every local surface observes one run through core: the CLI, MCP server and dashboard derive status from the core run-state classifier or its summaries. Routing evidence-level queries through the shared evidence read lane rather than a surface-private reader is the target contract; that routing rule is review-enforced today and outside the analyzed roots (ARCH-006).

## Rule references

- G5
- G6
- M-6
- N-1
- S-9
- T-1
- T-2
- V-4
