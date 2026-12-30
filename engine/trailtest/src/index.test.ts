import { describe, expect, it } from "vitest";

import * as trailtest from "./index.js";
import { trailtestPackageMarker } from "./index.js";

describe("@trailstep/trailtest exports", () => {
  it("exports a package marker", () => {
    expect(trailtestPackageMarker).toBe("@trailstep/trailtest");
  });

  it("exposes the documented public testing surface", () => {
    expect(Object.keys(trailtest).sort()).toEqual([
      "DEFAULT_SLOW_TEST_THRESHOLD_MS",
      "SLOW_TEST_THRESHOLD_ENV",
      "SlowTestReporter",
      "SpawnedCliError",
      "WaitAnswerError",
      "answerPendingWait",
      "assertProviderManifestContract",
      "cleanupTmpProjects",
      "createStubAgentRunner",
      "discoverStepIds",
      "expectEventSequence",
      "fakeOutputFileHandler",
      "initGitRepoInto",
      "readPendingWait",
      "runSpawnedCli",
      "runSurfaceSmoke",
      "runWorkflow",
      "runWorkflowWithStubs",
      "stubProviderConfig",
      "stubSubWorkflow",
      "tmpDir",
      "tmpGitRepo",
      "tmpProject",
      "trailtestPackageMarker",
      "waitFor",
      "withEnv",
    ]);
    expect(trailtest.SlowTestReporter).toBeTypeOf("function");
    expect(trailtest.DEFAULT_SLOW_TEST_THRESHOLD_MS).toBe(2_000);
    expect(trailtest.SLOW_TEST_THRESHOLD_ENV).toBe("TRAILSTEP_SLOW_TEST_THRESHOLD_MS");
    expect(trailtest.SpawnedCliError).toBeTypeOf("function");
    expect(trailtest.WaitAnswerError).toBeTypeOf("function");
    expect(trailtest.answerPendingWait).toBeTypeOf("function");
    expect(trailtest.assertProviderManifestContract).toBeTypeOf("function");
    expect(trailtest.cleanupTmpProjects).toBeTypeOf("function");
    expect(trailtest.createStubAgentRunner).toBeTypeOf("function");
    expect(trailtest.discoverStepIds).toBeTypeOf("function");
    expect(trailtest.expectEventSequence).toBeTypeOf("function");
    expect(trailtest.fakeOutputFileHandler).toBeTypeOf("function");
    expect(trailtest.initGitRepoInto).toBeTypeOf("function");
    expect(trailtest.readPendingWait).toBeTypeOf("function");
    expect(trailtest.runSpawnedCli).toBeTypeOf("function");
    expect(trailtest.runSurfaceSmoke).toBeTypeOf("function");
    expect(trailtest.runWorkflow).toBeTypeOf("function");
    expect(trailtest.runWorkflowWithStubs).toBeTypeOf("function");
    expect(trailtest.stubProviderConfig).toBeTypeOf("function");
    expect(trailtest.stubSubWorkflow).toBeTypeOf("function");
    expect(trailtest.tmpDir).toBeTypeOf("function");
    expect(trailtest.tmpGitRepo).toBeTypeOf("function");
    expect(trailtest.tmpProject).toBeTypeOf("function");
    expect(trailtest.waitFor).toBeTypeOf("function");
    expect(trailtest.withEnv).toBeTypeOf("function");
  });
});
