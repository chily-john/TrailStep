import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { state, step, type Workflow } from "@trailstep/authoring";
import { initGitRepoInto, runWorkflow } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { normalizeTakeItAwayWorkflowOptions } from "../../../../shared/input-schema.js";
import type { TakeItAwayInput, TakeItAwayOutput } from "../../../../shared/shared.js";
import { STORY_STATE_KEYS } from "../../../shared/story/story-state.js";
import { openPullRequestStep } from "./step.js";

const execFileAsync = promisify(execFile);

const OUTPUT: TakeItAwayOutput = {
  status: "implemented",
  featureDocPath: "feature.md",
  implementationDocPath: "implementation.md",
  storyCount: 1,
  completedStories: ["Story 001: Build the widget exporter core"],
  summary: "Implemented the widget exporter core.",
};

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], { cwd });
  return stdout.trimEnd();
}

async function createRepoWithBareOrigin(initialBranch = "main"): Promise<{
  readonly repo: string;
  readonly bare: string;
}> {
  const repo = await mkdtemp(join(tmpdir(), "trailstep-open-pr-repo-"));
  initGitRepoInto(repo, { initialBranch });
  const bare = await mkdtemp(join(tmpdir(), "trailstep-open-pr-origin-"));
  await git(bare, ["init", "--bare"]);
  await git(repo, ["remote", "add", "origin", bare]);
  return { repo, bare };
}

async function writeFakeGh(binDir: string, body: string): Promise<string> {
  const logPath = join(binDir, "gh.log");
  await writeFile(
    join(binDir, "gh"),
    ["#!/bin/sh", `printf '%s\\n' "$*" >> ${JSON.stringify(logPath)}`, body].join("\n"),
    { mode: 0o755 },
  );
  return logPath;
}

async function runPullRequestStep(input: {
  readonly cwd: string;
  readonly takeItAwayInput: Partial<TakeItAwayInput>;
  readonly runName: string;
}) {
  const pullRequestWorkflow: Workflow<Record<string, never>, Record<string, unknown>> = {
    id: "open-pull-request-step-test",
    inputShape: {},
    start() {
      return step({ id: "seed-pr-options" }).do(async () => {
        await state.set(
          STORY_STATE_KEYS.workflowOptions,
          normalizeTakeItAwayWorkflowOptions({
            conversation: "widget exporter",
            ...input.takeItAwayInput,
          }),
        );
        return openPullRequestStep(OUTPUT);
      })({});
    },
  };

  return runWorkflow({
    workflow: pullRequestWorkflow,
    input: {},
    runName: input.runName,
    cwd: input.cwd,
  });
}

describe("openPullRequestStep", () => {
  it("pushes this run's commits before reporting an existing open PR", async () => {
    const { repo, bare } = await createRepoWithBareOrigin();
    await git(repo, ["checkout", "-b", "feature"]);
    await writeFile(join(repo, "widget.txt"), "exported widget\n", "utf8");
    await git(repo, ["add", "widget.txt"]);
    await git(repo, ["commit", "-m", "story 001"]);
    const localHead = await git(repo, ["rev-parse", "HEAD"]);

    const binDir = await mkdtemp(join(tmpdir(), "trailstep-open-pr-bin-"));
    const logPath = await writeFakeGh(
      binDir,
      'if [ "$1" = "pr" ] && [ "$2" = "list" ]; then\n  echo "https://example.test/pr/1"\n  exit 0\nfi\necho "unexpected gh call: $*" >&2\nexit 1',
    );
    const originalPath = process.env.PATH;
    process.env.PATH = `${binDir}:${originalPath ?? ""}`;
    try {
      const result = await runPullRequestStep({
        cwd: repo,
        takeItAwayInput: { pullRequest: { enabled: true, base: "main", remote: "origin" } },
        runName: "open-pr-existing-run",
      });

      expect(result.status).toBe("success");
      if (result.status !== "success") {
        throw new Error(result.failure.message);
      }
      expect(result.output.pullRequest).toEqual({
        status: "existing",
        url: "https://example.test/pr/1",
      });
      const remoteHead = await git(bare, ["rev-parse", "refs/heads/feature"]);
      expect(remoteHead).toBe(localHead);
      const log = await readFile(logPath, "utf8");
      expect(log).toContain("pr list --head feature");
      expect(log).not.toContain("pr create");
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("refuses the base branch before pushing or calling gh", async () => {
    const { repo, bare } = await createRepoWithBareOrigin("main");
    const binDir = await mkdtemp(join(tmpdir(), "trailstep-open-pr-bin-"));
    const logPath = await writeFakeGh(binDir, 'echo "unexpected gh call: $*" >&2\nexit 1');
    const originalPath = process.env.PATH;
    process.env.PATH = `${binDir}:${originalPath ?? ""}`;
    try {
      const result = await runPullRequestStep({
        cwd: repo,
        takeItAwayInput: { pullRequest: { enabled: true, base: "main", remote: "origin" } },
        runName: "open-pr-base-branch-run",
      });

      expect(result.status).toBe("success");
      if (result.status !== "success") {
        throw new Error(result.failure.message);
      }
      expect(result.output.pullRequest).toMatchObject({
        status: "skipped",
        warning: expect.stringContaining(
          "refused to create a pull request from base branch `main`",
        ),
      });
      expect((await git(bare, ["for-each-ref", "--format=%(refname)"])).trim()).toBe("");
      await expect(readFile(logPath, "utf8")).rejects.toThrow();
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("refuses the default branch when origin/HEAD is unset and leaves origin refs unchanged", async () => {
    const { repo, bare } = await createRepoWithBareOrigin("master");
    const binDir = await mkdtemp(join(tmpdir(), "trailstep-open-pr-bin-"));
    const logPath = await writeFakeGh(binDir, 'echo "unexpected gh call: $*" >&2\nexit 1');
    const originalPath = process.env.PATH;
    process.env.PATH = `${binDir}:${originalPath ?? ""}`;
    try {
      const result = await runPullRequestStep({
        cwd: repo,
        takeItAwayInput: { pullRequest: { enabled: true, base: "main", remote: "origin" } },
        runName: "open-pr-unset-origin-head-run",
      });

      expect(result.status).toBe("success");
      if (result.status !== "success") {
        throw new Error(result.failure.message);
      }
      expect(result.output.pullRequest).toMatchObject({
        status: "skipped",
        warning: expect.stringContaining(
          "refused to create a pull request from default branch `master`",
        ),
      });
      expect((await git(bare, ["for-each-ref", "--format=%(refname)"])).trim()).toBe("");
      await expect(readFile(logPath, "utf8")).rejects.toThrow();
    } finally {
      process.env.PATH = originalPath;
    }
  });
});
