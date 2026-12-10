import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { readFailureCode } from "@trailstep/core";

import {
  type CliCommandContext,
  CliUsageError,
  type TrailStepCliPrompts,
} from "../internal/command-contract/command-contract.js";
import { CliInputError } from "../internal/commands/input/input.js";
import { resolveCommand } from "../internal/commands/registry/registry.js";
import { CliConfigError } from "../internal/project/config/config.js";
import { WorkflowResolutionError } from "../internal/workflows/resolution/resolution.js";
import { ambientArgv, ambientCwd, ambientEnv } from "./ambient.js";
import type { TrailStepCliIo, TrailStepMainOptions } from "./invocation.types.js";

export { runIfMain } from "./entry.js";
export type { TrailStepCliIo, TrailStepMainOptions } from "./invocation.types.js";

export async function main(options: TrailStepMainOptions = {}): Promise<number> {
  const argv = options.argv ?? ambientArgv();
  const io: TrailStepCliIo = {
    writeLine: options.io?.writeLine ?? console.log,
    writeError: options.io?.writeError ?? console.error,
  };
  const cwd = options.cwd ?? ambientCwd();

  const context: CliCommandContext = {
    cwd,
    homeDir: options.homeDir,
    io,
    prompts: "prompts" in options ? options.prompts : createTerminalPrompts(),
    eventSink: options.eventSink,
    env: options.env ?? ambientEnv(),
    processRunner: options.processRunner,
    agentSessionTerminalRunner: options.agentSessionTerminalRunner,
    workingAgentProcessRunner: options.workingAgentProcessRunner,
    skillsCliResolver: options.skillsCliResolver,
    skillsCliProcessRunner: options.skillsCliProcessRunner,
    runNameClock: options.runNameClock,
    runNameRandomSuffix: options.runNameRandomSuffix,
    packageCommandRunner: options.packageCommandRunner,
    deprecationManifest: options.deprecationManifest,
  };

  try {
    if (argv.length === 1 && argv[0] === "--version") {
      const version = await resolveCliVersion();
      io.writeLine(version);
      return 0;
    }

    const command = resolveCommand(argv);
    const args = command.parseArgs(argv);
    return await command.run(args, context);
  } catch (error) {
    if (
      error instanceof CliUsageError ||
      error instanceof CliInputError ||
      error instanceof CliConfigError ||
      error instanceof WorkflowResolutionError
    ) {
      io.writeError(error.message);
      let cause = error.cause;
      while (cause instanceof Error) {
        io.writeError(`Caused by: ${cause.message}`);
        cause = cause.cause;
      }
      return 1;
    }

    // A rejected run identifier is an expected user error, not a bug. Render
    // the typed failure message without a stack trace or raw error dump.
    const failureCode = readFailureCode(error);
    if (failureCode === "run_name_reserved" || failureCode === "run_name_invalid") {
      io.writeError(error instanceof Error ? error.message : String(error));
      return 1;
    }

    throw error;
  }
}

export function runTrailStepCli(writeLine: (line: string) => void = console.log): Promise<number> {
  return main({ io: { writeLine } });
}

function createTerminalPrompts(): TrailStepCliPrompts {
  return {
    async text(prompt) {
      const { isCancel, text } = await import("@clack/prompts");
      const answer = await text({ message: prompt });
      if (isCancel(answer)) {
        throw new CliUsageError(`Prompt cancelled: ${prompt}.`);
      }
      return String(answer);
    },
    async select(prompt, choices) {
      const { isCancel, select } = await import("@clack/prompts");
      const answer = await select({
        message: prompt,
        options: choices.map((choice) => ({ value: choice, label: choice })),
      });
      if (isCancel(answer)) {
        throw new CliUsageError(`Prompt cancelled: ${prompt}.`);
      }
      return String(answer);
    },
    async multiSelect(prompt, choices) {
      const { isCancel, multiselect } = await import("@clack/prompts");
      const answer = await multiselect({
        message: prompt,
        options: choices.map((choice) => ({ value: choice, label: choice })),
        required: true,
      });
      if (isCancel(answer)) {
        throw new CliUsageError(`Prompt cancelled: ${prompt}.`);
      }
      return answer.map(String);
    },
    async confirm(prompt) {
      const { confirm, isCancel } = await import("@clack/prompts");
      const answer = await confirm({ message: prompt });
      if (isCancel(answer)) {
        throw new CliUsageError(`Prompt cancelled: ${prompt}.`);
      }
      return answer;
    },
  };
}

async function resolveCliVersion(): Promise<string> {
  const packageRoot = await findCliPackageRoot(dirname(fileURLToPath(import.meta.url)));
  const packageJson = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
    readonly version?: unknown;
  };
  if (typeof packageJson.version !== "string" || packageJson.version.trim().length === 0) {
    throw new Error("Could not resolve @trailstep/cli package version.");
  }
  return packageJson.version;
}

async function findCliPackageRoot(startDirectory: string): Promise<string> {
  let current = startDirectory;
  while (true) {
    try {
      const packageJson = JSON.parse(await readFile(join(current, "package.json"), "utf8")) as {
        readonly name?: string;
      };
      if (packageJson.name === "@trailstep/cli") {
        return current;
      }
    } catch {
      // Not a package root; continue walking up.
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error("Could not resolve @trailstep/cli package root.");
    }
    current = parent;
  }
}
