import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  trailstepMcpCursorDir,
  trailstepSessionDir,
  trailstepSessionRecordPath,
  watchCursorPath,
} from "../../../contracts/trailstep/trailstep.js";
import {
  persistWatchCursor,
  readPersistedWatchCursor,
  writeAgentSessionRecordArtifact,
} from "./project-state-store.js";

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { force: true, recursive: true });
  }
});

async function makeProjectRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `trailstep-project-state-${prefix}-`));
  tempRoots.push(root);
  return root;
}

const PERSISTENCE_BUILTINS: ReadonlySet<string> = new Set([
  "node:fs",
  "node:fs/promises",
  "node:crypto",
  "node:timers",
  "node:timers/promises",
]);

function importedSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  for (const match of source.matchAll(/\bfrom\s+["']([^"']+)["']/gu)) {
    const specifier = match[1];
    if (specifier !== undefined) {
      specifiers.push(specifier);
    }
  }
  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu)) {
    const specifier = match[1];
    if (specifier !== undefined) {
      specifiers.push(specifier);
    }
  }
  for (const match of source.matchAll(/^\s*import\s+["']([^"']+)["']/gmu)) {
    const specifier = match[1];
    if (specifier !== undefined) {
      specifiers.push(specifier);
    }
  }
  return specifiers;
}

function persistenceBuiltinImports(source: string): string[] {
  return importedSpecifiers(source).filter((specifier) => PERSISTENCE_BUILTINS.has(specifier));
}

const CONTRACTS_TRAILSTEP_DIR = resolve(import.meta.dirname, "../../../contracts/trailstep");

describe("project-state-store watch cursor persistence", () => {
  it("writes the exact cursor bytes under the contract path, creates the cursor dir, and reads them back", async () => {
    const cwd = await makeProjectRoot("watch-cursor");
    const cursorFile = watchCursorPath(cwd, "run-1");

    await persistWatchCursor(cursorFile, "run-1", 7);

    await expect(readFile(cursorFile, "utf8")).resolves.toBe('{"runId":"run-1","cursor":7}\n');
    const entries = await readdir(trailstepMcpCursorDir(cwd));
    expect(entries).toEqual(["run-1.json"]);
    expect(entries.filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
    await expect(readPersistedWatchCursor(cursorFile, "run-1")).resolves.toBe(7);

    await persistWatchCursor(cursorFile, "run-1", 11);
    await expect(readFile(cursorFile, "utf8")).resolves.toBe('{"runId":"run-1","cursor":11}\n');
    await expect(readPersistedWatchCursor(cursorFile, "run-1")).resolves.toBe(11);
  });

  it("returns undefined for missing, malformed, mismatched and negative cursor records", async () => {
    const cwd = await makeProjectRoot("watch-cursor-invalid");
    const cursorFile = watchCursorPath(cwd, "run-1");

    await expect(
      readPersistedWatchCursor(watchCursorPath(cwd, "missing"), "missing"),
    ).resolves.toBeUndefined();

    await mkdir(trailstepMcpCursorDir(cwd), { recursive: true });
    await writeFile(cursorFile, "{not json", "utf8");
    await expect(readPersistedWatchCursor(cursorFile, "run-1")).resolves.toBeUndefined();

    await writeFile(cursorFile, '{"runId":"other","cursor":3}\n', "utf8");
    await expect(readPersistedWatchCursor(cursorFile, "run-1")).resolves.toBeUndefined();

    await writeFile(cursorFile, '{"runId":"run-1","cursor":-1}\n', "utf8");
    await expect(readPersistedWatchCursor(cursorFile, "run-1")).resolves.toBeUndefined();
  });
});

describe("project-state-store agent session record persistence", () => {
  it("writes the exact session descriptor bytes and replaces prior content on overwrite", async () => {
    const cwd = await makeProjectRoot("session-record");
    const sessionId = "session-1";
    const filePath = trailstepSessionRecordPath(cwd, sessionId);
    await mkdir(trailstepSessionDir(cwd, sessionId), { recursive: true });

    const record: Parameters<typeof writeAgentSessionRecordArtifact>[1] = {
      id: sessionId,
      createdAt: "2026-02-01T00:00:00.000Z",
      requestedName: null,
      resolvedTarget: { provider: "pi" },
      provider: "pi",
      launch: { backend: "built-in-provider", mode: "inherited-stdio" },
      paths: {
        sessionJson: filePath,
        launchPrompt: join(trailstepSessionDir(cwd, sessionId), "launch-prompt.md"),
      },
      status: "launching",
    };

    await writeAgentSessionRecordArtifact(filePath, record);
    await expect(readFile(filePath, "utf8")).resolves.toBe(`${JSON.stringify(record, null, 2)}\n`);

    const updated: Parameters<typeof writeAgentSessionRecordArtifact>[1] = {
      ...record,
      status: "failed",
      failedAt: "2026-02-01T00:01:00.000Z",
      failure: { message: "provider exited early", code: "provider_exit" },
    };
    await writeAgentSessionRecordArtifact(filePath, updated);
    const written = await readFile(filePath, "utf8");
    expect(written).toBe(`${JSON.stringify(updated, null, 2)}\n`);
    expect(written).toContain('"status": "failed"');
    expect(written).not.toContain('"status": "launching"');
  });
});

describe("rank-0 contracts/trailstep purity guard", () => {
  it("rejects fs, crypto and timer imports in production contract sources", async () => {
    const entries = await readdir(CONTRACTS_TRAILSTEP_DIR, { withFileTypes: true });
    const productionFiles = entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => name.endsWith(".ts"))
      .filter((name) => !name.endsWith(".test.ts") && !name.endsWith(".test-support.ts"));
    expect(productionFiles.length).toBeGreaterThan(0);

    for (const name of productionFiles) {
      const source = await readFile(join(CONTRACTS_TRAILSTEP_DIR, name), "utf8");
      expect(
        persistenceBuiltinImports(source),
        `${name} must stay free of persistence/filesystem builtins`,
      ).toEqual([]);
      expect(source).not.toMatch(
        /\b(?:persistWatchCursor|readPersistedWatchCursor|writeAgentSessionRecordArtifact)\b/u,
      );
    }

    expect(
      persistenceBuiltinImports(
        'import { writeFile } from "node:fs/promises";\nimport { randomBytes } from "node:crypto";\n',
      ),
    ).toEqual(["node:fs/promises", "node:crypto"]);
    expect(
      persistenceBuiltinImports('import { setTimeout as sleep } from "node:timers/promises";\n'),
    ).toEqual(["node:timers/promises"]);
    expect(
      persistenceBuiltinImports(
        'import { join } from "node:path";\nimport { readFile } from "node:fs/promises";\n',
      ),
    ).toEqual(["node:fs/promises"]);
  });
});
