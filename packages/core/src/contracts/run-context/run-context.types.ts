import type { PlainObject } from "../../json/json.js";
import type { TrailStepConfig, WorkflowAgentRole } from "../agents/agents.types.js";

export interface RunContextWorkingAgentProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly shell: false;
  readonly stdio: "inherit" | "pipe";
  readonly promptFile: string;
  readonly outputFile: string;
  readonly model?: string;
  readonly signal?: AbortSignal;
}

export interface RunContextWorkingAgentProcessResult {
  readonly exitCode: number;
  readonly stdout?: string;
}

export type RunContextWorkingAgentProcessRunner = (
  request: RunContextWorkingAgentProcessRequest,
) => RunContextWorkingAgentProcessResult | Promise<RunContextWorkingAgentProcessResult>;

export interface RunContextProviderWorkingProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly signal?: AbortSignal;
}

export interface RunContextProviderWorkingProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
}

export type RunContextProviderWorkingRunner = (
  request: RunContextProviderWorkingProcessRequest,
) => RunContextProviderWorkingProcessResult | Promise<RunContextProviderWorkingProcessResult>;

export interface RunContextState {
  get<T = unknown>(key: string): Promise<T | undefined>;
  getPersisted<T = unknown>(key: string): Promise<T | undefined>;
  hydratePersisted(): Promise<void>;
  set(key: string, value: unknown, options?: { readonly persist?: boolean }): Promise<void>;
}

export interface RunContextGlobalState extends RunContextState {
  update<T = unknown>(key: string, updater: (current: T | undefined) => T | Promise<T>): Promise<T>;
}

export interface RunContextEvent<TPayload extends PlainObject = PlainObject> {
  readonly id: string;
  readonly runId: string;
  readonly workflowId: string;
  readonly stepId?: string;
  readonly type:
    | "workflow.started"
    | "workflow.resumed"
    | "workflow.retryStarted"
    | "workflow.cancelRequested"
    | "workflow.failed"
    | "workflow.cancelled"
    | "step.started"
    | "step.completed"
    | "step.attemptFailed"
    | "step.failed"
    | "step.cancelled"
    | "step.display"
    | "step.progress"
    | "step.warning"
    | "step.artifact"
    | "wait.started"
    | "wait.satisfied"
    | "wait.failed"
    | "subPrompt.started"
    | "subPrompt.completed"
    | "subPrompt.failed"
    | "interactive.sessionStarted"
    | "interactive.sessionCompleted"
    | "agent.toolCall"
    | "agent.spawned"
    | "agent.promptSent"
    | "agent.outputRequested"
    | "agent.outputReceived"
    | "agent.sessionResumed"
    | "agent.targetSelected"
    | "agent.attemptFailed"
    | "agent.stalled"
    | "workflow.completed";
  readonly timestamp: string;
  readonly schemaVersion: "v0";
  readonly payload: TPayload;
}

export interface RunContext {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly workflowId?: string;
  readonly workflowAgents?: Readonly<Record<string, WorkflowAgentRole>>;
  /** Root used for workflow/config-relative resolution and default artifact storage. */
  readonly projectCwd?: string;
  /** Current execution cwd. In step context this includes any step-level cwd override. */
  readonly cwd?: string;
  /** Alias for `cwd`, exposed to make execution-vs-project cwd intent explicit. */
  readonly executionCwd?: string;
  /** Environment used for agent spawn resolution and interactive spawn inheritance. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly trailstepConfig?: TrailStepConfig;
  readonly workingAgentProcessRunner?: RunContextWorkingAgentProcessRunner;
  readonly providerWorkingRunner?: RunContextProviderWorkingRunner;
  readonly emit?: (event: RunContextEvent) => Promise<void>;
  readonly events?: () => readonly RunContextEvent[];
  readonly state: RunContextState;
  readonly globalState: RunContextGlobalState;
  readonly currentStep?: {
    readonly id: string;
    readonly dir: string;
    readonly maxSubPrompts?: unknown;
    readonly cwd?: string;
    readonly executionCwd?: string;
    readonly replay?: { readonly kind: "completed-step" };
    /**
     * Dispatch context of the enclosing step execution (A2b), when the step
     * runs live (not during completed-step replay). `branchId` is the durable
     * scheduler branch, `stepIndex`/`stepArtifactId` the allocated step
     * identity, `stepAttempt` the runtime attempt. Subprompts inherit these
     * exactly; they never infer branches or allocate identity.
     */
    readonly branchId?: string;
    readonly stepIndex?: number;
    readonly stepArtifactId?: string;
    readonly stepAttempt?: number;
    nextDocumentIndex(): number;
    nextSubPromptIndex(): number;
  };
}
