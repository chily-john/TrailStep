import type { WorkflowReference } from "../../../workflows/reference/workflow-reference.types.js";
import type { InputOverride, InputSource } from "../../input/input.js";

export interface ParsedRunOptions {
  readonly input?: InputSource;
  readonly inputOverrides?: readonly InputOverride[];
}

export interface RunCommandArgs {
  workflowId: string;
  workflowRunName?: string;
  workflow?: WorkflowReference;
  input?: InputSource;
  inputOverrides?: readonly InputOverride[];
}
