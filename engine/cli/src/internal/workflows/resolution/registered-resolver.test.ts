import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveWorkflowReference, suggestWorkflowReferences } from "./resolution.js";
import { WorkflowResolutionError } from "./resolution-error.js";

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeProjectWorkflow(cwd: string): Promise<void> {
  await writeWorkflowFile(join(cwd, ".trailstep", "workflows"), "release", { released: true });
}

async function writeUserWorkflow(homeDir: string): Promise<void> {
  await writeWorkflowFile(join(homeDir, ".trailstep", "workflows"), "cleanup", { cleaned: true });
}

async function writeWorkflowFile(
  workflowDir: string,
  workflowName: string,
  output: Record<string, boolean>,
): Promise<void> {
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, `${workflowName}.mjs`),
    `const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export const ${workflowName} = {
      id: '${workflowName}',
      input: schema,
      output: schema,
      start: (input) => ({ kind: 'done', output: { ...input, ...${JSON.stringify(output)} } }),
    };`,
    "utf8",
  );
}

async function writeBundleWorkflowPackage(
  packageDir: string,
  workflowName: string,
  exportName: string,
  packageName = "local-workflows",
): Promise<void> {
  await mkdir(packageDir, { recursive: true });
  await writeJson(join(packageDir, "package.json"), {
    name: packageName,
    type: "module",
    trailstep: { workflows: { [workflowName]: `./index.mjs#${exportName}` } },
  });
  await writeFile(
    join(packageDir, "index.mjs"),
    `const schema = { validate: () => true, diagnostics: () => [], assert: (value) => value, jsonSchema: { type: 'object' } };
    export const ${exportName} = { id: '${exportName}', inputShape: schema, start: (input) => ({ kind: 'done', output: input }) };`,
    "utf8",
  );
}

async function writeHiddenManifestBundleWorkflowPackage(
  packageDir: string,
  workflowName: string,
  exportName: string,
  packageName: string,
): Promise<void> {
  await mkdir(packageDir, { recursive: true });
  await writeJson(join(packageDir, "package.json"), {
    name: packageName,
    version: "1.0.0",
    type: "module",
    exports: { ".": { import: "./index.mjs" } },
    trailstep: { workflows: { [workflowName]: `./index.mjs#${exportName}` } },
  });
  await writeFile(
    join(packageDir, "index.mjs"),
    `const schema = { validate: () => true, diagnostics: () => [], assert: (value) => value, jsonSchema: { type: 'object' } };
    export const ${exportName} = { id: '${exportName}', inputShape: schema, start: (input) => ({ kind: 'done', output: input }) };`,
    "utf8",
  );
}

async function writeDiscoveredWorkflowPackage(
  packageDir: string,
  packageName: string,
  exportName: string,
): Promise<void> {
  await mkdir(packageDir, { recursive: true });
  await writeJson(join(packageDir, "package.json"), {
    name: packageName,
    version: "1.0.0",
    type: "module",
    main: "./index.mjs",
    keywords: ["trailstep-workflow"],
  });
  await writeFile(
    join(packageDir, "index.mjs"),
    `export const ${exportName} = {
      id: '${exportName}',
      inputShape: { task: 'string' },
      start: (input) => ({ kind: 'done', output: input }),
    };`,
    "utf8",
  );
}

describe("registered workflow resolver", () => {
  it("resolves project/name from .trailstep/config.json to a direct workflow file relative to cwd", async ({
    task,
  }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "project",
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "home",
    );
    await rm(join("node_modules", ".tmp-trailstep-registered-resolver-tests", task.id), {
      recursive: true,
      force: true,
    });
    await writeProjectWorkflow(cwd);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: {
        project: {
          release: "./.trailstep/workflows/release.mjs",
        },
      },
    });

    await expect(
      resolveWorkflowReference("project/release", { cwd, projectRoot: cwd, homeDir }),
    ).resolves.toMatchObject({
      id: "project/release",
      workflow: { id: "release" },
      workflowRef: {
        kind: "direct-file",
        packageName: resolve(cwd, ".trailstep", "workflows", "release.mjs"),
      },
    });
  });

  it("dispatches direct-looking hash refs to the direct resolver before bundle parsing", async ({
    task,
  }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "project",
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "home",
    );
    await rm(join("node_modules", ".tmp-trailstep-registered-resolver-tests", task.id), {
      recursive: true,
      force: true,
    });

    await expect(
      resolveWorkflowReference("./workflows/missing.ts#release", {
        cwd,
        projectRoot: cwd,
        homeDir,
      }),
    ).rejects.toThrow(/Direct workflow source not found:/);
  });

  it("preserves clean metadata for direct named exports", async ({ task }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "project",
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "home",
    );
    await rm(join("node_modules", ".tmp-trailstep-registered-resolver-tests", task.id), {
      recursive: true,
      force: true,
    });
    await writeWorkflowFile(join(cwd, "workflows"), "dailyNote", { released: true });

    await expect(
      resolveWorkflowReference("./workflows/dailyNote.mjs#dailyNote", {
        cwd,
        projectRoot: cwd,
        homeDir,
      }),
    ).resolves.toMatchObject({
      id: `${resolve(cwd, "workflows", "dailyNote.mjs")}#dailyNote`,
      workflow: { id: "dailyNote" },
      workflowRef: {
        kind: "direct-file",
        packageName: resolve(cwd, "workflows", "dailyNote.mjs"),
        exportName: "dailyNote",
      },
    });
  });

  it("keeps bare package hash refs in bundle mode", async ({ task }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "project",
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "home",
    );
    await rm(join("node_modules", ".tmp-trailstep-registered-resolver-tests", task.id), {
      recursive: true,
      force: true,
    });
    await writeBundleWorkflowPackage(
      join(cwd, "node_modules", "@acme", "workflows"),
      "release",
      "releaseWorkflow",
      "@acme/workflows",
    );

    await expect(
      resolveWorkflowReference("@acme/workflows#release", { cwd, projectRoot: cwd, homeDir }),
    ).resolves.toMatchObject({
      id: "@acme/workflows#release",
      workflowRef: {
        kind: "bundle",
        packageName: "@acme/workflows",
        workflowName: "release",
      },
    });
  });

  it("keeps direct-looking package refs with bundle workflow manifests in bundle resolution", async ({
    task,
  }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "project",
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "home",
    );
    await rm(join("node_modules", ".tmp-trailstep-registered-resolver-tests", task.id), {
      recursive: true,
      force: true,
    });
    await writeBundleWorkflowPackage(join(cwd, "local-workflows"), "review", "reviewWorkflow");

    await expect(
      resolveWorkflowReference("./local-workflows#review", { cwd, projectRoot: cwd, homeDir }),
    ).resolves.toMatchObject({
      id: "./local-workflows#review",
      workflow: { id: "reviewWorkflow" },
      workflowRef: {
        kind: "bundle",
        packageName: "./local-workflows",
        workflowName: "review",
        exportName: "reviewWorkflow",
      },
    });
  });

  it("resolves an unqualified name from the project namespace when present", async ({ task }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "project",
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "home",
    );
    await rm(join("node_modules", ".tmp-trailstep-registered-resolver-tests", task.id), {
      recursive: true,
      force: true,
    });
    await writeProjectWorkflow(cwd);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: {
        project: {
          release: "./.trailstep/workflows/release.mjs",
        },
      },
    });

    await expect(
      resolveWorkflowReference("release", { cwd, projectRoot: cwd, homeDir }),
    ).resolves.toMatchObject({
      id: "project/release",
      workflow: { id: "release" },
    });
  });

  it("resolves global/name from an injected home directory and expands ~ targets", async ({
    task,
  }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "project",
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "home",
    );
    await rm(join("node_modules", ".tmp-trailstep-registered-resolver-tests", task.id), {
      recursive: true,
      force: true,
    });
    await writeUserWorkflow(homeDir);
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await writeJson(join(homeDir, ".trailstep", "config.json"), {
      workflows: {
        global: {
          cleanup: "~/.trailstep/workflows/cleanup.mjs",
        },
      },
    });

    await expect(
      resolveWorkflowReference("global/cleanup", { cwd, projectRoot: cwd, homeDir }),
    ).resolves.toMatchObject({
      id: "global/cleanup",
      workflow: { id: "cleanup" },
      workflowRef: {
        kind: "direct-file",
        packageName: resolve(homeDir, ".trailstep", "workflows", "cleanup.mjs"),
      },
    });
  });

  it("names the requested registered ref when the namespace is missing", async ({ task }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "project",
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "home",
    );
    await rm(join("node_modules", ".tmp-trailstep-registered-resolver-tests", task.id), {
      recursive: true,
      force: true,
    });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), { workflows: { project: {} } });

    await expect(
      resolveWorkflowReference("team/release", { cwd, projectRoot: cwd, homeDir }),
    ).rejects.toThrow(
      new WorkflowResolutionError("Registered workflow namespace not found for ref: team/release"),
    );
  });
});

describe("project-root package resolution from nested cwd", () => {
  it("resolves package bundle refs from projectRoot and local bundle paths from invocation cwd", async ({
    task,
  }) => {
    const base = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      `${task.id}-nested-bundle`,
    );
    const projectRoot = join(base, "project");
    const cwd = join(projectRoot, "nested");
    const homeDir = join(base, "home");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeHiddenManifestBundleWorkflowPackage(
      join(projectRoot, "node_modules", "@acme", "workflows"),
      "review",
      "reviewWorkflow",
      "@acme/workflows",
    );
    await writeBundleWorkflowPackage(join(cwd, "local-workflows"), "localReview", "localWorkflow");

    await expect(
      resolveWorkflowReference("@acme/workflows#review", { cwd, projectRoot, homeDir }),
    ).resolves.toMatchObject({
      id: "@acme/workflows#review",
      workflow: { id: "reviewWorkflow" },
    });
    await expect(
      resolveWorkflowReference("./local-workflows#localReview", { cwd, projectRoot, homeDir }),
    ).resolves.toMatchObject({
      id: "./local-workflows#localReview",
      workflow: { id: "localWorkflow" },
    });
  });

  it("resolves legacy discovered package refs from projectRoot when invoked from a nested cwd", async ({
    task,
  }) => {
    const base = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      `${task.id}-nested-discovery`,
    );
    const projectRoot = join(base, "project");
    const cwd = join(projectRoot, "nested");
    const homeDir = join(base, "home");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeJson(join(projectRoot, "package.json"), {
      name: "consumer",
      dependencies: { "@acme/project-workflows": "1.0.0" },
    });
    await writeDiscoveredWorkflowPackage(
      join(projectRoot, "node_modules", "@acme", "project-workflows"),
      "@acme/project-workflows",
      "reviewFeature",
    );

    await expect(
      resolveWorkflowReference("@acme/project-workflows:reviewFeature", {
        cwd,
        projectRoot,
        homeDir,
      }),
    ).resolves.toMatchObject({
      id: "@acme/project-workflows:reviewFeature",
      workflow: { id: "reviewFeature" },
    });
  });

  it("resolves global package metadata from the package install root when invoked from nested cwd", async ({
    task,
  }) => {
    const base = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      `${task.id}-nested-global-metadata`,
    );
    const projectRoot = join(base, "project");
    const cwd = join(projectRoot, "nested");
    const homeDir = join(base, "home");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await writeJson(join(homeDir, ".trailstep", "config.json"), {
      workflows: { global: { review: "@acme/workflows#review" } },
      workflowMetadata: {
        global: {
          review: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@1.0.0",
            requestedRange: "1.0.0",
            installScope: "global",
            targetRef: "@acme/workflows#review",
            workflowName: "review",
            exportName: "reviewWorkflow",
            resolvedVersion: "1.0.0",
          },
        },
      },
    });
    await writeHiddenManifestBundleWorkflowPackage(
      join(homeDir, ".trailstep", "packages", "node_modules", "@acme", "workflows"),
      "review",
      "reviewWorkflow",
      "@acme/workflows",
    );

    await expect(
      resolveWorkflowReference("global/review", { cwd, projectRoot, homeDir }),
    ).resolves.toMatchObject({
      id: "global/review",
      workflow: { id: "reviewWorkflow" },
    });
  });
});

describe("workflow reference suggestions", () => {
  it("keeps only close matches and discovers from the resolution project root", async ({
    task,
  }) => {
    const base = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "suggest",
    );
    const projectRoot = join(base, "project");
    const cwd = join(projectRoot, "nested");
    const homeDir = join(base, "home");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeProjectWorkflow(projectRoot);
    await writeJson(join(projectRoot, ".trailstep", "config.json"), {
      workflows: {
        project: {
          release: "./.trailstep/workflows/release.mjs",
        },
      },
    });
    const packageDir = join(projectRoot, "node_modules", "@acme", "project-workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(projectRoot, "package.json"), {
      name: "project-consumer",
      dependencies: { "@acme/project-workflows": "1.0.0" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/project-workflows",
      version: "1.0.0",
      type: "module",
      main: "./index.mjs",
      keywords: ["trailstep-workflow"],
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      `export const reviewFeature = {
        id: 'reviewFeature',
        inputShape: { task: 'string' },
        start: (input) => ({ kind: 'done', output: input }),
      };`,
      "utf8",
    );
    const options = { cwd, projectRoot, homeDir };

    await expect(suggestWorkflowReferences("project/releas", options)).resolves.toContain(
      "project/release",
    );
    const discoveredSuggestions = await suggestWorkflowReferences(
      "@acme/project-workflows:reviewFeatur",
      options,
    );
    expect(discoveredSuggestions).toContain("@acme/project-workflows#reviewFeature");
    expect(discoveredSuggestions.some((candidate) => candidate.includes(":"))).toBe(false);
    for (const candidate of discoveredSuggestions) {
      await expect(resolveWorkflowReference(candidate, options)).resolves.toBeDefined();
    }
    await expect(suggestWorkflowReferences("zzzzzzzzzz", options)).resolves.toEqual([]);
  });

  it("maps discovered exports to manifest keys, dedupes hash suggestions, and keeps legacy colon resolution", async ({
    task,
  }) => {
    const base = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      `${task.id}-hash-suggestions`,
    );
    const projectRoot = join(base, "project");
    const cwd = join(projectRoot, "nested");
    const homeDir = join(base, "home");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeJson(join(projectRoot, "package.json"), {
      name: "project-consumer",
      dependencies: {
        "@acme/project-workflows": "1.0.0",
        "@acme/multi-workflows": "1.0.0",
      },
    });

    const renamedPackageDir = join(projectRoot, "node_modules", "@acme", "project-workflows");
    await mkdir(renamedPackageDir, { recursive: true });
    await writeJson(join(renamedPackageDir, "package.json"), {
      name: "@acme/project-workflows",
      version: "1.0.0",
      type: "module",
      main: "./index.mjs",
      keywords: ["trailstep-workflow"],
      trailstep: { workflows: { review: "./index.mjs#reviewFeature" } },
    });
    await writeFile(
      join(renamedPackageDir, "index.mjs"),
      `export const reviewFeature = {
        id: 'reviewFeature',
        inputShape: { task: 'string' },
        start: (input) => ({ kind: 'done', output: input }),
      };`,
      "utf8",
    );

    const multiPackageDir = join(projectRoot, "node_modules", "@acme", "multi-workflows");
    await mkdir(multiPackageDir, { recursive: true });
    await writeJson(join(multiPackageDir, "package.json"), {
      name: "@acme/multi-workflows",
      version: "1.0.0",
      type: "module",
      main: "./index.mjs",
      keywords: ["trailstep-workflow"],
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(
      join(multiPackageDir, "index.mjs"),
      `const workflow = {
        id: 'reviewWorkflow',
        inputShape: { task: 'string' },
        start: (input) => ({ kind: 'done', output: input }),
      };
      export const reviewWorkflow = workflow;
      export const review = workflow;`,
      "utf8",
    );

    const options = { cwd, projectRoot, homeDir };

    const renamedSuggestions = await suggestWorkflowReferences(
      "@acme/project-workflows#revie",
      options,
    );
    expect(renamedSuggestions).toContain("@acme/project-workflows#review");
    expect(renamedSuggestions).not.toContain("@acme/project-workflows#reviewFeature");

    const multiSuggestions = await suggestWorkflowReferences(
      "@acme/multi-workflows#reviw",
      options,
    );
    expect(
      multiSuggestions.filter((candidate) => candidate === "@acme/multi-workflows#review"),
    ).toHaveLength(1);
    expect(new Set(multiSuggestions).size).toBe(multiSuggestions.length);

    const allSuggestions = [...new Set([...renamedSuggestions, ...multiSuggestions])];
    expect(allSuggestions.length).toBeGreaterThan(0);
    expect(allSuggestions.some((candidate) => candidate.includes(":"))).toBe(false);
    for (const candidate of allSuggestions) {
      await expect(resolveWorkflowReference(candidate, options)).resolves.toBeDefined();
    }

    await expect(
      resolveWorkflowReference("@acme/project-workflows:reviewFeature", options),
    ).resolves.toMatchObject({
      id: "@acme/project-workflows:reviewFeature",
      workflow: { id: "reviewFeature" },
    });
  });

  it("returns undefined for a bare unknown ref instead of throwing a usage error", async ({
    task,
  }) => {
    const base = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      `${task.id}-bare-unknown`,
    );
    const projectRoot = join(base, "project");
    const homeDir = join(base, "home");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(projectRoot, { recursive: true });
    await writeJson(join(projectRoot, "package.json"), { name: "consumer" });

    await expect(
      resolveWorkflowReference("nope", { cwd: projectRoot, projectRoot, homeDir }),
    ).resolves.toBeUndefined();
  });

  it("excludes registered entries whose target fails resolution from suggestions", async ({
    task,
  }) => {
    const projectRoot = join(
      "node_modules",
      ".tmp-trailstep-registered-resolver-tests",
      task.id,
      "unresolved-suggestions",
    );
    const homeDir = join(projectRoot, "home");
    await rm(projectRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeProjectWorkflow(projectRoot);
    await writeJson(join(projectRoot, ".trailstep", "config.json"), {
      workflows: {
        project: {
          release: "./.trailstep/workflows/release.mjs",
          broken: "./.trailstep/workflows/missing.mjs",
        },
      },
    });
    const options = { cwd: projectRoot, projectRoot, homeDir };

    await expect(suggestWorkflowReferences("project/releas", options)).resolves.toContain(
      "project/release",
    );
    await expect(suggestWorkflowReferences("project/broke", options)).resolves.toEqual([]);
    await expect(suggestWorkflowReferences("project/broken", options)).resolves.toEqual([]);
  });
});
