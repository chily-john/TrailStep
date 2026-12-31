import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { defineWorkflow, done } from "@trailstep/authoring";
import {
  fakeOutputFileHandler,
  runWorkflow,
  runWorkflowWithStubs,
  tmpProject,
} from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { projectReview } from "./project-review.js";
import { readPersistedPreparedReview } from "./steps.js";

const STUB_CONFIG = {
  version: 1,
  customProviders: { stub: { binary: "trailstep-stub-agent" } },
  agents: { default: [{ provider: "stub" }] },
} as const;

const VALID_ANALYSIS = {
  status: "completed",
  summary: "Reviewed the requested scope.",
  findings: [{ severity: "advisory", summary: "One advisory finding.", file: "src/a.ts" }],
} as const;

const VALID_CONTRACT = {
  schemaVersion: 1,
  commands: {
    edit: "pnpm lint",
    focusedTests: "pnpm --filter pkg test:fast",
    fullGate: "pnpm verify",
    realSurface: "pnpm build",
    generatedSync: "pnpm generated:check",
  },
};

async function writeFileAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

async function readGlobalState(runDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(runDir, "global-state.json"), "utf8")) as Record<
    string,
    unknown
  >;
}

async function readPrepared(runDir: string): Promise<Record<string, unknown>> {
  const globalState = await readGlobalState(runDir);
  return globalState["projectReview.prepared"] as Record<string, unknown>;
}

describe("projectReview prepare-review deterministic preparation", () => {
  it("persists optional charter and verification sections when .mountain/ is present", async () => {
    const cwd = tmpProject("trailstep-project-review-context-present-");
    await writeFileAt(cwd, ".mountain/README.md", "# Architecture\n");
    await writeFileAt(cwd, ".mountain/charter.md", "# Charter\n\nCHARTER_TOKEN\n");
    await writeFileAt(cwd, ".mountain/open-questions.md", "# Open questions\n");
    await writeFileAt(cwd, ".mountain/decisions/ARCH-001.md", "# ARCH-001\n");
    await writeFileAt(cwd, ".mountain/verification.json", JSON.stringify(VALID_CONTRACT));

    const result = await runWorkflowWithStubs(
      projectReview,
      { family: "architecture", scope: "Review ownership boundaries." },
      {
        cwd,
        runName: "project-review-context-present",
        stubs: { review: { output: VALID_ANALYSIS } },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const prepared = await readPrepared(result.runDir);
    const contracts = prepared.contracts as {
      snapshot: {
        architecture: { context: { availability: string } };
        verification: { ok: boolean };
      };
      sections: { architecture: string; verification: string; surface: string };
    };
    expect(contracts.snapshot.architecture.context.availability).toBe("present");
    expect(contracts.sections.architecture).toContain("CHARTER_TOKEN");
    expect(contracts.snapshot.verification.ok).toBe(true);
    expect(contracts.sections.verification).toContain("- edit: `pnpm lint`");
    expect(contracts.sections.surface).toContain("## Project surface contract");
    expect(result.output).toMatchObject({ status: "completed", family: "architecture" });
  });

  it("degrades a malformed .mountain/verification.json and still returns typed output", async () => {
    const cwd = tmpProject("trailstep-project-review-malformed-verification-");
    await writeFileAt(cwd, ".mountain/verification.json", "{ malformed json");

    const result = await runWorkflowWithStubs(
      projectReview,
      { family: "bug-hunt", scope: "Look for concrete behavior defects." },
      {
        cwd,
        runName: "project-review-malformed-verification",
        stubs: { review: { output: VALID_ANALYSIS } },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const prepared = await readPrepared(result.runDir);
    const contracts = prepared.contracts as {
      snapshot: {
        architecture: { context: { availability: string } };
        verification: { ok: boolean };
      };
      sections: { verification: string; surface: string };
    };
    expect(contracts.snapshot.architecture.context.availability).toBe("absent");
    expect(contracts.snapshot.verification.ok).toBe(false);
    expect(contracts.sections.verification).toContain("Source: degraded");
    expect(contracts.sections.verification).toContain("verification_contract_invalid");
    expect(result.output).toMatchObject({ status: "completed", family: "bug-hunt" });
  });

  it("reports an absent .mountain/flows store explicitly for generalization", async () => {
    const cwd = tmpProject("trailstep-project-review-generalization-absent-");

    const result = await runWorkflowWithStubs(
      projectReview,
      { family: "generalization", scope: "Inspect project-owned flows for promotion." },
      {
        cwd,
        runName: "project-review-generalization-absent",
        stubs: { review: { output: VALID_ANALYSIS } },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const prepared = await readPrepared(result.runDir);
    expect(prepared.projectFlowStore).toBe("absent");
    expect(prepared.projectFlowsDigest).toContain("no project flow store yet");
    expect(result.output).toMatchObject({ projectFlowStore: "absent" });
  });

  it("lists a present .mountain/flows store and bounds the listing", async () => {
    const cwd = tmpProject("trailstep-project-review-generalization-present-");
    await writeFileAt(cwd, ".mountain/flows/saved-flow/flow.ts", "export const flow = 1;\n");
    await writeFileAt(cwd, ".mountain/flows/saved-flow/flow.md", "# Saved flow\n");
    for (let index = 0; index < 55; index += 1) {
      await writeFileAt(
        cwd,
        `.mountain/flows/bulk/file-${String(index).padStart(3, "0")}.ts`,
        "export const bulk = 1;\n",
      );
    }

    const result = await runWorkflowWithStubs(
      projectReview,
      { family: "generalization", scope: "Inspect project-owned flows for promotion." },
      {
        cwd,
        runName: "project-review-generalization-present",
        stubs: { review: { output: VALID_ANALYSIS } },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const prepared = await readPrepared(result.runDir);
    expect(prepared.projectFlowStore).toBe("present");
    expect(prepared.projectFlowsDigest).toContain("Availability: present");
    expect(prepared.projectFlowsDigest).toContain(".mountain/flows/");
    expect(prepared.projectFlowsDigest).toContain("Listing was truncated");
    expect((prepared.projectFlowsDigest as string).length).toBeLessThanOrEqual(8_000);
    expect(result.output).toMatchObject({ projectFlowStore: "present" });
  });

  it("reads bounded recent project-review and retro evidence for review-of-review", async () => {
    const cwd = tmpProject("trailstep-project-review-evidence-");
    const projectReviewFixture = await runWorkflowWithStubs(
      projectReview,
      { family: "docs", scope: "Review docs." },
      {
        cwd,
        runName: "fixture-project-review-run",
        stubs: { review: { output: VALID_ANALYSIS } },
      },
    );
    expect(projectReviewFixture.status).toBe("success");

    const retroFixtureWorkflow = defineWorkflow<Record<string, unknown>, Record<string, unknown>>({
      id: "retro",
      start() {
        return done({ summary: "retro fixture" });
      },
    });
    const retroFixture = await runWorkflowWithStubs(
      retroFixtureWorkflow,
      {},
      { cwd, runName: "fixture-retro-run", stubs: {} },
    );
    expect(retroFixture.status).toBe("success");

    const reviewOfReview = await runWorkflowWithStubs(
      projectReview,
      { family: "review-of-review", scope: "Evaluate recent review and retro runs." },
      {
        cwd,
        runName: "project-review-review-of-review-run",
        stubs: { review: { output: VALID_ANALYSIS } },
      },
    );

    expect(reviewOfReview.status).toBe("success");
    if (reviewOfReview.status !== "success") {
      return;
    }
    const prepared = await readPrepared(reviewOfReview.runDir);
    expect(prepared.evidenceDigest).toContain("## Recent review and retro evidence");
    expect(prepared.evidenceDigest).toContain("runId=fixture-project-review-run");
    expect(prepared.evidenceDigest).toContain("runId=fixture-retro-run");
    expect(prepared.runIds).toEqual(
      expect.arrayContaining(["fixture-project-review-run", "fixture-retro-run"]),
    );
    const outputCoverage = reviewOfReview.output.evidenceCoverage as
      | { readonly entries: number; readonly coverage: string; readonly truncated: boolean }
      | undefined;
    expect(outputCoverage).toBeDefined();
    expect(outputCoverage?.entries).toBeGreaterThanOrEqual(2);
    expect(["complete", "partial", "unknown"]).toContain(outputCoverage?.coverage);
    expect(reviewOfReview.output.runIds).toEqual(
      expect.arrayContaining(["fixture-project-review-run", "fixture-retro-run"]),
    );
  });

  it("honors explicit runIds for review-of-review", async () => {
    const cwd = tmpProject("trailstep-project-review-explicit-runids-");
    const fixture = await runWorkflowWithStubs(
      projectReview,
      { family: "security", scope: "Review security." },
      {
        cwd,
        runName: "fixture-explicit-review-run",
        stubs: { review: { output: VALID_ANALYSIS } },
      },
    );
    expect(fixture.status).toBe("success");

    const explicit = await runWorkflowWithStubs(
      projectReview,
      {
        family: "review-of-review",
        scope: "Evaluate only the requested run.",
        runIds: ["fixture-explicit-review-run"],
      },
      {
        cwd,
        runName: "project-review-explicit-runids",
        stubs: { review: { output: VALID_ANALYSIS } },
      },
    );

    expect(explicit.status).toBe("success");
    if (explicit.status !== "success") {
      return;
    }
    const prepared = await readPrepared(explicit.runDir);
    expect(prepared.runIds).toEqual(["fixture-explicit-review-run"]);
    expect(prepared.evidenceDigest).toContain("runId=fixture-explicit-review-run");
    expect(explicit.output.runIds).toEqual(["fixture-explicit-review-run"]);
  });
});

describe("projectReview completed-step replay", () => {
  it("reuses persisted prepared context when .mountain/ is removed before retry", async () => {
    const cwd = tmpProject("trailstep-project-review-replay-");
    await writeFileAt(cwd, ".mountain/README.md", "# Architecture\n");
    await writeFileAt(cwd, ".mountain/charter.md", "# Charter\n\nREPLAY_CHARTER_TOKEN\n");
    await writeFileAt(cwd, ".mountain/open-questions.md", "# Open questions\n");
    await writeFileAt(cwd, ".mountain/decisions/ARCH-001.md", "# ARCH-001\n");
    await writeFileAt(cwd, ".mountain/verification.json", JSON.stringify(VALID_CONTRACT));

    const failed = await runWorkflowWithStubs(
      projectReview,
      { family: "architecture", scope: "Review architecture." },
      {
        cwd,
        runName: "project-review-replay-run",
        stubs: { review: { exitCode: 1 } },
      },
    );
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") {
      return;
    }
    const before = await readPrepared(failed.runDir);
    const beforeContracts = before.contracts as {
      sections: { architecture: string; verification: string };
    };
    expect(beforeContracts.sections.architecture).toContain("REPLAY_CHARTER_TOKEN");
    expect(beforeContracts.sections.verification).toContain("- edit: `pnpm lint`");

    await rm(join(cwd, ".mountain"), { recursive: true, force: true });

    const retried = await runWorkflow({
      workflow: projectReview,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      trailstepConfig: STUB_CONFIG,
      workingAgentProcessRunner: fakeOutputFileHandler({ review: { output: VALID_ANALYSIS } }),
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      return;
    }
    const after = await readPrepared(retried.runDir);
    const afterContracts = after.contracts as {
      snapshot: { architecture: { context: { availability: string } } };
      sections: { architecture: string; verification: string };
    };
    expect(afterContracts.snapshot.architecture.context.availability).toBe("present");
    expect(afterContracts.sections.architecture).toContain("REPLAY_CHARTER_TOKEN");
    expect(afterContracts.sections.verification).toContain("- edit: `pnpm lint`");
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    expect(retried.output).toMatchObject({ status: "completed", family: "architecture" });
  });

  it("fails typed when persisted prepared state is missing or corrupt on replay", async () => {
    const missing = await readPersistedPreparedReview(async () => undefined);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.failure.code).toBe("project_review_state_missing");
      expect(missing.failure.details).toMatchObject({ stepId: "prepare-review" });
    }

    const validContracts = {
      schemaVersion: 1,
      consumer: "projectReview",
      snapshot: {
        schemaVersion: 1,
        consumer: "projectReview",
        architecture: { mode: "optional", context: { availability: "absent" } },
        verification: {
          ok: true,
          contract: { schemaVersion: 1, source: "none", commands: {} },
        },
        surface: { ok: true, present: false },
      },
      sections: {
        verification: "## Project verification contract",
        surface: "## Project surface contract\n\nSource: none",
      },
    };
    const corrupt = await readPersistedPreparedReview(async () => ({
      input: { family: "docs", scope: "Review docs.", maxFindings: 20 },
      contracts: { ...validContracts, sections: { verification: 42 } },
    }));
    expect(corrupt.ok).toBe(false);
    if (!corrupt.ok) {
      expect(corrupt.failure.code).toBe("project_review_state_invalid");
      expect(corrupt.failure.details).toMatchObject({
        stepId: "prepare-review",
        reason: "contracts state is invalid",
      });
    }

    const valid = await readPersistedPreparedReview(async () => ({
      input: { family: "docs", scope: "Review docs.", maxFindings: 20 },
      contracts: validContracts,
    }));
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.input.family).toBe("docs");
    }
  });

  it("replay does not silently succeed when persisted prepared state was removed", async () => {
    const cwd = tmpProject("trailstep-project-review-replay-missing-state-");
    const failed = await runWorkflowWithStubs(
      projectReview,
      { family: "docs", scope: "Review docs." },
      {
        cwd,
        runName: "project-review-replay-missing-state-run",
        stubs: { review: { exitCode: 1 } },
      },
    );
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") {
      return;
    }
    const globalState = await readGlobalState(failed.runDir);
    delete globalState["projectReview.prepared"];
    await writeFile(
      join(failed.runDir, "global-state.json"),
      `${JSON.stringify(globalState, null, 2)}\n`,
      "utf8",
    );

    const retried = await runWorkflow({
      workflow: projectReview,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      trailstepConfig: STUB_CONFIG,
      workingAgentProcessRunner: fakeOutputFileHandler({ review: { output: VALID_ANALYSIS } }),
    });

    expect(retried.status).toBe("failure");
  });
});
