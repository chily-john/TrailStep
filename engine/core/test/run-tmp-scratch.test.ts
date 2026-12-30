import { mkdtemp, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { done, step, subPrompt, type Workflow } from "../src/api/authoring.js";
import {
  applyStorageLifecycle,
  parseTrailStepConfig,
  runWorkflow,
  TRAILSTEP_TMP_DIR_ENV,
  trailstepRunTmpDir,
  trailstepScratchInstruction,
  trailstepTmpArchiveDir,
  type WorkingAgentProcessRequest,
} from "../src/index.js";
import { tmpDir, withEnv } from "./fixtures/isolated.test-support.js";

function workingWorkflow(
  mode: "working" | "interactive" = "working",
): Workflow<{ task: string }, { answer: string }> {
  return {
    id: `run-tmp-${mode}-workflow`,
    inputShape: { task: "string" },
    outputShape: { answer: "string" },
    agents: { reviewer: { size: "medium" } },
    start(input) {
      return step({ id: "review" })
        .prompt(({ input: stepInput }) => `Review ${stepInput.task}.`, {
          output: { answer: "string" },
          agent: "reviewer",
          ...(mode === "interactive" ? { mode: "interactive" as const } : {}),
        })
        .do((output) => done(output))(input);
    },
  };
}

function customProviderConfig(
  env: Record<string, string>,
): ReturnType<typeof parseTrailStepConfig> {
  return parseTrailStepConfig({
    version: 1,
    customProviders: {
      worker: { binary: "worker-agent", env },
    },
    agents: { medium: [{ provider: "worker" }] },
  });
}

function manifestConfig(options: {
  readonly working: "single" | "two-phase" | "interactive";
  readonly env: Record<string, string>;
}): ReturnType<typeof parseTrailStepConfig> {
  const working =
    options.working === "two-phase"
      ? {
          supported: true,
          command: "worker",
          args: ["--prompt-file", "{{promptFile}}"],
          prompt: { kind: "prompt-file" as const },
          output: { style: "stdout-json-envelope", parsing: { resultField: "result" } },
          followUp: {
            supported: true,
            sessionIdFlag: "--session",
            resumeArgs: [
              "--resume",
              "{{sessionId}}",
              "--prompt-file",
              "{{promptFile}}",
              "--output-file",
              "{{outputFile}}",
            ],
          },
        }
      : {
          supported: true,
          command: "worker",
          args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
          prompt: { kind: "prompt-file" as const },
          output: { style: "provider-output-file" },
        };
  return parseTrailStepConfig({
    version: 1,
    providers: {
      worker: {
        source: { type: "local-package", packageName: "@acme/worker", spec: "." },
        manifest: {
          schemaVersion: 1,
          id: "worker",
          displayName: "Worker",
          working,
          interactive:
            options.working === "interactive"
              ? { supported: true, command: "worker", args: ["{{promptFile}}"] }
              : { supported: false, reason: "Working-only manifest." },
          model: { supported: true },
          thinking: { supported: true },
          env: { values: options.env },
        },
      },
    },
    agents: { medium: [{ provider: "worker" }] },
  });
}

describe("run-scoped tmp scratch exposure", () => {
  it("creates .trailstep/tmp/<runId> under the project root and enforces TRAILSTEP_TMP_DIR over provider env across working paths", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-tmp-custom-"));
    const requests: WorkingAgentProcessRequest[] = [];
    const runName = "tmp-custom-run";
    const result = await runWorkflow({
      workflow: workingWorkflow(),
      input: { task: "custom" },
      runName,
      cwd,
      env: { INHERITED_FLAG: "inherited", [TRAILSTEP_TMP_DIR_ENV]: "/inherited-override" },
      trailstepConfig: customProviderConfig({
        [TRAILSTEP_TMP_DIR_ENV]: "/provider-override",
        PROVIDER_FLAG: "provider",
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        expect(request.env).toMatchObject({
          INHERITED_FLAG: "inherited",
          PROVIDER_FLAG: "provider",
        });
        expect(request.env?.[TRAILSTEP_TMP_DIR_ENV]).toBe(trailstepRunTmpDir(cwd, runName));
        const prompt = await readFile(request.promptFile, "utf8");
        expect(prompt).toContain(trailstepScratchInstruction(trailstepRunTmpDir(cwd, runName)));
        await writeFile(request.outputFile, JSON.stringify({ answer: "custom" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    expect(requests).toHaveLength(1);
    const expectedTmpDir = trailstepRunTmpDir(cwd, runName);
    expect((await stat(expectedTmpDir)).isDirectory()).toBe(true);
  });

  it("uses a unique absolute tmp dir per run and exposes it to manifest single-phase providers", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-tmp-manifest-"));
    const seen: string[] = [];
    const runNames = ["tmp-manifest-one", "tmp-manifest-two"];
    for (const runName of runNames) {
      const result = await runWorkflow({
        workflow: workingWorkflow(),
        input: { task: runName },
        runName,
        cwd,
        trailstepConfig: manifestConfig({
          working: "single",
          env: { [TRAILSTEP_TMP_DIR_ENV]: "/manifest-override", MANIFEST_FLAG: "yes" },
        }),
        workingAgentProcessRunner: async (request) => {
          const expected = trailstepRunTmpDir(cwd, runName);
          seen.push(request.env?.[TRAILSTEP_TMP_DIR_ENV] ?? "");
          expect(request.env?.[TRAILSTEP_TMP_DIR_ENV]).toBe(expected);
          expect(request.env).toMatchObject({ MANIFEST_FLAG: "yes" });
          expect(await readFile(request.promptFile, "utf8")).toContain(
            trailstepScratchInstruction(expected),
          );
          await writeFile(request.outputFile, JSON.stringify({ answer: runName }), "utf8");
          return { exitCode: 0 };
        },
      });
      expect(result.status).toBe("success");
    }
    expect(seen).toEqual([
      trailstepRunTmpDir(cwd, "tmp-manifest-one"),
      trailstepRunTmpDir(cwd, "tmp-manifest-two"),
    ]);
    expect(seen[0]).not.toBe(seen[1]);
  });

  it("exposes TRAILSTEP_TMP_DIR and the work prompt line to two-phase work and format spawns without putting the line in the format prompt", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-tmp-two-phase-"));
    const requests: WorkingAgentProcessRequest[] = [];
    const runName = "tmp-two-phase-run";
    const result = await runWorkflow({
      workflow: workingWorkflow(),
      input: { task: "two-phase" },
      runName,
      cwd,
      trailstepConfig: manifestConfig({
        working: "two-phase",
        env: { [TRAILSTEP_TMP_DIR_ENV]: "/manifest-override" },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        expect(request.env?.[TRAILSTEP_TMP_DIR_ENV]).toBe(trailstepRunTmpDir(cwd, runName));
        return requests.length === 1
          ? { exitCode: 0, stdout: "raw work report" }
          : {
              exitCode: 0,
              stdout: JSON.stringify({ result: JSON.stringify({ answer: "two-phase" }) }),
            };
      },
    });

    expect(result.status).toBe("success");
    expect(requests).toHaveLength(2);
    const scratch = trailstepScratchInstruction(trailstepRunTmpDir(cwd, runName));
    expect(await readFile(requests[0]?.promptFile ?? "", "utf8")).toContain(scratch);
    const formatPrompt = await readFile(requests[1]?.promptFile ?? "", "utf8");
    expect(formatPrompt).not.toContain(scratch);
    expect(formatPrompt).not.toContain(TRAILSTEP_TMP_DIR_ENV);
    await expect(stat(trailstepRunTmpDir(cwd, runName))).resolves.toBeDefined();
  });

  it("exposes TRAILSTEP_TMP_DIR and the prompt line to custom and manifest interactive steps", async () => {
    for (const kind of ["custom", "manifest"] as const) {
      const cwd = await mkdtemp(join(tmpdir(), `trailstep-core-tmp-interactive-${kind}-`));
      const runName = `tmp-interactive-${kind}`;
      const expectedTmpDir = trailstepRunTmpDir(cwd, runName);
      const config =
        kind === "custom"
          ? parseTrailStepConfig({
              version: 1,
              customProviders: {
                worker: {
                  binary: "worker-agent",
                  interactiveArgs: ["{{promptFile}}"],
                  env: { [TRAILSTEP_TMP_DIR_ENV]: "/provider-override" },
                },
              },
              agents: { medium: [{ provider: "worker" }] },
            })
          : manifestConfig({
              working: "interactive",
              env: { [TRAILSTEP_TMP_DIR_ENV]: "/manifest-override" },
            });
      const observedEnv: Array<Record<string, string> | undefined> = [];
      const result = await runWorkflow({
        workflow: workingWorkflow("interactive"),
        input: { task: "interactive" },
        runName,
        cwd,
        trailstepConfig: config,
        processRunner: async (call) => {
          observedEnv.push(call.env);
          expect(call.env?.[TRAILSTEP_TMP_DIR_ENV]).toBe(expectedTmpDir);
          const interactiveFile = call.env?.TRAILSTEP_INTERACTIVE_FILE;
          const protocol = JSON.parse(await readFile(interactiveFile ?? "", "utf8")) as {
            readonly outputFile: string;
          };
          await writeFile(protocol.outputFile, JSON.stringify({ answer: "interactive" }), "utf8");
          await writeFile(
            interactiveFile ?? "",
            JSON.stringify({ ...protocol, status: "completed" }),
            "utf8",
          );
          return { exitCode: 0 };
        },
      });
      expect(result.status).toBe("success");
      expect(observedEnv).toHaveLength(1);
      const promptFile = join(result.runDir, "steps", "0001-review", "prompt.txt");
      expect(await readFile(promptFile, "utf8")).toContain(
        trailstepScratchInstruction(expectedTmpDir),
      );
    }
  });

  it("exposes TRAILSTEP_TMP_DIR and the prompt line to configured working-agent sub-prompts", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-tmp-subprompt-"));
    const runName = "tmp-subprompt-run";
    const expectedTmpDir = trailstepRunTmpDir(cwd, runName);
    const workflow: Workflow<{ topic: string }, { final: string }> = {
      id: "run-tmp-subprompt-workflow",
      inputShape: { topic: "string" },
      outputShape: { final: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "orchestrate" }).do(async () => {
          const review = await subPrompt("Review alpha", {
            output: { answer: "string" },
            agent: "reviewer",
          })({});
          return done({ final: `${input.topic}:${review.answer}` });
        })(input);
      },
    };
    const result = await runWorkflow({
      workflow,
      input: { topic: "alpha" },
      runName,
      cwd,
      trailstepConfig: customProviderConfig({ [TRAILSTEP_TMP_DIR_ENV]: "/provider-override" }),
      workingAgentProcessRunner: async (request) => {
        expect(request.env?.[TRAILSTEP_TMP_DIR_ENV]).toBe(expectedTmpDir);
        const prompt = await readFile(request.promptFile, "utf8");
        expect(prompt).toContain(trailstepScratchInstruction(expectedTmpDir));
        expect(prompt).toContain("Review alpha");
        await writeFile(request.outputFile, JSON.stringify({ answer: "reviewed" }), "utf8");
        return { exitCode: 0 };
      },
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ final: "alpha:reviewed" });
  });

  it("lets the storage lifecycle archive and delete old runtime-created terminal run tmp directories", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-tmp-retention-"));
    const workflow: Workflow<Record<string, never>, { ok: boolean }> = {
      id: "run-tmp-retention-workflow",
      inputShape: {},
      outputShape: { ok: "boolean" },
      start() {
        return step({ id: "prepare" }).do(() => done({ ok: true }))({});
      },
    };
    const runName = "tmp-retention-run";
    const result = await runWorkflow({ workflow, input: {}, runName, cwd });
    expect(result.status).toBe("success");
    const tmpDir = trailstepRunTmpDir(cwd, runName);
    await writeFile(join(tmpDir, "scratch.txt"), "ephemeral", "utf8");
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await utimes(tmpDir, old, old);
    await utimes(join(tmpDir, "scratch.txt"), old, old);

    const archived = await applyStorageLifecycle({
      cwd,
      runsRoot: join(cwd, ".trailstep", "runs"),
      policy: {
        enabled: true,
        archiveAfterDays: false,
        deleteAfterDays: false,
        tmpRetention: { archiveAfterDays: 1, deleteAfterDays: false },
      },
    });
    expect(archived.failures).toEqual([]);
    expect(archived.applied.map((action) => `${action.action}:${action.target}`)).toContain(
      `tmp-archive:${runName}`,
    );
    await expect(stat(tmpDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      stat(join(trailstepTmpArchiveDir(cwd), `${runName}.tar.gz`)),
    ).resolves.toBeDefined();

    // Recreate the hot tmp directory and delete it directly under a shorter tmp delete threshold.
    const secondName = "tmp-retention-delete-run";
    const second = await runWorkflow({ workflow, input: {}, runName: secondName, cwd });
    expect(second.status).toBe("success");
    const secondTmpDir = trailstepRunTmpDir(cwd, secondName);
    await writeFile(join(secondTmpDir, "scratch.txt"), "ephemeral", "utf8");
    await utimes(secondTmpDir, old, old);
    await utimes(join(secondTmpDir, "scratch.txt"), old, old);
    const deleted = await applyStorageLifecycle({
      cwd,
      runsRoot: join(cwd, ".trailstep", "runs"),
      policy: {
        enabled: true,
        archiveAfterDays: false,
        deleteAfterDays: false,
        tmpRetention: { archiveAfterDays: false, deleteAfterDays: 1 },
      },
    });
    expect(deleted.failures).toEqual([]);
    expect(deleted.applied.map((action) => `${action.action}:${action.target}`)).toContain(
      `tmp-delete-hot:${secondName}`,
    );
    await expect(stat(secondTmpDir)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("isolated test helpers", () => {
  it("tmpDir creates unique directories and withEnv restores environment", () => {
    const first = tmpDir("trailtest-core-isolated-");
    const second = tmpDir("trailtest-core-isolated-");
    expect(first).not.toBe(second);

    const key = "TRAILSTEP_TEST_CORE_ISOLATED_ENV";
    const absentKey = "TRAILSTEP_TEST_CORE_ISOLATED_ABSENT";
    withEnv({ [key]: "before", [absentKey]: undefined }, () => {
      withEnv({ [key]: "during", [absentKey]: "set" }, () => {
        expect(process.env[key]).toBe("during");
        expect(process.env[absentKey]).toBe("set");
      });
      expect(process.env[key]).toBe("before");
      expect(process.env[absentKey]).toBeUndefined();
    });
    expect(process.env[key]).toBeUndefined();
    expect(process.env[absentKey]).toBeUndefined();
  });
});
