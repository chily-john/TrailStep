import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { authoring } from "@trailstep/core";
import { describe, expect, it } from "vitest";
import { main } from "../../../../index.js";
import { tmpProject } from "../../../../test-support/isolated.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";
import type {
  CliCommandContext,
  TrailStepCliIo,
} from "../../../command-contract/command-contract.js";
import { answerCommand } from "./answer-command.js";

const TEST_ROOT = tmpProject("trailstep-answer-tests-");

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

function waitEvent(options: {
  readonly type: Event["type"];
  readonly stepId?: string;
  readonly waitId?: string;
  readonly branchId?: string;
  readonly answerFile?: string;
  readonly requestFile?: string;
  readonly message?: string;
}): Event {
  return {
    id: `evt-${options.type}-${options.branchId ?? "root"}-${options.waitId ?? "none"}`,
    runId: "run",
    workflowId: "workflow",
    stepId: options.stepId,
    type: options.type,
    timestamp: new Date().toISOString(),
    schemaVersion: "v0",
    payload: {
      ...(options.waitId === undefined ? {} : { waitId: options.waitId }),
      ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
      ...(options.message === undefined ? {} : { message: options.message }),
      ...(options.answerFile === undefined && options.requestFile === undefined
        ? {}
        : {
            artifactPaths: {
              ...(options.requestFile === undefined ? {} : { requestFile: options.requestFile }),
              ...(options.answerFile === undefined ? {} : { answerFile: options.answerFile }),
            },
          }),
    },
  };
}

async function writeWaitRequestFixture(
  runDir: string,
  requestFile: string,
  outputSchema: Record<string, unknown> = { type: "object" },
): Promise<void> {
  const requestPath = join(runDir, ...requestFile.split("/"));
  await mkdir(dirname(requestPath), { recursive: true });
  await writeFile(requestPath, `${JSON.stringify({ outputSchema }, null, 2)}\n`, "utf8");
}

function tmpRunDir(name: string): string {
  return join(TEST_ROOT, name);
}

function createIo(): TrailStepCliIo & { readonly errors: string[]; readonly lines: string[] } {
  const errors: string[] = [];
  const lines: string[] = [];
  return {
    errors,
    lines,
    writeLine: (line: string) => lines.push(line),
    writeError: (line: string) => errors.push(line),
  };
}

function createContext(cwd: string, io: ReturnType<typeof createIo>): CliCommandContext {
  return { cwd, io, env: {} };
}

async function writeRunEvents(runDir: string, events: readonly Event[]): Promise<void> {
  await rm(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    events.map((event) => JSON.stringify(event)).join("\n"),
    "utf8",
  );
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const threeBranchWaits = [
  waitEvent({ type: "workflow.started" }),
  waitEvent({
    type: "wait.started",
    stepId: "ask",
    waitId: "ask",
    branchId: "branch-a",
    requestFile: "steps/0002-ask/waits/ask/request.json",
    answerFile: "steps/0002-ask/waits/ask/answer.json",
  }),
  waitEvent({
    type: "wait.started",
    stepId: "ask",
    waitId: "ask",
    branchId: "branch-b",
    requestFile: "steps/0003-ask/waits/ask/request.json",
    answerFile: "steps/0003-ask/waits/ask/answer.json",
  }),
  waitEvent({
    type: "wait.started",
    stepId: "ask",
    waitId: "ask",
    branchId: "branch-c",
    requestFile: "steps/0004-ask/waits/ask/request.json",
    answerFile: "steps/0004-ask/waits/ask/answer.json",
  }),
];

describe("answer command branch addressing", () => {
  it("errors with waiting branchIds for a bare ambiguous waitId and writes nothing", async () => {
    const runDir = tmpRunDir("ambiguous");
    await writeRunEvents(runDir, threeBranchWaits);
    const io = createIo();

    const exitCode = await answerCommand.run(
      { runNameOrRunDir: runDir, waitId: "ask", json: '{"approved":true}' },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(1);
    expect(io.errors.join("\n")).toContain("branch-a");
    expect(io.errors.join("\n")).toContain("branch-b");
    expect(io.errors.join("\n")).toContain("branch-c");
    expect(io.errors.join("\n")).toContain("--branch");
    await expect(pathExists(join(runDir, "steps"))).resolves.toBe(false);
  });

  it("answers only the addressed branch via --branch", async () => {
    const runDir = tmpRunDir("branch-addressed");
    await writeRunEvents(runDir, threeBranchWaits);
    await writeWaitRequestFixture(runDir, "steps/0003-ask/waits/ask/request.json");
    const io = createIo();

    const exitCode = await answerCommand.run(
      {
        runNameOrRunDir: runDir,
        waitId: "ask",
        branchId: "branch-b",
        json: '{"approved":"branch-b"}',
      },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(0);
    await expect(
      readFile(join(runDir, "steps/0003-ask/waits/ask/answer.json"), "utf8"),
    ).resolves.toContain("branch-b");
    await expect(pathExists(join(runDir, "steps/0002-ask/waits/ask/answer.json"))).resolves.toBe(
      false,
    );
    await expect(pathExists(join(runDir, "steps/0004-ask/waits/ask/answer.json"))).resolves.toBe(
      false,
    );
  });

  it("errors and writes nothing for an unknown --branch", async () => {
    const runDir = tmpRunDir("unknown-branch");
    await writeRunEvents(runDir, threeBranchWaits);
    const io = createIo();

    const exitCode = await answerCommand.run(
      {
        runNameOrRunDir: runDir,
        waitId: "ask",
        branchId: "branch-missing",
        json: '{"approved":true}',
      },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(1);
    expect(io.errors.join("\n")).toContain("branch-missing");
    await expect(pathExists(join(runDir, "steps"))).resolves.toBe(false);
  });

  it("still answers an unbranched wait by bare waitId", async () => {
    const runDir = tmpRunDir("root-wait");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "ask",
        requestFile: "steps/0001-ask/waits/ask/request.json",
        answerFile: "steps/0001-ask/waits/ask/answer.json",
      }),
    ]);
    await writeWaitRequestFixture(runDir, "steps/0001-ask/waits/ask/request.json");
    const io = createIo();

    const exitCode = await answerCommand.run(
      { runNameOrRunDir: runDir, waitId: "ask", json: '{"approved":true}' },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(0);
    await expect(
      readFile(join(runDir, "steps/0001-ask/waits/ask/answer.json"), "utf8"),
    ).resolves.toContain('"approved": true');
  });

  it("does not treat a resolved branch wait as pending for a bare waitId", async () => {
    const runDir = tmpRunDir("resolved-branch");
    await writeRunEvents(runDir, [
      ...threeBranchWaits,
      waitEvent({
        type: "wait.satisfied",
        stepId: "ask",
        waitId: "ask",
        branchId: "branch-a",
        answerFile: "steps/0002-ask/waits/ask/answer.json",
      }),
    ]);
    const io = createIo();

    const exitCode = await answerCommand.run(
      {
        runNameOrRunDir: runDir,
        waitId: "ask",
        branchId: "branch-a",
        json: '{"approved":true}',
      },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(1);
    expect(io.errors.join("\n")).toContain("branch-a");
    await expect(pathExists(join(runDir, "steps"))).resolves.toBe(false);
  });

  it("refuses a branch wait whose step has a legacy cancellation without branch identity", async () => {
    const runDir = tmpRunDir("legacy-ambiguous-cancel");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "ask",
        branchId: "branch-a",
        answerFile: "steps/0002-ask/waits/ask/answer.json",
      }),
      waitEvent({ type: "step.cancelled", stepId: "ask" }),
    ]);
    const io = createIo();

    const exitCode = await answerCommand.run(
      { runNameOrRunDir: runDir, waitId: "ask", json: '{"approved":true}' },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(1);
    expect(io.errors.join("\n")).toContain("without branch identity");
    expect(io.errors.join("\n")).toContain("branch-a");
    expect(io.errors.join("\n")).toContain("Refusing to guess");
    await expect(pathExists(join(runDir, "steps"))).resolves.toBe(false);
  });

  it("does not answer a branch wait terminated by a matching branch cancellation", async () => {
    const runDir = tmpRunDir("branch-cancelled");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "ask",
        branchId: "branch-a",
        answerFile: "steps/0002-ask/waits/ask/answer.json",
      }),
      waitEvent({ type: "step.cancelled", stepId: "ask", branchId: "branch-a" }),
    ]);
    const io = createIo();

    const exitCode = await answerCommand.run(
      {
        runNameOrRunDir: runDir,
        waitId: "ask",
        branchId: "branch-a",
        json: '{"approved":true}',
      },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(1);
    expect(io.errors.join("\n")).toContain("Pending wait not found");
    expect(io.errors.join("\n")).not.toContain("without branch identity");
    await expect(pathExists(join(runDir, "steps"))).resolves.toBe(false);
  });

  it("only considers the current lifecycle cycle for answerable waits", async () => {
    const runDir = tmpRunDir("previous-cycle-wait");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "ask",
        answerFile: "steps/0001-ask/waits/ask/answer.json",
      }),
      waitEvent({ type: "workflow.cancelled" }),
      waitEvent({ type: "workflow.resumed" }),
    ]);
    const io = createIo();

    const exitCode = await answerCommand.run(
      { runNameOrRunDir: runDir, waitId: "ask", json: '{"approved":true}' },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(1);
    expect(io.errors.join("\n")).toContain("Pending wait not found");
    await expect(pathExists(join(runDir, "steps"))).resolves.toBe(false);
  });

  it("writes the wait answer atomically so a concurrent reader never sees a partial file", async () => {
    const runDir = tmpRunDir("atomic-answer");
    const answerFile = "steps/0001-ask/waits/ask/answer.json";
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "ask",
        requestFile: "steps/0001-ask/waits/ask/request.json",
        answerFile,
      }),
    ]);
    await writeWaitRequestFixture(runDir, "steps/0001-ask/waits/ask/request.json");

    // Seed a sizeable previous answer so the concurrent reader has something
    // to observe before the replacement lands.
    const answerPath = join(runDir, answerFile);
    const oldAnswer = { blob: "old".repeat(200_000) };
    const oldText = `${JSON.stringify(oldAnswer, null, 2)}\n`;
    await mkdir(dirname(answerPath), { recursive: true });
    await writeFile(answerPath, oldText, "utf8");

    const newAnswer = { approved: true, blob: "new".repeat(200_000) };
    const newText = `${JSON.stringify(newAnswer, null, 2)}\n`;

    // Poll the answer file for the whole duration of the command. With a
    // tmp+rename write every observed snapshot must be one of the two complete
    // documents; a partial (in-place) write would show up as anything else.
    const observed: string[] = [];
    let reading = true;
    const concurrentReader = (async () => {
      while (reading) {
        try {
          const content = await readFile(answerPath, "utf8");
          if (observed.length < 50) {
            observed.push(content);
          }
        } catch {
          // A transiently missing file mid-replace is not a partial read.
        }
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
    })();

    const io = createIo();
    const exitCode = await answerCommand.run(
      { runNameOrRunDir: runDir, waitId: "ask", json: JSON.stringify(newAnswer) },
      createContext(process.cwd(), io),
    );
    reading = false;
    await concurrentReader;

    expect(exitCode).toBe(0);
    expect(io.errors).toEqual([]);
    expect(observed.length).toBeGreaterThan(0);
    for (const content of observed) {
      expect(content === oldText || content === newText).toBe(true);
    }
    await expect(readFile(answerPath, "utf8")).resolves.toBe(newText);

    // Atomic tmp+rename: no temporary file survives anywhere in the run.
    const leftovers = await readdir(runDir, { recursive: true });
    expect(leftovers.filter((file) => file.includes(".tmp"))).toEqual([]);
  });
});

describe("answer command validation seam", () => {
  it("rejects a schema-invalid answer before writing and names the schema error (AS5-2/AS2-3)", async () => {
    const runDir = tmpRunDir("invalid-schema-answer");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "publish",
        waitId: "approval",
        requestFile: "steps/0001-publish/waits/approval/request.json",
        answerFile: "steps/0001-publish/waits/approval/answer.json",
      }),
    ]);
    await writeWaitRequestFixture(runDir, "steps/0001-publish/waits/approval/request.json", {
      type: "object",
      properties: { approved: { type: "boolean" } },
      required: ["approved"],
      additionalProperties: false,
    });
    const io = createIo();

    const exitCode = await answerCommand.run(
      { runNameOrRunDir: runDir, waitId: "approval", json: '{"approved":"yes"}' },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(1);
    expect(io.errors.join("\n")).toBe(
      "Wait answer failed schema validation: /approved must be boolean",
    );
    await expect(
      pathExists(join(runDir, "steps/0001-publish/waits/approval/answer.json")),
    ).resolves.toBe(false);
  });

  it("rejects an answer path outside the run directory without writing (AS11-7)", async () => {
    const runDir = tmpRunDir("escaped-answer-path");
    const escapedPath = join(dirname(runDir), "escaped-answer.json");
    await rm(escapedPath, { force: true });
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "approve",
        waitId: "approval",
        requestFile: "steps/0001-approve/waits/approval/request.json",
        answerFile: "../escaped-answer.json",
      }),
    ]);
    await writeWaitRequestFixture(runDir, "steps/0001-approve/waits/approval/request.json");
    const io = createIo();

    const exitCode = await answerCommand.run(
      { runNameOrRunDir: runDir, waitId: "approval", json: '{"approved":true}' },
      createContext(process.cwd(), io),
    );

    expect(exitCode).toBe(1);
    expect(io.errors.join("\n")).toContain("outside the run directory");
    await expect(pathExists(escapedPath)).resolves.toBe(false);
  });
});

describe("answer command input errors (AS5-3)", () => {
  it("reports an unreadable --json-file as a clean CLI error without a fatal stack", async () => {
    const runDir = tmpRunDir("missing-json-file");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "ask",
        requestFile: "steps/0001-ask/waits/ask/request.json",
        answerFile: "steps/0001-ask/waits/ask/answer.json",
      }),
    ]);
    await writeWaitRequestFixture(runDir, "steps/0001-ask/waits/ask/request.json");
    const errors: string[] = [];
    const lines: string[] = [];

    await expect(
      main({
        argv: ["answer", runDir, "ask", "--json-file", "does-not-exist.json"],
        cwd: process.cwd(),
        env: {},
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(1);

    const output = errors.join("\n");
    expect(output).toContain("Unable to read wait answer JSON file: does-not-exist.json");
    expect(output).not.toContain("fatal error");
    expect(lines).toEqual([]);
  });
});

describe("answer command project scope", () => {
  it("answers a run at the project root from a nested directory (AS5-1)", async ({ task }) => {
    const root = join(TEST_ROOT, `${task.id}-project-scope`);
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    const runDir = join(root, ".trailstep", "runs", "nested-wait");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "ask",
        requestFile: "steps/0001-ask/waits/ask/request.json",
        answerFile: "steps/0001-ask/waits/ask/answer.json",
      }),
    ]);
    await writeWaitRequestFixture(runDir, "steps/0001-ask/waits/ask/request.json");
    const io = createIo();

    const exitCode = await answerCommand.run(
      { runNameOrRunDir: "nested-wait", waitId: "ask", json: '{"approved":true}' },
      createContext(cwd, io),
    );

    expect(exitCode).toBe(0);
    await expect(
      readFile(join(runDir, "steps/0001-ask/waits/ask/answer.json"), "utf8"),
    ).resolves.toContain('"approved": true');
    await expect(pathExists(join(cwd, ".trailstep"))).resolves.toBe(false);
  });
});

describe("answer command --machine-json contract", () => {
  it("emits one bare JSON payload with persisted fields on stdout and quiet stderr", async () => {
    const runDir = tmpRunDir("machine-json-answer");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "approval",
        message: "Approve?",
        requestFile: "steps/0001-ask/waits/approval/request.json",
        answerFile: "steps/0001-ask/waits/approval/answer.json",
      }),
    ]);
    await writeWaitRequestFixture(runDir, "steps/0001-ask/waits/approval/request.json");
    const lines: string[] = [];
    const errors: string[] = [];
    const answer = { approved: true };

    const exitCode = await main({
      argv: ["answer", runDir, "approval", "--json", JSON.stringify(answer), "--machine-json"],
      cwd: process.cwd(),
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toEqual({
      persisted: true,
      runDir: expect.stringContaining("machine-json-answer"),
      waitId: "approval",
      branchId: "root",
      answerFile: "steps/0001-ask/waits/approval/answer.json",
      question: "Approve?",
      recommendation: JSON.stringify(answer),
    });
    await expect(
      readFile(join(runDir, "steps/0001-ask/waits/approval/answer.json"), "utf8"),
    ).resolves.toContain('"approved": true');
  });

  it("emits one JSON error envelope on stderr with empty stdout for an unresolved wait", async () => {
    const runDir = tmpRunDir("machine-json-answer-missing-wait");
    await writeRunEvents(runDir, [waitEvent({ type: "workflow.started" })]);
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["answer", runDir, "approval", "--json", '{"approved":true}', "--machine-json"],
      cwd: process.cwd(),
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(lines).toEqual([]);
    expect(errors).toHaveLength(1);
    const payload = JSON.parse(errors[0] as string) as {
      error: { code: string; message: string; details: Record<string, unknown> };
    };
    expect(payload.error.code).toBe("wait_not_found");
    expect(payload.error.message).toContain("Pending wait not found");
    expect(payload.error.details.waitId).toBe("approval");
  });

  it("surfaces continue-not-started as an error envelope carrying the persisted answer report", async () => {
    const runDir = tmpRunDir("machine-json-answer-continue-fail");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "approval",
        requestFile: "steps/0001-ask/waits/approval/request.json",
        answerFile: "steps/0001-ask/waits/approval/answer.json",
      }),
    ]);
    await writeWaitRequestFixture(runDir, "steps/0001-ask/waits/approval/request.json");
    const failingCli = join(dirname(runDir), "failing-continue-cli.mjs");
    await writeFile(failingCli, "process.exit(7);\n", "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: [
        "answer",
        runDir,
        "approval",
        "--json",
        '{"approved":true}',
        "--continue",
        "--machine-json",
      ],
      cwd: process.cwd(),
      env: { TRAILSTEP_CLI_ENTRY: failingCli },
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(lines).toEqual([]);
    expect(errors).toHaveLength(1);
    const payload = JSON.parse(errors[0] as string) as {
      error: {
        code: string;
        details: {
          persisted?: boolean;
          continued?: { resumed?: boolean; error?: string };
        };
      };
    };
    expect(payload.error.code).toBe("continue_failed");
    expect(payload.error.details.persisted).toBe(true);
    expect(payload.error.details.continued?.resumed).toBe(false);
    expect(typeof payload.error.details.continued?.error).toBe("string");
  });
});

describe("answer --machine-json --continue background handoff", () => {
  it("starts the background continue in machine mode so provider stderr is captured", async () => {
    const runDir = tmpRunDir("machine-json-answer-continue-machine");
    await writeRunEvents(runDir, [
      waitEvent({ type: "workflow.started" }),
      waitEvent({
        type: "wait.started",
        stepId: "ask",
        waitId: "approval",
        message: "Approve?",
        requestFile: "steps/0001-ask/waits/approval/request.json",
        answerFile: "steps/0001-ask/waits/approval/answer.json",
      }),
    ]);
    await writeWaitRequestFixture(runDir, "steps/0001-ask/waits/approval/request.json");
    const dumpPath = join(dirname(runDir), "machine-json-answer-continue-argv.json");
    const fakeCli = join(dirname(runDir), "record-machine-continue-cli.mjs");
    await writeFile(
      fakeCli,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(dumpPath)}, JSON.stringify(process.argv));\nprocess.exit(0);\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: [
        "answer",
        runDir,
        "approval",
        "--json",
        '{"approved":true}',
        "--continue",
        "--machine-json",
      ],
      cwd: process.cwd(),
      env: { TRAILSTEP_CLI_ENTRY: fakeCli },
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      persisted: true,
      continued: { resumed: true },
    });
    const argv = JSON.parse(await readFile(dumpPath, "utf8")) as string[];
    expect(argv[2]).toBe("continue");
    expect(argv[3]).toContain("machine-json-answer-continue-machine");
    expect(argv[4]).toBe("--machine-json");
  });
});
