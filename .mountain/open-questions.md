# Accepted Open Questions and Assumptions

> Status: accepted as an artifact. Open questions remain unresolved unless separately answered.

> Acceptance: accepted at human checkpoint architecture-checkpoint.
> Acceptance notes (provenance only): Accepted after the quality-review revision: provider compatibility is single-homed, the consumer-packages non-goal is restored, guarantee 2 names the review-enforced/outside-analyzed-roots limit, and resolved questions are compact.

## Questions and assumptions

### ARCH-Q-001 — Which durable run artifacts carry an explicit schema version or a fixture-backed reader tolerance, and which are hot state promised only to the CLI version that wrote them?

- Kind: question
- Blocking: no
- Consequence: The durability guarantee must name the versioned boundary, or 'durable' overclaims unversioned hot state.
- Related decisions: ARCH-001, ARCH-002
- Answerability: evidence
- Resolution: The versioned read contract is the RunEvidence projection; the run directory is hot state for the writing CLI version, with no cross-version or byte-stable promise and fail-closed restore/listing (ARCH-001).
- Resolution basis: evidence

### ARCH-Q-002 — What exact files, provenance marker, ref grammar and failure behavior define the published <project>/architecture set that downstream workflows consume?

- Kind: question
- Blocking: no
- Consequence: Published filenames and refs are the durable interface, so layout or ref-grammar drift is a cross-workflow break.
- Related decisions: ARCH-004
- Answerability: evidence
- Resolution: The published set is <project>/architecture/ with fixed filenames, a marker README, a closed ref grammar, fail-closed consumption and deterministic idempotent publication; it carries no schema version (ARCH-004).
- Resolution basis: evidence

### ARCH-Q-003 — Which provider manifest fields are required versus optional, how are unknown and legacy keys handled, and what can a provider package supply beside the serializable manifest?

- Kind: question
- Blocking: no
- Consequence: The optional-field and adapter rules set the cost of adding a provider and the additive-compatibility promise.
- Related decisions: ARCH-003
- Answerability: evidence
- Resolution: A provider package supplies a serializable schemaVersion-1 manifest plus optional presence-only hooks and a separately versioned V1 evidence adapter; compatibility is governed by ARCH-003.
- Resolution basis: evidence

### ARCH-Q-004 — Which module writes each durable run artifact, which modules read it, and can any reader of the run directory also write it?

- Kind: question
- Blocking: no
- Consequence: A single-writer claim needs a named owner per artifact format and a stated execution/evidence boundary.
- Related decisions: ARCH-001, ARCH-002
- Answerability: evidence
- Resolution: Each run-artifact format has one owning writer module and observation is a read-only lane; ownership is per format, not an enforced directory-wide read-only capability (ARCH-002).
- Resolution basis: evidence

### ARCH-Q-005 — Which architecture rules are mechanically checked, on which analyzed roots, with what severities, and which rules are delegated or left to review?

- Kind: question
- Blocking: no
- Consequence: The charter must state a scope-honest enforcement verdict, or a green core scorecard reads as whole-repo.
- Related decisions: ARCH-006
- Answerability: evidence
- Resolution: The enforceable verdict is packages/core/src under the manifest's strict rules; everything outside that root, the report/review/delegated rules and the unwired knip rule remain unchecked or review-enforced (ARCH-006).
- Resolution basis: evidence

### ARCH-Q-006 — How do CLI commands, workflow packages, content workflows and MCP tools extend the product without changing core, and which registry carries each extension?

- Kind: question
- Blocking: no
- Consequence: Surface and content growth are the expected expansion paths, so these seams define the variation axes.
- Related decisions: ARCH-005
- Answerability: evidence
- Resolution: Core has no extension registry: CLI commands are a source registry in the CLI package, the MCP server exposes seven static tools in its server table as a thin CLI wrapper (including `trst_list_runs` over `trailstep ps --json`; no per-workflow generated tools or JSON), and workflows register through manifests and scope config and are discoverable via CLI/MCP discovery (ARCH-005).
- Resolution basis: evidence

### ARCH-Q-007 — Which failure codes and recovery routes are externally visible behavior for resume, replay, run-lock contention, run identity and architecture-context loading?

- Kind: question
- Blocking: no
- Consequence: Failure codes are branched on by the CLI and MCP; the charter's recovery guarantee and the scope of a compatibility break depend on which codes are public behavior.
- Related decisions: ARCH-001, ARCH-002, ARCH-004
- Answerability: evidence
- Evidence: packages/core/src/contracts/failures/failures.ts, packages/core/src/internal/execution/run-workflow/run-workflow.ts, packages/core/src/internal/execution/resume/replay-completed-steps/replay-completed-steps.ts, packages/core/src/internal/run-store/run-identifier.ts, packages/create-flows/src/shared/architecture-context/load.ts

### ARCH-Q-008 — What extraction criteria and constraints apply to the open @trailstep/evidence and @trailstep/run-store package candidates?

- Kind: question
- Blocking: no
- Consequence: The answer changes the package graph and the meaning of the write/read separation; it is a future decision, not a current defect.
- Related decisions: ARCH-002, ARCH-006
- Answerability: evidence
- Evidence: viking://resources/trailstep/docs/architecture/codebase-architecture.md, packages/core/src/internal/evidence/evidence.ts, packages/core/src/internal/run-store/run-store.ts, packages/core/src/index.ts, packages/cli/package.json, packages/mcp/package.json
