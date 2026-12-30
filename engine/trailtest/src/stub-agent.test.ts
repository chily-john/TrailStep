import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { WorkingAgentProcessRequest } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { createStubAgentRunner, stubProviderConfig, tmpProject } from "./index.js";

function agentRequest(outputFile: string): WorkingAgentProcessRequest {
  return {
    command: "stub-agent",
    args: [],
    cwd: dirname(dirname(outputFile)),
    shell: false,
    stdio: "pipe",
    promptFile: join(dirname(outputFile), "prompt.txt"),
    outputFile,
  };
}

describe("stubProviderConfig", () => {
  it("builds a default stub provider config and honors overrides", () => {
    expect(stubProviderConfig()).toEqual({
      version: 1,
      customProviders: { stub: { binary: "trailstep-stub-agent" } },
      agents: { default: [{ provider: "stub" }] },
    });
    expect(
      stubProviderConfig({
        provider: "local",
        agent: "small",
        binary: process.execPath,
        args: ["stub.mjs", "{{outputFile}}"],
        env: { STUB_MODE: "canned" },
      }),
    ).toEqual({
      version: 1,
      customProviders: {
        local: {
          binary: process.execPath,
          args: ["stub.mjs", "{{outputFile}}"],
          env: { STUB_MODE: "canned" },
        },
      },
      agents: { small: [{ provider: "local" }] },
    });
  });
});

describe("createStubAgentRunner", () => {
  it("writes canned outputs, forwards exit codes, and reports observed requests", async () => {
    const outputFile = join(
      tmpProject("trailtest-stub-runner-"),
      "steps",
      "0001-review",
      "output.json",
    );
    mkdirSync(dirname(outputFile), { recursive: true });
    const observed: string[] = [];
    const runner = createStubAgentRunner(
      {
        review: { output: { summary: "canned" }, exitCode: 0 },
        failing: { exitCode: 7 },
      },
      { onRequest: (request) => observed.push(request.outputFile) },
    );

    const ok = await runner(agentRequest(outputFile));
    expect(ok.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(outputFile, "utf8"))).toEqual({ summary: "canned" });
    expect(observed).toEqual([outputFile]);

    const failingFile = join(
      tmpProject("trailtest-stub-runner-fail-"),
      "steps",
      "0001-failing",
      "output.json",
    );
    mkdirSync(dirname(failingFile), { recursive: true });
    const failed = await runner(agentRequest(failingFile));
    expect(failed.exitCode).toBe(7);
  });
});
