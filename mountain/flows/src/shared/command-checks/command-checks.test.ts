import { describe, expect, it } from "vitest";

import { COMMAND_CHECK_LIMITS, parseCommand, validateGenericCommand } from "./command-checks.js";

function parseArgv(command: string): readonly string[] {
  const parsed = parseCommand(command);
  if (!parsed.ok) {
    throw new Error(`expected command to parse: ${parsed.reason}`);
  }
  return parsed.argv;
}

describe("parseCommand", () => {
  it("splits plain arguments and keeps quoted groups intact", () => {
    expect(parseArgv("node -e \"console.log('focused ok')\"")).toEqual([
      "node",
      "-e",
      "console.log('focused ok')",
    ]);
    expect(parseArgv("node -e 'console.log(\"ok\")'")).toEqual(["node", "-e", 'console.log("ok")']);
    expect(parseArgv("pnpm   --filter @mountain/flows   test:fast")).toEqual([
      "pnpm",
      "--filter",
      "@mountain/flows",
      "test:fast",
    ]);
  });

  it("rejects an unterminated quote", () => {
    expect(parseCommand('node -e "unterminated')).toEqual({
      ok: false,
      reason: "unterminated quoted argument",
    });
  });

  it("rejects shell metacharacters outside quotes", () => {
    for (const meta of ["|", "&", ";", "<", ">", "(", ")"]) {
      expect(parseCommand(`pnpm lint ${meta} tee`)).toEqual({
        ok: false,
        reason: `shell metacharacter '${meta}' is not allowlisted`,
      });
    }
  });

  it("rejects backtick and command substitution", () => {
    expect(parseCommand("pnpm lint `id`")).toEqual({
      ok: false,
      reason: "backtick command substitution is not allowlisted",
    });
    expect(parseCommand("pnpm lint $(id)")).toEqual({
      ok: false,
      reason: "command substitution is not allowlisted",
    });
  });

  it("rejects empty or whitespace-only commands", () => {
    expect(parseCommand("")).toEqual({ ok: false, reason: "empty command" });
    expect(parseCommand("   ")).toEqual({ ok: false, reason: "empty command" });
  });
});

describe("validateGenericCommand", () => {
  it("allows the generic executable allowlist and broad project commands", () => {
    expect(validateGenericCommand(parseArgv("pnpm lint"))).toEqual({ ok: true });
    expect(validateGenericCommand(parseArgv("pnpm verify"))).toEqual({ ok: true });
    expect(validateGenericCommand(parseArgv("pnpm test"))).toEqual({ ok: true });
    expect(validateGenericCommand(parseArgv("npm run test"))).toEqual({ ok: true });
    expect(validateGenericCommand(parseArgv('node -e "process.exit(0)"'))).toEqual({
      ok: true,
    });
    expect(validateGenericCommand(parseArgv("./trailstep-dev.sh"))).toEqual({ ok: true });
  });

  it("restricts git to status, diff and rev-parse", () => {
    expect(validateGenericCommand(parseArgv("git status"))).toEqual({ ok: true });
    expect(validateGenericCommand(parseArgv("git diff --stat"))).toEqual({ ok: true });
    expect(validateGenericCommand(parseArgv("git rev-parse HEAD"))).toEqual({ ok: true });
    expect(validateGenericCommand(parseArgv("git push origin main"))).toEqual({
      ok: false,
      reason: "git subcommand 'push' is not allowlisted",
    });
  });

  it("rejects executables outside the allowlist", () => {
    expect(validateGenericCommand(parseArgv("rm -rf dist"))).toEqual({
      ok: false,
      reason: "command 'rm' is not allowlisted",
    });
    expect(validateGenericCommand([])).toEqual({
      ok: false,
      reason: "command '' is not allowlisted",
    });
  });
});

describe("COMMAND_CHECK_LIMITS", () => {
  it("pins the shared runner bounds", () => {
    expect(COMMAND_CHECK_LIMITS).toEqual({
      maxCommands: 5,
      defaultTimeoutMs: 120_000,
      verifyTimeoutMs: 300_000,
      maxBuffer: 256 * 1024,
      defaultOutputLimit: 4_000,
      excerptLimit: 1_000,
    });
  });
});
