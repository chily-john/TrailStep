import type {
  AgentAdapter,
  AgentAdapterSelection,
  AgentModelTarget,
  AgentPrompt,
  AgentTool,
} from "../../../../contracts/agents/agents.types.js";
import { TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import type { Schema } from "../../../../contracts/shapes/shapes.types.js";
import type { PlainObject } from "../../../../json/json.js";
import type { AgentStepRequestConfig } from "../../../authoring/step/step.js";
import { resolveStepAgentFiles } from "../step-agent-files/step-agent-files.js";
import { readWorkingAgentOutput } from "../step-agent-output/step-agent-output.js";

const PROVIDER_NEUTRAL_ADAPTER_KEY = "custom";
const PROVIDER_NEUTRAL_MODEL = "configured-agent";
const DEFAULT_ADAPTER_TIMEOUT_MS: number | undefined = undefined;

function buildOutputPrompt(outputSchema: Schema<PlainObject>): string {
  const jsonSchema = outputSchema.jsonSchema;
  const properties = (jsonSchema.properties as Record<string, unknown>) ?? {};
  const required = (jsonSchema.required as string[]) ?? [];
  const fields = Object.entries(properties)
    .map(([key, def]) => {
      const type = (def as Record<string, unknown>).type ?? "unknown";
      const desc = (def as Record<string, unknown>).description ?? "";
      const req = required.includes(key) ? " (required)" : "";
      return `  - ${key}: ${type}${req}${desc ? ` — ${desc}` : ""}`;
    })
    .join("\n");

  return `\n\nNow produce the final structured output as a JSON object matching this schema:\n${fields}\n\nCall the submit_output tool with the result.`;
}

interface AgentToolCallEvent {
  readonly name: string;
  readonly input: PlainObject;
  readonly output: PlainObject;
}

export interface RunAgentStepOptions<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
> {
  readonly step: AgentStepRequestConfig<TInput, TOutput>;
  readonly input: TInput;
  readonly onToolCall?: (event: AgentToolCallEvent) => void | Promise<void>;
  readonly runDir?: string;
  readonly stepIndex?: number;
  /** Outer step cancellation/timeout signal, forwarded to the adapter. */
  readonly signal?: AbortSignal;
}

export async function runAgentStep<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
>(options: RunAgentStepOptions<TInput, TOutput>): Promise<PlainObject> {
  const model = resolveAgentRequirements(options.step.requirements);
  const adapter = resolveAgentAdapter(options.step.adapter);
  // One slot per round: a slow first round can no longer write the output the second round
  // is supposed to produce, which previously made the result depend on adapter timing.
  const roundOutputs: Array<PlainObject | undefined> = [undefined, undefined];
  // One controller per step so a configured timeout or outer cancellation can ask the
  // adapter to stop. Link the caller's step signal so a runtime cancel/timeout reaches the
  // adapter instead of only rejecting the surrounding race.
  const controller = new AbortController();
  const onCallerAbort = (): void => controller.abort();
  if (options.signal?.aborted === true) {
    controller.abort();
  } else {
    options.signal?.addEventListener("abort", onCallerAbort, { once: true });
  }

  function createToolsForRound(roundIndex: number): AgentTool<TOutput>[] {
    return [
      createSubmitOutputTool(options.step.output, async (output) => {
        // A cancelled/timed-out step must not accept or report late adapter output.
        if (controller.signal.aborted) {
          return;
        }
        options.step.output.assert(output, `agent step ${options.step.id} submit_output`);
        roundOutputs[roundIndex] = output;
        await options.onToolCall?.({
          name: "submit_output",
          input: output,
          output: { accepted: true },
        });
      }),
    ];
  }

  try {
    const prompt = renderAgentPrompt(options.step.prompt, options.input);
    const outputPrompt = buildOutputPrompt(options.step.output as Schema<PlainObject>);
    const adapterTimeoutMs = options.step.timeout ?? DEFAULT_ADAPTER_TIMEOUT_MS;

    // Round 1: Work prompt
    await runAdapterWithTimeout(
      adapter,
      {
        messages: [{ role: "user", content: prompt }],
        tools: createToolsForRound(0),
        requirements: options.step.requirements,
        model,
        step: options.step,
        input: options.input,
        signal: controller.signal,
      },
      adapterTimeoutMs,
      controller,
    );

    // Round 2: Output prompt (reprompt same session for structured output)
    await runAdapterWithTimeout(
      adapter,
      {
        messages: [
          { role: "user", content: prompt },
          { role: "user", content: outputPrompt },
        ],
        tools: createToolsForRound(1),
        requirements: options.step.requirements,
        model,
        step: options.step,
        input: options.input,
        signal: controller.signal,
      },
      adapterTimeoutMs,
      controller,
    );

    // The structured-output round wins; round 1 stays a valid fallback for adapters that
    // already submit during the work round.
    let submittedOutput: PlainObject | undefined = roundOutputs[1] ?? roundOutputs[0];

    if (submittedOutput === undefined) {
      // Multi-round prompting fallback: adapter session may have finished
      // and written output.json without calling submit_output. Read it defensively.
      try {
        if (options.runDir !== undefined && options.stepIndex !== undefined) {
          const files = resolveStepAgentFiles({
            runDir: options.runDir,
            stepId: options.step.id,
            stepIndex: options.stepIndex,
          });
          submittedOutput = (await readWorkingAgentOutput({
            stepId: options.step.id,
            outputFile: files.outputFile,
            step: options.step,
          })) as PlainObject;
        }
      } catch {
        // File missing, corrupt, or invalid — fall through to agent_output_missing.
      }
    }

    if (submittedOutput === undefined) {
      throw new TrailStepFailureError({
        code: "agent_output_missing",
        message: `Agent step ${options.step.id} did not call submit_output and no valid output.json was found.`,
      });
    }

    return submittedOutput;
  } finally {
    options.signal?.removeEventListener("abort", onCallerAbort);
  }
}

async function runAdapterWithTimeout<
  TInput extends PlainObject,
  TOutput extends PlainObject = PlainObject,
>(
  adapter: AgentAdapter<TInput, TOutput>,
  request: Parameters<AgentAdapter<TInput, TOutput>>[0],
  timeoutMs: number | undefined,
  controller: AbortController,
): Promise<void> {
  // A pre-aborted step must never invoke the adapter: report cancellation
  // immediately instead of letting a synchronously-returning adapter win a race.
  if (controller.signal.aborted) {
    throw new Error("adapter_cancelled");
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      controller.signal.removeEventListener("abort", onAbort);
    };
    const settleResolve = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve();
    };
    const settleReject = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = (): void => {
      settleReject(new Error("adapter_cancelled"));
    };

    controller.signal.addEventListener("abort", onAbort, { once: true });

    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        if (settled) {
          return;
        }
        // Settle as a timeout BEFORE aborting the controller so a cooperative
        // adapter that resolves from its own abort listener cannot win the race
        // and start another round with the already-aborted controller.
        settleReject(new Error("adapter_timeout"));
        controller.abort();
      }, timeoutMs);
      // Unref so a timer whose race already settled never holds the event loop.
      timer.unref?.();
    }

    try {
      Promise.resolve(adapter(request)).then(settleResolve, (error: unknown) => {
        settleReject(error instanceof Error ? error : new Error(String(error)));
      });
    } catch (error) {
      settleReject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export function renderAgentPrompt<TInput extends PlainObject>(
  prompt: AgentPrompt<TInput>,
  input: TInput,
): string {
  return typeof prompt === "function" ? prompt({ input }) : prompt;
}

function resolveAgentRequirements(
  requirements: AgentStepRequestConfig["requirements"],
): AgentModelTarget {
  return {
    adapterKey: PROVIDER_NEUTRAL_ADAPTER_KEY,
    model: requirements.name ?? requirements.size ?? PROVIDER_NEUTRAL_MODEL,
  };
}

function resolveAgentAdapter<TInput extends PlainObject, TOutput extends PlainObject = PlainObject>(
  selection: AgentAdapterSelection<TInput, TOutput> | undefined,
): AgentAdapter<TInput, TOutput> {
  if (typeof selection === "function") {
    return selection;
  }

  if (typeof selection === "object" && selection !== null) {
    return (request) => selection.runAgentStep(request);
  }

  throw new TrailStepFailureError({
    code: "agent_adapter_unavailable",
    message:
      "Agent steps that do not use a configured command runner require a custom adapter function or adapter object.",
  });
}

function createSubmitOutputTool<TOutput extends PlainObject>(
  schema: Schema<TOutput>,
  onOutput: (output: TOutput) => void | Promise<void>,
): AgentTool<TOutput> {
  return {
    name: "submit_output",
    description: "Submit the typed output for this TrailStep agent step.",
    schema,
    async call(input) {
      await onOutput(input);
    },
  };
}
