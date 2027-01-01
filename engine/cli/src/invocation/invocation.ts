import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { readFailureCode } from "@trailstep/core";
import { resolveAgentSessionTarget } from "../internal/agents/sessions/sessions.js";
import {
  argvRequestsMachineJson,
  type CliCommandContext,
  CliCommandError,
  CliUsageError,
  type MachineFailure,
  type TrailStepCliPrompts,
  usageText,
  writeMachineFailure,
} from "../internal/command-contract/command-contract.js";
import { CliInputError } from "../internal/commands/input/input.js";
import { resolveCommand } from "../internal/commands/registry/registry.js";
import { CliConfigError, loadTrailStepConfig } from "../internal/project/config/config.js";
import { projectWorkspace } from "../internal/project/scope/scope.js";
import {
  resolveWorkflowReference,
  WorkflowResolutionError,
} from "../internal/workflows/resolution/resolution.js";
import {
  ambientArgv,
  ambientCwd,
  ambientEnv,
  ambientStdinIsTty,
  ambientStdoutIsTty,
} from "./ambient.js";
import type { TrailStepCliIo, TrailStepMainOptions } from "./invocation.types.js";

export { runIfMain } from "./entry.js";
export type { TrailStepCliIo, TrailStepMainOptions } from "./invocation.types.js";
export { ambientEnv };

export async function main(options: TrailStepMainOptions = {}): Promise<number> {
  const argv = options.argv ?? ambientArgv();
  const io: TrailStepCliIo = {
    writeLine: options.io?.writeLine ?? console.log,
    writeError: options.io?.writeError ?? console.error,
    isTTY: options.io?.isTTY ?? ambientStdoutIsTty(),
  };
  const cwd = options.cwd ?? ambientCwd();
  const machineJson = argvRequestsMachineJson(argv);
  const interactive =
    options.stdin !== undefined ? options.stdin.isTTY === true : ambientStdinIsTty();

  const context: CliCommandContext = {
    cwd,
    homeDir: options.homeDir,
    io,
    prompts:
      "prompts" in options ? options.prompts : interactive ? createTerminalPrompts() : undefined,
    eventSink: options.eventSink,
    env: options.env ?? ambientEnv(),
    signal: options.signal,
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

    if (isHelpRequest(argv)) {
      // `help` is only a help spelling when no workflow/agent/provider claims
      // that name; a registered target named `help` must stay reachable.
      if (argv[0] !== "help" || !(await hasNamedTarget("help", context))) {
        io.writeLine(usageText);
        return 0;
      }
    }

    const command = resolveCommand(argv);
    const args = command.parseArgs(argv);
    return await command.run(args, context);
  } catch (error) {
    if (machineJson) {
      return writeMachineFailure(io, machineFailureFor(error));
    }

    if (error instanceof CliCommandError) {
      io.writeError(error.message);
      return error.exitCode;
    }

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

    // A rejected run identifier or an unreadable run trail is an expected
    // user error, not a bug. Render the typed failure message without a stack
    // trace or raw error dump.
    const failureCode = readFailureCode(error);
    if (
      failureCode === "run_name_reserved" ||
      failureCode === "run_name_invalid" ||
      failureCode === "resume_target_not_found"
    ) {
      io.writeError(error instanceof Error ? error.message : String(error));
      return 1;
    }

    if (error instanceof SyntaxError) {
      io.writeError(`Invalid JSON input: ${error.message}`);
      return 1;
    }

    const operationalMessage = formatNodeOperationalError(error);
    if (operationalMessage !== undefined) {
      io.writeError(operationalMessage);
      return 1;
    }

    throw error;
  }
}

function isHelpRequest(argv: readonly string[]): boolean {
  const first = argv[0];
  return first === "help" || first === "--help" || first === "-h";
}

async function hasNamedTarget(token: string, context: CliCommandContext): Promise<boolean> {
  try {
    const workspace = await projectWorkspace(context);
    const workflow = await resolveWorkflowReference(token, {
      cwd: workspace.invocationCwd,
      projectRoot: workspace.projectRoot,
      homeDir: workspace.homeDir,
    });
    if (workflow !== undefined) {
      return true;
    }
    const config = await loadTrailStepConfig(workspace.projectRoot, { homeDir: workspace.homeDir });
    try {
      resolveAgentSessionTarget({ config, requestedName: token });
      return true;
    } catch {
      return false;
    }
  } catch {
    return false;
  }
}

const NODE_OPERATIONAL_ERROR_CODES = new Set([
  "EACCES",
  "EBUSY",
  "EEXIST",
  "EISDIR",
  "EMFILE",
  "ENFILE",
  "ENOENT",
  "ENOSPC",
  "ENOTDIR",
  "EPERM",
  "EROFS",
]);

function machineFailureFor(error: unknown): MachineFailure {
  if (error instanceof CliCommandError) {
    return {
      code: error.code,
      message: error.message,
      details: error.details,
      exitCode: error.exitCode,
    };
  }

  if (error instanceof CliUsageError) {
    return { code: "usage_error", message: error.reason, details: {} };
  }

  if (error instanceof CliInputError) {
    return {
      code: error.code ?? "input_error",
      message: error.message,
      details: error.details ?? {},
    };
  }

  if (error instanceof CliConfigError) {
    return { code: "config_error", message: error.message, details: {} };
  }

  if (error instanceof WorkflowResolutionError) {
    return {
      code: /not found|Missing workflow export/iu.test(error.message)
        ? "workflow_not_found"
        : "workflow_resolution_failed",
      message: error.message,
      details: {},
    };
  }

  const failureCode = readFailureCode(error);
  if (failureCode !== undefined) {
    return {
      code: failureCode,
      message: error instanceof Error ? error.message : String(error),
      details: readFailureDetails(error),
    };
  }

  if (error instanceof SyntaxError) {
    return { code: "input_error", message: `Invalid JSON input: ${error.message}`, details: {} };
  }

  const operationalMessage = formatNodeOperationalError(error);
  if (operationalMessage !== undefined) {
    return {
      code: "operational_error",
      message: operationalMessage,
      details: { nodeCode: readNodeErrorCode(error) },
    };
  }

  return {
    code: "internal_error",
    message: error instanceof Error ? error.message : String(error),
    details: {},
  };
}

function readFailureDetails(error: unknown): unknown {
  if (typeof error !== "object" || error === null || !("failure" in error)) {
    return undefined;
  }
  const failure: unknown = (error as { readonly failure?: unknown }).failure;
  if (typeof failure !== "object" || failure === null || !("details" in failure)) {
    return undefined;
  }
  return (failure as { readonly details?: unknown }).details;
}

function readNodeErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function formatNodeOperationalError(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  if (typeof code !== "string" || !NODE_OPERATIONAL_ERROR_CODES.has(code)) {
    return undefined;
  }
  return error instanceof Error ? error.message : String(error);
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
