// Front door for the built-in steps family: the ambient handles an authored
// workflow calls while it runs (document capture, run/track state, progress
// notification, workflow input). They live on the execution side because each
// reads the active run context or appends run events. `subPrompt` lives with
// the sub-prompts capability it constructs; this door never depends on it.
export { Document, document } from "./document.js";
export { globalState } from "./global-state.js";
export type { NotifyApi, NotifyArtifact } from "./notify.js";
export { notify } from "./notify.js";
export { projectDirectory } from "./project-directory.js";
export { state } from "./state.js";
export type { DeepReadonly, WorkflowInputApi } from "./workflow-input.js";
export { workflow } from "./workflow-input.js";
