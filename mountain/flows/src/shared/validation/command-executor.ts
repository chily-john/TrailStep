import type { ManagedCommandResult } from "@trailstep/authoring";
import { runManagedCommand } from "@trailstep/authoring";

export interface ExecuteSurfaceCommandOptions {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

export interface SurfaceCommandExecutionResult extends ManagedCommandResult {
  readonly spawnError?: string;
}

/** Quotes an argv vector for prompt/check display without changing what was executed. */
export function formatArgv(argv: readonly string[]): string {
  return argv
    .map((arg) =>
      /^[A-Za-z0-9_./:@%+=,-]+$/u.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`,
    )
    .join(" ");
}

export function substitutePlaceholders(
  value: string,
  vars: { readonly port: string; readonly artifacts: string },
): string {
  return value.replaceAll("{{port}}", vars.port).replaceAll("{{artifacts}}", vars.artifacts);
}

export function substituteArgv(
  argv: readonly string[],
  vars: { readonly port: string; readonly artifacts: string },
): string[] {
  return argv.map((arg) => substitutePlaceholders(arg, vars));
}

export function clipOutput(value: string, limit: number): string {
  if (limit <= 0) {
    return "";
  }
  if (value.length <= limit) {
    return value;
  }
  const marker = "… [truncated] …";
  if (limit <= marker.length) {
    return value.slice(0, limit);
  }
  const headLength = Math.floor((limit - marker.length) / 2);
  const tailLength = limit - marker.length - headLength;
  const tail = tailLength > 0 ? value.slice(-tailLength) : "";
  return `${value.slice(0, headLength)}${marker}${tail}`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Runs one argv command through the core managed-command primitive. Spawn
 * failures settle as a failed result so the plan can report them instead of
 * aborting other surfaces.
 */
export async function executeSurfaceCommand(
  options: ExecuteSurfaceCommandOptions,
): Promise<SurfaceCommandExecutionResult> {
  try {
    return await runManagedCommand({
      argv: options.argv,
      cwd: options.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      timeoutMs: options.timeoutMs,
    });
  } catch (error) {
    return {
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: false,
      stdout: "",
      stderr: "",
      output: "",
      truncated: false,
      spawnError: errorMessage(error),
    };
  }
}
