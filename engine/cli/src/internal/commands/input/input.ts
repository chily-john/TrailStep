// Front door for reading a run's JSON input and applying `--set`/`--flag`
// overrides. The input shapes live in `input.types.ts` beside them so the
// run-lifecycle leaves import them downward instead of defining them.

export type { InputOverride, InputSource } from "./input.types.js";
export { CliInputError, loadJsonInput } from "./load-input.js";
export {
  applyInputOverrides,
  boundaryInputFailure,
  inputTemplateForWorkflow,
  type WorkflowInputFailure,
  type WorkflowInputValidationOptions,
  workflowInputFailure,
  workflowInputValidator,
} from "./overrides.js";
