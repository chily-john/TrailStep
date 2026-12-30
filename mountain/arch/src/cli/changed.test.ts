import { describe, expect, it } from "vitest";
import { listChangedFiles } from "./changed.js";
import type { GitResult, GitRunner } from "./checks/checks.js";

const STATUS = "status --porcelain=v1 -z --untracked-files=normal";

function ok(stdout: string): GitResult {
  return { ok: true, stdout, stderr: "" };
}

function fail(stderr = ""): GitResult {
  return { ok: false, stdout: "", stderr };
}

function gitFrom(commands: Readonly<Record<string, GitResult>>): {
  readonly git: GitRunner;
  readonly seen: string[];
} {
  const seen: string[] = [];
  const git: GitRunner = (args) => {
    const command = args.join(" ");
    seen.push(command);
    const result = commands[command];
    if (result === undefined) {
      return fail(`unexpected: ${command}`);
    }
    return result;
  };
  return { git, seen };
}

describe("changed-file base selection", () => {
  it("uses an explicit base merge base and separates deletions", () => {
    const { git } = gitFrom({
      [STATUS]: ok(""),
      "rev-parse --verify --quiet origin/main^{commit}": ok("base-sha\n"),
      "merge-base HEAD origin/main": ok("abcdef1234567890\n"),
      "diff --name-status -z abcdef1234567890...HEAD --": ok("M\0src/a.ts\0D\0src/gone.ts\0"),
    });

    const changed = listChangedFiles("/repo", git, { base: "origin/main" });

    expect(changed.base).toBe("merge-base HEAD origin/main (abcdef123456)");
    expect(changed.dirty).toBe(false);
    expect(changed.touched).toEqual(["src/a.ts"]);
    expect(changed.deleted).toEqual(["src/gone.ts"]);
    expect(changed.nonSource).toEqual([]);
  });

  it("selects the base from the environment with TRAILSTEP_CHANGED_BASE precedence and origin mapping", () => {
    const { git, seen } = gitFrom({
      [STATUS]: ok(""),
      "rev-parse --verify --quiet main^{commit}": fail("unknown revision"),
      "rev-parse --verify --quiet origin/main^{commit}": ok("base-sha\n"),
      "merge-base HEAD origin/main": ok("merge-sha\n"),
      "diff --name-status -z merge-sha...HEAD --": ok("A\0src/new.ts\0"),
    });

    const changed = listChangedFiles("/repo", git, {
      env: { TRAILSTEP_CHANGED_BASE: "main", GITHUB_BASE_REF: "other" },
    });

    expect(changed.base).toBe("merge-base HEAD origin/main (merge-sha)");
    expect(changed.touched).toEqual(["src/new.ts"]);
    expect(seen).not.toContain("rev-parse --verify --quiet other^{commit}");
  });

  it("falls back to GITHUB_BASE_REF when TRAILSTEP_CHANGED_BASE is absent", () => {
    const { git } = gitFrom({
      [STATUS]: ok(""),
      "rev-parse --verify --quiet release^{commit}": ok("release-sha\n"),
      "merge-base HEAD release": ok("release-base\n"),
      "diff --name-status -z release-base...HEAD --": ok("M\0src/release.ts\0"),
    });

    const changed = listChangedFiles("/repo", git, {
      env: { GITHUB_BASE_REF: "release" },
    });

    expect(changed.base).toBe("merge-base HEAD release (release-base)");
    expect(changed.touched).toEqual(["src/release.ts"]);
  });

  it("fails closed when no merge base can be resolved instead of falling back to HEAD", () => {
    const commands: Record<string, GitResult> = { [STATUS]: ok("") };
    const { git, seen } = gitFrom(commands);

    expect(() => listChangedFiles("/repo", git)).toThrow(
      /no merge base could be resolved for HEAD.*refusing a HEAD-only diff/,
    );
    expect(seen.some((command) => command.startsWith("diff "))).toBe(false);
  });

  it("fails closed when an explicit base resolves but has no merge base", () => {
    const { git, seen } = gitFrom({
      [STATUS]: ok(""),
      "rev-parse --verify --quiet origin/main^{commit}": ok("base-sha\n"),
      "merge-base HEAD origin/main": fail("no common ancestor"),
    });

    expect(() => listChangedFiles("/repo", git, { base: "origin/main" })).toThrow(
      /--base "origin\/main" has no merge base with HEAD.*refusing a HEAD-only diff/,
    );
    expect(seen.some((command) => command.startsWith("diff "))).toBe(false);
  });

  it("includes staged, unstaged and untracked files when an explicit base is dirty", () => {
    const { git } = gitFrom({
      [STATUS]: ok(" M src/tracked.ts\0 M src/committed.ts\0?? src/untracked.ts\0"),
      "rev-parse --verify --quiet origin/main^{commit}": ok("base-sha\n"),
      "merge-base HEAD origin/main": ok("abcdef1234567890\n"),
      "diff --name-status -z abcdef1234567890...HEAD --": ok("M\0src/committed.ts\0"),
      "diff --name-status -z HEAD --": ok("M\0src/tracked.ts\0D\0src/removed.ts\0"),
      "ls-files --others --exclude-standard -z": ok("src/untracked.ts\0README.md\0"),
    });

    const changed = listChangedFiles("/repo", git, { base: "origin/main" });

    expect(changed.base).toBe("merge-base HEAD origin/main (abcdef123456) + dirty working tree");
    expect(changed.dirty).toBe(true);
    expect(changed.touched).toEqual(["src/committed.ts", "src/tracked.ts", "src/untracked.ts"]);
    expect(changed.deleted).toEqual(["src/removed.ts"]);
    expect(changed.nonSource).toEqual(["README.md"]);
  });

  it("supports explicit --base HEAD as the push-to-main no-op", () => {
    const { git } = gitFrom({
      [STATUS]: ok(""),
      "rev-parse --verify --quiet HEAD^{commit}": ok("head-sha\n"),
      "merge-base HEAD HEAD": ok("head-sha\n"),
      "diff --name-status -z head-sha...HEAD --": ok(""),
    });

    const changed = listChangedFiles("/repo", git, { base: "HEAD" });

    expect(changed.base).toBe("merge-base HEAD HEAD (head-sha)");
    expect(changed.touched).toEqual([]);
    expect(changed.deleted).toEqual([]);
  });
});
