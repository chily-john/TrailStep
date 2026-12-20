# Source Coverage Matrix

> Run artifact. It records which sources were read and which rule IDs own an obligation; it is not a capability index or a second home for rule semantics.

- Inventory: scripts/arch-inventory.ts
- Covered: 52
- Unchecked: 62
- Out of scope: 0
- Total cells: 114

| Cell | Status |
| --- | --- |
| `anchor/§1.2` | covered — `viking://resources/trailstep/docs/architecture/codebase-architecture.md#§1.2` |
| `anchor/§11.2 C-4` | covered — `viking://resources/trailstep/docs/architecture/codebase-architecture.md#§11.2 C-4` |
| `anchor/§13` | covered — `viking://resources/trailstep/docs/architecture/codebase-architecture.md#§13` |
| `anchor/§2.2` | covered — `viking://resources/trailstep/docs/architecture/codebase-architecture.md#§2.2` |
| `anchor/§8.1` | covered — `viking://resources/trailstep/docs/architecture/codebase-architecture.md#§8.1` |
| `anchor/§9` | covered — `viking://resources/trailstep/docs/architecture/codebase-architecture.md#§9` |
| `artifact/branches/<id>.json` | covered — `packages/core/src/internal/execution/run-workflow/scheduler/track-state.ts#persistBranch + packages/core/src/internal/run-store/summaries/track-summary.ts; no schemaVersion` |
| `artifact/branches/<id>.state.json` | covered — `packages/core/src/internal/run-store/artifacts/paths.ts#branchStatePath + json-store.ts#readBranchRunState/writeBranchRunState` |
| `artifact/events.jsonl` | covered — `packages/core/src/internal/run-store/artifacts/event-log.ts + packages/core/src/contracts/events/events.types.ts` |
| `artifact/global-state.json` | covered — `packages/core/src/internal/run-store/artifacts/paths.ts#globalStatePath + json-store.ts` |
| `artifact/run.lock` | covered — `packages/core/src/internal/run-store/run-lock/run-lock.ts` |
| `artifact/state.json` | covered — `packages/core/src/internal/run-store/artifacts/paths.ts#runStatePath + json-store.ts` |
| `artifact/steps/<NNNN>/` | covered — `packages/core/src/internal/run-store/artifacts/step-artifacts.ts + packages/core/src/internal/execution/agents/step-agent-files/resolve-step-agent-files.ts + resolveWaitArtifactPaths` |
| `artifact/track.json` | covered — `packages/core/src/internal/execution/run-workflow/scheduler/track-state.ts#persistTrack + packages/core/src/internal/run-store/summaries/track-summary.ts; no schemaVersion` |
| `group/authoring` | covered — `packages/core/src/internal/authoring/authoring.ts + factory/arch/src/arch/manifest.ts#ranks[1]` |
| `group/cli-runtime` | covered — `packages/core/src/internal/providers/cli-runtime/{catalog/catalog.ts,process/process.ts,envelopes/envelopes.ts} + factory/arch/src/arch/manifest.ts#ranks[2]` |
| `group/contracts` | covered — `packages/core/src/contracts/events/events.types.ts + packages/core/src/contracts/evidence/evidence.ts + factory/arch/src/arch/manifest.ts#ranks[0]` |
| `group/deprecations` | covered — `packages/core/src/deprecations/deprecation-manifest.ts + packages/core/src/deprecations/deprecations.ts + factory/arch/src/arch/manifest.ts#unrankedGroups` |
| `group/evidence` | covered — `packages/core/src/internal/evidence/evidence.ts + factory/arch/src/arch/manifest.ts#ranks[3].docGroups + .trailstep/arch/architecture-scorecard.json#metrics.ungrouped` |
| `group/execution` | covered — `packages/core/src/internal/execution/run-workflow/run-workflow.ts + factory/arch/src/arch/manifest.ts#ranks[3]` |
| `group/json` | covered — `packages/core/src/json/json.ts + factory/arch/src/arch/manifest.ts#ranks[0]` |
| `group/manifests` | covered — `packages/core/src/internal/providers/manifests/manifests.ts + factory/arch/src/arch/manifest.ts#ranks[2]` |
| `group/mcp-config` | covered — `packages/core/src/internal/providers/mcp-config/mcp-config.ts + factory/arch/src/arch/manifest.ts#ranks[2]` |
| `group/providers` | covered — `factory/arch/src/arch/manifest.ts#ranks[2].docGroups [providers, run-store]` |
| `group/run-store` | covered — `packages/core/src/internal/run-store/run-store.ts + factory/arch/src/arch/manifest.ts#ranks[2]` |
| `group/targeting` | covered — `packages/core/src/internal/providers/targeting/targeting.ts + factory/arch/src/arch/manifest.ts#ranks[2]` |
| `package/@trailstep/authoring` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/cli` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/core` | covered — `packages/core/src/index.ts + packages/core/package.json` |
| `package/@trailstep/create-flows` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/dashboard` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/factory-arch` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/mcp` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/provider-claude` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/provider-codex` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/provider-gemini` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/provider-pi` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/sub-agents` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `package/@trailstep/trailtest` | unchecked (outside analyzed roots (packages/core/src); unchecked until the gate covers it) |
| `peer/execution↔evidence` | covered — `factory/arch/src/arch/manifest.ts#ranks[3].forbiddenPeers [{from: execution, to: evidence}] + packages/core/src/internal/evidence/evidence.ts; evidence is not a declared group root yet, so the pair has no real group edge to forbid` |
| `peer/providers↔run-store` | covered — `factory/arch/src/arch/manifest.ts#ranks[2].forbiddenPeers [{from: providers, to: run-store}] + .trailstep/arch/architecture-scorecard.json#metrics.crossGroup.upwardPairs` |
| `rule/C-1` | unchecked (no checker implementation (owner: doc)) |
| `rule/C-2` | unchecked (no checker implementation (owner: doc)) |
| `rule/C-3` | unchecked (no checker implementation (owner: doc)) |
| `rule/C-4` | unchecked (no checker implementation (owner: doc)) |
| `rule/C-5` | unchecked (no checker implementation (owner: doc)) |
| `rule/D-1` | unchecked (no checker implementation (owner: doc)) |
| `rule/D-2` | unchecked (no checker implementation (owner: doc)) |
| `rule/D-3` | unchecked (no checker implementation (owner: doc)) |
| `rule/D-4` | unchecked (no checker implementation (owner: doc)) |
| `rule/D-5` | unchecked (no checker implementation (owner: doc)) |
| `rule/G1` | covered — `factory/arch/src/arch/manifest.ts#rules.G1 + .trailstep/arch/architecture-scorecard.json#rules/G1` |
| `rule/G2` | covered — `factory/arch/src/arch/manifest.ts#rules.G2 + .trailstep/arch/architecture-scorecard.json#rules/G2` |
| `rule/G3` | covered — `factory/arch/src/arch/manifest.ts#rules.G3 + .trailstep/arch/architecture-scorecard.json#rules/G3` |
| `rule/G4` | covered — `factory/arch/src/arch/manifest.ts#rules.G4 + .trailstep/arch/architecture-scorecard.json#rules/G4` |
| `rule/G5` | covered — `factory/arch/src/arch/manifest.ts#rules.G5 + .trailstep/arch/architecture-scorecard.json#metrics.folderWidth` |
| `rule/G6` | covered — `biome.json#linter.rules.style.noExcessiveLinesPerFile + factory/arch/src/arch/manifest.ts#rules.G6` |
| `rule/G7` | unchecked (no checker implementation (owner: knip)) |
| `rule/G8` | covered — `factory/arch/src/arch/manifest.ts#rules.G8 + .trailstep/arch/architecture-scorecard.json#rules/G8` |
| `rule/M-1` | unchecked (no checker implementation (owner: doc)) |
| `rule/M-2` | unchecked (no checker implementation (owner: checker)) |
| `rule/M-3` | unchecked (no checker implementation (owner: doc)) |
| `rule/M-4` | unchecked (no checker implementation (owner: doc)) |
| `rule/M-5` | unchecked (no checker implementation (owner: doc)) |
| `rule/M-6` | covered — `factory/arch/src/arch/manifest.ts#rules.M-6 + packages/core/src/ambient-env.ts` |
| `rule/M-7` | unchecked (no checker implementation (owner: checker)) |
| `rule/M-8` | unchecked (no checker implementation (owner: doc)) |
| `rule/N-1` | covered — `factory/arch/src/arch/manifest.ts#rules.N-1 + .trailstep/arch/architecture-scorecard.json#rules/N-1` |
| `rule/N-2` | unchecked (no checker implementation (owner: doc)) |
| `rule/N-3` | unchecked (no checker implementation (owner: doc)) |
| `rule/N-4` | unchecked (no checker implementation (owner: doc)) |
| `rule/N-5` | unchecked (no checker implementation (owner: doc)) |
| `rule/P-1` | unchecked (no checker implementation (owner: doc)) |
| `rule/P-2` | unchecked (no checker implementation (owner: doc)) |
| `rule/P-3` | unchecked (no checker implementation (owner: doc)) |
| `rule/P-4` | unchecked (no checker implementation (owner: doc)) |
| `rule/P-5` | unchecked (no checker implementation (owner: doc)) |
| `rule/P-6` | unchecked (no checker implementation (owner: doc)) |
| `rule/P-7` | unchecked (no checker implementation (owner: doc)) |
| `rule/P-8` | unchecked (no checker implementation (owner: doc)) |
| `rule/P-9` | unchecked (no checker implementation (owner: doc)) |
| `rule/S-1` | unchecked (no checker implementation (owner: doc)) |
| `rule/S-2` | unchecked (no checker implementation (owner: doc)) |
| `rule/S-3` | unchecked (no checker implementation (owner: checker)) |
| `rule/S-4` | unchecked (no checker implementation (owner: doc)) |
| `rule/S-5` | covered — `factory/arch/src/arch/manifest.ts#rules.S-5 + .trailstep/arch/architecture-scorecard.json#rules/S-5` |
| `rule/S-6` | covered — `factory/arch/src/arch/manifest.ts#rules.S-6 + .trailstep/arch/architecture-scorecard.json#rules/S-6` |
| `rule/S-7` | unchecked (no checker implementation (owner: doc)) |
| `rule/S-8` | unchecked (no checker implementation (owner: doc)) |
| `rule/S-9` | covered — `factory/arch/src/arch/manifest.ts#rules.S-9 + .trailstep/arch/architecture-scorecard.json#rules/S-9` |
| `rule/T-1` | covered — `factory/arch/src/arch/manifest.ts#rules.T-1 + .trailstep/arch/architecture-scorecard.json#rules/T-1` |
| `rule/T-2` | covered — `factory/arch/src/arch/manifest.ts#rules.T-2 + .trailstep/arch/architecture-scorecard.json#rules/T-2` |
| `rule/T-3` | unchecked (no checker implementation (owner: doc)) |
| `rule/T-4` | unchecked (no checker implementation (owner: doc)) |
| `rule/T-5` | unchecked (no checker implementation (owner: doc)) |
| `rule/V-1` | unchecked (no checker implementation (owner: doc)) |
| `rule/V-2` | unchecked (no checker implementation (owner: doc)) |
| `rule/V-3` | unchecked (no checker implementation (owner: doc)) |
| `rule/V-4` | covered — `factory/arch/src/arch/manifest.ts#rules.V-4 + .trailstep/arch/architecture-scorecard.json#rules/V-4` |
| `rule/V-5` | unchecked (no checker implementation (owner: doc)) |
| `rule/V-6` | covered — `factory/arch/src/arch/manifest.ts#rules.V-6 + .trailstep/arch/architecture-scorecard.json#rules/V-6` |
| `rule/V-7` | unchecked (no checker implementation (owner: doc)) |
| `rule/V-8` | unchecked (no checker implementation (owner: doc)) |
| `rule/X-1` | unchecked (no checker implementation (owner: doc)) |
| `rule/X-2` | unchecked (no checker implementation (owner: doc)) |
| `rule/X-3` | unchecked (no checker implementation (owner: doc)) |
| `rule/X-4` | unchecked (no checker implementation (owner: doc)) |
| `source/.github/workflows/ci.yml` | covered — `.github/workflows/ci.yml` |
| `source/contracts/events/events.types.ts` | covered — `packages/core/src/contracts/events/events.types.ts` |
| `source/durable-artifacts` | covered — `packages/core/src/internal/run-store/artifacts/{paths,event-log,json-store,step-artifacts}.ts, packages/core/src/internal/run-store/run-lock/run-lock.ts, packages/core/src/internal/run-store/lifecycle/archive.ts` |
| `source/knip.jsonc` | covered — `knip.jsonc` |
| `source/manifest` | covered — `factory/arch/src/arch/manifest.ts + scripts/arch-inventory.ts` |
| `source/package manifests` | covered — `packages/*/package.json` |
| `source/scorecard` | covered — `.trailstep/arch/architecture-scorecard.json` |
