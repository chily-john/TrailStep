import type { InputOverride, InputSource } from "../../input/input.js";

export interface ParsedRunOptions {
  readonly input?: InputSource;
  readonly inputOverrides?: readonly InputOverride[];
  readonly json?: boolean;
}

export interface RunCommandArgs {
  workflowId: string;
  workflowRunName?: string;
  input?: InputSource;
  inputOverrides?: readonly InputOverride[];
  json?: boolean;
}
