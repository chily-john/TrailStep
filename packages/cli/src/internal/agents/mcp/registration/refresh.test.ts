import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  checkRegisteredWorkflowMcpTools,
  refreshRegisteredWorkflowMcpTools,
  refreshRegisteredWorkflowMcpToolsOnStartup,
} from "./refresh.js";

// Per-entry failure isolation contract for the `trailstep update --workflows`
// MCP tool refresh: one registration that fails to resolve (missing source,
// module without a workflow export, ...) must be reported in `failures` while
// every other registration is still refreshed into `.trailstep/mcp/trst_*.json`.
// All fixtures live under per-test tmp dirs; homeDir is injected so the real
// ~/.trailstep registry is never read.

function tmpDir(task: { readonly id: string }): string {
  return join(
    "node_modules",
    ".tmp-trailstep-registered-mcp-refresh-tests",
    `${task.id}-${randomUUID()}`,
  );
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

const healthyWorkflowSource =
  'export const healthy = { id: "healthy", description: "Healthy flow.", start: (input) => input };\n';

function workflowSource(id: string, description: string): string {
  return `export const workflow = { id: ${JSON.stringify(id)}, description: ${JSON.stringify(description)}, start: (input) => input };\n`;
}

async function writeSingleWorkflowFixture(
  fixture: { readonly task: { readonly id: string } },
  fileName = "alpha.mjs",
  description = "Alpha flow.",
): Promise<{
  cwd: string;
  homeDir: string;
}> {
  const { task } = fixture;
  const cwd = tmpDir(task);
  const homeDir = tmpDir(task);
  await writeJson(join(cwd, ".trailstep", "config.json"), {
    workflows: { project: { alpha: `./${fileName}` } },
  });
  await writeFile(join(cwd, fileName), workflowSource("alpha", description), "utf8");
  return { cwd, homeDir };
}

describe("refreshRegisteredWorkflowMcpTools", () => {
  it("isolates a failing registration so the other entries still refresh", async ({ task }) => {
    const cwd = tmpDir(task);
    const homeDir = tmpDir(task);
    // The broken entry is registered first, so a non-isolating implementation
    // would abort before ever reaching the healthy entry.
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { broken: "./missing.mjs", healthy: "./healthy.mjs" } },
    });
    await writeFile(join(cwd, "healthy.mjs"), healthyWorkflowSource, "utf8");

    const result = await refreshRegisteredWorkflowMcpTools({ cwd, homeDir });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.registeredRef).toBe("project/broken");
    expect(result.failures[0]?.message).toContain("missing.mjs");

    expect(result.generated).toHaveLength(1);
    const generatedPath = result.generated[0] ?? "";
    expect(generatedPath).toContain("trst_healthy.json");
    const payload = JSON.parse(await readFile(generatedPath, "utf8")) as Record<string, unknown>;
    expect(payload.name).toBe("trst_healthy");
    expect(payload.workflowRef).toBe("project/healthy");
    expect(payload.description).toBe("Healthy flow.");
  });

  it("reports resolution errors per entry and refreshes entries after the failure", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const homeDir = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: {
        project: {
          alpha: "./alpha.mjs",
          noflow: "./no-workflow.mjs",
          omega: "./omega.mjs",
        },
      },
    });
    await writeFile(
      join(cwd, "alpha.mjs"),
      'export const alpha = { id: "alpha", description: "Alpha flow.", start: (input) => input };\n',
      "utf8",
    );
    await writeFile(join(cwd, "no-workflow.mjs"), "export const notAWorkflow = 42;\n", "utf8");
    await writeFile(
      join(cwd, "omega.mjs"),
      'export const omega = { id: "omega", description: "Omega flow.", start: (input) => input };\n',
      "utf8",
    );

    const result = await refreshRegisteredWorkflowMcpTools({ cwd, homeDir });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.registeredRef).toBe("project/noflow");
    expect(result.failures[0]?.message).toContain("no-workflow.mjs");

    expect(result.generated).toHaveLength(2);
    const generatedNames = result.generated.map((filePath) => filePath.split(/[\\/]/u).pop());
    expect(generatedNames).toEqual(["trst_alpha.json", "trst_omega.json"]);
  });
});

describe("checkRegisteredWorkflowMcpTools", () => {
  it("fails on a missing artifact, passes after refresh, and detects a mutated-fixture hash mismatch", async ({
    task,
  }) => {
    const { cwd, homeDir } = await writeSingleWorkflowFixture({ task });

    const missing = await checkRegisteredWorkflowMcpTools({ cwd, homeDir });
    expect(missing.ok).toBe(false);
    expect(missing.stale).toHaveLength(1);
    expect(missing.stale[0]).toMatchObject({
      registeredRef: "project/alpha",
      reason: "missing",
    });
    expect(missing.stale[0]?.filePath).toContain("trst_alpha.json");

    const refreshed = await refreshRegisteredWorkflowMcpTools({ cwd, homeDir });
    expect(refreshed.failures).toEqual([]);
    expect(await checkRegisteredWorkflowMcpTools({ cwd, homeDir })).toEqual({
      ok: true,
      stale: [],
      orphans: [],
    });

    // Mutate the fixture through a new module path (ESM caches the old one) so
    // the recomputed source.hash no longer matches the stale artifact.
    await writeFile(join(cwd, "alpha-v2.mjs"), workflowSource("alpha", "Alpha flow v2."), "utf8");
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { alpha: "./alpha-v2.mjs" } },
    });

    const stale = await checkRegisteredWorkflowMcpTools({ cwd, homeDir });
    expect(stale.ok).toBe(false);
    expect(stale.stale).toHaveLength(1);
    expect(stale.stale[0]).toMatchObject({
      registeredRef: "project/alpha",
      reason: "hash-mismatch",
    });

    // guard-the-guard: the same checker returns fresh again only after the
    // artifact is refreshed against the current source.
    await refreshRegisteredWorkflowMcpTools({ cwd, homeDir });
    expect(await checkRegisteredWorkflowMcpTools({ cwd, homeDir })).toEqual({
      ok: true,
      stale: [],
      orphans: [],
    });
  });

  it("reports a tampered artifact with an unsupported schemaVersion and orphan tool JSON", async ({
    task,
  }) => {
    const { cwd, homeDir } = await writeSingleWorkflowFixture({ task });
    await refreshRegisteredWorkflowMcpTools({ cwd, homeDir });
    const artifactPath = resolve(cwd, ".trailstep", "mcp", "trst_alpha.json");
    const payload = JSON.parse(await readFile(artifactPath, "utf8")) as Record<string, unknown>;

    await writeFile(
      artifactPath,
      JSON.stringify({ ...payload, description: "Tampered description." }),
      "utf8",
    );
    const tamperedDescription = await checkRegisteredWorkflowMcpTools({ cwd, homeDir });
    expect(tamperedDescription.stale).toEqual([
      expect.objectContaining({ registeredRef: "project/alpha", reason: "hash-mismatch" }),
    ]);

    await writeFile(artifactPath, JSON.stringify({ ...payload, schemaVersion: "2.0.0" }), "utf8");

    const tampered = await checkRegisteredWorkflowMcpTools({ cwd, homeDir });
    expect(tampered.ok).toBe(false);
    expect(tampered.stale).toEqual([
      expect.objectContaining({
        registeredRef: "project/alpha",
        filePath: artifactPath,
        reason: "unsupported-schemaVersion",
      }),
    ]);

    await refreshRegisteredWorkflowMcpTools({ cwd, homeDir });
    const orphanPath = resolve(cwd, ".trailstep", "mcp", "trst_orphan.json");
    await writeFile(orphanPath, JSON.stringify(payload), "utf8");
    const orphaned = await checkRegisteredWorkflowMcpTools({ cwd, homeDir });
    expect(orphaned.ok).toBe(false);
    expect(orphaned.stale).toEqual([]);
    expect(orphaned.orphans).toEqual([orphanPath]);

    // Refresh prunes the orphan it owns, so the check passes again without
    // manual cleanup (seed proof: fail before regeneration, pass after).
    const pruned = await refreshRegisteredWorkflowMcpTools({ cwd, homeDir });
    expect(pruned.pruned).toEqual([orphanPath]);
    expect(existsSync(orphanPath)).toBe(false);
    expect(await checkRegisteredWorkflowMcpTools({ cwd, homeDir })).toEqual({
      ok: true,
      stale: [],
      orphans: [],
    });
  });

  it("does not prune foreign trst_*.json files without the TrailStep ownership marker", async ({
    task,
  }) => {
    const { cwd, homeDir } = await writeSingleWorkflowFixture({ task });
    await refreshRegisteredWorkflowMcpTools({ cwd, homeDir });
    const foreignPath = resolve(cwd, ".trailstep", "mcp", "trst_foreign.json");
    await writeFile(
      foreignPath,
      JSON.stringify({ name: "trst_foreign", owner: "someone" }),
      "utf8",
    );

    const refreshed = await refreshRegisteredWorkflowMcpTools({ cwd, homeDir });
    expect(refreshed.pruned).toEqual([]);
    expect(existsSync(foreignPath)).toBe(true);
  });
});

describe("refreshRegisteredWorkflowMcpToolsOnStartup", () => {
  it("refreshes before the server loads, honors the kill-switch, and is non-fatal", async ({
    task,
  }) => {
    const stderr: string[] = [];
    const first = await writeSingleWorkflowFixture({ task });
    await refreshRegisteredWorkflowMcpToolsOnStartup({
      ...first,
      env: {},
      writeStderr: (message) => stderr.push(message),
    });
    expect(existsSync(join(first.cwd, ".trailstep", "mcp", "trst_alpha.json"))).toBe(true);
    expect(stderr).toEqual([]);

    const killed = await writeSingleWorkflowFixture({ task });
    await refreshRegisteredWorkflowMcpToolsOnStartup({
      ...killed,
      env: { TRAILSTEP_MCP_STARTUP_REFRESH: "0" },
      writeStderr: (message) => stderr.push(message),
    });
    expect(existsSync(join(killed.cwd, ".trailstep", "mcp", "trst_alpha.json"))).toBe(false);

    const brokenCwd = tmpDir(task);
    const brokenHome = tmpDir(task);
    await writeJson(join(brokenCwd, ".trailstep", "config.json"), {
      workflows: { project: { broken: "./missing.mjs" } },
    });
    const startupErrors: string[] = [];
    await expect(
      refreshRegisteredWorkflowMcpToolsOnStartup({
        cwd: brokenCwd,
        homeDir: brokenHome,
        env: {},
        writeStderr: (message) => startupErrors.push(message),
      }),
    ).resolves.toBeUndefined();
    expect(startupErrors.join("")).toContain(
      "Warning: could not refresh MCP tool JSON for project/broken",
    );
  });
});
