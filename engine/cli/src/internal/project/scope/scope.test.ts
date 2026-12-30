import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpProject } from "../../../test-support/isolated.js";
import { markProjectRoot } from "../../../test-support/project-root-fixture.js";
import { projectScopeLocation, projectWorkspace } from "./scope.js";

const TEST_ROOT = tmpProject("trailstep-project-scope-tests-");

const PRODUCTION_ROOT = join(process.cwd(), "src");

const ALLOWED_LOCATION_FILES = new Set([
  join("internal", "project", "scope", "scope.ts"),
  join("internal", "project", "config", "config.ts"),
  join("internal", "project", "config", "transaction.ts"),
]);

async function listProductionFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        return listProductionFiles(entryPath);
      }
      return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [entryPath] : [];
    }),
  );
  return files.flat();
}

function toPosixPath(path: string): string {
  return path.replaceAll("\\", "/");
}

describe("project scope single owner", () => {
  it("builds ConfigScopeLocation and project-root paths only through the shared project scope/config owners", async () => {
    const files = await listProductionFiles(PRODUCTION_ROOT);
    const rawRootAssembly = new RegExp(["projectRoot:", "\\s*context\\.cwd"].join(""));
    const locationLiteral = new RegExp([": ConfigScopeLocation =", "\\s*\\{"].join(""));
    const localScopeHelper = /function\s+(?:scopeLocation|registryLocation)\s*\(/u;
    const rawTrailstepDir = new RegExp(["join\\(context\\.cwd,", '\\s*"\\.trailstep"'].join(""));

    for (const file of files) {
      const relativePath = toPosixPath(relative(PRODUCTION_ROOT, file));
      const contents = await readFile(file, "utf8");
      expect(contents, relativePath).not.toMatch(rawRootAssembly);
      expect(contents, relativePath).not.toMatch(rawTrailstepDir);
      expect(contents, relativePath).not.toMatch(localScopeHelper);
      if (!ALLOWED_LOCATION_FILES.has(relativePath)) {
        expect(contents, relativePath).not.toMatch(locationLiteral);
      }
    }
  });

  it("keeps scope vocabulary, orderings, parsers and ambient-home fallback in scope-layout", async () => {
    const files = await listProductionFiles(PRODUCTION_ROOT);
    const layoutOwner = toPosixPath(join("internal", "project", "scope", "scope-layout.ts"));
    const canonicalTypeOwner = toPosixPath(
      join("internal", "workflow-vocabulary", "registry.types.ts"),
    );
    const scopeArrayLiteral =
      /\[\s*["'](?:local|project|global)["']\s*(?:,\s*["'](?:local|project|global)["']\s*)+\]/u;
    const scopeUnionLiteral = /"(?:local|project|global)"\s*\|\s*"(?:local|project|global)"/u;
    const localScopeParser =
      /function\s+(?:parse(?:TrailStep)?Scope|parseRequiredScope|parseOptionalScope|isTrailStepScope|isWorkflowRegistryScope)\s*\(/u;
    const ambientHomeCall = /\bhomedir\s*\(/u;

    for (const file of files) {
      const relativePath = toPosixPath(relative(PRODUCTION_ROOT, file));
      const contents = await readFile(file, "utf8");
      if (relativePath !== layoutOwner) {
        expect(contents, relativePath).not.toMatch(scopeArrayLiteral);
        expect(contents, relativePath).not.toMatch(localScopeParser);
        expect(contents, relativePath).not.toMatch(ambientHomeCall);
      }
      if (relativePath !== canonicalTypeOwner) {
        expect(contents, relativePath).not.toMatch(scopeUnionLiteral);
      }
    }
  });

  it("keeps internal resolution and discovery roots explicit instead of falling back to invocation cwd", async () => {
    const files = await listProductionFiles(PRODUCTION_ROOT);
    const projectRootFallback = /\bprojectRoot\s*\?\?/u;
    const contextProjectRoot = /projectRoot:\s*context\.cwd/u;
    const discoveryFromAmbientCwd = /discoverWorkflows\(\s*\{\s*cwd:\s*(?:context|options)\.cwd/u;

    for (const file of files) {
      const relativePath = toPosixPath(relative(PRODUCTION_ROOT, file));
      const contents = await readFile(file, "utf8");
      expect(contents, relativePath).not.toMatch(projectRootFallback);
      expect(contents, relativePath).not.toMatch(contextProjectRoot);
      expect(contents, relativePath).not.toMatch(discoveryFromAmbientCwd);
    }
  });

  it("declares record and error helpers only in the shared records owner", async () => {
    const files = await listProductionFiles(PRODUCTION_ROOT);
    const helperDefinition = /function\s+(?:isNodeError|hasErrorCode|toMutableRecord)\s*\(/u;
    const sharedRecordsOwner = toPosixPath(join("internal", "project", "config", "records.ts"));

    for (const file of files) {
      const relativePath = toPosixPath(relative(PRODUCTION_ROOT, file));
      if (relativePath === sharedRecordsOwner) {
        continue;
      }
      const contents = await readFile(file, "utf8");
      expect(contents, relativePath).not.toMatch(helperDefinition);
    }
  });
});

describe("projectScopeLocation", () => {
  it("builds the config scope location from the resolved project root and invocation homeDir", async ({
    task,
  }) => {
    const root = resolve(join(TEST_ROOT, task.id));
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    const homeDir = join(root, "home");

    await expect(projectScopeLocation({ cwd, homeDir })).resolves.toEqual({
      projectRoot: root,
      homeDir,
    });
    await expect(projectScopeLocation({ cwd })).resolves.toEqual({ projectRoot: root });
  });

  it("exposes one memoized project workspace with explicit roots and resolves homeDir", async ({
    task,
  }) => {
    const root = resolve(join(TEST_ROOT, task.id));
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    const homeDir = join(root, "home");
    const context = { cwd, env: {}, homeDir };

    const first = await projectWorkspace(context);
    const second = await projectWorkspace(context);
    expect(first).toBe(second);
    expect(first).toEqual({
      invocationCwd: resolve(cwd),
      projectRoot: root,
      homeDir,
      runsRoot: join(root, ".trailstep", "runs"),
    });
  });
});
