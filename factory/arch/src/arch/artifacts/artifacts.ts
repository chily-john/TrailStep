/**
 * Public surface of the generated artifacts.
 *
 * Both outputs are derived from the manifest: the agent skill and the
 * mechanical-rule prompt snippet. The writers and their path contracts live
 * here so the CLI imports one door instead of two implementation files.
 */

export {
  PROMPT_ARTIFACT_PATH,
  renderPrompt,
  writePrompt,
} from "./prompt.js";
export {
  renderSkill,
  SKILL_ARTIFACT_PATH,
  writeSkill,
} from "./skill.js";
