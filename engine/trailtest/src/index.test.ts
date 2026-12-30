import { describe, expect, it } from "vitest";

import * as trailtest from "./index.js";
import { trailtestPackageMarker } from "./index.js";

describe("@trailstep/trailtest exports", () => {
  it("exports a package marker", () => {
    expect(trailtestPackageMarker).toBe("@trailstep/trailtest");
  });

  it("exposes the documented public testing surface", () => {
    expect(Object.keys(trailtest).sort()).toEqual([
      "assertProviderManifestContract",
      "cleanupTmpProjects",
      "discoverStepIds",
      "expectEventSequence",
      "fakeOutputFileHandler",
      "initGitRepoInto",
      "runWorkflow",
      "runWorkflowWithStubs",
      "stubSubWorkflow",
      "tmpDir",
      "tmpGitRepo",
      "tmpProject",
      "trailtestPackageMarker",
      "withEnv",
    ]);
    expect(trailtest.assertProviderManifestContract).toBeTypeOf("function");
    expect(trailtest.cleanupTmpProjects).toBeTypeOf("function");
    expect(trailtest.discoverStepIds).toBeTypeOf("function");
    expect(trailtest.expectEventSequence).toBeTypeOf("function");
    expect(trailtest.fakeOutputFileHandler).toBeTypeOf("function");
    expect(trailtest.initGitRepoInto).toBeTypeOf("function");
    expect(trailtest.runWorkflow).toBeTypeOf("function");
    expect(trailtest.runWorkflowWithStubs).toBeTypeOf("function");
    expect(trailtest.stubSubWorkflow).toBeTypeOf("function");
    expect(trailtest.tmpDir).toBeTypeOf("function");
    expect(trailtest.tmpGitRepo).toBeTypeOf("function");
    expect(trailtest.tmpProject).toBeTypeOf("function");
    expect(trailtest.withEnv).toBeTypeOf("function");
  });
});
