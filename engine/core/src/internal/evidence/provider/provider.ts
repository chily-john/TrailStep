// Front door for the provider evidence adapter: the provider-neutral
// invocation helper and its ephemeral registry.
export {
  createProviderEvidenceRegistry,
  type InvokeProviderEvidenceAdapterOptions,
  invokeProviderEvidenceAdapter,
} from "./invoke-provider-evidence-adapter.js";
