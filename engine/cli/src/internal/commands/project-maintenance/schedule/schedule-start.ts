import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { PlainObject } from "@trailstep/core";

import { resolveCliEntry, TRAILSTEP_CLI_ENTRY_ENV } from "@trailstep/mcp";

import { ambientEnv } from "../../../../invocation/invocation.js";

const DEFAULT_VERIFY_START_TIMEOUT_MS = 10_000;
const VERIFY_POLL_INTERVAL_MS = 50;

export interface ScheduleStartRunnerOptions {
  /** Full argv after `node`: `[cliEntry, workflowRef, runName, "--input", json]`. */
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly runsRoot?: string;
  readonly runName: string;
  readonly verifyStartTimeoutMs?: number;
}

export type ScheduleStartRunner = (
  options: ScheduleStartRunnerOptions,
) => Promise<{ readonly exitCode: number }>;

export interface ScheduleStartOptions {
  readonly projectRoot: string;
  readonly workflowRef: string;
  readonly runName: string;
  readonly input: PlainObject;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly runsRoot?: string;
  readonly cliEntry?: string;
  readonly runner?: ScheduleStartRunner;
  readonly verifyStartTimeoutMs?: number;
}

export interface ScheduleStartResult {
  readonly started: boolean;
  readonly code?: "cli_entry_not_found" | "schedule_start_failed";
  readonly error?: string;
}

/** Build the exact detached CLI argv: runName immediately after workflowRef. */
export function buildScheduleStartArgv(options: {
  readonly cliEntry: string;
  readonly workflowRef: string;
  readonly runName: string;
  readonly input: PlainObject;
}): readonly string[] {
  return [
    options.cliEntry,
    options.workflowRef,
    options.runName,
    "--input",
    JSON.stringify(options.input),
  ];
}

export async function startScheduleRunInBackground(
  options: ScheduleStartOptions,
): Promise<ScheduleStartResult> {
  const env = options.env ?? ambientEnv();
  const cliEntry = resolveCliEntry(env, {
    ...(options.cliEntry === undefined ? {} : { cliEntry: options.cliEntry }),
    allowWorkspaceLookup: true,
  });
  if (cliEntry === undefined) {
    return {
      started: false,
      code: "cli_entry_not_found",
      error: `Could not resolve the @trailstep/cli entry; set ${TRAILSTEP_CLI_ENTRY_ENV}.`,
    };
  }

  const argv = buildScheduleStartArgv({
    cliEntry,
    workflowRef: options.workflowRef,
    runName: options.runName,
    input: options.input,
  });
  const runnerOptions: ScheduleStartRunnerOptions = {
    argv,
    cwd: options.projectRoot,
    env,
    runName: options.runName,
    ...(options.runsRoot === undefined ? {} : { runsRoot: options.runsRoot }),
    ...(options.verifyStartTimeoutMs === undefined
      ? {}
      : { verifyStartTimeoutMs: options.verifyStartTimeoutMs }),
  };

  if (options.runner !== undefined) {
    try {
      const result = await options.runner(runnerOptions);
      if (result.exitCode === 0) {
        return { started: true };
      }
      return {
        started: false,
        code: "schedule_start_failed",
        error: `Scheduled run exited with code ${result.exitCode}.`,
      };
    } catch (error) {
      return {
        started: false,
        code: "schedule_start_failed",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return await spawnDetached(runnerOptions);
}

async function spawnDetached(options: ScheduleStartRunnerOptions): Promise<ScheduleStartResult> {
  let spawnError: Error | undefined;
  let exit: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined;

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(process.execPath, [...options.argv], {
      cwd: options.cwd,
      env: { ...ambientEnv(), ...options.env },
      stdio: "ignore",
      detached: true,
      shell: false,
      windowsHide: true,
    });
  } catch (error) {
    return {
      started: false,
      code: "schedule_start_failed",
      error: `Could not start the scheduled run: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  child.on("error", (error: Error) => {
    spawnError = error;
  });
  child.on("exit", (code, signal) => {
    exit = { code, signal };
  });
  child.unref();

  const deadline = Date.now() + (options.verifyStartTimeoutMs ?? DEFAULT_VERIFY_START_TIMEOUT_MS);
  while (Date.now() < deadline) {
    if (spawnError !== undefined) {
      return {
        started: false,
        code: "schedule_start_failed",
        error: `Could not start the scheduled run: ${spawnError.message}`,
      };
    }
    if (exit !== undefined) {
      return describeEarlyExit(exit);
    }
    if (options.runsRoot !== undefined && (await runStarted(options.runsRoot, options.runName))) {
      return { started: true };
    }
    await sleep(Math.max(1, Math.min(VERIFY_POLL_INTERVAL_MS, deadline - Date.now())));
  }
  if (spawnError !== undefined) {
    return {
      started: false,
      code: "schedule_start_failed",
      error: `Could not start the scheduled run: ${spawnError.message}`,
    };
  }
  if (exit !== undefined) {
    return describeEarlyExit(exit);
  }
  return { started: true };
}

async function runStarted(runsRoot: string, runName: string): Promise<boolean> {
  try {
    const info = await stat(join(runsRoot, runName));
    return info.isDirectory();
  } catch {
    return false;
  }
}

function describeEarlyExit(exit: {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}): ScheduleStartResult {
  if (exit.code === 0) {
    return { started: true };
  }
  const how = exit.code === null ? `signal ${exit.signal}` : `code ${exit.code}`;
  return {
    started: false,
    code: "schedule_start_failed",
    error: `Scheduled run exited with ${how} before starting.`,
  };
}
