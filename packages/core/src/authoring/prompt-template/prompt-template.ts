import type { PromptTemplateSource } from "../step/step.js";

/** Loads a step's prompt from a local text file, resolved relative to the workflow/project `cwd` at dispatch time. */
export function promptTemplate(path: string): PromptTemplateSource {
  return { kind: "promptTemplate", path };
}
