// Front door for the interactive-session family: the default interactive
// output shape and the completion protocol shared by dispatch and resume.
export { DEFAULT_INTERACTIVE_OUTPUT_SHAPE } from "./default-interactive-output-shape.js";
export {
  isInteractiveCompleted,
  readCompletedInteractiveOutput,
  waitForInteractiveCompletion,
} from "./interactive-session-protocol.js";
