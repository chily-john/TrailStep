import type { Event } from "@trailstep/core";
import { runWorkflow } from "@trailstep/core";

import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { maybeWriteRunUpdateNotice } from "../../../notices/updates/run-update-notice.js";
import {
  loadTrailStepProjectConfig,
  writeConfigScopeErrors,
} from "../../../project/config/config.js";
import { resolveProjectRoot } from "../../../project/root/root.js";
import { resolveRunsRoot } from "../../../project/runs-root/runs-root.js";
import { resolveWorkflowReference } from "../../../workflows/resolution/resolution.js";
import { writeRunWorkflowRef } from "../../wait-run/wait-run.js";
import { generateRunName } from "./generate-run-name.js";
import { applyInputOverrides } from "./input-overrides.js";
import { loadJsonInput } from "./load-run-input.js";
import { parseRunInvocation } from "./parse-run-invocation.js";
import type { RunCommandArgs } from "./run-command.types.js";
import { createTerminalEventLogger } from "./terminal-event-logger.js";

export const runCommand: CliCommand<RunCommandArgs> = {
  name: "run",
  parseArgs(argv: readonly string[]): RunCommandArgs {
    return parseRunInvocation(argv);
  },
  async run(args: RunCommandArgs, context: CliCommandContext): Promise<number> {
    const { cwd, io } = context;
    await maybeWriteRunUpdateNotice(context);
    const baseInput = await loadJsonInput(args.input, cwd);
    // The project root decides where config, the workflow registry and run artifacts live.
    // `cwd` stays the execution directory the agents run in.
    const projectRoot = await resolveProjectRoot({ cwd, env: context.env });
    const projectConfig = await loadTrailStepProjectConfig(projectRoot, {
      homeDir: context.homeDir,
    });
    writeConfigScopeErrors(io, projectConfig.configErrors);
    const trailstepConfig = projectConfig.trailstepConfig;
    const resolvedWorkflow = await resolveWorkflowReference(args.workflowId, {
      cwd,
      projectRoot,
      homeDir: context.homeDir,
    });

    if (!resolvedWorkflow) {
      io.writeError(
        `Workflow not found: ${args.workflowId}. Run trailstep workflows to see available workflows.`,
      );
      return 1;
    }

    const input = applyInputOverrides(baseInput, args.inputOverrides, resolvedWorkflow.workflow);

    const terminalEventLogger = createTerminalEventLogger(io);
    const eventSink = (event: Event): void | Promise<void> => {
      terminalEventLogger(event);
      return context.eventSink?.(event);
    };

    const sharedRunOptions = {
      workflow: resolvedWorkflow.workflow,
      // `projectCwd` is where prompts and artifacts resolve; `cwd` is where agents run.
      projectCwd: projectRoot,
      cwd,
      runsRoot: resolveRunsRoot({ cwd: projectRoot, env: context.env }),
      eventSink,
      env: context.env,
      ...(context.processRunner === undefined ? {} : { processRunner: context.processRunner }),
      ...(context.workingAgentProcessRunner === undefined
        ? {}
        : { workingAgentProcessRunner: context.workingAgentProcessRunner }),
      ...(trailstepConfig === undefined ? {} : { trailstepConfig }),
    };

    const workflowRunName =
      args.workflowRunName ??
      generateRunName({
        workflowRef: resolvedWorkflow.workflowRef,
        now: context.runNameClock,
        randomSuffix: context.runNameRandomSuffix,
      });

    const result = await runWorkflow({
      ...sharedRunOptions,
      input: input ?? {},
      runName: workflowRunName,
    });

    await writeRunWorkflowRef(result.runDir, args.workflowId);

    if (result.status === "success") {
      io.writeLine(`Workflow completed: ${resolvedWorkflow.id} at ${result.runDir}`);
      return 0;
    }

    if (result.status === "waiting") {
      io.writeLine(`Workflow waiting: ${result.runId}`);
      io.writeLine("");
      io.writeLine(`Waiting for ${result.wait.waitId}:`);
      io.writeLine(`  ${result.wait.message}`);
      if (result.wait.retryAfterSeconds !== undefined) {
        io.writeLine(`  Retry after: ${result.wait.retryAfterSeconds}s`);
      }
      io.writeLine("");
      if (result.wait.kind === "check") {
        io.writeLine("Continue check with:");
        io.writeLine(`  trailstep continue ${result.runId}`);
      } else {
        io.writeLine("Answer with:");
        io.writeLine(
          `  trailstep answer ${result.runId} ${result.wait.waitId} --json '{"approved":true}'`,
        );
      }
      return 0;
    }

    if (result.status === "cancelled") {
      io.writeLine(`Workflow cancelled: ${result.runId}`);
      return 0;
    }

    io.writeError(
      `Workflow failed: ${resolvedWorkflow.id} at ${result.runDir}: ${result.failure.message}`,
    );
    return 1;
  },
};
