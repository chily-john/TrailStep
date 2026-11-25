import type { normalizeShape } from "../../../internal/authoring/shape/shape.js";
import type {
  RetryPolicyInput,
  TimeoutPolicyInput,
  WorkflowAgentRole,
} from "../../../contracts/agents/agents.types.js";
import type { ContinuationPostHandler } from "./step/step.js";

export type { ContinuationPostHandler } from "./step/step.js";

export interface WorkflowInvocationFrame {
  readonly workflowId: string;
  readonly workflowAgents: Readonly<Record<string, WorkflowAgentRole>>;
  readonly workflowTimeout?: TimeoutPolicyInput;
  readonly workflowRetry?: RetryPolicyInput;
  readonly workflowOutputSchema?: ReturnType<typeof normalizeShape>;
  readonly invocationWorkflowId: string;
  readonly postContinuation?: ContinuationPostHandler;
}
