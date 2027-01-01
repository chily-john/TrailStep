import type { AgentPrompt, DoneNode, JsonSchemaObject, PlainObject } from "@trailstep/core";
import { authoring } from "@trailstep/core";

// Caller-facing facade over the core authoring namespace. `.mountain/authoring.surface.json`
// is the single authoritative surface lock for this package, enforced by the
// parity assertions in this package's index.test.ts and core's index.test.ts.
// Seven authoring-namespace helpers (isStepNode, isDoneNode, isFailNode,
// resolveRetryPolicy, resolveTimeoutPolicy, validateRetryPolicy,
// validateTimeoutPolicy) remain intentionally absent from this facade pending
// owner review (D10/D13); do not add them here.

export type AbsoluteDoneNode<TOutput extends PlainObject = PlainObject> =
  authoring.AbsoluteDoneNode<TOutput>;
export type AbsoluteFailNode = authoring.AbsoluteFailNode;
export type AgentExecutionConfig = authoring.AgentExecutionConfig;
export type CheckWaitCallback<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
  TWaitOutput extends PlainObject = PlainObject,
> = authoring.CheckWaitCallback<TInput, TOutput, TWaitOutput>;
export type CheckWaitContext<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
  TWaitOutput extends PlainObject = PlainObject,
> = authoring.CheckWaitContext<TInput, TOutput, TWaitOutput>;
export type CheckWaitHelpers<TWaitOutput extends PlainObject = PlainObject> =
  authoring.CheckWaitHelpers<TWaitOutput>;
export type ContinuationArray = authoring.ContinuationArray;
export type ContinuationResult<TOutput extends PlainObject = PlainObject> =
  authoring.ContinuationResult<TOutput>;
export type DeepReadonly<T> = authoring.DeepReadonly<T>;
export type DefinedWorkflow<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.DefinedWorkflow<TInput, TOutput>;
export type DisplayPhase<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.DisplayPhase<TInput, TOutput>;
export type DoPhase<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.DoPhase<TInput, TOutput>;
export type Event<TPayload extends PlainObject = PlainObject> = authoring.Event<TPayload>;
export type FailNode = authoring.FailNode;
export type Failure = authoring.Failure;
export type ManagedCommandRequest = authoring.ManagedCommandRequest;
export type ManagedCommandResult = authoring.ManagedCommandResult;
export type ManagedProcessHandle = authoring.ManagedProcessHandle;
export type ManagedProcessOutput = authoring.ManagedProcessOutput;
export type NotifyApi = authoring.NotifyApi;
export type NotifyArtifact = authoring.NotifyArtifact;
export type ParallelNode<TOutput extends PlainObject = PlainObject> =
  authoring.ParallelNode<TOutput>;
export type PostContinuation<TOutput extends PlainObject = PlainObject> =
  authoring.PostContinuation<TOutput>;
export type PromptOptions<TOutput extends PlainObject = PlainObject> =
  authoring.PromptOptions<TOutput>;
export type PromptPhase<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.PromptPhase<TInput, TOutput>;
export type PromptTemplateSource = authoring.PromptTemplateSource;
export type ResolvedAgentExecutionConfig = authoring.ResolvedAgentExecutionConfig;
export type RetryPolicy = authoring.RetryPolicy;
export type RetryPolicyInput = authoring.RetryPolicyInput;
export type RunnableContinuationNode = authoring.RunnableContinuationNode;
export type {
  RunEvidenceDigestEntry,
  RunEvidenceDigestOptions,
  RunEvidenceDigestResult,
} from "./run-evidence.js";
export type Schema<T extends PlainObject = PlainObject> = authoring.Schema<T>;
export type ShapeInput<T extends PlainObject = PlainObject> = authoring.ShapeInput<T>;
export type ShapeObject = authoring.ShapeObject;
export type ShapePrimitive = authoring.ShapePrimitive;
export type StepConfig = authoring.StepConfig;
export type StepContextContinuation<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.StepContextContinuation<TInput, TOutput>;
export type StepContinuationOutput<TOutput extends PlainObject = PlainObject> =
  authoring.StepContinuationOutput<TOutput>;
export type StepCwdCallback<TInput extends PlainObject = PlainObject> =
  authoring.StepCwdCallback<TInput>;
export type StepCwdContext<TInput extends PlainObject = PlainObject> =
  authoring.StepCwdContext<TInput>;
export type StepCwdInput<TInput extends PlainObject = PlainObject> = authoring.StepCwdInput<TInput>;
export type StepDisplayCallback<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.StepDisplayCallback<TInput, TOutput>;
export type StepDisplayContent<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.StepDisplayContent<TInput, TOutput>;
export type StepDisplayContext<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.StepDisplayContext<TInput, TOutput>;
export type StepDisplayLevel = authoring.StepDisplayLevel;
export type StepDisplayObject = authoring.StepDisplayObject;
export type StepDisplayValue = authoring.StepDisplayValue;
export type StepFactory<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.StepFactory<TInput, TOutput>;
export type StepPhase<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.StepPhase<TInput, TOutput>;
export type StepWaitContext<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.StepWaitContext<TInput, TOutput>;
export type StorageCleaner = authoring.StorageCleaner;
export type StorageCleanerAction = authoring.StorageCleanerAction;
export type StorageCleanerBaseRequest = authoring.StorageCleanerBaseRequest;
export type StorageCleanerEligibilityCode = authoring.StorageCleanerEligibilityCode;
export type StorageCleanerFailure = authoring.StorageCleanerFailure;
export type StorageCleanerMode = authoring.StorageCleanerMode;
export type StorageCleanerReport = authoring.StorageCleanerReport;
export type StorageCleanerRequest = authoring.StorageCleanerRequest;
export type StorageCleanerRunEligibility = authoring.StorageCleanerRunEligibility;
export type StorageCleanerRunEntry = authoring.StorageCleanerRunEntry;
export type StorageCleanerRunInventory = authoring.StorageCleanerRunInventory;
export type StorageCleanerSkip = authoring.StorageCleanerSkip;
export type SubPromptFactory<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.SubPromptFactory<TInput, TOutput>;
export type SubPromptOptions<TOutput extends PlainObject = PlainObject> =
  authoring.SubPromptOptions<TOutput>;
export type TerminalMessageOptions = authoring.TerminalMessageOptions;
export type TimeoutPolicy = authoring.TimeoutPolicy;
export type TimeoutPolicyInput = authoring.TimeoutPolicyInput;
export type WaitCallback<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
  TWaitOutput extends PlainObject = PlainObject,
> = authoring.WaitCallback<TInput, TOutput, TWaitOutput>;
export type WaitCheckResult<TWaitOutput extends PlainObject = PlainObject> =
  authoring.WaitCheckResult<TWaitOutput>;
export type WaitDefinition<TWaitOutput extends PlainObject = PlainObject> =
  authoring.WaitDefinition<TWaitOutput>;
export type WaitDoneResult<TWaitOutput extends PlainObject = PlainObject> =
  authoring.WaitDoneResult<TWaitOutput>;
export type WaitInput<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
  TWaitOutput extends PlainObject = PlainObject,
> = authoring.WaitInput<TInput, TOutput, TWaitOutput>;
export type WaitOptions<TWaitOutput extends PlainObject = PlainObject> =
  authoring.WaitOptions<TWaitOutput>;
export type WaitPendingInput = authoring.WaitPendingInput;
export type WaitPendingResult = authoring.WaitPendingResult;
export type WaitPhase<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.WaitPhase<TInput, TOutput>;
export type Workflow<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.Workflow<TInput, TOutput>;
export type WorkflowBuilderOptions<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.WorkflowBuilderOptions<TInput, TOutput>;
export type WorkflowInputApi<TInput extends PlainObject = PlainObject> =
  authoring.WorkflowInputApi<TInput>;
export type WorkflowInvocationNode<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> = authoring.WorkflowInvocationNode<TInput, TOutput>;
export type WorkflowInvocationOptions = authoring.WorkflowInvocationOptions;
export type WorkflowSkillOptions = authoring.WorkflowSkillOptions;

export type Document = authoring.Document;

export const DEFAULT_AGENT_EXECUTION: ResolvedAgentExecutionConfig =
  authoring.DEFAULT_AGENT_EXECUTION;
export const Document: typeof authoring.Document = authoring.Document;
export const notify: NotifyApi = authoring.notify;
export const workflow: WorkflowInputApi<PlainObject> = authoring.workflow;

export const globalState: {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  update<T = unknown>(key: string, updater: (current: T | undefined) => T | Promise<T>): Promise<T>;
} = authoring.globalState;

export const state: {
  get<T = unknown>(key: string): Promise<T | undefined>;
  getPersisted<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly cwd: string | undefined;
  readonly executionCwd: string | undefined;
  readonly isReplayingCompletedStep: boolean;
  readonly projectCwd: string | undefined;
  readonly tmpDir: string | undefined;
} = authoring.state;

export function absoluteDone<TOutput extends PlainObject = PlainObject>(
  output?: TOutput,
  options?: TerminalMessageOptions,
): AbsoluteDoneNode<TOutput> {
  return authoring.absoluteDone<TOutput>(output, options);
}
export function absoluteFail(failure: Failure, options?: TerminalMessageOptions): AbsoluteFailNode {
  return authoring.absoluteFail(failure, options);
}
export function done<TOutput extends PlainObject = PlainObject>(
  output?: TOutput,
  options?: TerminalMessageOptions,
): DoneNode<TOutput> {
  return authoring.done<TOutput>(output, options);
}
export function fail(failure: Failure, options?: TerminalMessageOptions): FailNode {
  return authoring.fail(failure, options);
}
export function document(content: string): Promise<Document> {
  return authoring.document(content);
}
export const runManagedCommand: (request: ManagedCommandRequest) => Promise<ManagedCommandResult> =
  authoring.runManagedCommand;
export const startManagedProcess: (request: ManagedCommandRequest) => ManagedProcessHandle =
  authoring.startManagedProcess;
export function isAbsoluteDoneNode(value: unknown): value is AbsoluteDoneNode {
  return authoring.isAbsoluteDoneNode(value);
}
export function isAbsoluteFailNode(value: unknown): value is AbsoluteFailNode {
  return authoring.isAbsoluteFailNode(value);
}
export function isParallelNode(value: unknown): value is ParallelNode {
  return authoring.isParallelNode(value);
}
export function isWorkflowInvocationNode(value: unknown): value is WorkflowInvocationNode {
  return authoring.isWorkflowInvocationNode(value);
}
export function jsonSchema<T extends PlainObject>(schema: JsonSchemaObject): Schema<T> {
  return authoring.jsonSchema<T>(schema);
}
export function shape<T extends PlainObject>(shapeObject: ShapeObject): Schema<T> {
  return authoring.shape<T>(shapeObject);
}
export function parallel<TOutput extends PlainObject = PlainObject>(
  nodes: ContinuationArray,
  options?: { readonly concurrency?: number; readonly failurePolicy?: "fail-fast" | "all-settled" },
): ParallelNode<TOutput> {
  return authoring.parallel<TOutput>(nodes, options);
}
export function loadFragments<TKey extends string>(
  dir: string,
  files: Record<TKey, string>,
): Record<TKey, string> {
  return authoring.loadFragments(dir, files);
}
export function section(
  title: string,
  body: string | false | null | undefined,
): string | undefined {
  return authoring.section(title, body);
}
export function promptSections(...parts: ReadonlyArray<string | false | null | undefined>): string {
  return authoring.promptSections(...parts);
}
export function list(items: readonly string[]): string {
  return authoring.list(items);
}
export function promptTemplate(path: string): PromptTemplateSource {
  return authoring.promptTemplate(path);
}
export function projectDirectory(): string {
  return authoring.projectDirectory();
}
export function resolveAgentExecutionConfig(
  config: AgentExecutionConfig,
): ResolvedAgentExecutionConfig {
  return authoring.resolveAgentExecutionConfig(config);
}
export function subPrompt<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
>(
  source: AgentPrompt<TInput> | PromptTemplateSource,
  options: SubPromptOptions<TOutput>,
): SubPromptFactory<TInput, TOutput> {
  return authoring.subPrompt<TInput, TOutput>(source, options);
}
export function step(config: StepConfig): ReturnType<typeof authoring.step> {
  return authoring.step(config);
}

// Direct alias to the core authoring owner: no wrapper logic or stale skill
// deprecation comment belongs here. The explicit function type keeps declaration
// emit on this package's named facade types, as the previous wrapper did.
export const defineWorkflow: <
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
>(
  options: WorkflowBuilderOptions<TInput, TOutput>,
) => DefinedWorkflow<TInput, TOutput> = authoring.defineWorkflow;
export { readRunEvidenceDigest } from "./run-evidence.js";
export { nonEmptyOptional, nonEmptyOrDefault } from "./strings.js";
