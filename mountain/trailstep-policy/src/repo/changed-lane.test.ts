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
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRepoRoot } from "./root.js";

const repoRoot = findRepoRoot();
const CHANGED_LANE = join(repoRoot, "scripts", "changed-lane.ts");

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
  });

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
