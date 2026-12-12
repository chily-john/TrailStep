import type { PlainObject } from "../../json/json.js";
import type { TrailStepConfig, WorkflowAgentRole } from "../agents/agents.types.js";
import type { Event } from "../events/events.types.js";
import type {
  WorkingAgentProcessRequest,
  WorkingAgentProcessResult,
  WorkingAgentProcessRunner,
} from "../process/process.types.js";

/**
 * The run context hands the runtime the same working-agent process contract the
 * target implementations receive, so these are aliases of the one declaration
 * (N-3), never a second shape. The previous narrower copy dropped `progress`
 * and `stderr`, yet the runtime already passed host runners a request carrying
 * `progress` — the narrow type described something that never existed.
 */
export type RunContextWorkingAgentProcessRequest = WorkingAgentProcessRequest;
export type RunContextWorkingAgentProcessResult = WorkingAgentProcessResult;
export type RunContextWorkingAgentProcessRunner = WorkingAgentProcessRunner;

/**
 * Request shape for a built-in provider's non-interactive ("working") invocation,
 * as seen from the run context. Distinct from
 * `ProviderWorkingProcessRequest` (providers band): this one carries the written
 * prompt/output files and the model override the run context resolves.
 */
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

/**
 * The run context emits the durable run events the trail persists: one contract,
 * one closed union (N-3). An alias, not a second shape, so an event type added
 * to the trail can never be missing from what a step may emit.
 */
export type RunContextEvent<TPayload extends PlainObject = PlainObject> = Event<TPayload>;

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
