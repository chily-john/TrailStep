import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpProject as createTmpDir } from "../../../../../test-support/isolated.js";
import { markProjectRoot } from "../../../../../test-support/project-root-fixture.js";
import {
  TEST_CUSTOM_PROVIDERS,
  withTestCustomProviders,
} from "../../../../../test-support/provider-fixtures.js";
import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import {
  deleteAgent,
  listNamedAgentChoices,
  renameAgent,
  setAgent,
  writeNamedAgent,
} from "./agents-config.js";
import { explainAgent } from "./agents-listing.js";

const TEST_ROOT = createTmpDir("trailstep-agents-config-tests-");

function tmpDir(task: { readonly id: string }): string {
  const dir = resolve(join(TEST_ROOT, `${task.id}-${randomUUID()}`));
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
}

async function writeJson(path: string, value: Record<string, unknown>): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(withTestCustomProviders(value), null, 2)}\n`, "utf8");
}

async function readJson(path: string): Promise<unknown> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  if (parsed.customProviders !== undefined) {
    const customProviders = { ...(parsed.customProviders as Record<string, unknown>) };
    for (const key of Object.keys(TEST_CUSTOM_PROVIDERS)) {
      delete customProviders[key];
    }
    if (Object.keys(customProviders).length === 0) {
      delete parsed.customProviders;
    } else {
      parsed.customProviders = customProviders;
    }
  }
  return parsed;
}

function contextFor(cwd: string, lines: string[] = [], errors: string[] = []): CliCommandContext {
  return {
    cwd,
    homeDir: join(cwd, "home"),
    io: {
      writeLine: (line) => lines.push(line),
      writeError: (line) => errors.push(line),
    },
  };
}

describe("renameAgent", () => {
  it("reports an unreadable global scope and still renames the readable target config", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await writeJson(configPath, {
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });
    await mkdir(resolve(cwd, "home", ".trailstep", "config.json"), { recursive: true });
    const errors: string[] = [];

    await expect(
      renameAgent(
        { oldName: "reviewer", newName: "critic", scope: "project" },
        contextFor(cwd, [], errors),
      ),
    ).resolves.toBe(0);

    expect(errors.join("\n")).toContain("ignoring global config");
    await expect(readJson(configPath)).resolves.toEqual({
      agents: { critic: [{ provider: "claude", model: "sonnet" }] },
    });
  });

  it("renames the entry together with the references that point at it", async ({ task }) => {
    const cwd = tmpDir(task);
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await writeJson(configPath, {
      agents: {
        reviewer: [{ provider: "claude", model: "sonnet" }],
        base: [{ ref: "reviewer" }],
      },
      workflows: { release: { agents: { reviewer: [{ ref: "reviewer" }] } } },
    });

    await expect(
      renameAgent({ oldName: "reviewer", newName: "critic", scope: "project" }, contextFor(cwd)),
    ).resolves.toBe(0);

    // The ref rewrite happens before the config rewrite; re-reading inside the update is what
    // keeps those renamed refs from being reverted by a stale snapshot.
    await expect(readJson(configPath)).resolves.toEqual({
      agents: {
        critic: [{ provider: "claude", model: "sonnet" }],
        base: [{ ref: "critic" }],
      },
      workflows: { release: { agents: { reviewer: [{ ref: "critic" }] } } },
    });
  });
});

describe("setAgent / writeNamedAgent / deleteAgent", () => {
  it("round-trips set then delete and pins the current empty-bucket behaviour", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await writeJson(configPath, {});
    const context = contextFor(cwd);

    await setAgent(
      { name: "reviewer", provider: "claude", model: "sonnet", scope: "project" },
      context,
    );
    await expect(readJson(configPath)).resolves.toEqual({
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });

    // Pinned: deleting the last agent leaves an empty `agents` bucket behind. Changing that is a
    // separate decision from the write-safety work here.
    await expect(deleteAgent({ name: "reviewer", scope: "project" }, context)).resolves.toBe(0);
    await expect(readJson(configPath)).resolves.toEqual({ agents: {} });
  });

  it("prints exactly one confirmation line for writeNamedAgent", async ({ task }) => {
    const cwd = tmpDir(task);
    const lines: string[] = [];
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {});

    await writeNamedAgent(
      "project",
      "reviewer",
      [{ provider: "claude", model: "sonnet" }],
      contextFor(cwd, lines),
    );

    expect(lines).toEqual([`Wrote agent reviewer to ${join(cwd, ".trailstep", "config.json")}.`]);
    await expect(readJson(resolve(cwd, ".trailstep", "config.json"))).resolves.toEqual({
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });
  });
});

describe("listNamedAgentChoices", () => {
  it("only offers reserved size names that a scope actually configures", async ({ task }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: {
        medium: [{ provider: "claude" }],
        reviewer: [{ provider: "claude" }],
      },
    });

    await expect(listNamedAgentChoices(contextFor(cwd))).resolves.toEqual(["medium", "reviewer"]);
  });

  it("returns an empty list when no scope configures an agent", async ({ task }) => {
    await expect(listNamedAgentChoices(contextFor(tmpDir(task)))).resolves.toEqual([]);
  });
});

describe("agents config project scope", () => {
  it("writes project-scope config at the project root from a nested directory (AS6-1)", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, `${task.id}-project-scope`);
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    await writeJson(join(root, ".trailstep", "config.json"), { agents: {} });
    const lines: string[] = [];

    const exitCode = await setAgent(
      { name: "nestedAgent", provider: "claude", scope: "project" },
      contextFor(cwd, lines),
    );

    expect(exitCode).toBe(0);
    await expect(readJson(join(root, ".trailstep", "config.json"))).resolves.toMatchObject({
      agents: { nestedAgent: [{ provider: "claude" }] },
    });
    await expect(stat(join(cwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("Object.prototype agent names (AS6-5)", () => {
  it("refuses deleting a missing or inherited-name agent instead of reporting false success", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await writeJson(configPath, {
      agents: { existing: [{ provider: "claude" }] },
    });
    const originalRaw = await readFile(configPath, "utf8");

    for (const name of ["ghost", "toString", "__proto__"]) {
      await expect(deleteAgent({ name, scope: "project" }, contextFor(cwd))).rejects.toThrow(
        /does not exist in project config/,
      );
    }
    await expect(readFile(configPath, "utf8")).resolves.toBe(originalRaw);
  });

  it("writes Object.prototype names as own agent keys instead of mutating the prototype", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await writeJson(configPath, { agents: {} });

    await expect(
      setAgent({ name: "__proto__", provider: "claude", scope: "project" }, contextFor(cwd)),
    ).resolves.toBe(0);

    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      readonly agents?: Record<string, unknown>;
    };
    expect(Object.entries(parsed.agents ?? {})).toEqual([["__proto__", [{ provider: "claude" }]]]);
    expect(Object.getPrototypeOf(parsed.agents)).toBe(Object.prototype);
  });

  it("renames to and explains a prototype-colliding name using own-property lookups", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await writeJson(configPath, {
      agents: { existing: [{ provider: "claude" }] },
    });

    // Inherited names are not reported as existing agents.
    await expect(
      explainAgent({ name: "toString", scope: "project" }, contextFor(cwd)),
    ).rejects.toThrow(/does not exist in project config/);

    await expect(
      renameAgent({ oldName: "existing", newName: "toString", scope: "project" }, contextFor(cwd)),
    ).resolves.toBe(0);

    const lines: string[] = [];
    await expect(
      explainAgent({ name: "toString", scope: "project" }, contextFor(cwd, lines)),
    ).resolves.toBe(0);
    expect(lines.join("\n")).toContain("Agent toString (project)");
  });
});
