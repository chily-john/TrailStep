/**
 * Provider registrations: the legacy `customProviders` parser and the
 * cross-section reference validator. The parent config owner composes both
 * through this door; the validator reads the agent-mapping types through their
 * own door, never a private sibling.
 */
export { parseCustomProviders } from "./parse-custom-providers.js";
export { validateProviderReferences } from "./validate-provider-references.js";
