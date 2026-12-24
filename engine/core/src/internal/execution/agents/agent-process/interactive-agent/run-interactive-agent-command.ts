import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  TrailStepAgentTarget,
  TrailStepConfig,
  TrailStepProviderEnvironmentManifest,
  TrailStepProviderManifest,
  WorkflowAgentRole,
} from "../../../../../contracts/agents/agents.types.js";
import { TrailStepFailureError } from "../../../../../contracts/failures/failures.js";
import type {
  InteractiveProcessResult,
  InteractiveProcessRunner,
} from "../../../../../contracts/process/process.types.js";
import type { Schema } from "../../../../../contracts/shapes/shapes.types.js";
import {
  trailstepScratchInstruction,
  withTrailstepTmpDirEnv,
} from "../../../../../contracts/trailstep/trailstep.js";
import type { PlainObject } from "../../../../../json/json.js";
import { errorMessage } from "../../../../../json/json.js";
import { resolveCliCommandForSpawn } from "../../../../providers/cli-runtime/process/process.js";
import { resolveAgentTargets } from "../../../../providers/targeting/targeting.js";
import {
  type StepArtifactPaths,
  writePromptRecord,
} from "../../../../run-store/artifacts/artifacts.js";
import {
  throwIfSignalAborted,
  workflowCancellationErrorFrom,
} from "../../../cancellation/cancellation.js";
import { reportUnexpectedFailure } from "../../../failures/failures.js";
import {
  isInteractiveCompleted,
  readCompletedInteractiveOutput,
  waitForInteractiveCompletion,
} from "../../../interactive-session/interactive-session.js";
import {
  terminateChildProcessTree,
  trackLiveChild,
  withBoundedSettlement,
} from "../child-process/child-process.js";
import { renderCustomProviderArgs } from "../custom-provider/custom-provider.js";

export async function runInteractiveAgentCommand(options: {
  readonly config: TrailStepConfig;
  readonly workflowId: string;
  readonly roleName: string;
  readonly role: WorkflowAgentRole;
  readonly stepId: string;
  readonly renderedPrompt: string;
  readonly runDir: string;
  readonly cwd?: string;
  readonly tmpDir?: string;
  readonly outputSchema: Schema;
  readonly artifactPaths: StepArtifactPaths;
  readonly outputMode: "session-file" | "json";
  readonly runner?: InteractiveProcessRunner;
  readonly signal?: AbortSignal;
  /** Environment inherited by the interactive provider process. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** When true, the step may not complete without at least one human turn. Defaults to false. */
  readonly requiresHumanTurn?: boolean;
  /**
   * Whether this interactive session has an attached TTY for a human to talk
   * to. Defaults to `Boolean(process.stdin.isTTY)`; tests inject both values
   * rather than reading `process.stdin` directly.
   */
  readonly attached?: boolean;
  /** Receives failures that would otherwise be discarded by the abort path. */
  readonly onUnexpectedError?: (error: unknown) => void;
}): Promise<{ readonly exitCode: number; readonly output: PlainObject }> {
  throwIfSignalAborted(options.signal);
  const [target] = resolveAgentTargets({
    config: options.config,
    workflowId: options.workflowId,
    roleName: options.roleName,
    roleSize: options.role.size,
  });

  if (!target) {
    throw new TrailStepFailureError({
      code: "agent_targets_unavailable",
      message: `No interactive agent targets found for role ${options.roleName} with size ${options.role.size} in workflow ${options.workflowId}.`,
    });
  }

  return await runInteractiveAgentTarget({ ...options, target });
}

async function runInteractiveAgentTarget(options: {
  readonly config: TrailStepConfig;
  readonly workflowId: string;
  readonly roleName: string;
  readonly role: WorkflowAgentRole;
  readonly stepId: string;
  readonly renderedPrompt: string;
  readonly runDir: string;
  readonly cwd?: string;
  readonly tmpDir?: string;
  readonly outputSchema: Schema;
  readonly artifactPaths: StepArtifactPaths;
  readonly outputMode: "session-file" | "json";
  readonly runner?: InteractiveProcessRunner;
  readonly target: TrailStepAgentTarget;
  readonly signal?: AbortSignal;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly requiresHumanTurn?: boolean;
  readonly attached?: boolean;
  readonly onUnexpectedError?: (error: unknown) => void;
}): Promise<{ readonly exitCode: number; readonly output: PlainObject }> {
  throwIfSignalAborted(options.signal);
  const files = options.artifactPaths;
  const thinking = options.target.thinking ?? options.role.thinking;
  const requiresHumanTurn = options.requiresHumanTurn === true;
  const attached = options.attached ?? Boolean(process.stdin.isTTY);
  await prepareInteractiveArtifacts({
    files,
    runDir: options.runDir,
    stepId: options.stepId,
    outputSchema: options.outputSchema,
    outputMode: options.outputMode,
    requiresHumanTurn,
    attached,
  });
  throwIfSignalAborted(options.signal);
  if (requiresHumanTurn && !attached) {
    throw new TrailStepFailureError({
      code: "interactive_human_turn_unavailable",
      message: `Interactive agent step ${options.stepId} requires a human turn, but the session has no attached TTY. Run it from an interactive terminal so a human can answer, or change the step so it does not require a human turn.`,
      details: { stepId: options.stepId, attached },
    });
  }
  const prompt = buildInteractivePrompt({
    renderedPrompt: options.renderedPrompt,
    files,
    outputSchema: options.outputSchema,
    outputMode: options.outputMode,
    requiresHumanTurn,
    ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
  });
  const env = { ...definedEnv(options.env), TRAILSTEP_INTERACTIVE_FILE: files.interactiveFile };
  const executionCwd = options.cwd ?? files.stepDir;

  const abortController = new AbortController();
  const onCallerAbort = (): void => {
    abortController.abort(options.signal?.reason);
  };
  if (options.signal?.aborted === true) {
    onCallerAbort();
  } else {
    options.signal?.addEventListener("abort", onCallerAbort, { once: true });
  }
  try {
    throwIfSignalAborted(options.signal);
    const manifestProvider = options.config.providers?.[options.target.provider];
    const legacyCustomProvider = options.config.customProviders?.[options.target.provider];
    if (
      manifestProvider !== undefined &&
      (manifestProvider.source.type !== "legacy-custom-provider" ||
        legacyCustomProvider === undefined)
    ) {
      const interactive = manifestProvider.manifest.interactive;
      if (!interactive.supported || interactive.command === undefined) {
        throw new TrailStepFailureError({
          code: "agent_provider_interactive_unsupported",
          message: `Provider '${options.target.provider}' cannot run interactive agent steps because its provider manifest does not declare supported interactive execution.`,
          details: { provider: options.target.provider },
        });
      }

      const command = interactive.command;
      const args = renderCustomProviderArgs({
        argv: options.target.args ?? interactive.args ?? ["{{prompt}}"],
        values: {
          prompt,
          promptFile: files.promptFile,
          ...(options.target.model === undefined ? {} : { model: options.target.model }),
          ...(thinking === undefined ? {} : { thinking }),
        },
        errorCode: "interactive_command_invalid",
        commandDescription: "Manifest interactive provider command",
      });

      if (args.includes(files.promptFile)) {
        await writePromptRecord({ promptFile: files.promptFile, content: prompt });
      }

      return await runProcessUntilExitOrCompletion({
        stepId: options.stepId,
        target: options.target.provider,
        interactiveFile: files.interactiveFile,
        abortController,
        onUnexpectedError: options.onUnexpectedError,
        readOutput: async () => await readCompletedOutput(options),
        mapSpawnError: (error) =>
          new TrailStepFailureError({
            code: "interactive_command_spawn_error",
            message: `Interactive agent step ${options.stepId} could not start provider '${options.target.provider}'.`,
            details: {
              provider: options.target.provider,
              ...(options.target.model === undefined ? {} : { model: options.target.model }),
              cause: errorMessage(error),
            },
          }),
        runProcess: async () => {
          throwIfSignalAborted(options.signal);
          return await (options.runner ?? spawnInteractiveProcess)({
            command,
            args,
            cwd:
              manifestProvider.manifest.cwd === undefined
                ? executionCwd
                : resolve(executionCwd, manifestProvider.manifest.cwd),
            shell: false,
            stdio: "inherit",
            env:
              withTrailstepTmpDirEnv(
                {
                  ...env,
                  ...manifestEnvironmentValues(manifestProvider.manifest),
                  TRAILSTEP_INTERACTIVE_FILE: files.interactiveFile,
                },
                options.tmpDir,
              ) ?? {},
            signal: abortController.signal,
          });
        },
      });
    }
    const agentConfig = legacyCustomProvider;
    if (!agentConfig) {
      throw new TrailStepFailureError({
        code: "agent_provider_unavailable",
        message: `Interactive agent target '${options.target.provider}' does not reference a configured custom agent.`,
        details: { provider: options.target.provider },
      });
    }

    if (!agentConfig.interactiveArgs) {
      throw new TrailStepFailureError({
        code: "agent_provider_interactive_unsupported",
        message: `Custom provider '${options.target.provider}' cannot run interactive agent steps because customProviders.${options.target.provider}.interactiveArgs is not declared.`,
        details: { provider: options.target.provider },
      });
    }

    const args = renderCustomProviderArgs({
      argv: options.target.args ?? agentConfig.interactiveArgs,
      values: {
        prompt,
        promptFile: files.promptFile,
        ...(options.target.model === undefined ? {} : { model: options.target.model }),
        ...(thinking === undefined ? {} : { thinking }),
      },
      errorCode: "interactive_command_invalid",
      commandDescription: "Interactive agent command",
    });

    if (args.includes(files.promptFile)) {
      await writePromptRecord({ promptFile: files.promptFile, content: prompt });
    }

    return await runProcessUntilExitOrCompletion({
      stepId: options.stepId,
      target: options.target.provider,
      interactiveFile: files.interactiveFile,
      abortController,
      onUnexpectedError: options.onUnexpectedError,
      readOutput: async () => await readCompletedOutput(options),
      mapSpawnError: (error) =>
        new TrailStepFailureError({
          code: "interactive_command_spawn_error",
          message: `Interactive agent step ${options.stepId} could not start target '${options.target.provider}'.`,
          details: {
            target: options.target.provider,
            ...(options.target.model === undefined ? {} : { model: options.target.model }),
            cause: errorMessage(error),
          },
        }),
      runProcess: async () => {
        throwIfSignalAborted(options.signal);
        return await (options.runner ?? spawnInteractiveProcess)({
          command: agentConfig.binary,
          args,
          cwd:
            agentConfig.cwd === undefined ? executionCwd : resolve(executionCwd, agentConfig.cwd),
          shell: false,
          stdio: "inherit",
          env:
            withTrailstepTmpDirEnv(
              {
                ...env,
                ...(agentConfig.env ?? {}),
                TRAILSTEP_INTERACTIVE_FILE: files.interactiveFile,
              },
              options.tmpDir,
            ) ?? {},
          signal: abortController.signal,
        });
      },
    });
  } finally {
    options.signal?.removeEventListener("abort", onCallerAbort);
  }
}

function definedEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

function manifestEnvironmentValues(
  manifest: Pick<TrailStepProviderManifest, "env">,
): Readonly<Record<string, string>> {
  return manifestEnvironmentValuesFromDeclaration(manifest.env);
}

function manifestEnvironmentValuesFromDeclaration(
  env: TrailStepProviderEnvironmentManifest | undefined,
): Readonly<Record<string, string>> {
  return env?.values === undefined ? {} : { ...env.values };
}

async function runProcessUntilExitOrCompletion(options: {
  readonly stepId: string;
  readonly target: string;
  readonly interactiveFile: string;
  readonly abortController: AbortController;
  readonly runProcess: () => Promise<InteractiveProcessResult>;
  readonly readOutput: () => Promise<PlainObject>;
  readonly mapSpawnError?: (error: unknown) => TrailStepFailureError;
  readonly onUnexpectedError?: (error: unknown) => void;
}): Promise<{ readonly exitCode: number; readonly output: PlainObject }> {
  const processPromise = options.runProcess();
  const processSettled = processPromise.then(
    () => undefined,
    () => undefined,
  );
  // When the completion watcher wins the race, the process promise is
  // detached and a later rejection would be discarded. Report it instead of
  // dropping it; abort-related rejections stay quiet.
  let raceSettled = false;
  void processPromise.catch((error: unknown) => {
    if (!raceSettled) {
      return;
    }

    reportUnexpectedFailure({
      error,
      context: `interactive step ${options.stepId}`,
      ...(options.onUnexpectedError === undefined ? {} : { report: options.onUnexpectedError }),
    });
  });
  const watcherAbortController = new AbortController();

  const winner = await Promise.race<
    | { readonly type: "completed" }
    | { readonly type: "process"; readonly result: InteractiveProcessResult }
    | { readonly type: "processError"; readonly error: unknown }
  >([
    processPromise.then(
      (result) => ({ type: "process", result }) as const,
      (error) => ({ type: "processError", error }) as const,
    ),
    waitForInteractiveCompletion(options.interactiveFile, watcherAbortController.signal).then(
      () => ({ type: "completed" }) as const,
    ),
  ]);

  raceSettled = true;

  watcherAbortController.abort();

  if (winner.type === "processError") {
    const cancellation = workflowCancellationErrorFrom(
      winner.error,
      options.abortController.signal,
    );
    if (cancellation !== undefined) {
      throw cancellation;
    }
    throw options.mapSpawnError?.(winner.error) ?? winner.error;
  }

  if (winner.type === "process") {
    if (await isInteractiveCompleted(options.interactiveFile)) {
      return { exitCode: 0, output: await options.readOutput() };
    }

    if (winner.result.exitCode !== 0) {
      throw new TrailStepFailureError({
        code: "interactive_session_failed",
        message: `Interactive agent step ${options.stepId} exited with code ${winner.result.exitCode}.`,
        details: { exitCode: winner.result.exitCode, target: options.target },
      });
    }

    return { exitCode: winner.result.exitCode, output: await options.readOutput() };
  }

  options.abortController.abort();
  // The completion watcher won, so the agent CLI may still be alive. Wait for the
  // abort-triggered termination to finish (bounded) so the next step never races a live
  // process against the same run directory.
  await withBoundedSettlement(processSettled, undefined);
  return { exitCode: 0, output: await options.readOutput() };
}

async function prepareInteractiveArtifacts(options: {
  readonly files: StepArtifactPaths;
  readonly runDir: string;
  readonly stepId: string;
  readonly outputSchema: Schema;
  readonly outputMode: "session-file" | "json";
  readonly requiresHumanTurn: boolean;
  readonly attached: boolean;
}): Promise<void> {
  await mkdir(options.files.stepDir, { recursive: true });
  await writeFile(
    options.files.interactiveFile,
    `${JSON.stringify(
      {
        status: "active",
        stepId: options.stepId,
        artifactStepId: options.files.artifactStepId,
        outputMode: options.outputMode,
        requiresHumanTurn: options.requiresHumanTurn,
        attached: options.attached,
        humanTurns: 0,
        runDir: options.runDir,
        stepDir: options.files.stepDir,
        promptFile: options.files.promptFile,
        outputFile: options.files.outputFile,
        interactiveFile: options.files.interactiveFile,
        ...(options.outputMode === "session-file"
          ? {
              sessionDescriptionFile: options.files.sessionDescriptionFile,
              runRelativeSessionDescriptionFile: options.files.runRelativeSessionDescriptionFile,
            }
          : {}),
        runRelativeStepDir: options.files.runRelativeStepDir,
        outputSchema: options.outputSchema.jsonSchema,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function buildInteractivePrompt(options: {
  readonly renderedPrompt: string;
  readonly files: StepArtifactPaths;
  readonly outputSchema: Schema;
  readonly outputMode: "session-file" | "json";
  readonly requiresHumanTurn: boolean;
  readonly tmpDir?: string;
}): string {
  const sessionContract = [
    "This is a live interactive session with a human. You are talking to that human now; this is not a background job and not a request to work alone.",
    "If the original prompt asks for direction, product input, decisions, or answers, ask the user focused questions in this session and wait for their reply.",
    "Do not complete the step and do not run `trailstep continue` until the user has answered or has explicitly authorized you to proceed.",
    "Do not claim, invent, or infer a user answer. Do not self-answer a question the repository already answers.",
    "If the original prompt genuinely requires no human input, say so explicitly and complete the step.",
    "When you complete the step, pass the actual number of human turns you observed as `--human-turns <n>`; do not guess a count.",
    ...(options.requiresHumanTurn
      ? [
          "This step requires a human turn: it cannot complete with 0 human turns. Ask the user, wait for their reply, then pass `--human-turns <n>` with `n` at least 1.",
        ]
      : []),
  ];

  const outputMechanics =
    options.outputMode === "session-file"
      ? [
          "Write a dense session description to session-description.md in the current directory.",
          "preserve as much usable context as possible.",
          "describe the conversation rather than aggressively summarize it.",
          "include decisions, rejected options, tradeoffs, constraints, side comments, terminology, open questions, assumptions, file paths, commands, APIs, package names, examples, preferences, reasoning, and abandoned options.",
          "The goal is context preservation, not polish.",
          "Do not omit low-importance details merely because they seem minor.",
          "When complete, run: trailstep continue --session-file session-description.md --human-turns <n>",
        ]
      : [
          "Submit a JSON object matching this schema:",
          JSON.stringify(options.outputSchema.jsonSchema, null, 2),
          "When complete, run one of:",
          "  trailstep continue --json-file output.json --human-turns <n>",
          `  trailstep continue --json '${JSON.stringify(exampleJsonObject(options.outputSchema.jsonSchema))}' --human-turns <n>`,
          "If validation fails, update the JSON so it matches the schema and run trailstep continue again.",
        ];

  return [
    "You are running inside a TrailStep interactive step.",
    "",
    ...(options.tmpDir === undefined
      ? []
      : ["## Scratch space", trailstepScratchInstruction(options.tmpDir), ""]),
    "## Session contract",
    ...sessionContract.map((line) => `- ${line}`),
    "",
    "## Output",
    ...outputMechanics,
    "",
    "## Original prompt",
    options.renderedPrompt,
  ].join("\n");
}

async function readCompletedOutput(options: {
  readonly stepId: string;
  readonly artifactPaths: StepArtifactPaths;
  readonly outputSchema: Schema;
}): Promise<PlainObject> {
  return await readCompletedInteractiveOutput({
    stepId: options.stepId,
    interactiveFile: options.artifactPaths.interactiveFile,
    outputSchema: options.outputSchema,
  });
}

function exampleJsonObject(schema: Record<string, unknown>): Record<string, unknown> {
  const properties =
    typeof schema.properties === "object" &&
    schema.properties !== null &&
    !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : {};

  return Object.fromEntries(
    Object.entries(properties).map(([key, property]) => {
      const type =
        typeof property === "object" && property !== null && "type" in property
          ? (property as { readonly type?: unknown }).type
          : undefined;
      if (type === "boolean") {
        return [key, true];
      }
      if (type === "number") {
        return [key, 1];
      }
      return [key, "string"];
    }),
  );
}

const spawnInteractiveProcess: InteractiveProcessRunner = async ({
  command,
  args,
  cwd,
  env,
  signal,
}) => {
  // Match launch-interactive-agent-target: npm .cmd shims cannot spawn by bare
  // name with shell:false on Windows; resolve to the Node entrypoint (no-op
  // elsewhere). Injected test runners bypass this function entirely.
  const executable = await resolveCliCommandForSpawn({ command, args, env });

  return await new Promise((resolve, reject) => {
    const child = spawn(executable.command, executable.args, {
      cwd,
      env,
      signal,
      detached: process.platform !== "win32",
      shell: false,
      stdio: "inherit",
    });

    const untrack = trackLiveChild(child);
    let termination: Promise<void> | undefined;
    const onAbort = (): void => {
      // Kick off termination once; the completion path awaits the same promise so the
      // caller never races a live child.
      termination ??= terminateChildProcessTree(child).catch(() => undefined);
    };
    if (signal?.aborted === true) {
      onAbort();
    } else {
      signal?.addEventListener("abort", onAbort, { once: true });
    }

    child.on("error", (error) => {
      untrack();
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      void (async () => {
        untrack();
        signal?.removeEventListener("abort", onAbort);
        // Resolve only once an abort-triggered termination has actually finished its child.
        if (termination !== undefined) {
          await termination;
        }
        resolve({ exitCode: code ?? 1 });
      })();
    });
  });
};
