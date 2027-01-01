import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpProject } from "../../../test-support/isolated.js";
import {
  listBundleWorkflowNames,
  loadBundleWorkflow,
  parseManifestTarget,
  readBundleWorkflowManifest,
} from "./bundle-resolver.js";

const TEST_ROOT = tmpProject("trailstep-bundle-resolver-tests-");

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

const workflowModuleSource = [
  "const schema = { validate: () => true, diagnostics: () => [], assert: (value) => value, jsonSchema: { type: 'object' } };",
  "export const reviewWorkflow = { id: 'reviewWorkflow', inputShape: schema, start: (input) => ({ kind: 'done', output: input }) };",
].join("\n");

describe("loadBundleWorkflow", () => {
  it("exports a bundle manifest reader used by loadBundleWorkflow", () => {
    const manifest = readBundleWorkflowManifest(
      { trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } } },
      "@acme/workflows",
    );

    expect(manifest).toEqual({ review: "./index.mjs#reviewWorkflow" });
    const target = manifest.review;
    expect(target).toBeDefined();
    expect(parseManifestTarget(target ?? "", "@acme/workflows", "review")).toEqual({
      modulePath: "./index.mjs",
      exportName: "reviewWorkflow",
    });
  });

  it("pins valid and invalid bundle manifest target parsing", () => {
    expect(
      parseManifestTarget("./flows/review.mjs#reviewWorkflow", "@acme/workflows", "review"),
    ).toEqual({ modulePath: "./flows/review.mjs", exportName: "reviewWorkflow" });
    expect(() =>
      parseManifestTarget("flows/review.mjs#reviewWorkflow", "@acme/workflows", "review"),
    ).toThrow(/<relative-module-path>#<exportName>/i);
    expect(() => parseManifestTarget("./flows/review.mjs", "@acme/workflows", "review")).toThrow(
      /<relative-module-path>#<exportName>/i,
    );
    for (const invalidTarget of [
      "/tmp/review.mjs#reviewWorkflow",
      "./node_modules/pkg/review.mjs#reviewWorkflow",
      "./review.mjs#one#two",
      "../outside.mjs#reviewWorkflow",
    ]) {
      expect(() => parseManifestTarget(invalidTarget, "@acme/workflows", "review")).toThrow(
        /Invalid bundle manifest target/i,
      );
    }
  });

  it("preserves bundle resolution error wording across delegated package-manifest failures", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-wording`);
    await mkdir(cwd, { recursive: true });

    const badContainer = join(cwd, "bad-container");
    await mkdir(badContainer, { recursive: true });
    await writeJson(join(badContainer, "package.json"), {
      name: "bad-container",
      type: "module",
      trailstep: "not-an-object",
    });
    await expect(
      loadBundleWorkflow(
        { packageName: "./bad-container", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(
      /Missing trailstep\.workflows manifest metadata in bundle package: \.\/bad-container/,
    );

    const emptyTarget = join(cwd, "empty-target");
    await mkdir(emptyTarget, { recursive: true });
    await writeJson(join(emptyTarget, "package.json"), {
      name: "empty-target",
      type: "module",
      trailstep: { workflows: { review: "" } },
    });
    await expect(
      loadBundleWorkflow(
        { packageName: "./empty-target", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(
      /Invalid bundle manifest target for \.\/empty-target#review: expected <relative-module-path>#<exportName>/,
    );

    const missingManifest = join(cwd, "missing-manifest");
    await mkdir(missingManifest, { recursive: true });
    await expect(
      loadBundleWorkflow(
        { packageName: "./missing-manifest", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(
      /Unable to read bundle package manifest for \.\/missing-manifest: .*package\.json/,
    );
  });

  it("rejects an escaped manifest target when loading the package", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "local-workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), { name: "consumer" });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflows",
      type: "module",
      trailstep: { workflows: { review: "../outside.mjs#reviewWorkflow" } },
    });

    await expect(
      loadBundleWorkflow(
        { packageName: "./local-workflows", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(/Invalid bundle manifest target/i);
  });

  it("resolves a scoped package manifest workflow to the named export", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), {
      name: "consumer",
      dependencies: { "@acme/workflows": "1.0.0" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      type: "module",
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(join(packageDir, "index.mjs"), workflowModuleSource, "utf8");

    await expect(
      loadBundleWorkflow(
        { packageName: "@acme/workflows", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).resolves.toEqual({
      id: "@acme/workflows#review",
      workflow: expect.objectContaining({ id: "reviewWorkflow" }),
      workflowRef: {
        kind: "bundle",
        packageName: "@acme/workflows",
        workflowName: "review",
        exportName: "reviewWorkflow",
      },
    });
  });

  it("resolves a package manifest even when package exports hide package.json", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), {
      name: "consumer",
      dependencies: { "@acme/workflows": "1.0.0" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      type: "module",
      exports: { ".": { import: "./index.mjs", types: "./index.d.ts" } },
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(join(packageDir, "index.mjs"), workflowModuleSource, "utf8");

    await expect(
      loadBundleWorkflow(
        { packageName: "@acme/workflows", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).resolves.toMatchObject({
      id: "@acme/workflows#review",
      workflow: { id: "reviewWorkflow" },
    });
  });

  it("discovers package root workflow exports when bundle manifest metadata is absent", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), {
      name: "consumer",
      dependencies: { "@acme/workflows": "1.0.0" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      type: "module",
      exports: { ".": { import: "./index.mjs", types: "./index.d.ts" } },
    });
    await writeFile(join(packageDir, "index.mjs"), workflowModuleSource, "utf8");

    await expect(
      listBundleWorkflowNames("@acme/workflows", { cwd, packageRoot: cwd }),
    ).resolves.toEqual(["reviewWorkflow"]);
    await expect(
      loadBundleWorkflow(
        { packageName: "@acme/workflows", workflowName: "reviewWorkflow" },
        { cwd, packageRoot: cwd },
      ),
    ).resolves.toMatchObject({
      id: "@acme/workflows#reviewWorkflow",
      workflow: { id: "reviewWorkflow" },
      workflowRef: { exportName: "reviewWorkflow" },
    });
  });

  it("statically discovers package root export names when importing the entrypoint fails", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), {
      name: "consumer",
      dependencies: { "@acme/workflows": "1.0.0" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      type: "module",
      exports: { ".": { import: "./index.mjs", types: "./index.d.ts" } },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      "import './missing-asset.mjs';\nconst review = {};\nexport { review as reviewWorkflow };\nexport const releaseWorkflow = {};\n",
      "utf8",
    );

    await expect(
      listBundleWorkflowNames("@acme/workflows", { cwd, packageRoot: cwd }),
    ).resolves.toEqual(["releaseWorkflow", "reviewWorkflow"]);
  });

  it("resolves a local package manifest workflow to the named export", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "local-workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflows",
      type: "module",
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(join(packageDir, "index.mjs"), workflowModuleSource, "utf8");

    await expect(
      loadBundleWorkflow(
        { packageName: "./local-workflows", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).resolves.toMatchObject({
      id: "./local-workflows#review",
      workflow: { id: "reviewWorkflow" },
      workflowRef: { packageName: "./local-workflows", workflowName: "review" },
    });
  });

  it("fails clearly when the package is missing", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    await mkdir(cwd, { recursive: true });
    await writeJson(join(cwd, "package.json"), { name: "consumer" });

    await expect(
      loadBundleWorkflow(
        { packageName: "@acme/missing", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(/package not found.*@acme\/missing/i);
  });

  it("resolves package root workflows through the shared module fallback", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-module`);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), {
      name: "consumer",
      dependencies: { "@acme/workflows": "1.0.0" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      type: "module",
      module: "./entry.mjs",
    });
    await writeFile(join(packageDir, "entry.mjs"), workflowModuleSource, "utf8");

    await expect(
      listBundleWorkflowNames("@acme/workflows", { cwd, packageRoot: cwd }),
    ).resolves.toEqual(["reviewWorkflow"]);
    await expect(
      loadBundleWorkflow(
        { packageName: "@acme/workflows", workflowName: "reviewWorkflow" },
        { cwd, packageRoot: cwd },
      ),
    ).resolves.toMatchObject({ workflow: { id: "reviewWorkflow" } });
  });

  it("resolves package root workflows through the shared index.js fallback", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-index`);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), {
      name: "consumer",
      dependencies: { "@acme/workflows": "1.0.0" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      type: "module",
    });
    await writeFile(join(packageDir, "index.js"), workflowModuleSource, "utf8");

    await expect(
      listBundleWorkflowNames("@acme/workflows", { cwd, packageRoot: cwd }),
    ).resolves.toEqual(["reviewWorkflow"]);
    await expect(
      loadBundleWorkflow(
        { packageName: "@acme/workflows", workflowName: "reviewWorkflow" },
        { cwd, packageRoot: cwd },
      ),
    ).resolves.toMatchObject({ workflow: { id: "reviewWorkflow" } });
  });

  it("fails clearly when the manifest metadata is missing", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "local-workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflows",
      type: "module",
    });

    await expect(
      loadBundleWorkflow(
        { packageName: "./local-workflows", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(/missing trailstep\.workflows/i);
  });

  it("fails clearly when the manifest module is missing", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "local-workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflows",
      type: "module",
      trailstep: { workflows: { review: "./missing.mjs#reviewWorkflow" } },
    });

    await expect(
      loadBundleWorkflow(
        { packageName: "./local-workflows", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(/unable to import bundle workflow module/i);
  });

  it("fails clearly when the manifest workflow key is missing", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), { name: "consumer" });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      type: "module",
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });

    await expect(
      loadBundleWorkflow(
        { packageName: "@acme/workflows", workflowName: "missing" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(/workflow key.*missing/i);
  });

  it("fails clearly when the manifest export is not a workflow", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = join(cwd, "local-workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflows",
      type: "module",
      trailstep: { workflows: { review: "./index.mjs#notWorkflow" } },
    });
    await writeFile(join(packageDir, "index.mjs"), "export const notWorkflow = {};", "utf8");

    await expect(
      loadBundleWorkflow(
        { packageName: "./local-workflows", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(/invalid workflow export.*notWorkflow/i);
  });

  it("fails clearly when the manifest target is malformed", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const packageDir = resolve(cwd, "local-workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflows",
      type: "module",
      trailstep: { workflows: { review: "./index.mjs" } },
    });

    await expect(
      loadBundleWorkflow(
        { packageName: "./local-workflows", workflowName: "review" },
        { cwd, packageRoot: cwd },
      ),
    ).rejects.toThrow(/manifest target.*<relative-module-path>#<exportName>/i);
  });

  it("resolves package refs from packageRoot and local paths from cwd", async ({ task }) => {
    const base = join(TEST_ROOT, `${task.id}-split`);
    const cwd = join(base, "invocation");
    const packageRoot = join(base, "project");
    const localPackageDir = join(cwd, "local-workflows");
    const installedPackageDir = join(packageRoot, "node_modules", "@acme", "workflows");
    await mkdir(localPackageDir, { recursive: true });
    await writeJson(join(localPackageDir, "package.json"), {
      name: "local-workflows",
      type: "module",
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(join(localPackageDir, "index.mjs"), workflowModuleSource, "utf8");
    await mkdir(installedPackageDir, { recursive: true });
    await writeJson(join(installedPackageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.0.0",
      type: "module",
      exports: { ".": { import: "./index.mjs" } },
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(join(installedPackageDir, "index.mjs"), workflowModuleSource, "utf8");

    await expect(
      loadBundleWorkflow(
        { packageName: "@acme/workflows", workflowName: "review" },
        { cwd, packageRoot },
      ),
    ).resolves.toMatchObject({
      id: "@acme/workflows#review",
      workflow: { id: "reviewWorkflow" },
    });
    await expect(
      loadBundleWorkflow(
        { packageName: "./local-workflows", workflowName: "review" },
        { cwd, packageRoot },
      ),
    ).resolves.toMatchObject({
      id: "./local-workflows#review",
      workflow: { id: "reviewWorkflow" },
    });
  });
});
