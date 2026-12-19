import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { markProjectRoot } from "../../../test-support/project-root-fixture.js";
import { projectScopeLocation } from "./scope.js";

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
    const root = resolve(join("node_modules", ".tmp-trailstep-project-scope-tests", task.id));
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
});
