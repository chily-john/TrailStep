import type { AmbientProcess } from "./invocation.types.js";

declare const process: AmbientProcess;

/**
 * The composition root's single ambient boundary: the only place in this
 * package that reads `process.argv`, `process.cwd`, `process.env`,
 * `process.stdin` or `process.stdout`. `main()` defaults from these functions
 * so a zero-argument call behaves like a real CLI invocation, while every
 * capability receives its values as parameters.
 */
export function ambientArgv(): readonly string[] {
  return process?.argv.slice(2) ?? [];
}

export function ambientCwd(): string {
  return process?.cwd() ?? ".";
}

export function ambientEnv(): Record<string, string | undefined> {
  return process?.env ?? {};
}

export function ambientStdinIsTty(): boolean {
  return process?.stdin?.isTTY === true;
}

/** Whether the ambient stdout is an interactive terminal. */
export function ambientStdoutIsTty(): boolean {
  return process?.stdout?.isTTY === true;
}
