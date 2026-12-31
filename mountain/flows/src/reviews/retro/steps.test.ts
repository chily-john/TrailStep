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

import { retro } from "./retro.js";
import { readPersistedPreparedRetro } from "./steps.js";

const STUB_CONFIG = {
  version: 1,
  customProviders: { stub: { binary: "trailstep-stub-agent" } },
  agents: { default: [{ provider: "stub" }] },
} as const;

const VALID_ANALYSIS = {
  status: "completed",
  summary: "Analysed bounded run evidence.",
  observations: [
    {
      statement: "One bounded observation.",
      category: "evidence",
      evidenceRunIds: ["fixture-run-1"],
    },
  ],
  proposals: [
    {
      kind: "workflow-refinement",
      summary: "Keep the digest bounded.",
      rationale: "Bounded output keeps the analysis reviewable.",
      evidenceRunIds: ["fixture-run-1"],
    },
  ],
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

const fixtureWorkflow = defineWorkflow<Record<string, unknown>, Record<string, unknown>>({
  id: "fixture-workflow",
  start() {
    return done({ ok: true });
  },
});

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
  return globalState["retro.prepared"] as Record<string, unknown>;
}

async function createFixtureRun(cwd: string, runName: string): Promise<void> {
  const result = await runWorkflowWithStubs(fixtureWorkflow, {}, { cwd, runName, stubs: {} });
  expect(result.status).toBe("success");
}

describe("retro prepare-evidence deterministic preparation", () => {
  it("renders a deterministic bounded digest from real fixture runs", async () => {
    const cwd = tmpProject("trailstep-retro-evidence-");
    await createFixtureRun(cwd, "fixture-run-1");
    await createFixtureRun(cwd, "fixture-run-2");

    const result = await runWorkflowWithStubs(
      retro,
      { workflowId: "fixture-workflow", scope: "Review recent fixture runs." },
      {
        cwd,
        runName: "retro-evidence-digest",
        stubs: { analyze: { output: VALID_ANALYSIS } },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const prepared = await readPrepared(result.runDir);
    const digest = (prepared.evidence as { readonly digest: string }).digest;
    expect(digest).toContain("## Recent run evidence");
    expect(digest).toContain("Coverage: complete (truncated: no, entries: 2)");
    expect(digest).toContain("runId=fixture-run-1");
    expect(digest).toContain("runId=fixture-run-2");
    expect(digest).toContain("workflowId=fixture-workflow");
    expect(digest).toContain("state=completed");
    expect(digest).toContain("Query: limit=20, workflowId=fixture-workflow.");
    expect(digest).not.toContain("Explicit truncation marker");
    expect(digest.length).toBeLessThanOrEqual(12_000);
    expect(prepared.evidence).toMatchObject({
      coverage: {
        entries: 2,
        truncated: false,
        coverage: "complete",
      },
    });
    expect(result.output.evidenceCoverage).toMatchObject({
      entries: 2,
      truncated: false,
      coverage: "complete",
    });
  });

  it("filters out all runs when workflowId matches nothing and renders explicit empty markers", async () => {
    const cwd = tmpProject("trailstep-retro-empty-runs-");

    const result = await runWorkflowWithStubs(
      retro,
      { workflowId: "no-such-workflow" },
      {
        cwd,
        runName: "retro-empty-runs",
        stubs: { analyze: { output: VALID_ANALYSIS } },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const prepared = await readPrepared(result.runDir);
    const digest = (prepared.evidence as { readonly digest: string }).digest;
    expect(digest).toContain("No runs matched the bounded evidence query.");
    expect(digest).toContain("entries: 0");
    expect(prepared.evidence).toMatchObject({
      coverage: {
        entries: 0,
        truncated: false,
      },
    });
    expect(result.output.evidenceCoverage).toMatchObject({ entries: 0 });
  });

  it("renders explicit truncation and partial coverage markers when the limit truncates", async () => {
    const cwd = tmpProject("trailstep-retro-truncated-");
    await createFixtureRun(cwd, "fixture-run-1");
    await createFixtureRun(cwd, "fixture-run-2");

    const result = await runWorkflowWithStubs(
      retro,
      { workflowId: "fixture-workflow", limit: 1 },
      {
        cwd,
        runName: "retro-truncated",
        stubs: { analyze: { output: VALID_ANALYSIS } },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const prepared = await readPrepared(result.runDir);
    const digest = (prepared.evidence as { readonly digest: string }).digest;
    expect(digest).toContain("Coverage: partial (truncated: yes, entries: 1)");
    expect(digest).toContain("Explicit truncation marker");
    expect(digest).toContain("Explicit coverage marker: evidence coverage is partial");
    expect(prepared.evidence).toMatchObject({
      coverage: {
        entries: 1,
        truncated: true,
        coverage: "partial",
      },
    });
    expect(result.output.evidenceCoverage).toMatchObject({
      entries: 1,
      truncated: true,
      coverage: "partial",
    });
  });

  it("rejects invalid optional input at the workflow input schema", async () => {
    const cwd = tmpProject("trailstep-retro-invalid-input-");

    const result = await runWorkflowWithStubs(
      retro,
      { limit: 0 },
      {
        cwd,
        runName: "retro-invalid-input",
        stubs: { analyze: { output: VALID_ANALYSIS } },
      },
    );

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("validation_failed");
  });

  it("degrades a malformed .mountain/verification.json and still returns typed output", async () => {
    const cwd = tmpProject("trailstep-retro-malformed-verification-");
    await writeFileAt(cwd, ".mountain/verification.json", "{ malformed json");

    const result = await runWorkflowWithStubs(
      retro,
      {},
      {
        cwd,
        runName: "retro-malformed-verification",
        stubs: { analyze: { output: VALID_ANALYSIS } },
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
    expect(result.output).toMatchObject({ status: "completed" });
  });

  it("persists present optional charter and verification context", async () => {
    const cwd = tmpProject("trailstep-retro-context-present-");
    await writeFileAt(cwd, ".mountain/README.md", "# Architecture\n");
    await writeFileAt(cwd, ".mountain/charter.md", "# Charter\n\nRETRO_CHARTER_TOKEN\n");
    await writeFileAt(cwd, ".mountain/open-questions.md", "# Open questions\n");
    await writeFileAt(cwd, ".mountain/decisions/ARCH-001.md", "# ARCH-001\n");
    await writeFileAt(cwd, ".mountain/verification.json", JSON.stringify(VALID_CONTRACT));

    const result = await runWorkflowWithStubs(
      retro,
      {},
      {
        cwd,
        runName: "retro-context-present",
        stubs: { analyze: { output: VALID_ANALYSIS } },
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
    expect(contracts.sections.architecture).toContain("RETRO_CHARTER_TOKEN");
    expect(contracts.snapshot.verification.ok).toBe(true);
    expect(contracts.sections.verification).toContain("- edit: `pnpm lint`");
  });

  it("reports an absent .mountain/flows store explicitly and a present store with bounded listing", async () => {
    const absentCwd = tmpProject("trailstep-retro-store-absent-");
    const absent = await runWorkflowWithStubs(
      retro,
      {},
      {
        cwd: absentCwd,
        runName: "retro-store-absent",
        stubs: { analyze: { output: VALID_ANALYSIS } },
      },
    );
    expect(absent.status).toBe("success");
    if (absent.status !== "success") {
      return;
    }
    const absentPrepared = await readPrepared(absent.runDir);
    expect(absentPrepared.projectFlows).toMatchObject({ availability: "absent" });
    expect((absentPrepared.projectFlows as { readonly digest: string }).digest).toContain(
      "no project flow store yet",
    );
    expect(absent.output.projectFlowStore).toBe("absent");

    const presentCwd = tmpProject("trailstep-retro-store-present-");
    await writeFileAt(presentCwd, ".mountain/flows/saved-flow/flow.ts", "export const flow = 1;\n");
    for (let index = 0; index < 55; index += 1) {
      await writeFileAt(
        presentCwd,
        `.mountain/flows/bulk/file-${String(index).padStart(3, "0")}.ts`,
        "export const bulk = 1;\n",
      );
    }
    const present = await runWorkflowWithStubs(
      retro,
      {},
      {
        cwd: presentCwd,
        runName: "retro-store-present",
        stubs: { analyze: { output: VALID_ANALYSIS } },
      },
    );
    expect(present.status).toBe("success");
    if (present.status !== "success") {
      return;
    }
    const presentPrepared = await readPrepared(present.runDir);
    expect(presentPrepared.projectFlows).toMatchObject({ availability: "present" });
    const presentDigest = (presentPrepared.projectFlows as { readonly digest: string }).digest;
    expect(presentDigest).toContain("Availability: present");
    expect(presentDigest).toContain(".mountain/flows/");
    expect(presentDigest).toContain("Listing was truncated");
    expect(presentDigest.length).toBeLessThanOrEqual(8_000);
    expect(present.output.projectFlowStore).toBe("present");
  });
});

describe("retro completed-step replay", () => {
  it("reuses persisted digest and coverage without re-reading removed evidence", async () => {
    const cwd = tmpProject("trailstep-retro-replay-");
    await createFixtureRun(cwd, "fixture-run-1");
    await writeFileAt(cwd, ".mountain/README.md", "# Architecture\n");
    await writeFileAt(cwd, ".mountain/charter.md", "# Charter\n\nREPLAY_CHARTER_TOKEN\n");
    await writeFileAt(cwd, ".mountain/open-questions.md", "# Open questions\n");
    await writeFileAt(cwd, ".mountain/decisions/ARCH-001.md", "# ARCH-001\n");
    await writeFileAt(cwd, ".mountain/verification.json", JSON.stringify(VALID_CONTRACT));
    await writeFileAt(cwd, ".mountain/flows/saved-flow/flow.ts", "export const flow = 1;\n");

    const failed = await runWorkflowWithStubs(
      retro,
      { workflowId: "fixture-workflow", limit: 1 },
      {
        cwd,
        runName: "retro-replay-run",
        stubs: { analyze: { exitCode: 1 } },
      },
    );
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") {
      return;
    }
    const before = await readPrepared(failed.runDir);
    expect((before.evidence as { readonly digest: string }).digest).toContain(
      "runId=fixture-run-1",
    );
    expect(before.projectFlows).toMatchObject({ availability: "present" });

    await rm(join(cwd, ".trailstep", "runs", "fixture-run-1"), { recursive: true, force: true });
    await rm(join(cwd, ".mountain"), { recursive: true, force: true });

    const retried = await runWorkflow({
      workflow: retro,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      trailstepConfig: STUB_CONFIG,
      workingAgentProcessRunner: fakeOutputFileHandler({ analyze: { output: VALID_ANALYSIS } }),
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      return;
    }
    const after = await readPrepared(retried.runDir);
    expect((after.evidence as { readonly digest: string }).digest).toContain("runId=fixture-run-1");
    expect(after.projectFlows).toMatchObject({ availability: "present" });
    expect(
      (after.contracts as { sections: { verification: string } }).sections.verification,
    ).toContain("- edit: `pnpm lint`");
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    expect(retried.output).toMatchObject({ status: "completed" });
  });

  it("reads persisted prepared state through a typed reader", async () => {
    const missing = await readPersistedPreparedRetro(async () => undefined);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.failure.code).toBe("retro_state_missing");
      expect(missing.failure.details).toMatchObject({ stepId: "prepare-evidence" });
    }

    const validContracts = {
      schemaVersion: 1,
      consumer: "retro",
      snapshot: {
        schemaVersion: 1,
        consumer: "retro",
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
    const corrupt = await readPersistedPreparedRetro(async () => ({
      input: { limit: 20 },
      contracts: { ...validContracts, sections: { verification: 42 } },
      evidence: {
        digest: "## Recent run evidence",
        coverage: { entries: 0, truncated: false, coverage: "complete" },
      },
      projectFlows: {
        digest: "## Project flow store (.mountain/flows)",
        availability: "absent",
      },
    }));
    expect(corrupt.ok).toBe(false);
    if (!corrupt.ok) {
      expect(corrupt.failure.code).toBe("retro_state_invalid");
      expect(corrupt.failure.details).toMatchObject({
        stepId: "prepare-evidence",
        reason: "contracts state is invalid",
      });
    }

    const valid = await readPersistedPreparedRetro(async () => ({
      input: { limit: 20 },
      contracts: validContracts,
      evidence: {
        digest: "## Recent run evidence",
        coverage: { entries: 0, truncated: false, coverage: "complete" },
      },
      projectFlows: {
        digest: "## Project flow store (.mountain/flows)",
        availability: "absent",
      },
    }));
    expect(valid.ok).toBe(true);
  });

  it("fails typed when persisted prepared state is missing during replay", async () => {
    const cwd = tmpProject("trailstep-retro-replay-missing-state-");
    const failed = await runWorkflowWithStubs(
      retro,
      {},
      {
        cwd,
        runName: "retro-replay-missing-state-run",
        stubs: { analyze: { exitCode: 1 } },
      },
    );
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") {
      return;
    }
    const globalState = await readGlobalState(failed.runDir);
    delete globalState["retro.prepared"];
    await writeFile(
      join(failed.runDir, "global-state.json"),
      `${JSON.stringify(globalState, null, 2)}\n`,
      "utf8",
    );

    const retried = await runWorkflow({
      workflow: retro,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      trailstepConfig: STUB_CONFIG,
      workingAgentProcessRunner: fakeOutputFileHandler({ analyze: { output: VALID_ANALYSIS } }),
    });

    expect(retried.status).toBe("failure");
  });
});
