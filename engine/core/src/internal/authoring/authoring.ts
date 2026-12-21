// Front door for the authoring layer: defining a workflow/step. Re-exports the
// public authoring surface from its constituent modules so consumers (and
// the package entry point) have a single place to import from.

export {
  list,
  loadFragments,
  promptSections,
  section,
} from "./prompt-composition/prompt-composition.js";
export { promptTemplate } from "./prompt-template/prompt-template.js";
export { type JsonSchemaObject, jsonSchema, normalizeShape, shape } from "./shape/shape.js";
export {
  absoluteDone,
  absoluteFail,
  done,
  fail,
  isAbsoluteDoneNode,
  isAbsoluteFailNode,
  isDoneNode,
  isFailNode,
  isParallelNode,
  isStepNode,
  parallel,
  step,
} from "./step/step.js";
export {
  defineWorkflow,
  isWorkflowInvocationNode,
  normalizeWorkflowTags,
} from "./workflow/workflow.js";
