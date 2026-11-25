import type {
  WorkflowAgentSize,
  WorkflowAgentThinking,
} from "../../contracts/agents/agents.types.js";
import { isRecord } from "../../json/json.js";
import { parseOptionalStringArray } from "../../providers/providers.js";
import type { TrailStepAgentTarget } from "../targeting.types.js";

export interface RawTrailStepAgentRef {
  readonly ref: string;
}

export type RawTrailStepAgentTarget = TrailStepAgentTarget | RawTrailStepAgentRef;
export type RawTrailStepAgentMappings = Readonly<
  Record<string, readonly RawTrailStepAgentTarget[]>
>;

export const AGENT_SIZES = new Set<WorkflowAgentSize>([
  "default",
  "tiny",
  "small",
  "medium",
  "large",
  "xl",
]);

const THINKING_LEVELS = new Set<WorkflowAgentThinking>(["low", "medium", "high", "xhigh", "max"]);

export function parseTargetArray(
  path: string,
  value: unknown,
  diagnostics: string[],
): readonly RawTrailStepAgentTarget[] {
  if (!Array.isArray(value)) {
    diagnostics.push(`${path} must be an array.`);
    return [];
  }

  return value.flatMap((target, index): readonly RawTrailStepAgentTarget[] => {
    const targetPath = `${path}[${index}]`;

    if (!isRecord(target)) {
      diagnostics.push(`${targetPath} must be an object.`);
      return [];
    }

    if (target.ref !== undefined) {
      if (typeof target.ref !== "string" || target.ref.length === 0) {
        diagnostics.push(`${targetPath}.ref must be a non-empty string when present.`);
        return [];
      }

      return [{ ref: target.ref }];
    }

    if (typeof target.provider !== "string" || target.provider.length === 0) {
      diagnostics.push(`${targetPath}.provider must be a non-empty string.`);
      return [];
    }

    if (target.model !== undefined && typeof target.model !== "string") {
      diagnostics.push(`${targetPath}.model must be a string when present.`);
    }

    if (
      target.thinking !== undefined &&
      !THINKING_LEVELS.has(target.thinking as WorkflowAgentThinking)
    ) {
      diagnostics.push(
        `${targetPath}.thinking must be one of low, medium, high, xhigh, or max when present.`,
      );
    }

    const model =
      typeof target.model === "string" ? optionalNonEmptyString(target.model) : undefined;
    const args = parseOptionalStringArray(`${targetPath}.args`, target.args, diagnostics);

    return [
      {
        provider: target.provider,
        ...(model === undefined ? {} : { model }),
        ...(typeof target.thinking === "string" &&
        THINKING_LEVELS.has(target.thinking as WorkflowAgentThinking)
          ? { thinking: target.thinking as WorkflowAgentThinking }
          : {}),
        ...(args === undefined ? {} : { args }),
      },
    ];
  });
}

function optionalNonEmptyString(value: string): string | undefined {
  return value.trim().length === 0 ? undefined : value;
}
