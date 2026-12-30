import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpProject as createTmpDir } from "../../../test-support/isolated.js";
import {
  TEST_CUSTOM_PROVIDERS,
  withTestCustomProviders,
} from "../../../test-support/provider-fixtures.js";
import {
  blockDeleteWhenAgentReferrersExist,
  findAgentReferrers,
  renameAgentRefs,
} from "./referrers.js";

const TEST_ROOT = createTmpDir("trailstep-agent-referrers-tests-");

function tmpDir(task: { readonly id: string }): string {
  return join(TEST_ROOT, `${task.id}-${randomUUID()}`);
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

describe("agent referrer helpers", () => {
  it("finds and renames refs across local, project, and global config files", async ({ task }) => {
    const cwd = tmpDir(task);
    const homeDir = join(cwd, "home");
    await writeJson(join(cwd, ".trailstep", "config-local.json"), {
      agents: {
        workerA: [{ provider: "claude" }],
        workerB: [{ provider: "claude" }],
        local: [{ ref: "workerA" }, { provider: "claude" }],
      },
    });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      agents: { shared: [{ ref: "workerA" }] },
      workflows: { release: { reviewer: [{ ref: "workerA" }] } },
    });
    await writeJson(join(homeDir, ".trailstep", "config.json"), {
      agents: { user: [{ ref: "workerA" }, { provider: "claude" }] },
    });

    await expect(findAgentReferrers("workerA", { projectRoot: cwd, homeDir })).resolves.toEqual([
      { scope: "local", path: "agents.local[0]" },
      { scope: "project", path: "agents.shared[0]" },
      { scope: "project", path: "workflows.release.reviewer[0]" },
      { scope: "global", path: "agents.user[0]" },
    ]);

    await renameAgentRefs("workerA", "workerB", { projectRoot: cwd, homeDir });

    await expect(readJson(join(cwd, ".trailstep", "config-local.json"))).resolves.toEqual({
      agents: {
        workerA: [{ provider: "claude" }],
        workerB: [{ provider: "claude" }],
        local: [{ ref: "workerB" }, { provider: "claude" }],
      },
    });
    await expect(readJson(join(cwd, ".trailstep", "config.json"))).resolves.toEqual({
      agents: { shared: [{ ref: "workerB" }] },
      workflows: { release: { reviewer: [{ ref: "workerB" }] } },
    });
    await expect(readJson(join(homeDir, ".trailstep", "config.json"))).resolves.toEqual({
      agents: { user: [{ ref: "workerB" }, { provider: "claude" }] },
    });
  });

  it("blocks delete when referrers exist", async ({ task }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      agents: { reviewer: [{ ref: "workerA" }] },
    });

    await expect(
      blockDeleteWhenAgentReferrersExist("workerA", { projectRoot: cwd }),
    ).rejects.toThrow(
      "Cannot delete agent workerA because it is referenced by project: agents.reviewer[0].",
    );
  });
});
