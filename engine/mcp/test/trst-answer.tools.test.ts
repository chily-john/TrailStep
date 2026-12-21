import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";
import { trstAnswer } from "../src/tools/run_control.js";
import { ToolReportError } from "../src/tools/tool_result.js";

// Thin-wrapper contract tests: trst_answer stages the answer with --json-file
// (never argv), spawns CLI `answer --machine-json`, and forwards the CLI
// payload/error envelope.

const tempRoots: string[] = [];

async function tempRoot(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterAll(async () => {
  for (const dir of tempRoots) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function eventLine(type: string, payload: Record<string, unknown>): string {
  return JSON.stringify({
    id: `evt-${type}-${Math.random().toString(36).slice(2)}`,
    runId: "run-test",
    workflowId: "wf-test",
    stepId: "step-1",
    type,
    timestamp: new Date().toISOString(),
    schemaVersion: "v0",
    payload,
  });
}

async function writeWaitRun(runDir: string): Promise<void> {
  await mkdir(join(runDir, "waits"), { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${[
      eventLine("workflow.started", { workflowRef: "./wf.ts#w" }),
      eventLine("wait.started", {
        waitId: "approval",
        kind: "input",
        message: "Approve?",
        artifactPaths: {
          requestFile: "waits/req.json",
          answerFile: "waits/approval.answer.json",
        },
      }),
    ].join("\n")}\n`,
    "utf8",
  );
  await writeFile(
    join(runDir, "waits", "req.json"),
    `${JSON.stringify({ outputSchema: { type: "object" } })}\n`,
    "utf8",
  );
}

describe("trst_answer thin CLI wrapper", () => {
  it("stages a large answer via --json-file, forwards branch/continue flags, and returns the CLI payload", async () => {
    const dir = await tempRoot("trst-answer-wrapper-");
    const argvLog = join(dir, "argv.json");
    const stagedLog = join(dir, "staged.json");
    const stub = join(dir, "stub-cli.mjs");
    await writeFile(
      stub,
      `import { readFileSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const index = argv.indexOf("--json-file");
const stagedPath = index === -1 ? undefined : argv[index + 1];
writeFileSync(process.env.MCP_ARGV_LOG, JSON.stringify(argv), "utf8");
writeFileSync(process.env.MCP_STAGED_LOG, JSON.stringify({ path: stagedPath, text: stagedPath === undefined ? "" : readFileSync(stagedPath, "utf8") }), "utf8");
process.stdout.write(JSON.stringify({ persisted: true, waitId: "approval", branchId: "track-a", answerFile: "waits/track-a.answer.json", question: "Approve?", recommendation: "{}", continued: { resumed: true, status: "running", background: true } }) + "\\n");`,
      "utf8",
    );
    const largeAnswer = { text: "é中🎉".repeat(20_000), approved: true };

    const result = await trstAnswer({
      runId: "run-test",
      waitId: "approval",
      answer: largeAnswer,
      branchId: "track-a",
      continueAfterAnswer: true,
      cwd: dir,
      cliEntry: stub,
      env: { MCP_ARGV_LOG: argvLog, MCP_STAGED_LOG: stagedLog },
    });

    expect(result).toMatchObject({
      persisted: true,
      waitId: "approval",
      branchId: "track-a",
      continued: { resumed: true, status: "running", background: true },
    });
    const argv = JSON.parse(await readFile(argvLog, "utf8")) as string[];
    expect(argv.slice(0, 3)).toEqual(["answer", "run-test", "approval"]);
    expect(argv).toContain("--json-file");
    expect(argv).toContain("--branch");
    expect(argv).toContain("track-a");
    expect(argv).toContain("--continue");
    expect(argv).toContain("--machine-json");
    expect(argv).not.toContain(JSON.stringify(largeAnswer));
    const staged = JSON.parse(await readFile(stagedLog, "utf8")) as { path: string; text: string };
    expect(staged.text).toBe(JSON.stringify(largeAnswer));
    // The staged temp file is cleaned up after the call.
    expect(existsSync(staged.path)).toBe(false);
  });

  it("spawns the real CLI to persist the answer and returns question/recommendation", async () => {
    const root = await tempRoot("trst-answer-wrapper-real-");
    const runDir = join(root, ".trailstep", "runs", "run-test");
    await writeWaitRun(runDir);
    const cliEntry = join(import.meta.dirname, "../../cli/dist/index.js");

    const answer = { url: "https://example.test", approved: true };
    const result = await trstAnswer({
      runId: "run-test",
      waitId: "approval",
      answer,
      cwd: root,
      cliEntry,
    });

    expect(result.persisted).toBe(true);
    expect(result.question).toBe("Approve?");
    expect(result.recommendation).toBe(JSON.stringify(answer));
    expect(result.branchId).toBe("root");
    expect(result.answerFile).toBe("waits/approval.answer.json");
    expect(await readFile(join(runDir, "waits", "approval.answer.json"), "utf8")).toBe(
      `${JSON.stringify(answer, null, 2)}\n`,
    );
  });

  it("maps CLI failures to structured tool errors without writing", async () => {
    const root = await tempRoot("trst-answer-wrapper-fail-");
    const runDir = join(root, ".trailstep", "runs", "run-test");
    await writeWaitRun(runDir);
    await writeFile(
      join(runDir, "waits", "req.json"),
      `${JSON.stringify({
        outputSchema: {
          type: "object",
          properties: { approved: { type: "boolean" } },
          required: ["approved"],
          additionalProperties: false,
        },
      })}\n`,
      "utf8",
    );
    const cliEntry = join(import.meta.dirname, "../../cli/dist/index.js");

    let failure: unknown;
    try {
      await trstAnswer({
        runId: "run-test",
        waitId: "approval",
        answer: { approved: "not-boolean" },
        cwd: root,
        cliEntry,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ToolReportError);
    const payload = (failure as ToolReportError).payload as {
      error: { code: string; message: string; details: Record<string, unknown> };
    };
    expect(payload.error.code).toBe("wait_answer_failed");
    expect(payload.error.message).toContain("schema validation");
    expect(existsSync(join(runDir, "waits", "approval.answer.json"))).toBe(false);
  });

  it("rejects a non-object answer as a structured usage error", async () => {
    await expect(trstAnswer({ runId: "r", waitId: "w", answer: [1, 2, 3] })).rejects.toMatchObject({
      payload: { error: { code: "usage_error" } },
    });
  });

  it("returns an actionable structured error when the CLI entry is missing", async () => {
    const dir = await tempRoot("trst-answer-wrapper-missing-");
    await expect(
      trstAnswer({
        runId: "r",
        waitId: "w",
        answer: {},
        cwd: dir,
        cliEntry: join(dir, "missing", "index.js"),
      }),
    ).rejects.toMatchObject({ payload: { error: { code: "cli_entry_not_found" } } });
  });
});
