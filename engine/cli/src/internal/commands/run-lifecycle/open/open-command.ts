import { openAgentSession } from "../../../agents/sessions/sessions.js";
import { type CliCommand, CliUsageError } from "../../../command-contract/command-contract.js";
import { loadTrailStepConfig } from "../../../project/config/config.js";
import { projectScope } from "../../../project/scope/scope.js";
import { runStorageLifecycleIfDue } from "../../../project/storage-lifecycle/storage-lifecycle.js";

export interface OpenCommandArgs {
  readonly name?: string;
}

export const openCommand: CliCommand<OpenCommandArgs> = {
  name: "open",
  parseArgs(argv) {
    if (argv.length === 0) {
      return {};
    }
    if (argv[0] !== "open") {
      throw new CliUsageError("Expected `trailstep open`.");
    }
    if (argv.length > 2) {
      throw new CliUsageError("`trailstep open` accepts at most one agent or provider name.");
    }
    return argv[1] === undefined ? {} : { name: argv[1] };
  },
  async run(args, context) {
    const scope = await projectScope(context);
    await runStorageLifecycleIfDue({
      projectRoot: scope.projectRoot,
      entry: "open",
      runsRoot: scope.runsRoot,
      ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
      warn: (line) => context.io.writeError(line),
    });
    const config = await loadTrailStepConfig(scope.projectRoot, { homeDir: context.homeDir });
    const result = await openAgentSession({
      cwd: context.cwd,
      projectRoot: scope.projectRoot,
      config,
      requestedName: args.name,
      runner: context.agentSessionTerminalRunner,
      env: context.env,
      now: context.runNameClock,
      randomSuffix: context.runNameRandomSuffix,
    });

    if (!result.ok) {
      context.io.writeError(result.message);
      return result.exitCode;
    }

    if (result.exitCode === 0) {
      context.io.writeLine(
        `Opened TrailStep agent session ${result.sessionId} at ${result.sessionDir}`,
      );
    }

    return result.exitCode;
  },
};
