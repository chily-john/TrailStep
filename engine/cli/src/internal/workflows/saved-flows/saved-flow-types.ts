import { CliCommandError } from "../../command-contract/command-contract.js";

export const SAVED_FLOW_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
export const SAVED_FLOW_STEP_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
export const SAVED_FLOW_MAX_STEPS = 64;
export const SAVED_FLOW_MAX_DESCRIPTION_LENGTH = 4000;

export type SavedFlowMapping = Readonly<Record<string, unknown>>;

export interface SavedFlowStepDescriptor {
  readonly id: string;
  readonly use: string;
  readonly input?: SavedFlowMapping;
}

export interface SavedFlowDescriptor {
  readonly schemaVersion: 1;
  readonly description: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly steps: readonly SavedFlowStepDescriptor[];
  readonly output?: SavedFlowMapping;
}

export interface CompiledCompositionStage {
  readonly stageId: string;
  readonly ref: string;
  readonly boundaryStepId: string;
  readonly proxyWorkflowId: string;
  readonly resolvedWorkflowId: string;
  readonly digest: string;
}

export interface CompiledComposition {
  readonly compositionId: string;
  readonly stages: readonly CompiledCompositionStage[];
}

export interface SavedFlowInvalidDetails {
  readonly reason: string;
  readonly file?: string;
  readonly name?: string;
  readonly path?: string;
  readonly ref?: string;
  readonly inputPath?: string;
  readonly diagnostics?: readonly {
    readonly path: string;
    readonly message: string;
  }[];
}

export function savedFlowInvalidError(
  message: string,
  details: SavedFlowInvalidDetails,
): CliCommandError {
  return new CliCommandError("saved_flow_invalid", message, { details });
}

export function savedFlowExistsError(name: string, path: string): CliCommandError {
  return new CliCommandError(
    "saved_flow_exists",
    `Saved flow "${name}" already exists at ${path}. Pass --force to overwrite it.`,
    { details: { name, path } },
  );
}

export function compositionBoundaryFailureDetails(options: {
  readonly composition: string;
  readonly stepId?: string;
  readonly field: string;
  readonly from: string;
  readonly output?: boolean;
}): Record<string, unknown> {
  return {
    composition: options.composition,
    ...(options.stepId === undefined ? {} : { stepId: options.stepId }),
    field: options.field,
    from: options.from,
    ...(options.output === true ? { output: true } : {}),
  };
}
