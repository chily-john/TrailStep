import type {
  TrailStepProviderHooksManifest,
  TrailStepProviderOutputManifest,
} from "../../../../../../contracts/agents/agents.types.js";
import { TrailStepFailureError } from "../../../../../../contracts/failures/failures.js";
import { errorMessage, extractJsonObject } from "../../../../../../json/json.js";
import {
  extractEnvelopeOutput,
  extractEnvelopeText,
} from "../../../../../providers/cli-runtime/envelopes/envelopes.js";
import { writeStepOutput } from "../../../../../run-store/artifacts/artifacts.js";

export async function writeCapturedStdoutOutput(options: {
  readonly provider: string;
  readonly stepId: string;
  readonly outputFile: string;
  readonly captureMode?: "json" | "raw-text";
  readonly stdout?: string;
  readonly output?: TrailStepProviderOutputManifest;
  readonly extractOutputHook?: TrailStepProviderHooksManifest["extractOutput"];
}): Promise<void> {
  if (options.stdout === undefined) {
    return;
  }

  if (
    options.output?.style === "stdout-json-envelope" ||
    options.output?.style === "stdout-jsonl-transcript"
  ) {
    await writeEnvelopeOutput({ ...options, stdout: options.stdout });
    return;
  }

  // Kept for the WorkingAgentProcessRunner seam: a runner may return captured
  // stdout even for provider-output-file style (spawned providers use stdio
  // inherit, and envelope styles already returned above). `supported: false`
  // explicitly disables extraction.
  if (options.extractOutputHook?.supported === true) {
    const extracted = extractJsonObject(options.stdout);
    if (extracted === undefined) {
      throw new TrailStepFailureError({
        code: "agent_provider_output_invalid",
        message: `Working agent step ${options.stepId} provider '${options.provider}' could not extract JSON output from stdout using declared hook metadata.`,
        details: { provider: options.provider },
      });
    }

    await writeStepOutput({
      outputFile: options.outputFile,
      content: `${JSON.stringify(extracted)}\n`,
    });
  }
}

async function writeEnvelopeOutput(options: {
  readonly provider: string;
  readonly stepId: string;
  readonly outputFile: string;
  readonly captureMode?: "json" | "raw-text";
  readonly stdout: string;
  readonly output?: TrailStepProviderOutputManifest;
}): Promise<void> {
  try {
    const resultField = options.output?.parsing?.resultField ?? "result";
    if (options.captureMode === "raw-text") {
      const text = extractEnvelopeText(options.stdout, { resultField });
      await writeStepOutput({ outputFile: options.outputFile, content: text });
      return;
    }

    const extracted = extractEnvelopeOutput(options.stdout, { resultField });
    await writeStepOutput({
      outputFile: options.outputFile,
      content: `${JSON.stringify(extracted)}\n`,
    });
  } catch (error) {
    throw new TrailStepFailureError({
      code: "agent_provider_output_invalid",
      message: `Working agent step ${options.stepId} provider '${options.provider}' could not parse stdout envelope output.`,
      details: {
        provider: options.provider,
        cause: errorMessage(error),
      },
    });
  }
}
