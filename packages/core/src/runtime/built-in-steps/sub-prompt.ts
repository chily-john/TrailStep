import type { AgentPrompt } from "../../contracts/agents/agents.types.js";
import type { PlainObject } from "../../json/json.js";
import { runSubPrompt } from "../sub-prompts/run-sub-prompt.js";
import type {
  PromptTemplateSource,
  SubPromptFactory,
  SubPromptOptions,
} from "../../authoring/step/continuation.types.js";

export function subPrompt<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
>(
  source: AgentPrompt<TInput> | PromptTemplateSource,
  options: SubPromptOptions<TOutput>,
): SubPromptFactory<TInput, TOutput> {
  const run = (input?: TInput): Promise<TOutput> => runSubPrompt(source, options, input);

  return run as SubPromptFactory<TInput, TOutput>;
}
