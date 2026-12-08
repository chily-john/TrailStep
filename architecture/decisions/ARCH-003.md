# ARCH-003: Provider capability is additive package data

> Status: accepted decision record

> Acceptance: accepted at human checkpoint architecture-checkpoint.
> Acceptance notes (provenance only): Accepted after the quality-review revision: provider compatibility is single-homed, the consumer-packages non-goal is restored, guarantee 2 names the review-enforced/outside-analyzed-roots limit, and resolved questions are compact.

- Origin: user-product

## Decision

Provider support is a package-local, additive seam. A provider package exports a named ESM trailstepProvider whose required member is a serializable schemaVersion-1 manifest. Optional members sit beside the manifest: a package hooks record is opaque presence-only metadata with no version field and is never invoked, and an executable evidence adapter is ProviderEvidenceAdapterV1 (schemaVersion 1) that the opt-in loader can load but no productive command currently invokes. The manifest's own hooks record is copied opaquely, and only manifest.hooks.extractOutput is read, to enable generic JSON-object extraction. Inside the manifest, unknown keys are ignored and dropped from the parsed manifest. Compatibility is directional: a newly supported optional field is additive for old manifests and old readers — old manifests still parse and old readers drop it — while consuming it is a core parser change plus a provider-package change. A capability outside the parser's closed vocabulary is not package-only: a new value in a validated union — a new output style, prompt kind or thinking level — is rejected by older core readers and needs at least the core parser and the provider package, plus whichever execution handler consumes that value; a new hygiene dimension is ignored by old readers like an unknown key but still needs the core parser to consume it. A new required field, which older manifests cannot supply, or a manifest schemaVersion change is breaking. The legacy custom-provider parser stays an input adapter, not a second target model.

## Rationale

The manifest contract and parser are explicit: required fields are fixed by the schemaVersion-1 parser, unknown keys are dropped, and only schemaVersion 1 is accepted. Hooks are not a runtime extension point today: the package hooks record has no version field, is never invoked and is reported only by presence; the manifest hooks record is copied opaquely and only manifest.hooks.extractOutput is read. The evidence adapter has its own version but is reachable only through the opt-in loader, which no productive command calls. The compatibility direction and its consequences are the decision above; this record is their single home.

## Rejected alternatives

### Put provider implementations behind a core registry.

It would couple core to provider code and make each provider addition a core release.

### Add new provider capability as required manifest fields.

Older manifests would fail parsing; the additive promise only holds for optional fields inside the existing vocabulary.

### Embed executable evidence code in the manifest.

The manifest stays serializable; executable adapters need their own version axis.

## Implementation consequences

- Keep this record as the single statement of provider compatibility; other sections cite ARCH-003 instead of restating the rule.
- Use the optional fields the vocabulary already declares; a change outside that additive path follows the decision above.
- Drop unknown keys when rebuilding the manifest so typos do not become accidental contracts.
- Keep package hooks as presence-only metadata; only manifest.hooks.extractOutput is read. Keep executable evidence adapters outside the manifest under ProviderEvidenceAdapterV1, and wire the loader into a command before claiming it as a capability.

## Migration consequences

- A future required field, capability family or schemaVersion 2 needs an explicit migration path for existing manifests.
- Legacy custom providers remain accepted through the legacy parser until that config surface is retired.

## Evidence

- packages/core/src/contracts/agents/provider-manifest.types.ts — TrailStepProviderManifest, package definition and opaque hooks record
- packages/core/src/internal/providers/manifests/manifest.parse.ts — required and optional fields, closed capability vocabulary, unknown-key handling, schemaVersion gate
- packages/core/src/internal/providers/manifests/manifest.legacy.ts — legacy custom-provider parser
- packages/core/src/contracts/evidence/provider-evidence-adapter.types.ts — ProviderEvidenceAdapterV1 (schemaVersion 1)
- packages/provider-pi/src/index.ts — manifest plus hooks and evidence exports
- packages/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-output.ts — the only read hook, manifest.hooks.extractOutput
- packages/cli/src/internals/providers/provider-evidence-loader.ts — opt-in loader with no productive caller

## Related guarantees

- Provider support grows additively under ARCH-003: a provider that stays inside the existing manifest vocabulary at schemaVersion 1 needs no core change, and the compatibility boundary for any other capability change is stated once in ARCH-003.
