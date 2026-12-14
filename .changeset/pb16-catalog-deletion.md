---
"@trailstep/core": minor
---

Delete the dead `ProviderAdapter`/`ProviderSpec` provider contract and its `cli-runtime/catalog`
door.

**Breaking (pre-1.0) public surface removal.** `@trailstep/core` no longer exports
`ProviderAdapter`, `ProviderSpec`, `ProviderWorkingRequest`, `ProviderWorkingInvocationSpec`,
`ProviderWorkingRepairInvocationSpec`, `ProviderOutputSpec`, `ProviderOutputParsingMetadata`,
`ProviderOutputStyle`, `ProviderPromptInputSpec`, `ProviderPromptFileReferenceStyle`,
`ProviderInteractiveInvocationSpec`, `ProviderInteractiveRequest`,
`ProviderManagedSessionPromptDelivery`, `ProviderModelOverrideSupport` or
`ProviderThinkingOverrideSupport`. They described a core-owned adapter API that no longer exists:
the CLI and the execution runtime consume the serializable `TrailStepProvider*Manifest` shapes
(`TrailStepProviderManifest`, `TrailStepProviderWorkingManifest`,
`TrailStepProviderInteractiveManifest`, `TrailStepProviderModelManifest`,
`TrailStepProviderThinkingManifest`, `TrailStepProviderOutputManifest`,
`TrailStepProviderPromptManifest`, `TrailStepProviderFollowUpManifest`), so every removed name had
zero production consumers. Migration: read the resolved provider manifest
(`config.providers[id].manifest`) and its capability blocks instead of an adapter object, and keep
the adapter-specific argv or answer-repair knowledge in the consumer.

Four live shapes keep their public names and their shapes, with a new home: `ProviderWorkingProcessRequest`,
`ProviderWorkingProcessResult`, `ProviderWorkingRunner` and `ManagedSessionPromptInjectionMode` now
live at rank 0 in `packages/core/src/contracts/process/process.types.ts`;
`ProviderModelDiscoverySpec` and `ProviderModelDiscoveryOutputParser` now live with the provider
manifest family in `packages/core/src/internal/providers/manifests/model-discovery.ts`. No runtime
behaviour changes.
