import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRepoRoot } from "./root.js";

const repoRoot = findRepoRoot();
const CHANGED_LANE = join(repoRoot, "scripts", "changed-lane.ts");
const POLICY_LAUNCHER = join(repoRoot, "mountain", "trailstep-policy", "launch.mjs");

const createdRoots: string[] = [];

afterEach(() => {
  for (const root of createdRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };
}

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd, env: gitEnv(), encoding: "utf8" });

  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stdout}${result.stderr}`);
  }

  return result.stdout.trim();
}

function commit(repo: string, message: string): void {
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    message,
  ]);
}

function createRepo(): { readonly base: string; readonly repo: string } {
  const base = mkdtempSync(join(tmpdir(), "trailstep-changed-lane-"));
  createdRoots.push(base);
  const repo = join(base, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  return { base, repo };
}

interface BiomeStub {
  readonly bin: string;
  readonly log: string;
}

function createBiomeStub(base: string): BiomeStub {
  const bin = join(base, "biome-stub.mjs");
  const log = join(base, "biome-stub-log.json");
  const source = [
    "#!/usr/bin/env node",
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));`,
    'process.exitCode = Number(process.env.TRAILSTEP_STUB_EXIT_CODE ?? "0");',
    "",
  ].join("\n");
  writeFileSync(bin, source, "utf8");
  chmodSync(bin, 0o755);
  return { bin, log };
}

function runPolicyArch(
  cwd: string,
  args: readonly string[],
  envOverrides: Readonly<Record<string, string | undefined>> = {},
) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ["TRAILSTEP_CHANGED_BASE", "GITHUB_BASE_REF"]) {
    delete env[key];
  }
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return spawnSync(process.execPath, [POLICY_LAUNCHER, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
}

function runLane(
  cwd: string,
  args: readonly string[],
  envOverrides: Readonly<Record<string, string | undefined>> = {},
) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "TRAILSTEP_CHANGED_BASE",
    "GITHUB_BASE_REF",
    "TRAILSTEP_CHANGED_BIOME_BIN",
    "TRAILSTEP_CHANGED_TURBO_BIN",
    "TRAILSTEP_CHANGED_TSC_BIN",
    "TRAILSTEP_CHANGED_ARCH_LAUNCHER",
    "TRAILSTEP_CHANGED_PNPM_BIN",
    "TRAILSTEP_PREFLIGHT_PACK_CONSUMER",
    "TRAILSTEP_STUB_EXIT_CODE",
  ]) {
    delete env[key];
  }
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return spawnSync(process.execPath, [CHANGED_LANE, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
}

interface StubInvocation {
  readonly argv: readonly string[];
  readonly cwd: string;
}

function stubInvocation(stub: BiomeStub): StubInvocation {
  return JSON.parse(readFileSync(stub.log, "utf8")) as StubInvocation;
}

interface RecordingStub {
  readonly bin: string;
  readonly log: string;
}

function createRecordingStub(base: string, name: string): RecordingStub {
  const bin = join(base, `${name}-stub.mjs`);
  const log = join(base, `${name}-stub-log.jsonl`);
  const source = [
    "#!/usr/bin/env node",
    'import { appendFileSync } from "node:fs";',
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + "\\n");`,
    'process.exitCode = Number(process.env.TRAILSTEP_STUB_EXIT_CODE ?? "0");',
    "",
  ].join("\n");
  writeFileSync(bin, source, "utf8");
  chmodSync(bin, 0o755);
  return { bin, log };
}

function stubEntries(stub: RecordingStub): StubInvocation[] {
  if (!existsSync(stub.log)) {
    return [];
  }
  return readFileSync(stub.log, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as StubInvocation);
}

function featureFixture(
  file: string,
  options: { readonly advanceMain?: boolean } = {},
): {
  readonly base: string;
  readonly repo: string;
  readonly baseSha: string;
  readonly mainTip?: string;
} {
  const { base, repo } = createRepo();
  writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
  commit(repo, "base");
  const baseSha = git(repo, ["rev-parse", "main"]);
  git(repo, ["checkout", "-b", "feature"]);
  const absolute = join(repo, file);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, "export const changed = 1;\n");
  commit(repo, "feature work");
  if (!options.advanceMain) {
    return { base, repo, baseSha };
  }
  git(repo, ["checkout", "main"]);
  writeFileSync(join(repo, "main-only.ts"), "export const mainOnly = 1;\n");
  commit(repo, "advance main");
  const mainTip = git(repo, ["rev-parse", "main"]);
  git(repo, ["checkout", "feature"]);
  return { base, repo, baseSha, mainTip };
}

function deletionFixture(file: string): {
  readonly base: string;
  readonly repo: string;
  readonly baseSha: string;
} {
  const { base, repo } = createRepo();
  const absolute = join(repo, file);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, "export const removed = 1;\n");
  commit(repo, "base");
  const baseSha = git(repo, ["rev-parse", "main"]);
  git(repo, ["checkout", "-b", "feature"]);
  rmSync(absolute);
  commit(repo, "delete file");
  return { base, repo, baseSha };
}

function normalizePnpmCommand(command: string, scripts: Readonly<Record<string, string>>): string {
  let text = command.trim();
  if (text.startsWith("pnpm ")) text = text.slice("pnpm ".length).trim();
  if (text.startsWith("--silent ")) text = text.slice("--silent ".length).trim();
  if (text.startsWith("exec ")) text = text.slice("exec ".length).trim();
  const [head, ...rest] = text.split(/\s+/u);
  if (head !== undefined && Object.hasOwn(scripts, head)) {
    const body = scripts[head] ?? head;
    return normalizePnpmCommand(`${body}${rest.length === 0 ? "" : ` ${rest.join(" ")}`}`, scripts);
  }
  return text;
}

describe("trailstep-policy arch launcher env base", () => {
  it("resolves changed-mode env base refs in the private wrapper and leaves the generic CLI explicit-base", () => {
    const { repo } = createRepo();
    git(repo, ["checkout", "-q", "-b", "base"]);
    writeFileSync(join(repo, "pnpm-workspace.yaml"), "packages: []\n");
    mkdirSync(join(repo, ".mountain"), { recursive: true });
    writeFileSync(
      join(repo, ".mountain", "arch.manifest.json"),
      JSON.stringify({ schemaVersion: 1, trees: [{ id: "site", root: "src" }] }),
    );
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(
      join(repo, "src", "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [],
        },
        include: ["**/*.ts"],
      }),
    );
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
    commit(repo, "base");
    git(repo, ["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 2;\n");
    commit(repo, "feature work");

    const noBase = runPolicyArch(repo, ["--changed"]);
    expect(noBase.status).toBe(2);
    expect(noBase.stderr).toContain("refusing a HEAD-only diff");

    const trailstepBase = runPolicyArch(repo, ["--changed"], { TRAILSTEP_CHANGED_BASE: "base" });
    expect(trailstepBase.status, trailstepBase.stderr).toBe(0);
    expect(trailstepBase.stdout).toContain("base: merge-base HEAD base");

    const githubBase = runPolicyArch(repo, ["--changed"], { GITHUB_BASE_REF: "base" });
    expect(githubBase.status, githubBase.stderr).toBe(0);
    expect(githubBase.stdout).toContain("base: merge-base HEAD base");

    const precedence = runPolicyArch(repo, ["--changed"], {
      TRAILSTEP_CHANGED_BASE: "missing",
      GITHUB_BASE_REF: "base",
    });
    expect(precedence.status).toBe(2);
    expect(precedence.stderr).toContain('--base "missing"');

    const explicitWins = runPolicyArch(repo, ["--changed", "--base", "base"], {
      TRAILSTEP_CHANGED_BASE: "missing",
      GITHUB_BASE_REF: "also-missing",
    });
    expect(explicitWins.status, explicitWins.stderr).toBe(0);
    expect(explicitWins.stdout).toContain("base: merge-base HEAD base");
  }, 60_000);
});

describe("changed-lane lint", () => {
  it("lints only files changed since the merge-base with an explicit base", () => {
    const { base, repo } = createRepo();
    writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
    writeFileSync(join(repo, "changed.ts"), "export const changed = 1;\n");
    commit(repo, "base");

    git(repo, ["checkout", "-b", "feature"]);
    writeFileSync(join(repo, "changed.ts"), "export const changed = 2;\n");
    writeFileSync(join(repo, "added.ts"), "export const added = 1;\n");
    commit(repo, "feature work");

    git(repo, ["checkout", "main"]);
    writeFileSync(join(repo, "main-only.ts"), "export const mainOnly = 1;\n");
    commit(repo, "main work");
    git(repo, ["checkout", "feature"]);

    const stub = createBiomeStub(base);
    const result = runLane(repo, ["lint", "--base", "main"], {
      TRAILSTEP_CHANGED_BIOME_BIN: stub.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    const invocation = stubInvocation(stub);
    expect(invocation.argv).toEqual([
      "check",
      "--no-errors-on-unmatched",
      "added.ts",
      "changed.ts",
    ]);
    expect(realpathSync(invocation.cwd)).toBe(realpathSync(repo));
  });

  it("includes staged, unstaged and untracked existing files but not deletions", () => {
    const { base, repo } = createRepo();
    for (const file of ["base.ts", "staged.ts", "unstaged.ts", "deleted.ts"]) {
      writeFileSync(join(repo, file), `export const value = ${JSON.stringify(file)};\n`);
    }
    commit(repo, "base");
    git(repo, ["checkout", "-b", "feature"]);

    writeFileSync(join(repo, "unstaged.ts"), "export const value = 'dirty';\n");
    writeFileSync(join(repo, "staged.ts"), "export const value = 'staged';\n");
    git(repo, ["add", "staged.ts"]);
    rmSync(join(repo, "deleted.ts"));
    writeFileSync(join(repo, "untracked.ts"), "export const value = 'untracked';\n");

    const stub = createBiomeStub(base);
    const result = runLane(repo, ["lint", "--base", "main"], {
      TRAILSTEP_CHANGED_BIOME_BIN: stub.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(stubInvocation(stub).argv).toEqual([
      "check",
      "--no-errors-on-unmatched",
      "staged.ts",
      "unstaged.ts",
      "untracked.ts",
    ]);
  });

  it("fails closed with tried refs when no merge base exists", () => {
    const { base, repo } = createRepo();
    writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
    commit(repo, "base");

    git(repo, ["checkout", "--orphan", "isolated"]);
    git(repo, ["rm", "-rf", "--", "."]);
    writeFileSync(join(repo, "isolated.ts"), "export const isolated = 1;\n");
    commit(repo, "orphan");

    const stub = createBiomeStub(base);
    const result = runLane(repo, ["lint", "--base", "main"], {
      TRAILSTEP_CHANGED_BIOME_BIN: stub.bin,
    });

    expect(result.status).toBe(2);
    const output = result.stdout + result.stderr;
    expect(output).toContain("could not resolve a merge base");
    expect(output).toContain("Tried refs:");
    expect(output).toContain("main (no merge base with HEAD)");
    expect(output).toContain("origin/main (ref not found)");
    expect(existsSync(stub.log)).toBe(false);
  });

  it("fails closed when no base source is provided", () => {
    const { base, repo } = createRepo();
    writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
    commit(repo, "base");

    const stub = createBiomeStub(base);
    const result = runLane(repo, ["lint"], { TRAILSTEP_CHANGED_BIOME_BIN: stub.bin });

    expect(result.status).toBe(2);
    const output = result.stdout + result.stderr;
    expect(output).toContain("no base ref provided");
    expect(output).toContain("--base");
    expect(output).toContain("TRAILSTEP_CHANGED_BASE");
    expect(output).toContain("GITHUB_BASE_REF");
    expect(existsSync(stub.log)).toBe(false);
  });

  it("selects the base from environment variables with TRAILSTEP_CHANGED_BASE precedence", () => {
    const { base, repo } = createRepo();
    writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
    commit(repo, "base");
    git(repo, ["checkout", "-b", "feature"]);
    writeFileSync(join(repo, "changed.ts"), "export const changed = 1;\n");
    commit(repo, "feature work");

    const stub = createBiomeStub(base);
    const githubResult = runLane(repo, ["lint"], {
      GITHUB_BASE_REF: "main",
      TRAILSTEP_CHANGED_BIOME_BIN: stub.bin,
    });
    expect(githubResult.status, githubResult.stdout + githubResult.stderr).toBe(0);
    expect(stubInvocation(stub).argv).toEqual(["check", "--no-errors-on-unmatched", "changed.ts"]);

    const precedenceResult = runLane(repo, ["lint"], {
      TRAILSTEP_CHANGED_BASE: "main",
      GITHUB_BASE_REF: "does-not-exist",
      TRAILSTEP_CHANGED_BIOME_BIN: stub.bin,
    });
    expect(precedenceResult.status, precedenceResult.stdout + precedenceResult.stderr).toBe(0);
    expect(stubInvocation(stub).argv).toEqual(["check", "--no-errors-on-unmatched", "changed.ts"]);
  });

  it("exits 0 when the changed files are not processed by Biome", () => {
    const { repo } = createRepo();
    writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
    commit(repo, "base");
    git(repo, ["checkout", "-b", "feature"]);
    writeFileSync(join(repo, "README.md"), "# Docs\n");
    writeFileSync(join(repo, "notes.sh"), "#!/bin/sh\necho notes\n");
    writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
    mkdirSync(join(repo, ".changeset"), { recursive: true });
    writeFileSync(join(repo, ".changeset", "note.md"), "---\n---\n");
    commit(repo, "docs only");

    const biome = join(
      repoRoot,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "biome.cmd" : "biome",
    );
    expect(existsSync(biome)).toBe(true);
    const result = runLane(repo, ["lint", "--base", "main"], {
      TRAILSTEP_CHANGED_BIOME_BIN: biome,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout + result.stderr).not.toContain("No files were processed");
  }, 60_000);

  it("accepts the inline --base=<ref> argument form", () => {
    const { base, repo } = createRepo();
    writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
    commit(repo, "base");
    git(repo, ["checkout", "-b", "feature"]);
    writeFileSync(join(repo, "changed.ts"), "export const changed = 1;\n");
    commit(repo, "feature work");

    const stub = createBiomeStub(base);
    const result = runLane(repo, ["lint", "--base=main"], {
      TRAILSTEP_CHANGED_BIOME_BIN: stub.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(stubInvocation(stub).argv).toEqual(["check", "--no-errors-on-unmatched", "changed.ts"]);
  });

  it("skips the linter on a clean branch and propagates linter failures", () => {
    const clean = createRepo();
    writeFileSync(join(clean.repo, "base.ts"), "export const base = 1;\n");
    commit(clean.repo, "base");
    git(clean.repo, ["checkout", "-b", "feature"]);

    const cleanStub = createBiomeStub(clean.base);
    const cleanResult = runLane(clean.repo, ["lint", "--base", "main"], {
      TRAILSTEP_CHANGED_BIOME_BIN: cleanStub.bin,
    });
    expect(cleanResult.status).toBe(0);
    expect(cleanResult.stdout).toContain("no changed files");
    expect(existsSync(cleanStub.log)).toBe(false);

    writeFileSync(join(clean.repo, "changed.ts"), "export const changed = 1;\n");
    commit(clean.repo, "feature work");
    const failure = runLane(clean.repo, ["lint", "--base", "main"], {
      TRAILSTEP_CHANGED_BIOME_BIN: cleanStub.bin,
      TRAILSTEP_STUB_EXIT_CODE: "7",
    });
    expect(failure.status).toBe(7);
    expect(stubInvocation(cleanStub).argv).toEqual([
      "check",
      "--no-errors-on-unmatched",
      "changed.ts",
    ]);
  });
});

describe("changed-lane typecheck and test:fast", () => {
  it("runs turbo typecheck for changed packages and skips root tsc for package-only diffs", () => {
    const { base, repo, baseSha } = featureFixture("engine/core/src/changed.ts");
    const turbo = createRecordingStub(base, "turbo");
    const tsc = createRecordingStub(base, "tsc");

    const result = runLane(repo, ["typecheck", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
      TRAILSTEP_CHANGED_TSC_BIN: tsc.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    const entries = stubEntries(turbo);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.argv).toEqual([
      "run",
      "typecheck",
      `--filter=...[${baseSha}]`,
      "--output-logs=errors-only",
    ]);
    expect(realpathSync(entries[0]?.cwd ?? "")).toBe(realpathSync(repo));
    expect(stubEntries(tsc)).toEqual([]);
    expect(result.stdout).toContain("root tsconfig inputs unchanged; skipping root tsc");
  });

  it("runs root tsc when a root tsconfig input such as scripts changes", () => {
    const { base, repo, baseSha } = featureFixture("scripts/root-tool.ts");
    const turbo = createRecordingStub(base, "turbo");
    const tsc = createRecordingStub(base, "tsc");

    const result = runLane(repo, ["typecheck", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
      TRAILSTEP_CHANGED_TSC_BIN: tsc.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(stubEntries(turbo)[0]?.argv).toEqual([
      "run",
      "typecheck",
      `--filter=...[${baseSha}]`,
      "--output-logs=errors-only",
    ]);
    const tscEntries = stubEntries(tsc);
    expect(tscEntries).toHaveLength(1);
    expect(tscEntries[0]?.argv).toEqual(["--noEmit", "-p", "tsconfig.json"]);
    expect(realpathSync(tscEntries[0]?.cwd ?? "")).toBe(realpathSync(repo));
  });

  it("runs root tsc when a root *.config.ts input changes", () => {
    const { base, repo, baseSha } = featureFixture("vite.config.ts");
    const turbo = createRecordingStub(base, "turbo");
    const tsc = createRecordingStub(base, "tsc");

    const result = runLane(repo, ["typecheck", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
      TRAILSTEP_CHANGED_TSC_BIN: tsc.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(stubEntries(turbo)[0]?.argv).toEqual([
      "run",
      "typecheck",
      `--filter=...[${baseSha}]`,
      "--output-logs=errors-only",
    ]);
    expect(stubEntries(tsc)[0]?.argv).toEqual(["--noEmit", "-p", "tsconfig.json"]);
  });

  it("runs turbo typecheck for a deletion-only diff instead of skipping", () => {
    const { base, repo, baseSha } = deletionFixture("engine/core/src/removed.ts");
    const turbo = createRecordingStub(base, "turbo");
    const tsc = createRecordingStub(base, "tsc");

    const result = runLane(repo, ["typecheck", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
      TRAILSTEP_CHANGED_TSC_BIN: tsc.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    const entries = stubEntries(turbo);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.argv).toEqual([
      "run",
      "typecheck",
      `--filter=...[${baseSha}]`,
      "--output-logs=errors-only",
    ]);
    expect(stubEntries(tsc)).toEqual([]);
  });

  it("runs root tsc when a root config input is deleted", () => {
    const { base, repo, baseSha } = deletionFixture("tsconfig.json");
    const turbo = createRecordingStub(base, "turbo");
    const tsc = createRecordingStub(base, "tsc");

    const result = runLane(repo, ["typecheck", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
      TRAILSTEP_CHANGED_TSC_BIN: tsc.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(stubEntries(turbo)[0]?.argv).toEqual([
      "run",
      "typecheck",
      `--filter=...[${baseSha}]`,
      "--output-logs=errors-only",
    ]);
    expect(stubEntries(tsc)[0]?.argv).toEqual(["--noEmit", "-p", "tsconfig.json"]);
  });

  it("runs turbo test:fast for a deletion-only diff instead of skipping", () => {
    const { base, repo, baseSha } = deletionFixture("engine/core/src/removed.ts");
    const turbo = createRecordingStub(base, "turbo");

    const result = runLane(repo, ["test:fast", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    const entries = stubEntries(turbo);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.argv).toEqual([
      "run",
      "test:fast",
      `--filter=...[${baseSha}]`,
      "--output-logs=errors-only",
    ]);
  });

  it("uses the merge-base rather than the advanced base tip for typecheck and test:fast", () => {
    const { base, repo, baseSha, mainTip } = featureFixture("engine/core/src/changed.ts", {
      advanceMain: true,
    });
    expect(mainTip).toBeDefined();
    expect(mainTip).not.toBe(baseSha);
    const turbo = createRecordingStub(base, "turbo");

    const typecheck = runLane(repo, ["typecheck", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
      TRAILSTEP_CHANGED_TSC_BIN: createRecordingStub(base, "tsc").bin,
    });
    expect(typecheck.status, typecheck.stdout + typecheck.stderr).toBe(0);

    const tests = runLane(repo, ["test:fast", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
    });
    expect(tests.status, tests.stdout + tests.stderr).toBe(0);

    const entries = stubEntries(turbo);
    expect(entries.map((entry) => entry.argv)).toEqual([
      ["run", "typecheck", `--filter=...[${baseSha}]`, "--output-logs=errors-only"],
      ["run", "test:fast", `--filter=...[${baseSha}]`, "--output-logs=errors-only"],
    ]);
  });

  it("runs turbo test:fast for changed packages and propagates its failure", () => {
    const { base, repo, baseSha } = featureFixture("engine/core/src/changed.ts");
    const turbo = createRecordingStub(base, "turbo");

    const result = runLane(repo, ["test:fast", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
      TRAILSTEP_STUB_EXIT_CODE: "5",
    });

    expect(result.status).toBe(5);
    const entries = stubEntries(turbo);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.argv).toEqual([
      "run",
      "test:fast",
      `--filter=...[${baseSha}]`,
      "--output-logs=errors-only",
    ]);
  });

  it("skips changed turbo modes with a clear message on a clean branch", () => {
    const { base, repo } = createRepo();
    writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
    commit(repo, "base");
    git(repo, ["checkout", "-b", "feature"]);
    const turbo = createRecordingStub(base, "turbo");

    const result = runLane(repo, ["test:fast", "--base", "main"], {
      TRAILSTEP_CHANGED_TURBO_BIN: turbo.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("no changed files");
    expect(stubEntries(turbo)).toEqual([]);
  });
});

describe("changed-lane arch and preflight", () => {
  it("runs arch changed with the resolved merge-base commit", () => {
    const { base, repo, baseSha } = featureFixture("engine/core/src/changed.ts");
    const arch = createRecordingStub(base, "arch");

    const result = runLane(repo, ["arch", "--base", "main"], {
      TRAILSTEP_CHANGED_ARCH_LAUNCHER: arch.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    const entries = stubEntries(arch);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.argv).toEqual(["--changed", "--base", baseSha]);
    expect(realpathSync(entries[0]?.cwd ?? "")).toBe(realpathSync(repo));
  });

  it("fails closed without a base source in every new mode and never spawns a tool", () => {
    const { base, repo } = createRepo();
    writeFileSync(join(repo, "base.ts"), "export const base = 1;\n");
    commit(repo, "base");
    const stubs = {
      TRAILSTEP_CHANGED_TURBO_BIN: createRecordingStub(base, "turbo").bin,
      TRAILSTEP_CHANGED_TSC_BIN: createRecordingStub(base, "tsc").bin,
      TRAILSTEP_CHANGED_ARCH_LAUNCHER: createRecordingStub(base, "arch").bin,
      TRAILSTEP_CHANGED_PNPM_BIN: createRecordingStub(base, "pnpm").bin,
    };

    for (const mode of ["typecheck", "test:fast", "arch", "preflight"]) {
      const result = runLane(repo, [mode], stubs);
      expect(result.status, mode).toBe(2);
      expect(result.stdout + result.stderr, mode).toContain("no base ref provided");
    }
    expect(existsSync(join(base, "turbo-stub-log.jsonl"))).toBe(false);
    expect(existsSync(join(base, "tsc-stub-log.jsonl"))).toBe(false);
    expect(existsSync(join(base, "arch-stub-log.jsonl"))).toBe(false);
    expect(existsSync(join(base, "pnpm-stub-log.jsonl"))).toBe(false);
  });

  it("runs preflight stages in cheap-first order with an explicit resolved base", () => {
    const { base, repo, baseSha } = featureFixture("engine/core/src/changed.ts");
    const pnpm = createRecordingStub(base, "pnpm");

    const result = runLane(repo, ["preflight", "--base", "main"], {
      TRAILSTEP_CHANGED_PNPM_BIN: pnpm.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    const entries = stubEntries(pnpm);
    expect(entries.map((entry) => entry.argv)).toEqual([
      ["check:lockfile-sync"],
      ["check:public-packages"],
      ["exec", "node", "scripts/check-local-artifact-ignore.ts"],
      ["lint"],
      ["typecheck"],
      [
        "--filter",
        "@mountain/trailstep-policy",
        "exec",
        "vitest",
        "run",
        "src/artifacts/skill.test.ts",
        "src/artifacts/prompt.test.ts",
      ],
      ["build"],
      ["run", "pack:public:dry-run"],
      ["arch:check", "--check"],
      ["arch:check", "--changed", "--base", baseSha],
      ["arch:check", "--ratchet", "--base", baseSha],
      ["check:dead-code:gate"],
      ["test:fast"],
      ["test:e2e"],
    ]);
    for (const entry of entries) {
      expect(realpathSync(entry.cwd)).toBe(realpathSync(repo));
    }
    expect(result.stdout).toContain("skipping pack:consumer:check");
  });

  it("covers every CI-blocking root verify gate, including the dead-code gate", () => {
    const packageManifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const scripts = packageManifest.scripts ?? {};
    const required = (scripts.verify ?? "")
      .split("&&")
      .map((command) => normalizePnpmCommand(command, scripts));
    expect(required).toContain(normalizePnpmCommand("pnpm check:dead-code:gate", scripts));

    const { base, repo } = featureFixture("engine/core/src/changed.ts");
    const pnpm = createRecordingStub(base, "pnpm");
    const result = runLane(repo, ["preflight", "--base", "main"], {
      TRAILSTEP_CHANGED_PNPM_BIN: pnpm.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    const stages = new Set(
      stubEntries(pnpm).map((entry) =>
        normalizePnpmCommand(`pnpm ${entry.argv.join(" ")}`, scripts),
      ),
    );
    expect(required.filter((command) => !stages.has(command))).toEqual([]);
  });

  it("passes the merge-base rather than the advanced base tip to preflight arch stages", () => {
    const { base, repo, baseSha, mainTip } = featureFixture("engine/core/src/changed.ts", {
      advanceMain: true,
    });
    expect(mainTip).toBeDefined();
    expect(mainTip).not.toBe(baseSha);
    const pnpm = createRecordingStub(base, "pnpm");

    const result = runLane(repo, ["preflight", "--base", "main"], {
      TRAILSTEP_CHANGED_PNPM_BIN: pnpm.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    const entries = stubEntries(pnpm);
    expect(entries).toContainEqual(
      expect.objectContaining({
        argv: ["arch:check", "--changed", "--base", baseSha],
      }),
    );
    expect(entries).toContainEqual(
      expect.objectContaining({
        argv: ["arch:check", "--ratchet", "--base", baseSha],
      }),
    );
  });

  it("selects the arch base from TRAILSTEP_CHANGED_BASE and uses explicit merge-base agreement", () => {
    const { base, repo, baseSha } = featureFixture("engine/core/src/changed.ts");
    const arch = createRecordingStub(base, "arch");

    const result = runLane(repo, ["arch"], {
      TRAILSTEP_CHANGED_BASE: "main",
      TRAILSTEP_CHANGED_ARCH_LAUNCHER: arch.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(stubEntries(arch)[0]?.argv).toEqual(["--changed", "--base", baseSha]);
  });

  it("uses the merge-base rather than the advanced base tip for arch changed", () => {
    const { base, repo, baseSha, mainTip } = featureFixture("engine/core/src/changed.ts", {
      advanceMain: true,
    });
    expect(mainTip).not.toBe(baseSha);
    const arch = createRecordingStub(base, "arch");

    const result = runLane(repo, ["arch", "--base", "main"], {
      TRAILSTEP_CHANGED_ARCH_LAUNCHER: arch.bin,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(stubEntries(arch)[0]?.argv).toEqual(["--changed", "--base", baseSha]);
  });

  it("includes pack:consumer:check only behind the explicit preflight flag", () => {
    const { base, repo } = featureFixture("engine/core/src/changed.ts");
    const pnpm = createRecordingStub(base, "pnpm");

    const result = runLane(repo, ["preflight", "--base", "main"], {
      TRAILSTEP_CHANGED_PNPM_BIN: pnpm.bin,
      TRAILSTEP_PREFLIGHT_PACK_CONSUMER: "1",
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    const entries = stubEntries(pnpm);
    expect(entries.at(-1)?.argv).toEqual(["run", "pack:consumer:check"]);
    expect(entries).toHaveLength(15);
    expect(result.stdout).not.toContain("skipping pack:consumer:check");
  });

  it("stops preflight at the first failing stage", () => {
    const { base, repo } = featureFixture("engine/core/src/changed.ts");
    const pnpm = createRecordingStub(base, "pnpm");

    const result = runLane(repo, ["preflight", "--base", "main"], {
      TRAILSTEP_CHANGED_PNPM_BIN: pnpm.bin,
      TRAILSTEP_STUB_EXIT_CODE: "3",
    });

    expect(result.status).toBe(3);
    expect(stubEntries(pnpm)).toHaveLength(1);
    expect(result.stderr).toContain("failed with exit 3");
  });
});
