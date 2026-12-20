import { access, mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveWaitArtifactPaths } from "./step-artifacts.js";
import {
  createWaitRequest,
  persistWaitAnswer,
  readWaitAnswer,
  readWaitRequest,
  writeWaitRequest,
} from "./wait-artifacts.js";

async function makeRunDir(prefix: string): Promise<string> {
  return await mkdtemp(join(tmpdir(), `trailstep-core-${prefix}-`));
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const approvalSchema = {
  type: "object",
  properties: { approved: { type: "boolean" } },
  required: ["approved"],
  additionalProperties: false,
};

async function writeCanonicalRequest(
  runDir: string,
  requestFile: string,
  overrides: Partial<Parameters<typeof createWaitRequest>[0]> = {},
): Promise<void> {
  const request = createWaitRequest({
    stepId: "publish",
    waitId: "approval",
    kind: "input",
    message: "Approve?",
    phaseIndex: 0,
    outputSchema: approvalSchema,
    ...overrides,
  });
  await writeWaitRequest(join(runDir, ...requestFile.split("/")), request);
}

describe("wait request artifacts", () => {
  it("writes a request atomically with the historical JSON bytes and reads every field back", async () => {
    const runDir = await makeRunDir("wait-request");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    const request = createWaitRequest({
      stepId: "publish",
      waitId: "approval",
      kind: "check",
      message: "Waiting for CI",
      phaseIndex: 2,
      retryAfterSeconds: 30,
      outputSchema: approvalSchema,
    });

    await writeWaitRequest(join(runDir, ...requestFile.split("/")), request);

    await expect(readFile(join(runDir, ...requestFile.split("/")), "utf8")).resolves.toBe(
      `${JSON.stringify(request, null, 2)}\n`,
    );
    expect(
      (await readdir(runDir, { recursive: true })).filter((name) => name.includes(".tmp")),
    ).toEqual([]);

    const read = await readWaitRequest({ runDir, requestFile });
    expect(read).toEqual({ status: "found", request });
  });

  it("keeps reading legacy minimal request artifacts with canonical defaults", async () => {
    const runDir = await makeRunDir("wait-request-legacy");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    const requestPath = join(runDir, ...requestFile.split("/"));
    await mkdir(dirname(requestPath), { recursive: true });
    await writeFile(requestPath, `${JSON.stringify({ outputSchema: approvalSchema })}\n`, "utf8");

    const read = await readWaitRequest({ runDir, requestFile });
    expect(read).toEqual({
      status: "found",
      request: {
        stepId: "",
        waitId: "",
        kind: "input",
        phaseIndex: 0,
        outputSchema: approvalSchema,
      },
    });
  });

  it("reports missing, unreadable, schema-less and unsafe request artifacts", async () => {
    const runDir = await makeRunDir("wait-request-read");
    await expect(
      readWaitRequest({ runDir, requestFile: "steps/0001-a/waits/w/request.json" }),
    ).resolves.toEqual({ status: "missing" });

    await expect(
      readWaitRequest({ runDir, requestFile: "../outside-request.json" }),
    ).resolves.toMatchObject({ status: "invalid", reason: "invalid-path" });
    await expect(readWaitRequest({ runDir, requestFile: "events.jsonl" })).resolves.toMatchObject({
      status: "invalid",
      reason: "invalid-path",
    });

    const directory = join(runDir, "steps/0001-a/waits/w");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "request.json"), "{not json", "utf8");
    await expect(
      readWaitRequest({ runDir, requestFile: "steps/0001-a/waits/w/request.json" }),
    ).resolves.toMatchObject({ status: "invalid", reason: "unreadable" });

    await writeFile(join(directory, "request.json"), '{"stepId":"a"}', "utf8");
    await expect(
      readWaitRequest({ runDir, requestFile: "steps/0001-a/waits/w/request.json" }),
    ).resolves.toMatchObject({ status: "invalid", reason: "missing-output-schema" });
  });

  it("rejects a request path that escapes the run directory through a symlink", async () => {
    const root = await makeRunDir("wait-request-symlink");
    const runDir = join(root, "run");
    const outside = join(root, "outside");
    await mkdir(join(runDir, "steps/0001-a/waits"), { recursive: true });
    await mkdir(outside, { recursive: true });
    const requestFile = "steps/0001-a/waits/w/request.json";
    await writeFile(join(outside, "request.json"), '{"outputSchema":{}}\n', "utf8");
    await symlink(outside, join(runDir, "steps/0001-a/waits/w"));

    const read = await readWaitRequest({ runDir, requestFile });
    expect(read).toEqual({
      status: "invalid",
      reason: "invalid-path",
      message: `Wait request path resolves outside the run directory through a symlink: ${requestFile}`,
    });
  });
});

describe("readWaitAnswer", () => {
  it("reports missing, parses and schema-asserts a valid answer, and rejects invalid answers", async () => {
    const runDir = await makeRunDir("wait-answer-read");
    const answerFile = "steps/0001-publish/waits/approval/answer.json";

    await expect(
      readWaitAnswer({
        runDir,
        answerFile,
        outputSchema: approvalSchema,
        label: "step publish wait approval answer",
      }),
    ).resolves.toEqual({ status: "missing" });

    const answerPath = join(runDir, ...answerFile.split("/"));
    await mkdir(dirname(answerPath), { recursive: true });
    await writeFile(answerPath, `${JSON.stringify({ approved: true })}\n`, "utf8");
    await expect(
      readWaitAnswer({
        runDir,
        answerFile,
        outputSchema: approvalSchema,
        label: "step publish wait approval answer",
      }),
    ).resolves.toEqual({ status: "found", output: { approved: true } });

    await writeFile(answerPath, `${JSON.stringify({ approved: "yes" })}\n`, "utf8");
    await expect(
      readWaitAnswer({
        runDir,
        answerFile,
        outputSchema: approvalSchema,
        label: "step publish wait approval answer",
      }),
    ).rejects.toThrow(/step publish wait approval answer failed schema validation/u);

    await writeFile(answerPath, "[]\n", "utf8");
    await expect(
      readWaitAnswer({
        runDir,
        answerFile,
        outputSchema: approvalSchema,
        label: "step publish wait approval answer",
      }),
    ).rejects.toThrow(/must be a plain object/u);
  });

  it("refuses to read reserved run artifacts as wait answers", async () => {
    const runDir = await makeRunDir("wait-answer-read-reserved");
    await writeFile(join(runDir, "events.jsonl"), '{"type":"workflow.started"}\n', "utf8");

    await expect(
      readWaitAnswer({
        runDir,
        answerFile: "events.jsonl",
        outputSchema: approvalSchema,
        label: "step publish wait approval answer",
      }),
    ).rejects.toThrow(/not a wait answer artifact/u);
  });
});

describe("persistWaitAnswer", () => {
  it("persists a schema-valid answer atomically into the run-relative answer file", async () => {
    const runDir = await makeRunDir("wait-answer-persist");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    const answerFile = "steps/0001-publish/waits/approval/answer.json";
    await writeCanonicalRequest(runDir, requestFile);

    const result = await persistWaitAnswer({
      runDir,
      requestFile,
      answerFile,
      answer: { approved: true },
    });

    expect(result).toEqual({
      status: "persisted",
      answerFile,
      answerPath: join(runDir, ...answerFile.split("/")),
    });
    await expect(readFile(join(runDir, ...answerFile.split("/")), "utf8")).resolves.toBe(
      `${JSON.stringify({ approved: true }, null, 2)}\n`,
    );
  });

  it("rejects a schema-invalid answer before any file is written", async () => {
    const runDir = await makeRunDir("wait-answer-invalid");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    const answerFile = "steps/0001-publish/waits/approval/answer.json";
    await writeCanonicalRequest(runDir, requestFile);

    const result = await persistWaitAnswer({
      runDir,
      requestFile,
      answerFile,
      answer: { approved: "yes" },
    });

    expect(result).toEqual({
      status: "rejected",
      reason: "invalid-answer",
      message: "Wait answer failed schema validation: /approved must be boolean",
    });
    await expect(pathExists(join(runDir, ...answerFile.split("/")))).resolves.toBe(false);
  });

  it("rejects an answer path that escapes the run directory through a symlink", async () => {
    const root = await makeRunDir("wait-answer-symlink");
    const runDir = join(root, "run");
    const outside = join(root, "outside");
    const requestFile = "steps/0001-publish/waits/safe/request.json";
    await writeCanonicalRequest(runDir, requestFile);
    await mkdir(outside, { recursive: true });
    await mkdir(join(runDir, "steps/0001-publish/waits"), { recursive: true });
    await symlink(outside, join(runDir, "steps/0001-publish/waits/approval"));
    const answerFile = "steps/0001-publish/waits/approval/answer.json";

    const result = await persistWaitAnswer({
      runDir,
      requestFile,
      answerFile,
      answer: { approved: true },
    });

    expect(result).toEqual({
      status: "rejected",
      reason: "invalid-answer-path",
      message: `Wait answer path resolves outside the run directory through a symlink: ${answerFile}`,
    });
    await expect(pathExists(join(outside, "answer.json"))).resolves.toBe(false);
    await expect(
      readWaitAnswer({
        runDir,
        answerFile,
        outputSchema: approvalSchema,
        label: "step publish wait approval answer",
      }),
    ).rejects.toThrow(/resolves outside the run directory through a symlink/u);
  });

  it("allows a symlinked run directory when artifacts resolve inside it", async () => {
    const root = await makeRunDir("wait-answer-symlinked-run");
    const realRunDir = join(root, "real-run");
    const linkedRunDir = join(root, "linked-run");
    await mkdir(realRunDir, { recursive: true });
    await symlink(realRunDir, linkedRunDir);
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    const answerFile = "steps/0001-publish/waits/approval/answer.json";
    await writeCanonicalRequest(linkedRunDir, requestFile);

    const result = await persistWaitAnswer({
      runDir: linkedRunDir,
      requestFile,
      answerFile,
      answer: { approved: true },
    });

    expect(result).toEqual({
      status: "persisted",
      answerFile,
      answerPath: join(linkedRunDir, ...answerFile.split("/")),
    });
    await expect(readFile(join(realRunDir, ...answerFile.split("/")), "utf8")).resolves.toBe(
      `${JSON.stringify({ approved: true }, null, 2)}\n`,
    );
  });

  it("rejects an answer path outside the run directory without writing (AS11-7)", async () => {
    const root = await makeRunDir("wait-answer-escape");
    const runDir = join(root, "run");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    await writeCanonicalRequest(runDir, requestFile);
    const escapedPath = join(dirname(runDir), "escaped-answer.json");

    const result = await persistWaitAnswer({
      runDir,
      requestFile,
      answerFile: "../escaped-answer.json",
      answer: { approved: true },
    });

    expect(result).toMatchObject({ status: "rejected", reason: "invalid-answer-path" });
    if (result.status === "rejected") {
      expect(result.message).toContain("outside the run directory");
    }
    await expect(pathExists(escapedPath)).resolves.toBe(false);
  });

  it.each([
    "events.jsonl",
    "state.json",
    "global-state.json",
    "run.lock",
    "cancel.json",
    ".trailstep-pin.json",
    "branches/root.state.json",
    "steps/0001-publish/output.json",
    "steps/0001-publish/waits/approval/request.json",
  ])("rejects the reserved run artifact answer path %s without writing", async (answerFile) => {
    const runDir = await makeRunDir("wait-answer-reserved");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    await writeCanonicalRequest(runDir, requestFile);

    const result = await persistWaitAnswer({
      runDir,
      requestFile,
      answerFile,
      answer: { approved: true },
    });

    expect(result).toMatchObject({ status: "rejected", reason: "invalid-answer-path" });
    await expect(pathExists(join(runDir, ...answerFile.split("/")))).resolves.toBe(
      answerFile === requestFile,
    );
  });

  it("cannot overwrite events.jsonl with answer JSON", async () => {
    const runDir = await makeRunDir("wait-answer-events");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    await writeCanonicalRequest(runDir, requestFile);
    const eventsPath = join(runDir, "events.jsonl");
    const trail = '{"type":"workflow.started"}\n';
    await writeFile(eventsPath, trail, "utf8");

    const result = await persistWaitAnswer({
      runDir,
      requestFile,
      answerFile: "events.jsonl",
      answer: { approved: true },
    });

    expect(result).toMatchObject({ status: "rejected", reason: "invalid-answer-path" });
    await expect(readFile(eventsPath, "utf8")).resolves.toBe(trail);
  });

  it("rejects when the wait has no readable request to validate against", async () => {
    const runDir = await makeRunDir("wait-answer-missing-request");
    const answerFile = "steps/0001-publish/waits/approval/answer.json";

    const missing = await persistWaitAnswer({
      runDir,
      answerFile,
      answer: { approved: true },
    });
    expect(missing).toMatchObject({ status: "rejected", reason: "missing-request" });
    await expect(pathExists(join(runDir, ...answerFile.split("/")))).resolves.toBe(false);

    const unreadable = await persistWaitAnswer({
      runDir,
      requestFile: "steps/0001-publish/waits/approval/request.json",
      answerFile,
      answer: { approved: true },
    });
    expect(unreadable).toMatchObject({ status: "rejected", reason: "missing-request" });

    const unsafe = await persistWaitAnswer({
      runDir,
      requestFile: "../outside-request.json",
      answerFile,
      answer: { approved: true },
    });
    expect(unsafe).toMatchObject({ status: "rejected", reason: "invalid-request" });
    await expect(pathExists(join(runDir, ...answerFile.split("/")))).resolves.toBe(false);
  });

  describe("resolveWaitArtifactPaths", () => {
    it("rejects a traversing wait id and keeps reserved names nested under the wait directory", () => {
      expect(() =>
        resolveWaitArtifactPaths({
          runDir: "/run",
          stepArtifactId: "0001-publish",
          waitId: "../../../../events.jsonl",
        }),
      ).toThrow(/single path-safe segment/u);
      expect(() =>
        resolveWaitArtifactPaths({
          runDir: "/run",
          stepArtifactId: "0001-publish",
          waitId: "..",
        }),
      ).toThrow(/single path-safe segment/u);

      const nested = resolveWaitArtifactPaths({
        runDir: "/run",
        stepArtifactId: "0001-publish",
        waitId: "events.jsonl",
      });
      expect(nested.runRelative).toEqual({
        requestFile: "steps/0001-publish/waits/events.jsonl/request.json",
        answerFile: "steps/0001-publish/waits/events.jsonl/answer.json",
      });
      expect(nested.requestFile).toBe("/run/steps/0001-publish/waits/events.jsonl/request.json");
    });
  });
});
