import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import { defineWorkflow, done } from "@trailstep/authoring";
import { runWorkflowWithStubs, tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { retro } from "./retro.js";
import { retroOutput } from "./schema.js";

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

async function projectSnapshot(root: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".trailstep") {
        continue;
      }
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (entry.isFile()) {
        snapshot[relative(root, full)] = await readFile(full, "utf8");
      }
    }
  };
  await walk(root);
  return snapshot;
}

describe("retro stub-provider workflow", () => {
  it("returns typed observations, proposals, deterministic evidenceCoverage and bounded artifacts", async () => {
    const cwd = tmpProject("trailstep-retro-e2e-");
    const fixture = await runWorkflowWithStubs(
      fixtureWorkflow,
      {},
      {
        cwd,
        runName: "fixture-run-1",
        stubs: {},
      },
    );
    expect(fixture.status).toBe("success");

    const result = await runWorkflowWithStubs(
      retro,
      { workflowId: "fixture-workflow", limit: 5, scope: "Review recent fixture runs." },
      {
        cwd,
        runName: "retro-e2e-typed",
        stubs: {
          analyze: {
            output: {
              status: "completed",
              summary: "Analysed one fixture run.",
              observations: [
                {
                  statement: "One fixture run completed.",
                  category: "evidence",
                  evidenceRunIds: ["fixture-run-1"],
                },
              ],
              proposals: [
                {
                  kind: "promotion",
                  summary: "Promote the fixture flow.",
                  rationale: "Reusable across projects.",
                  target: "trailleap",
                  evidenceRunIds: ["fixture-run-1"],
                },
                {
                  kind: "open-issue",
                  summary: "Track one open issue.",
                  rationale: "Worth following up.",
                  evidenceRunIds: [],
                },
              ],
              artifacts: [
                { name: "digest", path: "artifacts/digest.md", mediaType: "text/markdown" },
              ],
            },
          },
        },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    expect(retroOutput.validate(result.output)).toBe(true);
    expect(result.output).toMatchObject({
      status: "completed",
      summary: "Analysed one fixture run.",
      evidenceCoverage: { entries: 1, truncated: false, coverage: "complete" },
      projectFlowStore: "absent",
      artifacts: [{ name: "digest", path: "artifacts/digest.md", mediaType: "text/markdown" }],
    });
    expect(result.output.observations).toEqual([
      {
        statement: "One fixture run completed.",
        category: "evidence",
        evidenceRunIds: ["fixture-run-1"],
      },
    ]);
    expect(result.output.proposals).toEqual([
      {
        kind: "promotion",
        summary: "Promote the fixture flow.",
        rationale: "Reusable across projects.",
        target: "trailleap",
        evidenceRunIds: ["fixture-run-1"],
      },
      {
        kind: "open-issue",
        summary: "Track one open issue.",
        rationale: "Worth following up.",
        evidenceRunIds: [],
      },
    ]);
  });

  it("does not fail on malformed .mountain/verification.json and leaves the project tree unchanged", async () => {
    const cwd = tmpProject("trailstep-retro-e2e-readonly-");
    await writeFileAt(cwd, "README.md", "# Fixture project\n");
    await writeFileAt(cwd, ".mountain/verification.json", "{ malformed");
    await writeFileAt(cwd, ".mountain/flows/saved-flow/flow.ts", "export const flow = 1;\n");
    const before = await projectSnapshot(cwd);

    const result = await runWorkflowWithStubs(
      retro,
      {},
      {
        cwd,
        runName: "retro-readonly",
        stubs: {
          analyze: {
            output: {
              status: "completed",
              summary: "No actionable patterns found.",
              observations: [],
              proposals: [],
            },
          },
        },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    expect(retroOutput.validate(result.output)).toBe(true);
    expect(result.output).toMatchObject({
      status: "completed",
      projectFlowStore: "present",
      observations: [],
      proposals: [],
    });
    expect(await projectSnapshot(cwd)).toEqual(before);
  });

  it("passes through a blocked analysis status with deterministic metadata", async () => {
    const cwd = tmpProject("trailstep-retro-e2e-blocked-");

    const result = await runWorkflowWithStubs(
      retro,
      {},
      {
        cwd,
        runName: "retro-blocked",
        stubs: {
          analyze: {
            output: {
              status: "blocked",
              summary: "Evidence scope could not be assessed.",
              observations: [],
              proposals: [],
            },
          },
        },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    expect(retroOutput.validate(result.output)).toBe(true);
    expect(result.output).toMatchObject({
      status: "blocked",
      summary: "Evidence scope could not be assessed.",
      observations: [],
      proposals: [],
      projectFlowStore: "absent",
    });
  });

  it("works with an empty .mountain/ directory", async () => {
    const cwd = tmpProject("trailstep-retro-e2e-empty-mountain-");
    await mkdir(join(cwd, ".mountain"), { recursive: true });

    const result = await runWorkflowWithStubs(
      retro,
      {},
      {
        cwd,
        runName: "retro-empty-mountain",
        stubs: {
          analyze: {
            output: {
              status: "completed",
              summary: "Analysed recent runs.",
              observations: [],
              proposals: [],
            },
          },
        },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    expect(retroOutput.validate(result.output)).toBe(true);
    const globalState = JSON.parse(
      await readFile(join(result.runDir, "global-state.json"), "utf8"),
    ) as Record<string, unknown>;
    const prepared = globalState["retro.prepared"] as {
      readonly contracts: {
        readonly snapshot: {
          readonly architecture: { readonly context: { readonly availability: string } };
          readonly verification: {
            readonly ok: boolean;
            readonly contract: { readonly source: string };
          };
        };
      };
    };
    expect(prepared.contracts.snapshot.architecture.context.availability).toBe("absent");
    expect(prepared.contracts.snapshot.verification).toMatchObject({
      ok: true,
      contract: { source: "none" },
    });
  });
});
