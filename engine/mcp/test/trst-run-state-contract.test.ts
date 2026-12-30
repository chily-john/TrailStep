import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { authoring } from "@trailstep/core";
import { afterEach, describe, expect, it } from "vitest";
import { ToolReportError } from "../src/tools/tool_result.js";
import { trst_watch } from "../src/tools/trst_watch.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

// The MCP consumer of the authoritative run-state contract matrix. MCP is now a
// thin CLI wrapper, so this test spawns the real CLI watch for one representative
// row per watch state (the full 30-row matrix is exercised in-process by the
// CLI and core contract tests). Expectations remain literal cells from the
// shared JSON so a drift in the MCP mapping fails here instead of self-deriving.

interface ContractEventSpec {
  readonly type: Event["type"];
  readonly stepId?: string;
  readonly payload?: Record<string, unknown>;
}

interface ContractTrackSpec {
  readonly status?: string;
  readonly owner?: "live" | "dead";
  readonly mode?: "malformed";
}

interface ContractRow {
  readonly id: string;
  readonly events: readonly ContractEventSpec[];
  readonly track: ContractTrackSpec | null;
  readonly lock: "live" | "dead" | "none";
  readonly expect: {
    readonly watch: string;
    readonly crashCode: string | null;
    readonly note?: string;
  };
  readonly crashMessageIncludes?: readonly string[];
}

interface ContractMatrix {
  readonly version: number;
  readonly rows: readonly ContractRow[];
}

const matrix = JSON.parse(
  readFileSync(
    new URL("../../core/test-fixtures/run-state-contract.json", import.meta.url),
    "utf8",
  ),
) as ContractMatrix;

const cliEntry = path.join(import.meta.dirname, "../../cli/dist/index.js");
const deadPid = 2_147_483_646;
const selectedRowIds = [
  "eventless-live-track",
  "pending-wait",
  "completed",
  "blocked",
  "started-only-no-track",
  "bare-cancel-wait-no-lock",
  "eventless-terminal-track",
] as const;
const tempRoots: string[] = [];

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

function contractTimestamp(rowId: string, index: number): string {
  let hash = 0;
  for (const character of rowId) {
    hash = (hash * 31 + character.charCodeAt(0)) % 86_400;
  }
  return new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + (hash + index) * 1000).toISOString();
}

function eventLine(row: ContractRow, index: number): string {
  const spec = row.events[index];
  if (spec === undefined) {
    throw new Error(`Row ${row.id} has no event at index ${index}`);
  }
  return JSON.stringify({
    id: `${row.id}-event-${index}`,
    runId: row.id,
    workflowId: `workflow-${row.id}`,
    ...(spec.stepId === undefined ? {} : { stepId: spec.stepId }),
    type: spec.type,
    timestamp: contractTimestamp(row.id, index),
    schemaVersion: "v0",
    payload: spec.payload ?? {},
  });
}

async function writeContractRun(cwd: string, row: ContractRow): Promise<string> {
  const runDir = path.join(cwd, ".trailstep", "runs", row.id);
  await mkdir(runDir, { recursive: true });
  const lines = row.events.map((_, index) => eventLine(row, index));
  await writeFile(
    path.join(runDir, "events.jsonl"),
    lines.length === 0 ? "" : `${lines.join("\n")}\n`,
    "utf8",
  );

  if (row.track !== null) {
    if (row.track.mode === "malformed") {
      await writeFile(path.join(runDir, "track.json"), "{not json", "utf8");
    } else {
      await writeFile(
        path.join(runDir, "track.json"),
        JSON.stringify({
          runId: row.id,
          workflowId: `workflow-${row.id}`,
          status: row.track.status,
          ...(row.track.owner === undefined
            ? {}
            : { ownerPid: row.track.owner === "live" ? process.pid : deadPid }),
          branches: [],
        }),
        "utf8",
      );
    }
  }

  if (row.lock !== "none") {
    await writeFile(
      path.join(runDir, "run.lock"),
      JSON.stringify({
        schemaVersion: 1,
        runId: row.id,
        pid: row.lock === "live" ? process.pid : deadPid,
        startedAt: contractTimestamp(row.id, 0),
        lastHeartbeatAt: contractTimestamp(row.id, 0),
        nonce: `run-state-contract-${row.lock}`,
      }),
      "utf8",
    );
  }
  return runDir;
}

describe("run-state contract matrix (MCP watch wrapper)", () => {
  it.each(selectedRowIds)(
    "%s: maps the CLI watch snapshot and crash payload",
    async (rowId) => {
      const row = matrix.rows.find((candidate) => candidate.id === rowId);
      expect(row, `matrix row ${rowId}`).toBeDefined();
      const cwd = await mkdtemp(path.join(tmpdir(), `trailstep-mcp-contract-${rowId}-`));
      tempRoots.push(cwd);
      await writeContractRun(cwd, row as ContractRow);

      const result = await trst_watch(
        { runId: rowId, maxWaitMs: 0, verbosity: "brief" },
        { cwd, cliEntry },
      );
      expect(result.state, `${rowId} watch state`).toBe((row as ContractRow).expect.watch);
      expect(result.crash?.code ?? null, `${rowId} crash code`).toBe(
        (row as ContractRow).expect.crashCode,
      );
      if ((row as ContractRow).expect.crashCode === null) {
        expect(result.crash, `${rowId} has no crash payload`).toBeUndefined();
      }
      for (const fragment of (row as ContractRow).crashMessageIncludes ?? []) {
        expect(
          result.crash?.reason.toLowerCase() ?? "",
          `${rowId} reason includes ${fragment}`,
        ).toContain(fragment.toLowerCase());
      }
      expect(result.sinceCursor).toBe(0);
    },
    20_000,
  );

  it("maps a real CLI missing-run failure to an isError error envelope", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "trailstep-mcp-contract-missing-"));
    tempRoots.push(cwd);
    let failure: unknown;
    try {
      await trst_watch({ runId: "no-such-run", maxWaitMs: 0 }, { cwd, cliEntry });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ToolReportError);
    const payload = (failure as ToolReportError).payload as {
      error?: { code?: string; message?: string };
    };
    expect(payload.error?.code).toBe("run_not_found");
    expect(payload.error?.message).toContain("Run not found or unreadable");
  }, 20_000);
});
