import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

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

/** Resolves a contract path against its base, leaving absolute values absolute. */
export function resolveAgainstCwd(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value);
}

/** True when `candidate` is the same as or nested under `root`. */
export function isPathWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel.length === 0 || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Resolves a path and returns it only when it stays inside one of `allowedRoots`. */
function resolveContainedPath(
  cwd: string,
  value: string,
  allowedRoots: readonly string[],
): string | undefined {
  const candidate = resolveAgainstCwd(cwd, value);
  return allowedRoots.some((root) => isPathWithin(root, candidate)) ? candidate : undefined;
}

/**
 * Resolves the real path of an existing path or its nearest existing ancestor
 * plus the remaining missing segments. Used so a symlink inside an allowed root
 * cannot escape containment to a target outside it.
 */
async function realPathForContainment(value: string): Promise<string> {
  let current = resolve(value);
  const missing: string[] = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return missing.length === 0 ? real : resolve(real, ...missing.reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        // ELOOP and other resolution failures fail closed with the unresolved path.
        return current;
      }
      const parent = dirname(current);
      if (parent === current) {
        return current;
      }
      missing.push(basename(current));
      current = parent;
    }
  }
}

/**
 * Lexical containment plus realpath containment: returns the resolved candidate
 * only when it and its nearest existing ancestor stay inside one of
 * `allowedRoots`. A symlink inside a root that points outside fails closed.
 */
export async function resolveContainedPathReal(
  cwd: string,
  value: string,
  allowedRoots: readonly string[],
): Promise<string | undefined> {
  const candidate = resolveContainedPath(cwd, value, allowedRoots);
  if (candidate === undefined) {
    return undefined;
  }
  const candidateReal = await realPathForContainment(candidate);
  for (const root of allowedRoots) {
    const rootReal = await realPathForContainment(root);
    if (isPathWithin(rootReal, candidateReal)) {
      return candidate;
    }
  }
  return undefined;
}

/** Shared bound for cleanup, artifact persistence, and notification work. */
export const CLEANUP_TIMEOUT_MS = 7_000;

export type TimeoutOutcome<T> =
  | { readonly status: "fulfilled"; readonly value: T }
  | { readonly status: "rejected"; readonly reason: unknown }
  | { readonly status: "timedOut" };

/** Races a promise against a bounded cleanup budget, preserving its outcome. */
export function withCleanupTimeout<T>(promise: Promise<T>, ms: number): Promise<TimeoutOutcome<T>> {
  return new Promise((resolveTimeout) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      resolveTimeout({ status: "timedOut" });
    }, ms);
    timer.unref?.();
    promise.then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolveTimeout({ status: "fulfilled", value });
      },
      (reason: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolveTimeout({ status: "rejected", reason });
      },
    );
  });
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
