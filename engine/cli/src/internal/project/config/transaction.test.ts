import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { configScopePath, loadConfigScope } from "./scopes.js";
import { mutateConfigScope, mutateConfigScopes } from "./transaction.js";

const mocks = vi.hoisted(() => ({
  failOnPath: undefined as string | undefined,
}));

vi.mock("@trailstep/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@trailstep/core")>();
  return {
    ...actual,
    atomicWriteJson: async (path: string, value: unknown): Promise<void> => {
      if (path === mocks.failOnPath) {
        throw new Error(`injected write failure for ${path}`);
      }
      return await actual.atomicWriteJson(path, value);
    },
  };
});

const createdRoots: string[] = [];

async function sandbox(): Promise<{
  readonly projectRoot: string;
  readonly homeDir: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-config-transaction-"));
  createdRoots.push(root);
  const projectRoot = join(root, "project");
  const homeDir = join(root, "home");
  await mkdir(join(projectRoot, ".trailstep"), { recursive: true });
  await mkdir(join(homeDir, ".trailstep"), { recursive: true });
  return { projectRoot, homeDir };
}

async function writeJson(path: string, value: unknown): Promise<string> {
  await mkdir(join(path, ".."), { recursive: true });
  const raw = `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(path, raw, "utf8");
  return raw;
}

beforeEach(() => {
  mocks.failOnPath = undefined;
});

afterEach(async () => {
  for (const root of createdRoots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

describe("mutateConfigScopes", () => {
  it("rolls back an earlier scope when a later scope write fails", async () => {
    const location = await sandbox();
    const globalPath = configScopePath("global", location);
    const projectPath = configScopePath("project", location);
    const globalRaw = await writeJson(globalPath, {
      version: 1,
      settings: { timeout: 1000 },
    });
    const projectRaw = await writeJson(projectPath, {
      version: 1,
      settings: { timeout: 2000 },
    });
    mocks.failOnPath = projectPath;

    await expect(
      mutateConfigScopes({
        ...location,
        plans: [
          {
            scope: "global",
            mutate: (config) => ({ ...config, settings: { timeout: 3000 } }),
          },
          {
            scope: "project",
            mutate: (config) => ({ ...config, settings: { timeout: 4000 } }),
          },
        ],
      }),
    ).rejects.toThrow("injected write failure");

    await expect(readFile(globalPath, "utf8")).resolves.toBe(globalRaw);
    await expect(readFile(projectPath, "utf8")).resolves.toBe(projectRaw);
  });

  it("removes a newly created earlier scope file when a later scope write fails", async () => {
    const location = await sandbox();
    const globalPath = configScopePath("global", location);
    const projectPath = configScopePath("project", location);
    const projectRaw = await writeJson(projectPath, {
      version: 1,
      settings: { timeout: 2000 },
    });
    mocks.failOnPath = projectPath;

    await expect(
      mutateConfigScopes({
        ...location,
        plans: [
          {
            scope: "global",
            mutate: () => ({ version: 1, settings: { timeout: 1000 } }),
          },
          {
            scope: "project",
            mutate: (config) => ({ ...config, settings: { timeout: 4000 } }),
          },
        ],
      }),
    ).rejects.toThrow("injected write failure");

    await expect(readFile(globalPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(projectPath, "utf8")).resolves.toBe(projectRaw);
  });

  it("reports an unreadable scope instead of throwing and still writes the readable target", async () => {
    const location = await sandbox();
    const globalPath = configScopePath("global", location);
    const projectPath = configScopePath("project", location);
    const brokenRaw = "{ this is not json\n";
    await writeFile(globalPath, brokenRaw, "utf8");

    const result = await mutateConfigScopes({
      ...location,
      plans: [
        {
          scope: "project",
          mutate: (config) => ({ ...config, settings: { timeout: 3000 } }),
        },
      ],
    });

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      scope: "global",
      path: globalPath,
      message: expect.stringContaining("expected valid JSON"),
    });
    expect(result.writtenScopes).toEqual(["project"]);
    await expect(readFile(globalPath, "utf8")).resolves.toBe(brokenRaw);
    await expect(readFile(projectPath, "utf8")).resolves.toContain("3000");
  });

  it("fails when the target scope is unreadable and names the file", async () => {
    const location = await sandbox();
    const projectPath = configScopePath("project", location);
    const brokenRaw = "{ this is not json\n";
    await writeFile(projectPath, brokenRaw, "utf8");

    await expect(
      mutateConfigScope("project", location, (config) => ({ ...config, settings: { timeout: 1 } })),
    ).rejects.toThrow(`Cannot update project config at ${projectPath}`);

    await expect(readFile(projectPath, "utf8")).resolves.toBe(brokenRaw);
  });

  it("validates the merged result before writing and rejects an invalid config", async () => {
    const location = await sandbox();
    const projectPath = configScopePath("project", location);

    await expect(
      mutateConfigScopes({
        ...location,
        plans: [
          {
            scope: "project",
            mutate: (config) => ({ ...config, version: 2 }),
          },
        ],
      }),
    ).rejects.toThrow(/version must be 1/);

    await expect(readFile(projectPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("mutateConfigScope", () => {
  it("returns an empty value when the file does not exist", async () => {
    const location = await sandbox();
    const loaded = await loadConfigScope("local", location);
    expect(loaded.value).toBeUndefined();
    expect(loaded.error).toBeUndefined();
  });

  it("reports an invalid non-object config as a scope error instead of throwing", async () => {
    const location = await sandbox();
    const path = configScopePath("project", location);
    await writeJson(path, []);
    const loaded = await loadConfigScope("project", location);
    expect(loaded.value).toBeUndefined();
    expect(loaded.error).toMatchObject({
      scope: "project",
      path,
      message: expect.stringContaining("expected a JSON object"),
    });
  });

  it("round-trips a written config through mkdir -p and pretty-printed JSON", async () => {
    const location = await sandbox();
    const path = configScopePath("project", location);
    await mutateConfigScope("project", location, () => ({
      workflows: { project: { review: "./review.mjs" } },
    }));

    expect((await loadConfigScope("project", location)).value).toEqual({
      workflows: { project: { review: "./review.mjs" } },
    });
    const raw = await readFile(path, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(raw.endsWith("\n\n")).toBe(false);
  });

  it("writes valid JSON that ends with exactly one newline", async () => {
    const location = await sandbox();
    const path = configScopePath("project", location);
    await mutateConfigScope("project", location, () => ({ workflows: { project: {} } }));

    const raw = await readFile(path, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(raw.endsWith("\n\n")).toBe(false);
    expect(() => JSON.parse(raw) as unknown).not.toThrow();
  });

  it("leaves no temporary write file behind on success", async () => {
    const location = await sandbox();
    const dir = join(location.projectRoot, ".trailstep");
    await mutateConfigScope("project", location, () => ({
      settings: { timeout: 1000 },
    }));
    await expect(readdir(dir)).resolves.toEqual(["config.json"]);
  });

  it("keeps a pre-existing unrelated key through the update", async () => {
    const location = await sandbox();
    const path = configScopePath("project", location);
    await writeJson(path, { storage: { lifecycle: { compressAfter: "7d" } } });
    await mutateConfigScope("project", location, (config) => ({
      ...config,
      settings: { timeout: 1000 },
    }));

    expect((await loadConfigScope("project", location)).value).toEqual({
      storage: { lifecycle: { compressAfter: "7d" } },
      settings: { timeout: 1000 },
    });
  });

  it("serializes concurrent read-modify-write updates so neither writer is lost", async () => {
    const location = await sandbox();
    await Promise.all([
      mutateConfigScope("project", location, (config) => ({ ...config, first: true })),
      mutateConfigScope("project", location, (config) => ({ ...config, second: true })),
    ]);
    expect((await loadConfigScope("project", location)).value).toEqual({
      first: true,
      second: true,
    });
  });

  it("does not write when the mutate callback throws", async () => {
    const location = await sandbox();
    const path = configScopePath("project", location);
    await writeJson(path, { settings: { timeout: 1000 } });

    await expect(
      mutateConfigScope("project", location, () => {
        throw new Error("validation failed");
      }),
    ).rejects.toThrow("validation failed");

    expect((await loadConfigScope("project", location)).value).toEqual({
      settings: { timeout: 1000 },
    });
  });
});
