import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { withTestCustomProviders } from "../../../test-support/provider-fixtures.js";
import {
  hasErrorCode,
  isNodeError,
  loadTrailStepProjectConfig,
  mergeConfigScopes,
  toMutableRecord,
} from "./config.js";

interface Sandbox {
  readonly projectDir: string;
  readonly homeDir: string;
  readonly localConfigPath: string;
  readonly projectConfigPath: string;
  readonly globalConfigPath: string;
}

const createdRoots: string[] = [];

async function sandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-config-scopes-"));
  createdRoots.push(root);
  const projectDir = join(root, "project");
  const homeDir = join(root, "home");
  await mkdir(join(projectDir, ".trailstep"), { recursive: true });
  await mkdir(join(homeDir, ".trailstep"), { recursive: true });

  return {
    projectDir,
    homeDir,
    localConfigPath: join(projectDir, ".trailstep", "config-local.json"),
    projectConfigPath: join(projectDir, ".trailstep", "config.json"),
    globalConfigPath: join(homeDir, ".trailstep", "config.json"),
  };
}

async function writeScopeConfig(path: string, value: Record<string, unknown>): Promise<void> {
  await writeFile(path, `${JSON.stringify(withTestCustomProviders(value), null, 2)}\n`, "utf8");
}

async function writeBrokenConfig(path: string): Promise<void> {
  await writeFile(path, "{ this is not json", "utf8");
}

afterEach(async () => {
  for (const root of createdRoots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

describe("mergeConfigScopes", () => {
  it("merges plain objects recursively and replaces arrays wholesale", () => {
    const merged = mergeConfigScopes([
      { agents: { default: [{ provider: "claude" }, { provider: "codex" }] } },
      { agents: { default: [{ provider: "pi" }] } },
    ]);

    expect(merged).toEqual({ agents: { default: [{ provider: "pi" }] } });
  });

  it("replaces storage.lifecycle.cleaners arrays wholesale across scopes", () => {
    const merged = mergeConfigScopes([
      { storage: { lifecycle: { cleaners: [{ ref: "@mountain/flows#worktrees" }] } } },
      {
        storage: {
          lifecycle: { cleaners: [{ ref: "./local.js#clean", timeoutMs: 1000 }] },
        },
      },
    ]);

    expect(merged).toEqual({
      storage: {
        lifecycle: { cleaners: [{ ref: "./local.js#clean", timeoutMs: 1000 }] },
      },
    });

    const cleared = mergeConfigScopes([merged, { storage: { lifecycle: { cleaners: [] } } }]);
    expect(cleared).toEqual({ storage: { lifecycle: { cleaners: [] } } });
  });

  it("never lets undefined erase a defined value while null replaces it", () => {
    const merged = mergeConfigScopes([
      { settings: { timeout: 1000, retry: { maxAttempts: 3 } } },
      { settings: { timeout: undefined, retry: null } },
    ]);

    expect(merged).toEqual({ settings: { timeout: 1000, retry: null } });
  });
});

describe("loadTrailStepProjectConfig scope composition", () => {
  it("keeps a global settings.retry when a project scope declares settings.timeout", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.globalConfigPath, {
      version: 1,
      settings: { retry: { maxAttempts: 3 } },
    });
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      settings: { timeout: 60000 },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.trailstepConfig?.settings).toEqual({
      retry: { maxAttempts: 3 },
      timeout: 60000,
    });
  });

  it("keeps a global workflow role when a project scope configures another role of the same workflow", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.globalConfigPath, {
      version: 1,
      workflows: {
        takeItAway: { agents: { planner: [{ provider: "claude" }] } },
      },
    });
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      workflows: {
        takeItAway: { agents: { builder: [{ provider: "codex" }] } },
      },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.trailstepConfig?.workflows?.takeItAway?.agents).toMatchObject({
      planner: [{ provider: "claude" }],
      builder: [{ provider: "codex" }],
    });
  });

  it("lets local override a project value for the same key", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      settings: { timeout: 1000 },
    });
    await writeScopeConfig(paths.localConfigPath, {
      version: 1,
      settings: { timeout: 2000 },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.trailstepConfig?.settings?.timeout).toBe(2000);
  });

  it("keeps planner, builder and reviewer configured across all three scopes", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.globalConfigPath, {
      version: 1,
      workflows: { takeItAway: { agents: { planner: [{ provider: "claude" }] } } },
    });
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      workflows: { takeItAway: { agents: { builder: [{ provider: "codex" }] } } },
    });
    await writeScopeConfig(paths.localConfigPath, {
      version: 1,
      workflows: { takeItAway: { agents: { reviewer: [{ provider: "pi" }] } } },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(Object.keys(loaded.trailstepConfig?.workflows?.takeItAway?.agents ?? {}).sort()).toEqual(
      ["builder", "planner", "reviewer"],
    );
  });

  it("replaces an agent target list instead of splicing it", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.globalConfigPath, {
      version: 1,
      agents: { default: [{ provider: "claude" }, { provider: "codex" }] },
    });
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      agents: { default: [{ provider: "pi" }] },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.trailstepConfig?.agents.default).toEqual([{ provider: "pi" }]);
  });

  it("reports a malformed global config and still loads the project scope", async () => {
    const paths = await sandbox();
    await writeBrokenConfig(paths.globalConfigPath);
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      agents: { default: [{ provider: "pi" }] },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.configErrors).toHaveLength(1);
    expect(loaded.configErrors[0]).toMatchObject({
      scope: "global",
      path: paths.globalConfigPath,
      message: expect.stringContaining("expected valid JSON"),
    });
    expect(loaded.trailstepConfig?.agents.default).toEqual([{ provider: "pi" }]);
  });

  it("reports a malformed project config and still loads the remaining scopes", async () => {
    const paths = await sandbox();
    await writeBrokenConfig(paths.projectConfigPath);
    await writeScopeConfig(paths.localConfigPath, {
      version: 1,
      agents: { default: [{ provider: "pi" }] },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.configErrors).toHaveLength(1);
    expect(loaded.configErrors[0]).toMatchObject({
      scope: "project",
      path: paths.projectConfigPath,
    });
    expect(loaded.trailstepConfig?.agents.default).toEqual([{ provider: "pi" }]);
  });

  it("reports invalid timeout and stallTimeout values with config paths", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      settings: { timeout: 0, stallTimeout: 1.5 },
      workflows: { review: { settings: { timeout: -1 } } },
    });

    await expect(
      loadTrailStepProjectConfig(paths.projectDir, { homeDir: paths.homeDir }),
    ).rejects.toThrow(
      "settings.timeout must be an integer number of milliseconds greater than or equal to 1. settings.stallTimeout must be an integer number of milliseconds greater than or equal to 1. workflows.review.settings.timeout must be an integer number of milliseconds greater than or equal to 1.",
    );
  });

  it("returns no config errors when every scope is valid", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.globalConfigPath, {
      version: 1,
      agents: { default: [{ provider: "claude" }] },
    });
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      settings: { timeout: 1000 },
    });
    await writeScopeConfig(paths.localConfigPath, {
      version: 1,
      settings: { retry: { maxAttempts: 2 } },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.configErrors).toEqual([]);
  });

  it("separates the global registry from the project registry", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.globalConfigPath, {
      version: 1,
      workflows: { global: { cell: "@mountain/flows#agentCell" } },
    });
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      workflows: { project: { release: "./workflows/release.mjs" } },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.workflowRegistry).toEqual({
      project: { release: "./workflows/release.mjs" },
    });
    expect(loaded.globalWorkflowRegistry).toEqual({
      global: { cell: "@mountain/flows#agentCell" },
    });
  });

  it("ignores the deleted workflowRegistry key and reads only workflows", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      workflowRegistry: { project: { old: "./old.mjs" } },
      workflows: { project: { current: "./current.mjs" } },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.workflowRegistry).toEqual({
      project: { current: "./current.mjs" },
    });
  });

  it("reads no registry entries when only the deleted workflowRegistry key is present", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      workflowRegistry: { project: { old: "./old.mjs" } },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.workflowRegistry).toEqual({});
    expect(loaded.globalWorkflowRegistry).toEqual({});
  });
});

describe("shared record and error helpers", () => {
  it("distinguishes object code shapes from Error code shapes", () => {
    const plain = { code: "ENOENT" };
    const error = Object.assign(new Error("failed"), { code: "ENOENT" });

    expect(hasErrorCode(plain)).toBe(true);
    expect(isNodeError(plain)).toBe(false);
    expect(hasErrorCode(error)).toBe(true);
    expect(isNodeError(error)).toBe(true);
    expect(hasErrorCode({})).toBe(false);
    expect(isNodeError("ENOENT")).toBe(false);
  });

  it("copies records into null-prototype maps and maps non-records to an empty map", () => {
    const source = { a: { b: 1 } };
    const copy = toMutableRecord(source);

    expect(Object.getPrototypeOf(copy)).toBeNull();
    expect(copy).not.toBe(source);
    expect(copy).toEqual(source);
    expect(Object.keys(toMutableRecord("not-a-record"))).toEqual([]);
    expect(Object.getPrototypeOf(toMutableRecord("not-a-record"))).toBeNull();
  });
});

describe("provider registration merge", () => {
  const globalManifest = {
    schemaVersion: 1,
    id: "shared-provider",
    displayName: "Global Provider",
    working: {
      supported: true,
      command: "global-agent",
      prompt: { kind: "prompt-file" },
      output: { style: "provider-output-file" },
    },
    interactive: { supported: false, reason: "Working-agent only." },
    model: { supported: false },
    thinking: { supported: false },
    cwd: "/global/cwd",
    env: { values: { GLOBAL_SECRET: "secret" } },
    hooks: { extractOutput: { supported: true, source: "package" } },
  };
  const projectManifest = {
    schemaVersion: 1,
    id: "shared-provider",
    displayName: "Project Provider",
    working: {
      supported: true,
      command: "project-agent",
      args: ["--project"],
      prompt: { kind: "prompt-file" },
      output: { style: "provider-output-file" },
    },
    interactive: { supported: false, reason: "Working-agent only." },
    model: { supported: false },
    thinking: { supported: false },
  };

  it("replaces a higher-scope provider registration atomically instead of splicing lower-scope fields", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.globalConfigPath, {
      version: 1,
      providers: {
        "shared-provider": {
          source: {
            type: "npm",
            packageName: "@acme/provider",
            spec: "1.0.0",
          },
          manifest: globalManifest,
        },
        "global-only": {
          source: { type: "local-manifest", path: "/global/only.json" },
          manifest: { ...globalManifest, id: "global-only" },
        },
      },
    });
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      providers: {
        "shared-provider": {
          source: { type: "local-manifest", path: "/project/shared.json" },
          manifest: projectManifest,
        },
      },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });
    const provider = loaded.trailstepConfig?.providers?.["shared-provider"];

    expect(provider?.source).toEqual({
      type: "local-manifest",
      path: "/project/shared.json",
    });
    expect(provider?.manifest.displayName).toBe("Project Provider");
    expect(provider?.manifest.working).toMatchObject({ command: "project-agent" });
    expect(provider?.manifest).not.toHaveProperty("cwd");
    expect(provider?.manifest).not.toHaveProperty("env");
    expect(provider?.manifest.hooks).toBeUndefined();
    expect(loaded.trailstepConfig?.providers?.["global-only"]?.manifest.id).toBe("global-only");
  });
});

describe("provider evidence scope resolution", () => {
  it("resolves relative evidence roots against the scope that declared them", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.globalConfigPath, {
      version: 1,
      settings: {
        evidence: {
          schemaVersion: 1,
          usage: true,
          providerRoots: {
            "global-pkg": ["./global-sessions", "/absolute/global-sessions"],
          },
        },
      },
    });
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      settings: {
        timeout: 60_000,
        evidence: {
          schemaVersion: 1,
          usage: true,
          providerRoots: {
            "project-pkg": ["project-sessions"],
            "global-pkg": ["project-overrides-global"],
          },
        },
      },
    });
    await writeScopeConfig(paths.localConfigPath, {
      version: 1,
      settings: {
        evidence: {
          schemaVersion: 1,
          usage: true,
          providerRoots: {
            "local-pkg": ["local-sessions"],
          },
        },
      },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.trailstepConfig?.settings?.timeout).toBe(60_000);
    expect(loaded.trailstepConfig?.settings?.evidence).toEqual({
      schemaVersion: 1,
      usage: true,
      providerRoots: {
        "global-pkg": [join(paths.projectDir, ".trailstep", "project-overrides-global")],
        "project-pkg": [join(paths.projectDir, ".trailstep", "project-sessions")],
        "local-pkg": [join(paths.projectDir, ".trailstep", "local-sessions")],
      },
    });
  });
});

describe("legacy mcp.perWorkflowTools tolerance", () => {
  it("loads a project config carrying the retired key without errors and drops the flag", async () => {
    const paths = await sandbox();
    await writeScopeConfig(paths.projectConfigPath, {
      version: 1,
      mcp: { perWorkflowTools: "yes" },
      agents: { default: [{ provider: "pi" }] },
    });

    const loaded = await loadTrailStepProjectConfig(paths.projectDir, {
      homeDir: paths.homeDir,
    });

    expect(loaded.configErrors).toEqual([]);
    expect(loaded.trailstepConfig?.mcp).toBeUndefined();
    expect(loaded.trailstepConfig?.agents.default).toEqual([{ provider: "pi" }]);
  });
});
