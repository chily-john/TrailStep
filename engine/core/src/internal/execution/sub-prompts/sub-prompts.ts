// Front door for the sub-prompts family: the authoring-facing `subPrompt`
// factory. The dispatch, replay, artifact-path and failure modules are
// family-private; their importers name the owning sibling directly.

export { subPrompt } from "./sub-prompt.js";
