import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  diffRecommendedConfig,
  mergeRecommendedConfig,
  type RecommendedConfigPlan,
  readRecommendedConfigPlanFromPackageJsonFile,
} from "./recommended-config.js";

const createdRoots: string[] = [];

async function writePackageJson(value: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-recommended-config-"));
  createdRoots.push(root);
  const packageJsonPath = join(root, "package.json");
  await writeFile(packageJsonPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return packageJsonPath;
}

afterEach(async () => {
  for (const root of createdRoots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

describe("readRecommendedConfigPlanFromPackageJsonFile", () => {
  it("reads agents and workflows from package trailstep.recommendedConfig", async () => {
    const packageJsonPath = await writePackageJson({
      name: "@acme/workflows",
      trailstep: {
        recommendedConfig: {
          agents: { reviewer: [{ provider: "claude" }] },
          workflows: { review: { agents: { reviewer: [{ ref: "reviewer" }] } } },
        },
      },
    });

    await expect(
      readRecommendedConfigPlanFromPackageJsonFile(packageJsonPath, "fallback"),
    ).resolves.toEqual({
      packageName: "@acme/workflows",
      agents: { reviewer: [{ provider: "claude" }] },
      workflows: { review: { agents: { reviewer: [{ ref: "reviewer" }] } } },
    });
  });

  it("uses the fallback package name and returns undefined for missing or empty plans", async () => {
    const unnamedPath = await writePackageJson({
      trailstep: { recommendedConfig: { agents: { reviewer: [{ provider: "pi" }] } } },
    });
    const emptyPath = await writePackageJson({
      name: "@acme/empty",
      trailstep: { recommendedConfig: { agents: {}, workflows: {} } },
    });

    await expect(
      readRecommendedConfigPlanFromPackageJsonFile(unnamedPath, "fallback-package"),
    ).resolves.toMatchObject({ packageName: "fallback-package" });
    await expect(
      readRecommendedConfigPlanFromPackageJsonFile(emptyPath, "fallback-package"),
    ).resolves.toBeUndefined();
    const missingRoot = await mkdtemp(join(tmpdir(), "trailstep-recommended-config-missing-"));
    createdRoots.push(missingRoot);
    await expect(
      readRecommendedConfigPlanFromPackageJsonFile(
        join(missingRoot, "package.json"),
        "fallback-package",
      ),
    ).resolves.toBeUndefined();
  });
});

describe("diffRecommendedConfig", () => {
  const plan: RecommendedConfigPlan = {
    packageName: "@acme/workflows",
    agents: {
      reviewer: [{ provider: "claude" }],
      implementer: [{ provider: "pi" }],
    },
    workflows: {
      review: {
        agents: {
          reviewer: [{ ref: "reviewer" }],
        },
      },
      ignored: "not-an-object",
      malformed: { agents: "not-an-object" },
    },
  };

  it("reports missing and differing recommended agents and workflow roles", () => {
    const warnings = diffRecommendedConfig(
      "project",
      {
        agents: { reviewer: [{ provider: "pi" }] },
        workflows: { review: { agents: {} } },
      },
      plan,
    );

    expect(warnings).toEqual([
      "Recommended config warning: @acme/workflows agents.reviewer differs from the package recommendation in project config.",
      "Recommended config warning: @acme/workflows agents.implementer is missing in project config.",
      "Recommended config warning: @acme/workflows workflows.review.agents.reviewer is missing in project config.",
    ]);
  });

  it("returns no warnings when every recommended agent and workflow role matches", () => {
    expect(
      diffRecommendedConfig(
        "global",
        {
          agents: {
            reviewer: [{ provider: "claude" }],
            implementer: [{ provider: "pi" }],
          },
          workflows: { review: { agents: { reviewer: [{ ref: "reviewer" }] } } },
        },
        plan,
      ),
    ).toEqual([]);
  });
});

describe("mergeRecommendedConfig", () => {
  it("adds only missing values and reports conflicts without overwriting existing ones", () => {
    const plan: RecommendedConfigPlan = {
      packageName: "@acme/workflows",
      agents: {
        reviewer: [{ provider: "claude" }],
        implementer: [{ provider: "pi" }],
      },
      workflows: {
        review: { agents: { reviewer: [{ ref: "reviewer" }] } },
      },
    };

    const result = mergeRecommendedConfig(
      {
        agents: { reviewer: [{ provider: "pi" }] },
        workflows: { review: { agents: { reviewer: [{ ref: "existing" }] } } },
      },
      plan,
    );

    expect(result.addedAgents).toEqual(["implementer"]);
    expect(result.addedWorkflowRoles).toEqual([]);
    expect(result.conflicts).toEqual([
      "@acme/workflows agents.reviewer already exists; leaving existing value unchanged.",
      "@acme/workflows workflows.review.agents.reviewer already exists; leaving existing value unchanged.",
    ]);
    expect(result.config.agents).toMatchObject({
      reviewer: [{ provider: "pi" }],
      implementer: [{ provider: "pi" }],
    });
  });
});

describe("doctor shared recommended-config usage", () => {
  it("uses the shared parser and diff instead of local reimplementations", async () => {
    const doctorSource = await readFile(
      fileURLToPath(
        new URL("../../commands/project-maintenance/doctor/doctor-command.ts", import.meta.url),
      ),
      "utf8",
    );

    expect(doctorSource).toContain(
      'from "../../../project/recommended-config/recommended-config.js"',
    );
    expect(doctorSource).not.toMatch(/interface\s+RecommendedConfigPlan\b/u);
    expect(doctorSource).not.toMatch(/function\s+readInstalledPackageRecommendedConfig\s*\(/u);
    expect(doctorSource).not.toMatch(/function\s+diffRecommendedConfig\s*\(/u);
    expect(doctorSource).not.toMatch(/function\s+toMutableRecord\s*\(/u);
    expect(doctorSource).not.toMatch(/function\s+isNodeError\s*\(/u);
  });
});
