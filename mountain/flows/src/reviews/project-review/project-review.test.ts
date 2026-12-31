import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import { runWorkflowWithStubs, tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";
import { projectReview } from "./project-review.js";
import { projectReviewOutput } from "./schema.js";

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

describe("projectReview stub-provider workflow", () => {
  it("returns a typed bounded output and caps findings at maxFindings", async () => {
    const cwd = tmpProject("trailstep-project-review-e2e-bounded-");
    const result = await runWorkflowWithStubs(
      projectReview,
      { family: "security", scope: "Review the package surface.", maxFindings: 1 },
      {
        cwd,
        runName: "project-review-bounded-findings",
        stubs: {
          review: {
            output: {
              status: "completed",
              summary: "Reviewed security scope.",
              findings: [
                { severity: "blocking", summary: "First finding.", file: "src/a.ts" },
                { severity: "advisory", summary: "Second finding." },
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
    expect(projectReviewOutput.validate(result.output)).toBe(true);
    expect(result.output).toMatchObject({
      status: "completed",
      family: "security",
      summary: "Reviewed security scope.",
      findings: [{ severity: "blocking", summary: "First finding.", file: "src/a.ts" }],
    });
    expect(result.output.findings).toHaveLength(1);
    expect("evidenceCoverage" in result.output).toBe(false);
    expect("runIds" in result.output).toBe(false);
    expect("projectFlowStore" in result.output).toBe(false);
  });

  it("does not fail the run on malformed .mountain/verification.json and leaves the project tree unchanged", async () => {
    const cwd = tmpProject("trailstep-project-review-e2e-readonly-");
    await writeFileAt(cwd, "README.md", "# Fixture project\n");
    await writeFileAt(cwd, ".mountain/verification.json", "{ malformed");
    await writeFileAt(cwd, ".mountain/flows/saved-flow/flow.ts", "export const flow = 1;\n");
    const before = await projectSnapshot(cwd);

    const result = await runWorkflowWithStubs(
      projectReview,
      { family: "generalization", scope: "Inspect project flows." },
      {
        cwd,
        runName: "project-review-readonly",
        stubs: {
          review: {
            output: {
              status: "completed",
              summary: "Reviewed project flows.",
              findings: [],
            },
          },
        },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    expect(projectReviewOutput.validate(result.output)).toBe(true);
    expect(result.output).toMatchObject({
      status: "completed",
      family: "generalization",
      findings: [],
      projectFlowStore: "present",
    });
    expect(await projectSnapshot(cwd)).toEqual(before);
  });

  it("passes through a blocked analysis status with the typed family and metadata", async () => {
    const cwd = tmpProject("trailstep-project-review-e2e-blocked-");

    const result = await runWorkflowWithStubs(
      projectReview,
      { family: "red-team", scope: "Break the workflow surface." },
      {
        cwd,
        runName: "project-review-blocked",
        stubs: {
          review: {
            output: {
              status: "blocked",
              summary: "Scope could not be assessed without repository access.",
              findings: [{ severity: "advisory", summary: "Provide repository evidence." }],
            },
          },
        },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    expect(projectReviewOutput.validate(result.output)).toBe(true);
    expect(result.output).toMatchObject({
      status: "blocked",
      family: "red-team",
      summary: "Scope could not be assessed without repository access.",
      findings: [{ severity: "advisory", summary: "Provide repository evidence." }],
    });
  });

  it("works with an empty .mountain/ directory", async () => {
    const cwd = tmpProject("trailstep-project-review-e2e-empty-mountain-");
    await mkdir(join(cwd, ".mountain"), { recursive: true });

    const result = await runWorkflowWithStubs(
      projectReview,
      { family: "docs", scope: "Check documentation drift." },
      {
        cwd,
        runName: "project-review-empty-mountain",
        stubs: {
          review: {
            output: {
              status: "completed",
              summary: "No documentation drift found in scope.",
              findings: [],
            },
          },
        },
      },
    );

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    expect(projectReviewOutput.validate(result.output)).toBe(true);
    expect(result.output).toMatchObject({ status: "completed", family: "docs", findings: [] });
    const globalState = JSON.parse(
      await readFile(join(result.runDir, "global-state.json"), "utf8"),
    ) as Record<string, unknown>;
    const prepared = globalState["projectReview.prepared"] as {
      readonly contracts: {
        readonly snapshot: {
          readonly architecture: { readonly context: { readonly availability: string } };
          readonly verification: {
            readonly ok: boolean;
            readonly contract: { readonly source: string };
          };
          readonly surface: { readonly ok: boolean; readonly present: boolean };
        };
      };
    };
    expect(prepared.contracts.snapshot.architecture.context.availability).toBe("absent");
    expect(prepared.contracts.snapshot.verification).toMatchObject({
      ok: true,
      contract: { source: "none" },
    });
    expect(prepared.contracts.snapshot.surface).toEqual({ ok: true, present: false });
  });
});
