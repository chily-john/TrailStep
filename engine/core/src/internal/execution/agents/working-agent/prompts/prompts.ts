// Front door for the working-agent prompts family: the single-shot working
// prompt and the two-phase work/format prompts. Outside importers use this
// module; the builders stay private to the family.
export { buildFormatPrompt, buildWorkPrompt } from "./build-two-phase-prompts.js";
export { buildWorkingAgentPrompt } from "./build-working-agent-prompt.js";
