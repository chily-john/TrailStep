/**
 * Public surface of the generated artifacts.
 *
 * Both outputs are derived from the manifest: the agent skill and the
 * mechanical-rule prompt snippet. The writers and their path contracts live
 * here so the CLI imports one door instead of two implementation files.
 */

export {
  PROMPT_ARTIFACT_PATH,
  promptArtifactPath,
  readCommittedPrompt,
  renderPrompt,
  writePrompt,
} from "./prompt.js";
export {
  PROJECT_ARCHITECTURE_GUIDANCE,
  type ProjectArchitectureGuidance,
  readCommittedSkill,
  renderSkill,
  SKILL_ARTIFACT_PATH,
  skillArtifactPath,
  writeSkill,
} from "./skill.js";
