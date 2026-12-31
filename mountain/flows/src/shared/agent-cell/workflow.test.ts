import { execFile } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { defineWorkflow } from "@trailstep/authoring";
import { initGitRepoInto, runWorkflow, tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { AGENT_CELL_PROFILES } from "./profiles.js";
import type { AgentCellOutput } from "./schema.js";
import { agentCell } from "./workflow.js";

const execFileAsync = promisify(execFile);

const trailstepConfig = {
  version: 1,
  customProviders: { local: { binary: "local-agent" } },
  agents: { medium: [{ provider: "local" }] },
} as const;

async function readState(runDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(runDir, "state.json"), "utf8")) as Record<string, unknown>;
}

async function readBranchState(runDir: string, branchId: string): Promise<Record<string, unknown>> {
  return JSON.parse(
    await readFile(join(runDir, "branches", `${branchId}.state.json`), "utf8"),
  ) as Record<string, unknown>;
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout;
}

async function initGitRepo(): Promise<string> {
  const cwd = tmpProject("trailstep-agent-cell-git-");
  return initGitRepoInto(cwd, {
    initialBranch: "main",
    gitignore: false,
    readme: "# test\n",
    commitMessage: "initial",
  });
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function branchExists(cwd: string, branch: string): Promise<boolean> {
  try {
    await git(cwd, ["rev-parse", "--verify", branch]);
    return true;
  } catch {
    return false;
  }
}

function defined<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined.`);
  }
  return value;
}

describe("agentCell", () => {
  it("completes in one turn with typed output and observable display/notify events", async () => {
    const cwd = tmpProject("trailstep-agent-cell-single-");

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Summarize parser failures", profile: "general" },
      runName: "agent-cell-single-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "completed",
            summary: "Found the failing parser area.",
            result: "Parser fixtures need path normalization.",
            memoryPatch: "Parser failures point at Windows separators.",
            changedFiles: ["packages/parser/src/index.ts"],
            artifacts: [{ name: "Notes", path: "notes/parser.md", mediaType: "text/markdown" }],
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({
      status: "completed",
      summary: "Found the failing parser area.",
      result: "Parser fixtures need path normalization.",
      changedFiles: ["packages/parser/src/index.ts"],
      artifacts: [{ name: "Notes", path: "notes/parser.md", mediaType: "text/markdown" }],
      questionsAsked: 0,
      turns: 1,
    });
    expect(
      result.events.find((event) => event.type === "workflow.completed")?.payload,
    ).toMatchObject({ message: expect.stringContaining("Agent cell completed") });
    expect(result.events.some((event) => event.type === "step.display")).toBe(true);
    expect(result.events.some((event) => event.type === "step.progress")).toBe(true);
    expect(result.events.some((event) => event.type === "step.artifact")).toBe(true);
  });

  it("carries caller-supplied architecture rulings into every turn", async () => {
    const cwd = tmpProject("trailstep-agent-cell-architecture-");
    const architecture = `## Project architecture

### Critical product guarantees (.mountain/charter.md)

ARCH_TOKEN: run continuity is a disk read.`;
    const prompts: string[] = [];

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Fix parser path normalization", architecture, maxTurns: 3 },
      runName: "agent-cell-architecture-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        prompts.push(await readFile(request.promptFile, "utf8"));
        await writeFile(
          request.outputFile,
          JSON.stringify(
            prompts.length === 1
              ? { status: "continue", summary: "First turn done.", memoryPatch: "Continue." }
              : { status: "completed", summary: "Second turn done." },
          ),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toMatchObject({ status: "completed", turns: 2 });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("Turn: 1 of 3");
    expect(prompts[1]).toContain("Turn: 2 of 3");
    for (const prompt of prompts) {
      expect(prompt).toContain(architecture);
      expect(prompt.indexOf(architecture)).toBeLessThan(prompt.indexOf("## Mode"));
    }

    const state = await readState(result.runDir);
    expect((state["cell.input"] as { architecture?: string }).architecture).toBe(architecture);
  });

  it("carries caller-supplied verification contract into every turn and omits it when absent", async () => {
    const cwd = tmpProject("trailstep-agent-cell-verification-");
    const verification = `## Project verification contract

Source: file (.mountain/verification.json)
- edit: \`pnpm lint\``;
    const prompts: string[] = [];

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Fix parser path normalization", verification, maxTurns: 3 },
      runName: "agent-cell-verification-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        prompts.push(await readFile(request.promptFile, "utf8"));
        await writeFile(
          request.outputFile,
          JSON.stringify(
            prompts.length === 1
              ? { status: "continue", summary: "First turn done.", memoryPatch: "Continue." }
              : { status: "completed", summary: "Second turn done." },
          ),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain(verification);
    }
    const state = await readState(result.runDir);
    expect((state["cell.input"] as { verification?: string }).verification).toBe(verification);

    const absentCwd = tmpProject("trailstep-agent-cell-verification-absent-");
    let absentPrompt = "";
    const absent = await runWorkflow({
      workflow: agentCell,
      input: { task: "Summarize parser failures", maxTurns: 1 },
      runName: "agent-cell-verification-absent-run",
      cwd: absentCwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        absentPrompt = await readFile(request.promptFile, "utf8");
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Done." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });
    expect(absent.status).toBe("success");
    expect(absentPrompt).not.toContain("## Project verification contract");
  });

  it("asks multiple questions within one run and returns to agent-cell turns after answers", async () => {
    const cwd = tmpProject("trailstep-agent-cell-questions-");
    let turns = 0;

    const first = await runWorkflow({
      workflow: agentCell,
      input: { task: "Update generated snapshots?", maxTurns: 5 },
      runName: "agent-cell-question-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        turns += 1;
        const outputs = [
          {
            status: "question",
            question: "Should I update generated snapshots?",
            summary: "Tests pass only if snapshots are updated.",
            memoryPatch: "Snapshots are stale.",
          },
          {
            status: "question",
            question: "Should I include fixture docs?",
            summary: "Fixture docs may need matching updates.",
            memoryPatch: "Parent allowed snapshot updates.",
          },
          {
            status: "completed",
            summary: "Updated snapshots and fixture docs.",
            result: "All requested generated assets are aligned.",
            memoryPatch: "Parent also requested fixture docs.",
          },
        ];
        await writeFile(request.outputFile, JSON.stringify(outputs[turns - 1]), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error("Expected first run to wait.");
    }
    expect(first.wait).toMatchObject({ stepId: "ask-parent", waitId: "parent-answer" });
    await writeFile(
      join(first.runDir, first.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes, update snapshots." }),
      "utf8",
    );

    const second = await runWorkflow({
      workflow: agentCell,
      continue: { runDir: first.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        turns += 1;
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "question",
            question: "Should I include fixture docs?",
            summary: "Fixture docs may need matching updates.",
            memoryPatch: "Parent allowed snapshot updates.",
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(second.status).toBe("waiting");
    if (second.status !== "waiting") {
      throw new Error("Expected second run to wait.");
    }
    await writeFile(
      join(second.runDir, second.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes, include fixture docs." }),
      "utf8",
    );

    const third = await runWorkflow({
      workflow: agentCell,
      continue: { runDir: second.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        turns += 1;
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "completed",
            summary: "Updated snapshots and fixture docs.",
            result: "All requested generated assets are aligned.",
            memoryPatch: "Parent also requested fixture docs.",
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(third.status).toBe("success");
    if (third.status !== "success") {
      throw new Error(third.failure.message);
    }
    expect(third.output).toMatchObject({ questionsAsked: 2, turns: 3, status: "completed" });
    expect(turns).toBe(3);

    const state = await readState(third.runDir);
    expect(state["cell.memory"]).toEqual(expect.stringContaining("Snapshots are stale."));
    expect(state["cell.memory"]).toEqual(expect.stringContaining("Yes, update snapshots."));
    expect(state["cell.memory"]).toEqual(expect.stringContaining("Parent also requested"));
    expect(state["cell.answers"]).toEqual([
      { question: "Should I update generated snapshots?", answer: "Yes, update snapshots." },
      { question: "Should I include fixture docs?", answer: "Yes, include fixture docs." },
    ]);
  });

  it("does not share agent-cell memory across separate runs", async () => {
    const cwd = tmpProject("trailstep-agent-cell-memory-");
    let secondPrompt = "";

    const first = await runWorkflow({
      workflow: agentCell,
      input: { task: "First task" },
      runName: "agent-cell-first-memory-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "completed",
            summary: "First run done.",
            memoryPatch: "first-run-secret-memory",
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });
    expect(first.status).toBe("success");

    const second = await runWorkflow({
      workflow: agentCell,
      input: { task: "Second task" },
      runName: "agent-cell-second-memory-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        secondPrompt = await readFile(request.promptFile, "utf8");
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Second run done." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(second.status).toBe("success");
    expect(secondPrompt).toContain("No prior agent cell memory.");
    expect(secondPrompt).not.toContain("first-run-secret-memory");
  });

  it("keeps two agent-cell invocations in one run isolated by explicit branchId", async () => {
    const cwd = tmpProject("trailstep-agent-cell-branches-");
    const wrapper = defineWorkflow<Record<string, never>, Record<string, unknown>>({
      id: "agent-cell-branch-isolation-wrapper",
      start() {
        return [
          agentCell(
            { task: "Isolate task A", profile: "explorer", maxTurns: 3 },
            { branchId: "cell-a" },
          ),
          agentCell(
            { task: "Isolate task B", profile: "explorer", maxTurns: 3 },
            { branchId: "cell-b" },
          ),
        ];
      },
    });
    const prompts: { readonly label: "a" | "b"; readonly text: string }[] = [];

    const result = await runWorkflow({
      workflow: wrapper,
      input: {},
      runName: "agent-cell-branch-isolation-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: async (request) => {
        const prompt = await readFile(request.promptFile, "utf8");
        const label = prompt.includes("Isolate task A") ? "a" : "b";
        prompts.push({ label, text: prompt });
        const secondTurn = prompt.includes("Turn: 2 of 3");
        await writeFile(
          request.outputFile,
          JSON.stringify(
            secondTurn
              ? { status: "completed", summary: `Task ${label} completed.` }
              : {
                  status: "continue",
                  summary: `Task ${label} needs one more turn.`,
                  memoryPatch: `cell-${label}-secret`,
                },
          ),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const branches = result.output.branches as Record<
      string,
      { readonly status: string; readonly output: AgentCellOutput }
    >;
    expect(branches["cell-a"]).toMatchObject({
      status: "done",
      output: { status: "completed", summary: "Task a completed.", turns: 2 },
    });
    expect(branches["cell-b"]).toMatchObject({
      status: "done",
      output: { status: "completed", summary: "Task b completed.", turns: 2 },
    });

    const secondA = prompts.find(
      (entry) => entry.label === "a" && entry.text.includes("Turn: 2 of 3"),
    );
    const secondB = prompts.find(
      (entry) => entry.label === "b" && entry.text.includes("Turn: 2 of 3"),
    );
    expect(defined(secondA, "second turn for cell A").text).toContain("cell-a-secret");
    expect(defined(secondA, "second turn for cell A").text).not.toContain("cell-b-secret");
    expect(defined(secondB, "second turn for cell B").text).toContain("cell-b-secret");
    expect(defined(secondB, "second turn for cell B").text).not.toContain("cell-a-secret");

    const stateA = await readBranchState(result.runDir, "cell-a");
    const stateB = await readBranchState(result.runDir, "cell-b");
    expect(stateA["cell.memory"]).toEqual(expect.stringContaining("cell-a-secret"));
    expect(stateA["cell.memory"]).not.toEqual(expect.stringContaining("cell-b-secret"));
    expect(stateB["cell.memory"]).toEqual(expect.stringContaining("cell-b-secret"));
    expect(stateB["cell.memory"]).not.toEqual(expect.stringContaining("cell-a-secret"));
  });

  it("blocks clearly when maxTurns would be exceeded", async () => {
    const cwd = tmpProject("trailstep-agent-cell-max-turns-");
    let calls = 0;

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Loop forever", maxTurns: 1 },
      runName: "agent-cell-max-turns-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        calls += 1;
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "continue",
            summary: "Need another turn.",
            memoryPatch: "Still investigating.",
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(calls).toBe(1);
    expect(result.output).toMatchObject({
      status: "blocked",
      summary: "Agent cell exceeded maxTurns without completing.",
      turns: 1,
      questionsAsked: 0,
    });
  });

  it("applies focused profile defaults in prompts and honors explicit overrides", async () => {
    const cwd = tmpProject("trailstep-agent-cell-profiles-");
    const seenPrompts: string[] = [];

    for (const profileId of ["explorer", "reviewer", "implementer"] as const) {
      const profile = AGENT_CELL_PROFILES[profileId];
      const result = await runWorkflow({
        workflow: agentCell,
        input: { task: `Run ${profileId}`, profile: profileId },
        runName: `agent-cell-${profileId}-defaults-run`,
        cwd,
        trailstepConfig,
        workingAgentProcessRunner: async (request) => {
          seenPrompts.push(await readFile(request.promptFile, "utf8"));
          await writeFile(
            request.outputFile,
            JSON.stringify({ status: "completed", summary: `${profileId} done.` }),
            "utf8",
          );
          return { exitCode: 0 };
        },
      });
      expect(result.status).toBe("success");
      const prompt = defined(seenPrompts.at(-1), "profile prompt");
      expect(prompt).toContain(`Profile: ${profile.id}`);
      expect(prompt).toContain(`Mode\n\n${profile.defaultMode}:`);
      expect(prompt).toContain(`Turn: 1 of ${profile.defaultMaxTurns}`);
      expect(prompt).toContain(`Summarize mode: ${String(profile.defaultSummarize)}`);
      expect(prompt).toContain(`Focus: ${profile.focus}`);
    }

    const override = await runWorkflow({
      workflow: agentCell,
      input: {
        task: "Override profile defaults",
        profile: "reviewer",
        mode: "implement",
        maxTurns: 2,
        summarize: true,
      },
      runName: "agent-cell-profile-override-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        seenPrompts.push(await readFile(request.promptFile, "utf8"));
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Override honored." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });
    expect(override.status).toBe("success");
    const overridePrompt = defined(seenPrompts.at(-1), "override prompt");
    expect(overridePrompt).toContain("Mode\n\nimplement:");
    expect(overridePrompt).toContain("Turn: 1 of 2");
    expect(overridePrompt).toContain("Summarize mode: true");
  });

  it("honors optional cwd for agent-cell turns", async () => {
    const projectCwd = tmpProject("trailstep-agent-cell-cwd-");
    const cellCwd = join(projectCwd, "cell-cwd");
    await mkdir(cellCwd, { recursive: true });
    const seenCwds: string[] = [];

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Inspect subproject", cwd: cellCwd },
      runName: "agent-cell-cwd-run",
      projectCwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        seenCwds.push(request.cwd);
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Inspected subproject." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    expect(seenCwds).toEqual([cellCwd]);
  });

  it("blocks clearly when cwd and managed worktree are both requested", async () => {
    const cwd = tmpProject("trailstep-agent-cell-conflict-");

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Choose a cwd", cwd: ".", worktree: { enabled: true } },
      runName: "agent-cell-conflict-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async () => {
        throw new Error("agent-cell turn should not run");
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output.status).toBe("blocked");
    expect(result.output.summary).toContain("cannot specify both cwd and worktree.enabled");
    expect(Object.hasOwn(result.output, "findings")).toBe(false);
    expect(Object.hasOwn(result.output, "checks")).toBe(false);
  });

  it("creates a managed worktree and removes it after clean completion", async () => {
    const cwd = await initGitRepo();
    const runName = "agent-cell-managed-clean-run";
    const seenCwds: string[] = [];

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Inspect managed worktree", worktree: { enabled: true } },
      runName,
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        seenCwds.push(request.cwd);
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Managed worktree inspected." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const worktreePath = defined(result.output.worktreePath, "worktreePath");
    const worktreeBranch = defined(result.output.worktreeBranch, "worktreeBranch");
    expect(seenCwds).toEqual([worktreePath]);
    expect(worktreePath).toMatch(
      new RegExp(
        `${join(cwd, ".trailstep", "worktrees", runName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-[0-9a-f]{8}$`,
      ),
    );
    expect(worktreeBranch).toMatch(new RegExp(`^trailstep/cell/${runName}-[0-9a-f]{8}$`));
    expect(result.output).toMatchObject({
      worktreePath,
      worktreeBranch,
      worktreeCleanup: { requested: "auto", status: "removed" },
    });
    expect(await pathExists(worktreePath)).toBe(false);
    expect(await branchExists(cwd, worktreeBranch)).toBe(false);
    expect(
      result.events.find((event) => event.type === "workflow.completed")?.payload,
    ).toMatchObject({ message: expect.stringContaining("Worktree cleanup: removed (auto)") });
  });

  it("retains a run-created branch with unmerged commits without reporting failure", async () => {
    const cwd = await initGitRepo();
    const runName = "agent-cell-managed-commits-run";

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Commit inside managed worktree", worktree: { enabled: true } },
      runName,
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(join(request.cwd, "committed.txt"), "work\n", "utf8");
        await git(request.cwd, ["add", "committed.txt"]);
        await git(request.cwd, ["commit", "-m", "agent cell work"]);
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Committed work in worktree." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const worktreePath = defined(result.output.worktreePath, "worktreePath");
    const branch = defined(result.output.worktreeBranch, "worktreeBranch");
    expect(result.output.worktreeCleanup).toMatchObject({
      requested: "auto",
      status: "removed",
      reason: `managed branch ${branch} retained with 1 unmerged commit after worktree removal`,
    });
    expect(await pathExists(worktreePath)).toBe(false);
    expect(await branchExists(cwd, branch)).toBe(true);
    expect((await git(cwd, ["rev-list", "--count", `main..${branch}`])).trim()).toBe("1");
  });

  it("keeps clean managed worktrees when cleanup is never", async () => {
    const cwd = await initGitRepo();
    const runName = "agent-cell-managed-never-run";

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Keep managed worktree", worktree: { enabled: true, cleanup: "never" } },
      runName,
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Clean worktree kept." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const worktreePath = defined(result.output.worktreePath, "worktreePath");
    const worktreeBranch = defined(result.output.worktreeBranch, "worktreeBranch");
    expect(result.output.worktreeCleanup).toMatchObject({ requested: "never", status: "kept" });
    expect(await pathExists(worktreePath)).toBe(true);
    expect(await branchExists(cwd, worktreeBranch)).toBe(true);
  });

  it("keeps managed worktrees on blocked auto cleanup", async () => {
    const cwd = await initGitRepo();
    const runName = "agent-cell-managed-blocked-run";

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Block managed worktree", worktree: { enabled: true } },
      runName,
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "blocked", summary: "Need parent inspection." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const worktreePath = defined(result.output.worktreePath, "worktreePath");
    expect(result.output.worktreeCleanup).toMatchObject({ requested: "auto", status: "kept" });
    expect(await pathExists(worktreePath)).toBe(true);
  });

  it("removes clean managed worktrees when cleanup is always", async () => {
    const cwd = await initGitRepo();
    const runName = "agent-cell-managed-always-clean-run";

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Always clean cleanup", worktree: { enabled: true, cleanup: "always" } },
      runName,
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Clean worktree removed." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const worktreePath = defined(result.output.worktreePath, "worktreePath");
    expect(result.output.worktreeCleanup).toMatchObject({ requested: "always", status: "removed" });
    expect(await pathExists(worktreePath)).toBe(false);
  });

  it("force removes dirty managed worktrees when cleanup is always", async () => {
    const cwd = await initGitRepo();
    const runName = "agent-cell-managed-force-dirty-run";

    const result = await runWorkflow({
      workflow: agentCell,
      input: {
        task: "Always force dirty cleanup",
        worktree: { enabled: true, cleanup: "always", forceCleanup: true },
      },
      runName,
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(join(request.cwd, "dirty.txt"), "changed\n", "utf8");
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Dirty worktree force removed." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const worktreePath = defined(result.output.worktreePath, "worktreePath");
    expect(result.output.worktreeCleanup).toMatchObject({ requested: "always", status: "removed" });
    expect(await pathExists(worktreePath)).toBe(false);
  });

  it("uses explicit worktree path and retains user-supplied branches", async () => {
    const cwd = await initGitRepo();
    const branch = "user/cell-branch";
    const worktreePath = join(cwd, ".trailstep", "worktrees", "explicit-cell-worktree");

    const result = await runWorkflow({
      workflow: agentCell,
      input: {
        task: "Use supplied worktree",
        worktree: { enabled: true, path: worktreePath, branch },
      },
      runName: "agent-cell-managed-user-branch-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "User branch retained." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toMatchObject({
      worktreePath,
      worktreeBranch: branch,
      worktreeCleanup: {
        requested: "auto",
        status: "removed",
        reason: "user-supplied branch retained",
      },
    });
    expect(await pathExists(worktreePath)).toBe(false);
    expect(await branchExists(cwd, branch)).toBe(true);
  });

  it("keeps dirty managed worktrees during auto cleanup", async () => {
    const cwd = await initGitRepo();
    const runName = "agent-cell-managed-dirty-run";

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Dirty managed worktree", worktree: { enabled: true } },
      runName,
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(join(request.cwd, "dirty.txt"), "changed\n", "utf8");
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Left changes for parent." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const worktreePath = defined(result.output.worktreePath, "worktreePath");
    expect(result.output.worktreeCleanup).toMatchObject({
      requested: "auto",
      status: "kept-dirty",
    });
    expect(await pathExists(worktreePath)).toBe(true);
  });

  it("assigns unique default worktree paths and branches to invocations in one run", async () => {
    const cwd = await initGitRepo();
    const runName = "agent-cell-shared-worktree-run";
    const wrapper = defineWorkflow<Record<string, never>, Record<string, unknown>>({
      id: "agent-cell-worktree-uniqueness-wrapper",
      start() {
        return [
          agentCell(
            {
              task: "Worktree task A",
              profile: "implementer",
              worktree: { enabled: true, cleanup: "never" },
            },
            { branchId: "worktree-a" },
          ),
          agentCell(
            {
              task: "Worktree task B",
              profile: "implementer",
              worktree: { enabled: true, cleanup: "never" },
            },
            { branchId: "worktree-b" },
          ),
        ];
      },
    });

    const result = await runWorkflow({
      workflow: wrapper,
      input: {},
      runName,
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Worktree turn done." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const branches = result.output.branches as Record<string, { readonly output: AgentCellOutput }>;
    const pathA = defined(branches["worktree-a"]?.output.worktreePath, "worktree path A");
    const pathB = defined(branches["worktree-b"]?.output.worktreePath, "worktree path B");
    const branchA = defined(branches["worktree-a"]?.output.worktreeBranch, "worktree branch A");
    const branchB = defined(branches["worktree-b"]?.output.worktreeBranch, "worktree branch B");

    expect(pathA).not.toBe(pathB);
    expect(branchA).not.toBe(branchB);
    for (const worktreePath of [pathA, pathB]) {
      expect(worktreePath).toMatch(new RegExp(`\\.trailstep/worktrees/${runName}-[0-9a-f]{8}$`));
      expect(await pathExists(worktreePath)).toBe(true);
    }
    for (const branch of [branchA, branchB]) {
      expect(branch).toMatch(new RegExp(`^trailstep/cell/${runName}-[0-9a-f]{8}$`));
      expect(await branchExists(cwd, branch)).toBe(true);
    }
  });

  it("validates agent-cell turn output shape", async () => {
    const cwd = tmpProject("trailstep-agent-cell-invalid-output-");

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Return invalid output" },
      runName: "agent-cell-invalid-output-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "done", summary: "Invalid status." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected output shape validation to fail.");
    }
    expect(result.failure.message).toContain("Working agent step cell-turn");
    expect(JSON.stringify(result.failure.details)).toContain(
      "step cell-turn output failed schema validation",
    );
  });
});

const leanTrailstepConfig = {
  version: 1,
  customProviders: {},
  providers: {
    "lean-worker": {
      source: { type: "local-manifest", path: "lean-worker.trailstep-provider.json" },
      manifest: {
        schemaVersion: 1,
        id: "lean-worker",
        displayName: "Lean Worker",
        hygiene: {
          tools: { flag: "--tools" },
          skills: { flag: "--skill", disableFlag: "--no-skills" },
          mcp: { disableFlag: "--no-mcp" },
          extensions: { disableFlag: "--no-extensions" },
          contextFiles: { disableFlag: "--no-context-files" },
        },
        working: {
          supported: true,
          command: "lean-worker",
          args: [
            "--prompt-file",
            "{{promptFile}}",
            "{{tools}}",
            "{{skills}}",
            "{{mcpArgs}}",
            "{{extensionsArgs}}",
            "{{contextFilesArgs}}",
            "--output-file",
            "{{outputFile}}",
          ],
          prompt: { kind: "prompt-file" },
          output: { style: "provider-output-file" },
        },
        interactive: { supported: false },
        model: { supported: false },
        thinking: { supported: false },
      },
    },
  },
  agents: { medium: [{ provider: "lean-worker" }] },
} as const;

describe("agent-cell lean execution context", () => {
  it("emits lean hygiene args for the cell turn when the provider declares capabilities", async () => {
    const cwd = tmpProject("trailstep-agent-cell-lean-");
    const capturedArgs: (readonly string[] | undefined)[] = [];

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Run a lean agent-cell turn" },
      runName: "agent-cell-lean-run",
      cwd,
      trailstepConfig: leanTrailstepConfig,
      workingAgentProcessRunner: async (request) => {
        capturedArgs.push(request.args);
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "completed",
            summary: "Lean cell turn completed.",
            memoryPatch: "Lean hygiene args were emitted.",
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const args = capturedArgs[0] ?? [];
    expect(args).toEqual(expect.arrayContaining(["--no-skills", "--no-mcp", "--no-extensions"]));
    // Context files are loaded for the cell, so the suppression flag is absent.
    expect(args).not.toContain("--no-context-files");
    // Lean defaults: all tools (no --tools allowlist), no named skills.
    expect(args).not.toContain("--tools");
    expect(args).not.toContain("--skill");
    // Hygiene vars collapse in place: prompt file, flags, output file.
    expect(args.indexOf("--no-skills")).toBe(args.indexOf("--prompt-file") + 2);
    expect(args.indexOf("--output-file")).toBe(args.indexOf("--no-extensions") + 1);
  });

  it("enables MCP for the validator profile while keeping other hygiene lean", async () => {
    const cwd = tmpProject("trailstep-agent-cell-validator-mcp-");
    const capturedArgs: (readonly string[] | undefined)[] = [];

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Validate through the real surface", profile: "validator" },
      runName: "agent-cell-validator-mcp-run",
      cwd,
      trailstepConfig: leanTrailstepConfig,
      workingAgentProcessRunner: async (request) => {
        capturedArgs.push(request.args);
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Validator turn completed." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    const args = capturedArgs[0] ?? [];
    expect(args).not.toContain("--no-mcp");
    expect(args).toEqual(expect.arrayContaining(["--no-skills", "--no-extensions"]));
    expect(args).not.toContain("--no-context-files");
  });

  it("lets project execution config force mcp:false for the validator profile", async () => {
    const cwd = tmpProject("trailstep-agent-cell-validator-mcp-off-");
    const capturedArgs: (readonly string[] | undefined)[] = [];

    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Validate with project MCP disabled", profile: "validator" },
      runName: "agent-cell-validator-mcp-off-run",
      cwd,
      trailstepConfig: {
        ...leanTrailstepConfig,
        settings: { execution: { mcp: false } },
      },
      workingAgentProcessRunner: async (request) => {
        capturedArgs.push(request.args);
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Validator turn completed." }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    const args = capturedArgs[0] ?? [];
    expect(args).toContain("--no-mcp");
  });
});

describe("agentCell structured findings and checks aggregation", () => {
  const finding = (summary: string, severity: "blocking" | "advisory" = "advisory") => ({
    severity,
    summary,
  });
  const check = (command: string, provenance: "cell" | "runner" = "cell") => ({
    command,
    passed: true,
    provenance,
  });

  it("includes explicit empty findings and checks arrays when a terminal turn supplies them", async () => {
    const cwd = tmpProject("trailstep-agent-cell-empty-evidence-");
    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Report no findings", maxTurns: 1 },
      runName: "agent-cell-empty-evidence-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "completed",
            summary: "Nothing found.",
            findings: [],
            checks: [],
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toMatchObject({ findings: [], checks: [] });
  });

  it("aggregates, dedupes and preserves bounded findings and checks across turns", async () => {
    const cwd = tmpProject("trailstep-agent-cell-aggregate-");
    let turn = 0;
    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Aggregate evidence", maxTurns: 3 },
      runName: "agent-cell-aggregate-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        turn += 1;
        await writeFile(
          request.outputFile,
          JSON.stringify(
            turn === 1
              ? {
                  status: "continue",
                  summary: "First turn.",
                  findings: [finding("F1"), finding("F2", "blocking")],
                  checks: [check("pnpm lint")],
                }
              : {
                  status: "completed",
                  summary: "Second turn.",
                  findings: [finding("F2", "blocking"), finding("F3")],
                  checks: [check("pnpm lint"), check("pnpm test")],
                },
          ),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output.findings).toEqual([
      finding("F1"),
      finding("F2", "blocking"),
      finding("F3"),
    ]);
    expect(result.output.checks).toEqual([check("pnpm lint"), check("pnpm test")]);
    const state = await readState(result.runDir);
    expect(state["cell.findingsPresent"]).toBe(true);
    expect(state["cell.checksPresent"]).toBe(true);
    expect(state["cell.findings"]).toEqual(result.output.findings);
    expect(state["cell.checks"]).toEqual(result.output.checks);
  });

  it("tail-bounds aggregated findings to the 20 newest", async () => {
    const cwd = tmpProject("trailstep-agent-cell-bound-");
    let turn = 0;
    const result = await runWorkflow({
      workflow: agentCell,
      input: { task: "Bound evidence", maxTurns: 2 },
      runName: "agent-cell-bound-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        turn += 1;
        const findings =
          turn === 1
            ? Array.from({ length: 20 }, (_, index) => finding(`F${index}`))
            : [finding("F20")];
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: turn === 1 ? "continue" : "completed",
            summary: `Turn ${turn}.`,
            findings,
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    const summaries = (result.output.findings ?? []).map((item) => item.summary);
    expect(summaries).toHaveLength(20);
    expect(summaries[0]).toBe("F1");
    expect(summaries.at(-1)).toBe("F20");
  });

  it("does not double-add replayed turns across a question resume", async () => {
    const cwd = tmpProject("trailstep-agent-cell-replay-evidence-");
    const prompts: string[] = [];
    const runner = async (request: {
      readonly promptFile: string;
      readonly outputFile: string;
    }) => {
      const prompt = await readFile(request.promptFile, "utf8");
      prompts.push(prompt);
      await writeFile(
        request.outputFile,
        JSON.stringify(
          prompts.length === 1
            ? {
                status: "question",
                question: "Proceed?",
                summary: "Need an answer.",
                findings: [finding("F1")],
                checks: [check("C1")],
              }
            : {
                status: "completed",
                summary: "Done after answer.",
                findings: [finding("F1"), finding("F2")],
                checks: [check("C1"), check("C2")],
              },
        ),
        "utf8",
      );
      return { exitCode: 0 };
    };

    const first = await runWorkflow({
      workflow: agentCell,
      input: { task: "Keep evidence across resume", maxTurns: 3 },
      runName: "agent-cell-replay-evidence-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: runner,
    });
    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error("Expected the cell question wait.");
    }
    expect(first.wait.stepId).toBe("ask-parent");
    await writeFile(
      join(first.runDir, first.wait.artifactPaths.answerFile),
      JSON.stringify({ answer: "Yes." }),
      "utf8",
    );

    const resumed = await runWorkflow({
      workflow: agentCell,
      continue: { runDir: first.runDir },
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: runner,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(resumed.failure.message);
    }
    expect(resumed.output.findings).toEqual([finding("F1"), finding("F2")]);
    expect(resumed.output.checks).toEqual([check("C1"), check("C2")]);
    const state = await readState(resumed.runDir);
    expect(state["cell.findings"]).toEqual([finding("F1"), finding("F2")]);
    expect(state["cell.checks"]).toEqual([check("C1"), check("C2")]);
  });

  it("includes aggregated evidence on maxTurns and question-missing blocked paths", async () => {
    const cwd = tmpProject("trailstep-agent-cell-blocked-evidence-");
    const maxTurns = await runWorkflow({
      workflow: agentCell,
      input: { task: "Hit max turns", maxTurns: 1 },
      runName: "agent-cell-max-turns-evidence-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "continue",
            summary: "Still going.",
            findings: [finding("F1")],
            checks: [check("C1")],
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });
    expect(maxTurns.status).toBe("success");
    if (maxTurns.status !== "success") {
      throw new Error(maxTurns.failure.message);
    }
    expect(maxTurns.output.findings).toEqual([finding("F1")]);
    expect(maxTurns.output.checks).toEqual([check("C1")]);

    const questionMissing = await runWorkflow({
      workflow: agentCell,
      input: { task: "Ask without a question", maxTurns: 2 },
      runName: "agent-cell-question-missing-evidence-run",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "question",
            summary: "Missing question.",
            findings: [],
            checks: [],
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });
    expect(questionMissing.status).toBe("success");
    if (questionMissing.status !== "success") {
      throw new Error(questionMissing.failure.message);
    }
    expect(questionMissing.output).toMatchObject({
      status: "blocked",
      findings: [],
      checks: [],
    });
  });
});
