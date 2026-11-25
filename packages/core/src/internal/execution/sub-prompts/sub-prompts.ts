// Front door for the sub-prompts family: dispatch, the authoring-facing
// `subPrompt` factory, artifact paths, fingerprints, replay lookup, and the
// sub-prompt failure constructors.

export {
  findCompletedSubPromptEvent,
  fingerprintSubPrompt,
  stableJsonStringify,
} from "./replay/replay.js";
export { resolveMaxSubPrompts, runSubPrompt } from "./run-sub-prompt.js";
export { subPrompt } from "./sub-prompt.js";
export {
  resolveSubPromptAgentFiles,
  resolveSubPromptArtifactPaths,
} from "./sub-prompt-artifacts.js";
export {
  emitSubPromptFailed,
  maxSubPromptsGuardError,
  subPromptFailureError,
  throwMissingSubPromptAgentConfig,
} from "./sub-prompt-failures.js";
