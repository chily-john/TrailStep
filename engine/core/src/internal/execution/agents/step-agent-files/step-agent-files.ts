// Front door for the shared step-agent file-layout family. The per-step file
// layout (prompt, work, repair prompt, captured output, usage, attempts,
// stderr) is used by both the adapter path and the working-agent path, so it
// is owned here rather than inside either one. The resolver stays private.
export {
  resolveStepAgentFiles,
  type WorkingAgentFiles,
} from "./resolve-step-agent-files.js";
