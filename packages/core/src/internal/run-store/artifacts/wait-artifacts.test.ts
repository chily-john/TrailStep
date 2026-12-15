import { access, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { persistWaitAnswer, readWaitRequest, writeWaitRequest } from "./wait-artifacts.js";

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

describe("wait request artifacts", () => {
  it("writes a request atomically with the historical JSON bytes and reads it back", async () => {
    const runDir = await makeRunDir("wait-request");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    const request = {
      stepId: "publish",
      waitId: "approval",
      kind: "input",
      message: "Approve?",
      phaseIndex: 0,
      outputSchema: approvalSchema,
    };

    await writeWaitRequest(join(runDir, ...requestFile.split("/")), request);

    await expect(readFile(join(runDir, ...requestFile.split("/")), "utf8")).resolves.toBe(
      `${JSON.stringify(request, null, 2)}\n`,
    );
    expect(
      (await readdir(runDir, { recursive: true })).filter((name) => name.includes(".tmp")),
    ).toEqual([]);

    const read = await readWaitRequest({ runDir, requestFile });
    expect(read).toEqual({
      status: "found",
      request: {
        kind: "input",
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
});

describe("persistWaitAnswer", () => {
  it("persists a schema-valid answer atomically into the run-relative answer file", async () => {
    const runDir = await makeRunDir("wait-answer-persist");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    const answerFile = "steps/0001-publish/waits/approval/answer.json";
    await writeWaitRequest(join(runDir, ...requestFile.split("/")), {
      stepId: "publish",
      waitId: "approval",
      kind: "input",
      phaseIndex: 0,
      outputSchema: approvalSchema,
    });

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
    await writeWaitRequest(join(runDir, ...requestFile.split("/")), {
      stepId: "publish",
      waitId: "approval",
      kind: "input",
      phaseIndex: 0,
      outputSchema: approvalSchema,
    });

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

  it("rejects an answer path outside the run directory without writing (AS11-7)", async () => {
    const root = await makeRunDir("wait-answer-escape");
    const runDir = join(root, "run");
    const requestFile = "steps/0001-publish/waits/approval/request.json";
    await writeWaitRequest(join(runDir, ...requestFile.split("/")), {
      stepId: "publish",
      waitId: "approval",
      kind: "input",
      phaseIndex: 0,
      outputSchema: approvalSchema,
    });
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
});
