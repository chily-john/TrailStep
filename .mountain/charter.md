# TrailStep — Accepted Architecture Charter

> Status: accepted as the working architecture. Acceptance does not claim the human originated every decision, and open questions remain unresolved unless separately answered.

> Acceptance: accepted at human checkpoint architecture-checkpoint.
> Acceptance notes (provenance only): Accepted after the quality-review revision: provider compatibility is single-homed, the consumer-packages non-goal is restored, guarantee 2 names the review-enforced/outside-analyzed-roots limit, and resolved questions are compact.

## Product purpose

TrailStep is a local-first, TypeScript-first workflow harness for developers who author durable workflows for AI coding agents and run them locally. A workflow is a continuation graph built from defineWorkflow, step, done and parallel; the runtime persists each run under .trailstep/runs, and the CLI, dashboard and MCP server are read surfaces over that run. Inference from the package shape: the intended product is a thin, stable core with replaceable providers, content workflows and local surfaces above it, not a hosted orchestration service.

## Important non-goals

- No hosted multi-tenant service.
- No non-TypeScript authoring surface.
- No remote run store.
- No byte-stable historical run artifacts.
- No third-party consumer packages: the CLI, MCP server, dashboard and content packages in this repository are the supported consumers of @trailstep/core; its public names are curated for them under C-2/C-4, not maintained as a supported external library API.

## Critical product guarantees

- A run can be resumed without repeating completed work: resume replays persisted prompt and agent outputs, replays completed parallel branches, and fails closed when a recorded output is missing.
- Every local surface observes one run through core: the CLI, MCP server and dashboard derive status from the core run-state classifier or its summaries. Routing evidence-level queries through the shared evidence read lane rather than a surface-private reader is the target contract; that routing rule is review-enforced today and outside the analyzed roots (ARCH-006).
- The versioned read contract is the RunEvidence projection; the hot run directory is runtime state for the writing CLI version, with no cross-version or byte-stable promise, and restore/listing fail closed.
- Architecture publishing is a fixed-name, provenance-marked contract: consumers resolve only declared refs and fail closed when the set is missing, incomplete, unknown or ambiguous.
- Provider support grows additively under ARCH-003: a provider that stays inside the existing manifest vocabulary at schemaVersion 1 needs no core change, and the compatibility boundary for any other capability change is stated once in ARCH-003.

## Named replaceable boundaries

### Authoring model

- Ownership: The authoring layer owns defineWorkflow, step, done, parallel and the workflow graph, plus the author-facing types re-exported by @trailstep/authoring. The execution side owns the ambient document, state, globalState, notify, workflow and projectDirectory handles because each reads the active run or emits events.
- Dependency and change implications: Content workflows and @trailstep/authoring depend on this layer; it must not depend on the engine. A change to the graph or ambient contract reaches every authored workflow and is a compatibility event, not a local refactor.
- Related decisions: ARCH-005
- Manifest groups: authoring

### Continuation runtime

- Ownership: Execution owns the write path: run initialization, scheduler and track state, step and agent invocation, waits, resume/replay and retry. It writes events, state, track, step artifacts and wait requests, and it reads the authoring graph and run-store primitives.
- Dependency and change implications: Execution may import authoring and run-store but never evidence; evidence never imports execution. A resume or step-artifact change is a durability event, and a new write target needs a named owner before it is added.
- Related decisions: ARCH-001, ARCH-002
- Manifest groups: execution

### Run store and run identity

- Ownership: Run store owns the run directory layout, event/state/lock/step/wait primitives, run identity and runs-root resolution, the side-effect-free classifier and storage lifecycle. The execution scheduler owns the track and branch writers.
- Dependency and change implications: Execution and local surfaces depend on run-store; evidence reads run-store artifacts. Run-store must not import execution or evidence, and the control doors (cancel, answer, resume, archive/restore/pin/delete) are its explicit mutation seam.
- Related decisions: ARCH-001, ARCH-002
- Manifest groups: run-store

### Evidence read lane

- Ownership: Evidence owns the derived RunEvidence projection, allowlist redaction, list/inspect/retrieve/source-link queries, archive discovery and provider evidence invocation. It reads run-store artifacts and archive manifests without writing them.
- Dependency and change implications: Evidence may import contracts and run-store readers, never writers or execution. The evidence lane is the target read model for run observation: surfaces today consume the classifier and summaries, and moving evidence queries onto this lane rather than a surface-private reader is the intended contract. Execution must not import evidence, so the read path cannot influence the write path. That surface-routing rule and the execution↮evidence separation are review-enforced outside the analyzed roots, and the evidence group is not a declared group root yet, so ARCH-006's verdict does not measure them.
- Related decisions: ARCH-001, ARCH-002
- Manifest groups: evidence

### Provider capability seam

- Ownership: A provider package exports a named ESM trailstepProvider whose required member is a serializable schemaVersion-1 manifest; core owns manifest parsing, registration, targeting, the provider CLI runtime and MCP config. A provider may also export a presence-only hooks record and a separately versioned evidence adapter beside the manifest.
- Dependency and change implications: Provider packages are leaves over core contracts and never import run-store or execution; the providers↮run-store pair is a declared boundary. Compatibility and the cost of a provider capability change are governed by ARCH-003.
- Related decisions: ARCH-003, ARCH-005
- Manifest groups: providers, manifests, targeting, cli-runtime, mcp-config

### Core contract and public surface

- Ownership: Rank-0 contracts and json primitives own shared types and JSON behavior; api owner modules define the public surface, index.ts is the single documented package entry, and deprecations is the policy leaf for removals. @trailstep/core has no workspace dependencies, and external packages consume only its '.' entry.
- Dependency and change implications: Every higher group may import rank-0 primitives; nothing under internal/ may import upward into api/. The public surface is compatibility-managed: additive names are cheap, removals follow C-4, and an unconsumed name is not kept as speculative API. The supported consumers are the in-repo consumer packages; a stable third-party library API is a non-goal (ARCH-007).
- Related decisions: ARCH-005, ARCH-006, ARCH-007
- Manifest groups: contracts, json, deprecations

### Published architecture set

- Ownership: Changing a published filename or the ref grammar is a cross-workflow breaking change: the publisher, the resolver and every consumer ref map must change together. The architecture-charter acceptance path owns <project>/architecture/ and writes the marker README, charter, open questions, optional coverage/unchecked/advisories and per-decision files after human acceptance; downstream workflows own their declared ref maps, not the files.
- Dependency and change implications: Consumers such as feature-implementation via load-architecture-context depend on the fixed filenames and closed grammar, not on the whole directory, and fail closed when the set is missing, unknown, ambiguous or incomplete; publication is deterministic and idempotent and never prunes files.
- Related decisions: ARCH-001, ARCH-004

### Local surfaces

- Ownership: A surface change is local to its owning package: a new CLI command is a command folder plus one registry entry, a new MCP tool is an MCP server table entry, and a new workflow needs no surface edit because workflows are discoverable through CLI/MCP discovery with no per-workflow generated tools or JSON. The CLI command registry and command folders, the MCP server's seven static tools (thin CLI wrappers over the machine contract, including `trst_list_runs` over `trailstep ps --json`; startup only prunes legacy TrailStep-owned tool JSON), and the dashboard are adapters over core run-store and the classifier; evidence-level queries are intended to use the evidence read lane. Each owns its own presentation and registration.
- Dependency and change implications: Surfaces depend on core; core does not depend on them, and the dashboard remains a read surface over the same run state. These packages are outside the packages/core/src analyzed tree, so their shape and the evidence-routing rule are review-enforced rather than manifest-checked (ARCH-006).
- Related decisions: ARCH-005

## Determinism and durability expectations

- Authoring is declarative and resume derives progress from persisted step outputs; the RunEvidence derivation is stable for the same artifacts and observation time, with observedAt recording the observation, and publication of the architecture set is deterministic and idempotent with no timestamps.
- The hot run directory (events.jsonl, state.json, global-state.json, branches/<id>.state.json, branches/<id>.json, track.json, run.lock, steps/<NNNN>/ and waits/<id>/) is runtime state: readable by the writing CLI version, not byte-stable, and without a run-artifact migration path.
- events.jsonl is append-only and tolerant of torn or non-event lines; the evidence reader is bounded and allowlisted; restore and listing fail closed rather than trusting malformed archives.
- The durable compatibility promise is carried by the RunEvidence projection (kind, schemaVersion and projectorRevision) and by the published architecture set's fixed filenames and ref grammar; neither promises that hot files keep their shape.

## Credible near-term axes of variation

- Provider implementations: each provider is a package that exports a schemaVersion-1 manifest; adding a provider inside the existing vocabulary needs no core change, and the compatibility rule is ARCH-003.
- Content workflows: workflow packages advertise their workflows through package metadata and scope config, and shared concepts appear only when a second workflow needs them.
- Local surfaces: CLI commands register in the CLI package's command registry and the MCP server exposes seven static `trst_*` tools in its server table over the CLI machine contract (including `trst_list_runs`, a thin wrapper over `trailstep ps --json`); workflows are discoverable via CLI/MCP discovery, with no per-workflow generated tools or JSON.
- Storage retention: archive/restore, pin/unpin and delete are policy operations over the same run store.
- Published architecture consumers: more workflow steps can declare refs, but only through the existing charter#/decision//named-file grammar.

## Future expansion

### Likely churn

- Inference: provider capability packages will change most often; each is a small manifest leaf, and compatibility for a capability change is governed by ARCH-003.
  - Evidence: `packages/provider-pi/src/index.ts`
  - Evidence: `packages/core/src/contracts/agents/provider-manifest.types.ts`
- Inference: the event union and hot run-state shapes will keep growing as step, wait, agent, parallel and interactive states are added; growth is cheap only within the writing CLI version.
  - Evidence: `packages/core/src/contracts/events/events.types.ts`
  - Evidence: `packages/core/src/internal/run-store/artifacts/json-store.ts`
- Inference: the published architecture set and its ref grammar will grow as more workflow steps consume it; feature-implementation already declares six distinct charter refs across its step map.
  - Evidence: `packages/create-flows/src/shared/architecture-context/feature-implementation-refs.ts`
  - Evidence: `packages/create-flows/src/shared/architecture-context/refs.ts`
- Inference: content packages will add workflows and shared concepts; shared/ is the established cross-workflow reuse point rather than a core extension.
  - Evidence: `packages/create-flows/src/index.ts`
  - Evidence: `packages/sub-agents/src/index.ts`
- Inference: CLI commands and MCP tools will change by source registry: a command is one folder plus one registry line, and a new MCP tool is one server table entry; workflows need no surface edit because discovery is dynamic.
  - Evidence: `engine/cli/src/internal/command-contract/command-catalog.ts`
  - Evidence: `engine/mcp/src/tools/tool_definitions.ts`

### Clear extension points

- Provider package seam: export trailstepProvider and fill the optional manifest fields the vocabulary already declares; hooks are presence-only and an optional V1 evidence adapter sits beside the manifest. Compatibility is ARCH-003.
  - Evidence: `packages/core/src/contracts/agents/provider-manifest.types.ts`
  - Evidence: `packages/provider-pi/src/index.ts`
  - Evidence: `packages/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-output.ts`
  - Evidence: `packages/cli/src/internals/providers/provider-evidence-loader.ts`
- Authoring seam: defineWorkflow plus step/done/parallel and the ambient document/state/globalState/notify/workflow/projectDirectory handles are the surface an authored workflow composes.
  - Evidence: `packages/core/src/internal/authoring/authoring.ts`
  - Evidence: `packages/core/src/internal/execution/built-in-steps/built-in-steps.ts`
- Evidence seam: list/inspect/retrieve/source-link queries plus the provider evidence registry form a bounded read-model extension point that does not write run state.
  - Evidence: `packages/core/src/internal/evidence/evidence.ts`
  - Evidence: `packages/core/src/internal/evidence/provider/provider.ts`
- Surface seam: the CLI command registry and the MCP server's seven static tool table are the extension points for a new command or tool, while core stays untouched (workflows are discovered dynamically, not generated into the MCP surface).
  - Evidence: `engine/cli/src/internal/command-contract/command-catalog.ts`
  - Evidence: `engine/mcp/src/tools/tool_definitions.ts`
- Published-architecture seam: downstream steps declare refs and receive only the resolved charter, decision or named-file content they need.
  - Evidence: `packages/create-flows/src/shared/architecture-context/feature-implementation-refs.ts`
  - Evidence: `packages/create-flows/src/shared/architecture-context/load.ts`

### Expansion risks

- Inference: unversioned hot state makes cross-version reads unsafe; only the evidence envelope and the lock gate a version, the archive manifest writes one without gating it, and events carry v0 without a reader gate, so a reader from another CLI version can misread hot files.
  - Evidence: `packages/core/src/internal/run-store/artifacts/json-store.ts`
  - Evidence: `packages/core/src/internal/execution/run-workflow/scheduler/track-state.ts`
- Inference: making evidence a real group root would let the checker measure the execution-to-evidence separation, but it would also change what a core verdict covers; until that expansion, the separation relies on module discipline and review.
  - Evidence: `factory/arch/src/arch/manifest.ts`
  - Evidence: `.trailstep/arch/architecture-scorecard.json`
- Inference: a core-only checker can let shape growth in cli, mcp, create-flows, providers, dashboard or factory-arch outrun enforcement; a core verdict is not a whole-repo verdict.
  - Evidence: `factory/arch/src/arch/manifest.ts`
  - Evidence: `.github/workflows/ci.yml`
- Inference: the published architecture set has a provenance marker but no schema version, while consumers fail closed; file-layout or ref-grammar drift becomes a cross-workflow failure.
  - Evidence: `packages/create-flows/src/architecture-charter/approval/publish.ts`
  - Evidence: `packages/create-flows/src/shared/architecture-context/load.ts`
- Inference: provider manifest tolerance and the legacy custom-provider path can hide a malformed new capability; unknown hygiene keys are ignored and legacy fields remain accepted.
  - Evidence: `packages/core/src/internal/providers/manifests/manifest.parse.ts`
  - Evidence: `packages/core/src/internal/providers/manifests/manifest.legacy.ts`
- Inference: archived-run evidence is partial until archive payload reads land; the projection covers manifests but not decompressed payloads, so archived runs can look thinner than live ones.
  - Evidence: `packages/core/src/internal/evidence/archive/archive.ts`
  - Evidence: `packages/core/src/internal/evidence/evidence.ts`

## Related decision records

- ARCH-001
- ARCH-002
- ARCH-003
- ARCH-004
- ARCH-005
- ARCH-006
- ARCH-007
