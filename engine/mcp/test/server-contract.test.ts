import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { JSONRPCMessage, ProgressNotification } from "@modelcontextprotocol/sdk/types.js";
import { tmpProject } from "@trailstep/trailtest";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import {
  createServer,
  INSTRUCTIONS_FALLBACK,
  INSTRUCTIONS_RESOURCE_URI,
  PROJECT_RESOURCE_URI,
} from "../src/server.js";

// Contract test for the MCP server surface: tool registry wiring, CallTool
// dispatch to the real tool implementations, and the project/instructions
// resources. Uses a real MCP `Client` over the SDK's linked in-memory
// transport (same client API as StdioClientTransport, no process spawn).
// Every sandbox comes from tmpProject(), which cleans itself up on exit.

const clients: Client[] = [];
const realSetTimeout = globalThis.setTimeout;

// Node's timers/promises module is not intercepted by vitest fake timers, so
// route the watch's poll sleep through the global setTimeout that fake timers
// do control (preserving Node's AbortSignal contract).
vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:timers/promises")>();
  const abortError = (): Error => {
    const error = new Error("The operation was aborted");
    error.name = "AbortError";
    return error;
  };
  return {
    ...actual,
    setTimeout: (
      ms: number,
      _value?: unknown,
      options?: { readonly signal?: AbortSignal },
    ): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (options?.signal?.aborted === true) {
          reject(abortError());
          return;
        }
        const timer = setTimeout(resolve, ms);
        options?.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(abortError());
          },
          { once: true },
        );
      }),
  };
});

function useFakeClock(now = 0): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(now);
}

afterEach(() => {
  vi.useRealTimers();
});

async function driveFakeTimersUntilCondition(
  predicate: () => boolean,
  stepMs = 20,
  maxSteps = 1_000,
): Promise<void> {
  for (let step = 0; step < maxSteps; step += 1) {
    if (predicate()) {
      return;
    }
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
    if (predicate()) {
      return;
    }
    if (vi.getTimerCount() > 0) {
      await vi.advanceTimersByTimeAsync(stepMs);
    }
  }
  throw new Error("condition was not reached while driving fake timers");
}

async function driveFakeTimersUntil<T>(promise: Promise<T>, stepMs = 20): Promise<T> {
  let settled = false;
  let value: T | undefined;
  let failure: unknown;
  void promise.then(
    (result) => {
      settled = true;
      value = result;
    },
    (error: unknown) => {
      settled = true;
      failure = error;
    },
  );
  for (let step = 0; step < 1_000 && !settled; step += 1) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
    if (settled) break;
    if (vi.getTimerCount() > 0) {
      await vi.advanceTimersByTimeAsync(stepMs);
    }
  }
  if (!settled) {
    throw new Error("fake timers did not settle the request within the step budget");
  }
  if (failure !== undefined) {
    throw failure;
  }
  return value as T;
}

interface ServerTestOptions {
  readonly progressIntervalMs?: number;
}

async function connectedClient(
  projectDir: string,
  options: ServerTestOptions = {},
): Promise<Client> {
  // Empty tmp home dir keeps the global config/tool JSON layer isolated from
  // the developer's real ~/.trailstep tree.
  const server = createServer({
    projectDir,
    homeDir: tmpProject("mcp-contract-"),
    ...options,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "mcp-contract-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  clients.push(client);
  return client;
}

interface TracedClient {
  readonly client: Client;
  /** Raw progress notifications observed on the server -> client transport. */
  readonly progressNotifications: ProgressNotification[];
  setProgressFailure(value: boolean): void;
}

/**
 * A real server/client pair whose server transport is wrapped so tests can
 * inspect raw progress notifications (the SDK client's onprogress callback
 * strips the token) and inject a progress-delivery failure.
 */
async function connectedTracedClient(
  projectDir: string,
  options: ServerTestOptions = {},
): Promise<TracedClient> {
  const server = createServer({
    projectDir,
    homeDir: tmpProject("mcp-contract-"),
    ...options,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const progressNotifications: ProgressNotification[] = [];
  let failProgress = false;
  const send = serverTransport.send.bind(serverTransport);
  serverTransport.send = async (message, sendOptions) => {
    if (isProgressNotification(message)) {
      progressNotifications.push(message);
      if (failProgress) {
        throw new Error("simulated progress notification failure");
      }
    }
    return await send(message, sendOptions);
  };

  const client = new Client({ name: "mcp-contract-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  clients.push(client);
  return {
    client,
    progressNotifications,
    setProgressFailure: (value) => {
      failProgress = value;
    },
  };
}

function isProgressNotification(
  message: JSONRPCMessage,
): message is JSONRPCMessage & ProgressNotification {
  return "method" in message && message.method === "notifications/progress";
}

function runEvent(
  type: string,
  payload: Record<string, unknown> = {},
  stepId?: string,
): Record<string, unknown> {
  return {
    id: `evt-${type}`,
    runId: "run-1",
    workflowId: "wf",
    ...(stepId === undefined ? {} : { stepId }),
    type,
    timestamp: new Date(0).toISOString(),
    schemaVersion: "v0",
    payload,
  };
}

/**
 * Writes a run trail (and, by default, the live lock plus running track a
 * published run has; the canonical classifier never treats a missing track as
 * active).
 */
function writeRunTrail(
  projectDir: string,
  runId: string,
  lines: readonly Record<string, unknown>[],
  options: { readonly live?: boolean } = {},
): void {
  const runDir = path.join(projectDir, ".trailstep", "runs", runId);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(
    path.join(runDir, "events.jsonl"),
    `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
    "utf8",
  );
  if (options.live === false) {
    return;
  }
  fs.writeFileSync(
    path.join(runDir, "track.json"),
    JSON.stringify({
      runId,
      workflowId: "wf",
      status: "running",
      ownerPid: process.pid,
      branches: [],
      splitOccurred: false,
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(runDir, "run.lock"),
    JSON.stringify({
      schemaVersion: 1,
      runId,
      pid: process.pid,
      startedAt: new Date(0).toISOString(),
      lastHeartbeatAt: new Date(0).toISOString(),
      nonce: "mcp-contract-live-lock",
    }),
    "utf8",
  );
}

function firstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  if (!("content" in result) || !Array.isArray(result.content)) {
    return "";
  }
  const first: unknown = result.content[0];
  return isTextBlock(first) ? first.text : "";
}

function isTextBlock(value: unknown): value is { type: "text"; text: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "text" &&
    "text" in value &&
    typeof value.text === "string"
  );
}

function firstResourceText(result: Awaited<ReturnType<Client["readResource"]>>): string {
  const first = result.contents[0];
  return first !== undefined && "text" in first ? first.text : "";
}

afterAll(async () => {
  for (const client of clients.splice(0)) {
    await client.close().catch(() => undefined);
  }
});

describe("MCP server contract", () => {
  it("lists exactly the six static tools with object input schemas and required fields", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      "trst_answer",
      "trst_describe_workflow",
      "trst_list_workflows",
      "trst_resume",
      "trst_run_workflow",
      "trst_watch",
    ]);

    for (const tool of listed.tools) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.description?.length ?? 0).toBeGreaterThan(0);
      expect(tool.outputSchema).toBeDefined();
    }
    const required = Object.fromEntries(
      listed.tools.map((tool) => [tool.name, tool.inputSchema.required ?? []]),
    );
    expect(required.trst_list_workflows).toEqual([]);
    expect(required.trst_describe_workflow).toContain("ref");
    expect(required.trst_run_workflow).toContain("workflow");
    expect(required.trst_watch).toContain("runId");
    expect(required.trst_answer).toEqual(expect.arrayContaining(["runId", "waitId", "answer"]));
    expect(required.trst_resume).toContain("runId");
  });

  it("teaches the six-tool call budget and the watch loop in tool descriptions", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const listed = await client.listTools();
    const descriptions = Object.fromEntries(
      listed.tools.map((tool) => [tool.name, tool.description ?? ""]),
    );

    expect(descriptions.trst_list_workflows).toContain("nextCursor:null");
    expect(descriptions.trst_list_workflows).toContain('detail="full"');
    expect(descriptions.trst_list_workflows).toContain("Never force list before run");
    expect(descriptions.trst_list_workflows).not.toContain("per-workflow");
    expect(descriptions.trst_describe_workflow).toContain("hasInputs");
    expect(descriptions.trst_describe_workflow).toContain("inputSchema:null");
    expect(descriptions.trst_describe_workflow).toContain("workflow_not_found");
    expect(descriptions.trst_run_workflow).toContain("1 setup call");
    expect(descriptions.trst_run_workflow).toContain("hasInputs:false");
    expect(descriptions.trst_run_workflow).toContain("trst_describe_workflow");
    expect(descriptions.trst_run_workflow).toContain("trst_list_workflows");
    expect(descriptions.trst_run_workflow).toContain("diagnostics");
    expect(descriptions.trst_run_workflow).toContain("exampleInput");
    expect(descriptions.trst_run_workflow).toContain("--input-file");
    expect(descriptions.trst_run_workflow).not.toContain("per-workflow tool");
    expect(descriptions.trst_run_workflow).not.toContain("trst_list ");
    expect(descriptions.trst_run_workflow).toContain("trst_watch");
    expect(descriptions.trst_run_workflow).not.toContain(
      "blocks until the run finishes or needs an answer",
    );
    expect(descriptions.trst_watch).toContain("Blocking wait-for-attention");
    expect(descriptions.trst_watch).not.toContain("blocks until the run finishes or needs you");
    expect(descriptions.trst_watch).not.toContain("covers the whole budget");
    expect(descriptions.trst_watch).toContain("the run settles (terminal or crashed)");
    expect(descriptions.trst_watch).toContain("it needs an answer (waiting)");
    expect(descriptions.trst_watch).toContain("new events arrive");
    expect(descriptions.trst_watch).toContain("the budget expires");
    expect(descriptions.trst_watch).toContain("persisted per-run cursor");
    expect(descriptions.trst_watch).toContain("trst_answer");
    expect(descriptions.trst_watch).toContain("trst_resume");
    expect(descriptions.trst_watch).toContain("Required: runId");
    expect(descriptions.trst_watch).toContain("maxWaitMs");
    expect(descriptions.trst_watch).toContain("waitFor");
    for (const state of ["started", "in-progress", "waiting", "terminal", "crashed"]) {
      expect(descriptions.trst_watch).toContain(state);
    }
    expect(descriptions.trst_watch).toContain("branchId");
    expect(descriptions.trst_watch).toContain("do not poll in a loop");
    expect(descriptions.trst_watch).toContain("25 s");
    expect(descriptions.trst_watch).toContain("effectiveWaitMs");
    expect(descriptions.trst_watch).toContain(
      "client may treat progress notifications as a keep-alive",
    );
    expect(descriptions.trst_watch).not.toContain("server keeps the request alive");
    expect(descriptions.trst_watch).not.toContain("notifications reset");
    expect(descriptions.trst_watch).toContain("unknown-run-state");
    expect(descriptions.trst_watch).toContain("no-live-process");
    expect(descriptions.trst_watch).not.toContain("per-workflow");
    expect(descriptions.trst_answer).toContain("Required: runId");
    expect(descriptions.trst_answer).toContain("Required: runId and waitId");
    expect(descriptions.trst_answer).toContain("plain JSON object");
    expect(descriptions.trst_answer).toContain("continueAfterAnswer");
    expect(descriptions.trst_answer).toContain("avoiding a separate trst_resume");
    expect(descriptions.trst_resume).toContain("Required: runId");
    expect(descriptions.trst_resume).toContain("status");
    expect(descriptions.trst_resume).toContain("status derived from the run trail");
    expect(descriptions.trst_resume).toContain("in the background");
    expect(descriptions.trst_resume).toContain("trst_watch");
    expect(descriptions.trst_resume).toContain("continueAfterAnswer:true");
    expect(descriptions.trst_resume).not.toContain(
      "blocks until the run finishes or needs an answer",
    );

    const watch = listed.tools.find((tool) => tool.name === "trst_watch");
    const properties = (watch?.inputSchema.properties ?? {}) as Record<
      string,
      { description?: string }
    >;
    expect(properties.maxWaitMs?.description).toContain("300000");
    expect(properties.maxWaitMs?.description).toContain("5 minutes");
    expect(properties.maxWaitMs?.description).toContain("single-shot");
    expect(properties.maxWaitMs?.description).toContain("25 s");
    expect(properties.maxWaitMs?.description).toContain("state depends on the run");
    expect(properties.maxWaitMs?.description).not.toContain("in-progress snapshot");
    expect(properties.waitFor?.description).toContain("at call start");
    expect(properties.waitFor?.description).toContain("subsequent new event");
    expect(properties.waitFor?.description).toContain("deadline");
    expect(properties.waitFor?.description).toContain("waits[]");
    expect(properties.waitFor?.description).not.toContain("ignores pending waits");
  });

  it("sends server instructions teaching the six-tool call budget and loop", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const instructions = client.getInstructions();
    expect(instructions).toContain(INSTRUCTIONS_RESOURCE_URI);
    for (const tool of [
      "trst_list_workflows",
      "trst_describe_workflow",
      "trst_run_workflow",
      "trst_watch",
      "trst_answer",
      "trst_resume",
    ]) {
      expect(instructions).toContain(tool);
    }
    expect(instructions).toContain("1 setup call");
    expect(instructions).toContain("hasInputs:false");
    expect(instructions).toContain("never require list/describe");
    expect(instructions).toContain("Never force list before run");
    expect(instructions).toContain("diagnostics");
    expect(instructions).toContain("exampleInput");
    expect(instructions).toContain("continueAfterAnswer:true");
    expect(instructions).toContain("waiting");
    expect(instructions).toContain("in-progress");
    expect(instructions).toMatch(/do not poll in a loop/iu);
    expect(instructions).not.toContain("keeps the request alive");
    expect(instructions).not.toContain("notifications reset client request timeouts");
    expect(instructions).not.toContain("per-workflow");
    expect(instructions).not.toContain("trst_list ");
  });

  it("trst_run_workflow rejects a missing workflow without spawning", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const call = await client.callTool({ name: "trst_run_workflow", arguments: {} });
    expect(call.isError).toBe(true);
    expect(call.structuredContent).toBeUndefined();
    expect(firstText(call)).toContain("workflow");
  });

  it("trst_run_workflow surfaces status 'failed' as an isError result with the JSON payload", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    // A configured-but-missing CLI entry can never start a run; the tool
    // reports status "failed" and the server must surface it as isError
    // (failures are isError results; a started run is plain content).
    const savedCliEntry = process.env.TRAILSTEP_CLI_ENTRY;
    process.env.TRAILSTEP_CLI_ENTRY = path.join(
      tmpProject("mcp-contract-"),
      "no-such-cli-entry.js",
    );
    try {
      const call = await client.callTool({
        name: "trst_run_workflow",
        arguments: { workflow: "flows/demo" },
      });
      expect(call.isError).toBe(true);
      expect(call.structuredContent).toBeUndefined();
      const payload = JSON.parse(firstText(call)) as {
        error?: { code?: unknown; message?: unknown; details?: unknown };
      };
      expect(payload.error?.code).toBe("cli_entry_not_found");
      expect(payload.error?.message).toEqual(expect.stringContaining("CLI entry not found"));
      expect(payload.error?.details).toEqual({});
    } finally {
      if (savedCliEntry === undefined) {
        delete process.env.TRAILSTEP_CLI_ENTRY;
      } else {
        process.env.TRAILSTEP_CLI_ENTRY = savedCliEntry;
      }
    }
  });

  it("trst_answer dispatches to the real adapter and reports unresolved waits", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const call = await client.callTool({
      name: "trst_answer",
      arguments: { runId: "no-such-run", waitId: "wait-1", answer: { decision: "yes" } },
    });
    // An unanswered / unresolvable wait is a failure: the answer never
    // persisted, so the tool result must surface it as an isError result
    // (consistent with the run_workflow status:"failed" convention).
    expect(call.isError).toBe(true);
    expect(call.structuredContent).toBeUndefined();
    const payload = JSON.parse(firstText(call)) as {
      error?: { code?: unknown; message?: unknown };
    };
    expect(payload.error?.code).toBe("run_not_found");
    expect(typeof payload.error?.message).toBe("string");
  });

  it("trst_answer surfaces a failed continue as an isError result, not plain success", async () => {
    const projectDir = tmpProject("mcp-contract-");
    const runDir = path.join(projectDir, ".trailstep", "runs", "waiting-run");
    fs.mkdirSync(runDir, { recursive: true });
    const line = (type: string, payload: Record<string, unknown>): string =>
      JSON.stringify({
        id: `evt-${type}`,
        runId: "waiting-run",
        workflowId: "wf",
        type,
        timestamp: new Date(0).toISOString(),
        schemaVersion: "v0",
        payload,
      });
    fs.writeFileSync(
      path.join(runDir, "events.jsonl"),
      `${[
        line("workflow.started", { workflowRef: "./wf.mjs#w" }),
        line("wait.started", {
          waitId: "wait-1",
          kind: "input",
          message: "Need a value",
          artifactPaths: {
            requestFile: "waits/wait-1.request.json",
            answerFile: "waits/wait-1.answer.json",
          },
        }),
      ].join("\n")}\n`,
      "utf8",
    );

    fs.mkdirSync(path.join(runDir, "waits"), { recursive: true });
    fs.writeFileSync(
      path.join(runDir, "waits", "wait-1.request.json"),
      `${JSON.stringify({ outputSchema: { type: "object" } }, null, 2)}\n`,
      "utf8",
    );

    // The run's workflowRef is missing, so the real CLI continue exits non-zero
    // before producing events: the answer persisted, but the run is not moving,
    // so reporting success would leave the calling agent watching a run that can
    // never progress.
    const savedCliEntry = process.env.TRAILSTEP_CLI_ENTRY;
    delete process.env.TRAILSTEP_CLI_ENTRY;
    try {
      const client = await connectedClient(projectDir);
      const call = await client.callTool({
        name: "trst_answer",
        arguments: {
          runId: "waiting-run",
          waitId: "wait-1",
          answer: { decision: "yes" },
          continueAfterAnswer: true,
        },
      });

      expect(call.isError).toBe(true);
      expect(call.structuredContent).toBeUndefined();
      const payload = JSON.parse(firstText(call)) as {
        error?: {
          code?: unknown;
          message?: unknown;
          details?: {
            persisted?: unknown;
            continued?: { resumed?: unknown; error?: unknown };
          };
        };
      };
      expect(payload.error?.code).toBe("continue_failed");
      expect(payload.error?.details?.persisted).toBe(true);
      expect(payload.error?.details?.continued?.resumed).toBe(false);
      expect(typeof payload.error?.details?.continued?.error).toBe("string");
    } finally {
      if (savedCliEntry !== undefined) {
        process.env.TRAILSTEP_CLI_ENTRY = savedCliEntry;
      }
    }
  }, 20_000);

  it("trst_resume dispatches to the real adapter and reports unresolved runs", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const call = await client.callTool({
      name: "trst_resume",
      arguments: { runId: "no-such-run" },
    });
    // A run that could not be resolved / continued is a failure: the resume
    // did not succeed, so the tool result must surface it as an isError result
    // (consistent with the run_workflow status:"failed" convention).
    expect(call.isError).toBe(true);
    expect(call.structuredContent).toBeUndefined();
    const payload = JSON.parse(firstText(call)) as {
      error?: { code?: unknown; message?: unknown };
    };
    expect(payload.error?.code).toBe("run_not_found");
    expect(typeof payload.error?.message).toBe("string");
  });

  it("trst_watch surfaces a missing run as an isError tool result", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const call = await client.callTool({
      name: "trst_watch",
      arguments: { runId: "no-such-run", verbosity: "brief" },
    });
    expect(call.isError).toBe(true);
    expect(call.structuredContent).toBeUndefined();
    const payload = JSON.parse(firstText(call)) as {
      error?: { code?: unknown; message?: unknown };
    };
    expect(payload.error?.code).toBe("run_not_found");
    expect(payload.error?.message).toContain("trst_watch");
  });

  it("classifies event-less runs from the trail and lock: live lock is started, lockless is unknown", async () => {
    const projectDir = tmpProject("mcp-contract-");
    writeRunTrail(projectDir, "run-fresh", [], { live: true });

    const deadTrackRunDir = path.join(projectDir, ".trailstep", "runs", "run-dead-track");
    fs.mkdirSync(deadTrackRunDir, { recursive: true });
    fs.writeFileSync(path.join(deadTrackRunDir, "events.jsonl"), "", "utf8");
    fs.writeFileSync(
      path.join(deadTrackRunDir, "track.json"),
      JSON.stringify({ runId: "run-dead-track", status: "running", ownerPid: 2_147_483_646 }),
      "utf8",
    );

    const unknownRunDir = path.join(projectDir, ".trailstep", "runs", "run-unknown");
    fs.mkdirSync(unknownRunDir, { recursive: true });
    fs.writeFileSync(path.join(unknownRunDir, "events.jsonl"), "", "utf8");

    const client = await connectedClient(projectDir);
    const fresh = await client.callTool({
      name: "trst_watch",
      arguments: { runId: "run-fresh", maxWaitMs: 0 },
    });
    expect(fresh.isError).toBeFalsy();
    expect((JSON.parse(firstText(fresh)) as { state?: string }).state).toBe("started");

    const deadTrack = await client.callTool({
      name: "trst_watch",
      arguments: { runId: "run-dead-track", maxWaitMs: 0 },
    });
    expect(deadTrack.isError).toBeFalsy();
    const deadTrackPayload = JSON.parse(firstText(deadTrack)) as {
      state?: string;
      crash?: { reason?: string; code?: string };
    };
    expect(deadTrackPayload.state).toBe("crashed");
    expect(deadTrackPayload.crash).toEqual({
      reason:
        "The event trail is empty and no live lock holds the run, so the run state is unknown.",
      code: "unknown-run-state",
    });

    const unknown = await client.callTool({
      name: "trst_watch",
      arguments: { runId: "run-unknown", maxWaitMs: 0 },
    });
    expect(unknown.isError).toBeFalsy();
    const unknownPayload = JSON.parse(firstText(unknown)) as {
      state?: string;
      crash?: { code?: string };
    };
    expect(unknownPayload.state).toBe("crashed");
    expect(unknownPayload.crash?.code).toBe("unknown-run-state");
  });

  it("rejects unknown tools as isError results, not silent hangs", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const call = await client.callTool({ name: "no_such_tool", arguments: {} });
    expect(call.isError).toBe(true);
    expect(call.structuredContent).toBeUndefined();
    expect(firstText(call)).toContain("Unknown tool");
  });

  it("emits notifications/progress with the request token for a progress-capable watch", async () => {
    const projectDir = tmpProject("mcp-progress-");
    writeRunTrail(projectDir, "run-progress", [
      runEvent("workflow.started"),
      runEvent("step.started", {}, "delegate-turn"),
    ]);
    const traced = await connectedTracedClient(projectDir, { progressIntervalMs: 80 });
    // Advance the cursor so the token-bearing call below actually long-polls
    // instead of returning immediately because it consumed new events.
    await traced.client.callTool({
      name: "trst_watch",
      arguments: { runId: "run-progress", maxWaitMs: 0 },
    });
    let callbacks = 0;
    useFakeClock();
    try {
      const call = await driveFakeTimersUntil(
        traced.client.callTool(
          { name: "trst_watch", arguments: { runId: "run-progress", maxWaitMs: 600 } },
          undefined,
          {
            onprogress: () => {
              callbacks += 1;
            },
          },
        ),
      );

      expect(call.isError).toBeFalsy();
      const payload = JSON.parse(firstText(call)) as {
        state?: string;
        effectiveWaitMs?: number;
      };
      expect(payload.state).toBe("in-progress");
      expect(payload.effectiveWaitMs).toBe(600);
      // The SDK only invokes onprogress for a notification whose token matches
      // the request's registered token, so callbacks prove token matching too.
      expect(callbacks).toBeGreaterThanOrEqual(2);
      expect(traced.progressNotifications.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }

    const tokens = new Set(
      traced.progressNotifications.map((notification) => notification.params.progressToken),
    );
    expect(tokens.size).toBe(1);
    for (const notification of traced.progressNotifications) {
      expect(notification.params.total).toBe(1);
      expect(notification.params.message).toBe("state=in-progress step=delegate-turn");
    }
    const values = traced.progressNotifications.map((notification) => notification.params.progress);
    for (let index = 1; index < values.length; index += 1) {
      expect(values[index] ?? 0).toBeGreaterThanOrEqual(values[index - 1] ?? 0);
    }
  });

  it("sanitizes control characters and NEL out of progress messages", async () => {
    const projectDir = tmpProject("mcp-progress-");
    const stepId = "delegate\u0000turn\u001b[31m\u0085next";
    writeRunTrail(projectDir, "run-controls", [
      runEvent("workflow.started"),
      runEvent("step.started", {}, stepId),
    ]);
    const traced = await connectedTracedClient(projectDir, { progressIntervalMs: 40 });
    await traced.client.callTool({
      name: "trst_watch",
      arguments: { runId: "run-controls", maxWaitMs: 0 },
    });
    useFakeClock();
    await driveFakeTimersUntil(
      traced.client.callTool(
        { name: "trst_watch", arguments: { runId: "run-controls", maxWaitMs: 600 } },
        undefined,
        { onprogress: () => undefined },
      ),
    );

    expect(traced.progressNotifications.length).toBeGreaterThanOrEqual(1);
    for (const notification of traced.progressNotifications) {
      const message = notification.params.message ?? "";
      expect(message).not.toMatch(/\p{Cc}/u);
      expect(message.split("\n")).toHaveLength(1);
    }
  });

  it("omits the step field when a step id is only whitespace or control characters", async () => {
    const projectDir = tmpProject("mcp-progress-");
    writeRunTrail(projectDir, "run-blank", [
      runEvent("workflow.started"),
      runEvent("step.started", {}, " \u0000 \u001b "),
    ]);
    const traced = await connectedTracedClient(projectDir, { progressIntervalMs: 40 });
    await traced.client.callTool({
      name: "trst_watch",
      arguments: { runId: "run-blank", maxWaitMs: 0 },
    });
    useFakeClock();
    await driveFakeTimersUntil(
      traced.client.callTool(
        { name: "trst_watch", arguments: { runId: "run-blank", maxWaitMs: 600 } },
        undefined,
        { onprogress: () => undefined },
      ),
    );

    expect(traced.progressNotifications.length).toBeGreaterThanOrEqual(1);
    for (const notification of traced.progressNotifications) {
      expect(notification.params.message).toBe("state=in-progress");
    }
  });

  it("emits nothing and clamps a token-less watch to the 25 s ceiling", async () => {
    const projectDir = tmpProject("mcp-progress-");
    writeRunTrail(
      projectDir,
      "run-completed",
      [runEvent("workflow.started"), runEvent("workflow.completed", { output: { ok: true } })],
      { live: false },
    );
    const traced = await connectedTracedClient(projectDir, { progressIntervalMs: 40 });
    const call = await traced.client.callTool({
      name: "trst_watch",
      arguments: { runId: "run-completed" },
    });

    expect(call.isError).toBeFalsy();
    const payload = JSON.parse(firstText(call)) as {
      state?: string;
      effectiveWaitMs?: number;
      output?: unknown;
    };
    expect(payload.state).toBe("terminal");
    expect(payload.effectiveWaitMs).toBe(25_000);
    expect(payload.output).toEqual({ ok: true });
    expect(traced.progressNotifications).toEqual([]);
  });

  it("does not emit progress for tools other than trst_watch", async () => {
    const projectDir = tmpProject("mcp-progress-");
    const traced = await connectedTracedClient(projectDir);
    const call = await traced.client.callTool(
      { name: "trst_resume", arguments: { runId: "no-such-run" } },
      undefined,
      { onprogress: () => undefined },
    );

    expect(call.isError).toBe(true);
    expect(call.structuredContent).toBeUndefined();
    expect(traced.progressNotifications).toEqual([]);
  });

  it("uses the 300 s ceiling and reports it in the total when a token is present", async () => {
    const projectDir = tmpProject("mcp-progress-");
    writeRunTrail(
      projectDir,
      "run-completed",
      [runEvent("workflow.started"), runEvent("workflow.completed", { output: { ok: true } })],
      { live: false },
    );
    const traced = await connectedTracedClient(projectDir);
    const call = await traced.client.callTool(
      { name: "trst_watch", arguments: { runId: "run-completed" } },
      undefined,
      { onprogress: () => undefined },
    );

    const payload = JSON.parse(firstText(call)) as { effectiveWaitMs?: number };
    expect(payload.effectiveWaitMs).toBe(300_000);
    expect(traced.progressNotifications.length).toBeGreaterThanOrEqual(1);
    for (const notification of traced.progressNotifications) {
      expect(notification.params.total).toBe(300);
    }
  });

  it("swallows a rejected progress notification and still returns the watch result", async () => {
    const projectDir = tmpProject("mcp-progress-");
    writeRunTrail(
      projectDir,
      "run-completed",
      [runEvent("workflow.started"), runEvent("workflow.completed", { output: { ok: true } })],
      { live: false },
    );
    const traced = await connectedTracedClient(projectDir);
    traced.setProgressFailure(true);
    let callbacks = 0;
    const call = await traced.client.callTool(
      { name: "trst_watch", arguments: { runId: "run-completed", maxWaitMs: 0 } },
      undefined,
      {
        onprogress: () => {
          callbacks += 1;
        },
      },
    );

    expect(call.isError).toBeFalsy();
    expect((JSON.parse(firstText(call)) as { state?: string }).state).toBe("terminal");
    expect(traced.progressNotifications).toHaveLength(1);
    expect(callbacks).toBe(0);
  });

  it("forwards cancellation: stops notifications and returns through the persist path", async () => {
    const projectDir = tmpProject("mcp-progress-");
    // Empty trail + a live run lock + no cursor: the watch has nothing new to
    // consume and reports `started`, so it long-polls until the request is
    // cancelled.
    writeRunTrail(projectDir, "run-abort", [], { live: true });
    fs.writeFileSync(
      path.join(projectDir, ".trailstep", "runs", "run-abort", "events.jsonl"),
      "",
      "utf8",
    );
    const server: Server = createServer({
      projectDir,
      homeDir: tmpProject("mcp-contract-"),
      progressIntervalMs: 40,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const received: JSONRPCMessage[] = [];
    clientTransport.onmessage = (message) => {
      received.push(message);
    };

    try {
      await server.connect(serverTransport);
      const progressMessages = (): ProgressNotification[] =>
        received.filter(isProgressNotification);

      useFakeClock();
      await clientTransport.send({
        jsonrpc: "2.0",
        id: 77,
        method: "tools/call",
        params: {
          name: "trst_watch",
          arguments: { runId: "run-abort", maxWaitMs: 5000 },
          _meta: { progressToken: "abort-token" },
        },
      });

      await driveFakeTimersUntilCondition(() => progressMessages().length >= 2, 10);
      expect(
        progressMessages().every(
          (notification) => notification.params.progressToken === "abort-token",
        ),
      ).toBe(true);

      await clientTransport.send({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 77, reason: "test abort" },
      });
      const countAtAbort = progressMessages().length;

      // The SDK suppresses the JSON-RPC response for an aborted request, so the
      // observable proof that the handler returned normally (rather than
      // hanging) is its cursor write. The normal snapshot shape itself is
      // covered by trst-watch.test.ts.
      const cursorFile = path.join(projectDir, ".trailstep", "mcp", ".cursor", "run-abort.json");
      await driveFakeTimersUntilCondition(() => fs.existsSync(cursorFile), 10);
      // Deterministic drain: the handler has returned once the cursor exists;
      // advancing fake time proves no further notification arrives after abort.
      await vi.advanceTimersByTimeAsync(1_000);
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(progressMessages().length).toBe(countAtAbort);
      expect(JSON.parse(fs.readFileSync(cursorFile, "utf8"))).toEqual({
        runId: "run-abort",
        cursor: 0,
      });
      expect(received.some((message) => "id" in message && message.id === 77)).toBe(false);
    } finally {
      await clientTransport.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  });

  it("trailstep://project resource reports the resolved project directory", async () => {
    const projectDir = tmpProject("mcp-contract-");
    const client = await connectedClient(projectDir);
    const resource = await client.readResource({ uri: PROJECT_RESOURCE_URI });
    const text = firstResourceText(resource);
    expect(JSON.parse(text)).toEqual({ projectDir });
  });

  it("trailstep://instructions resource serves the generic + static snippet", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const resource = await client.readResource({ uri: INSTRUCTIONS_RESOURCE_URI });
    const text = firstResourceText(resource);
    expect(text).toContain("generic");
    expect(text).toContain('"list": "trst_list_workflows"');
    expect(text).toContain('"describe": "trst_describe_workflow"');
    expect(text).toContain('"watch": "trst_watch"');
    expect(text).toContain('"answer": "trst_answer"');
    expect(text).toContain('"resume": "trst_resume"');
  });

  it("trailstep://instructions serves the project's instructions.md when present", async () => {
    const projectDir = tmpProject("mcp-contract-");
    const instructionsPath = path.join(projectDir, ".trailstep", "mcp", "instructions.md");
    fs.mkdirSync(path.dirname(instructionsPath), { recursive: true });
    fs.writeFileSync(instructionsPath, "# Project instructions marker\n", "utf8");

    const client = await connectedClient(projectDir);
    const resource = await client.readResource({ uri: INSTRUCTIONS_RESOURCE_URI });
    expect(firstResourceText(resource)).toContain("Project instructions marker");
  });

  it("lists both project and instructions resources", async () => {
    const client = await connectedClient(tmpProject("mcp-contract-"));
    const listed = await client.listResources();
    const uris = listed.resources.map((resource) => resource.uri).sort();
    expect(uris).toEqual([PROJECT_RESOURCE_URI, INSTRUCTIONS_RESOURCE_URI].sort());
  });

  it("fallback instructions carry generic + static snippet with no broken embeds", () => {
    // The repo .trailstep/mcp/instructions.md is git-ignored local state, so assert
    // the committed fallback instead. When the local file exists (e.g. after
    // `trailstep add`), it must carry the same snippets.
    expect(INSTRUCTIONS_FALLBACK).toContain("Embedded generic snippet");
    expect(INSTRUCTIONS_FALLBACK).toContain("Embedded static snippet");
    expect(INSTRUCTIONS_FALLBACK).toContain("trst_run_workflow");
    expect(INSTRUCTIONS_FALLBACK).toContain("trst_watch");
    expect(INSTRUCTIONS_FALLBACK).toContain("trst_answer");
    expect(INSTRUCTIONS_FALLBACK).toContain("trst_resume");
    expect(INSTRUCTIONS_FALLBACK).toContain("trst_list_workflows");
    expect(INSTRUCTIONS_FALLBACK).toContain("trst_describe_workflow");
    expect(INSTRUCTIONS_FALLBACK).toContain('"list": "trst_list_workflows"');
    expect(INSTRUCTIONS_FALLBACK).toContain('"describe": "trst_describe_workflow"');
    expect(INSTRUCTIONS_FALLBACK).toContain('"watch": "trst_watch"');
    expect(INSTRUCTIONS_FALLBACK).toContain('"answer": "trst_answer"');
    expect(INSTRUCTIONS_FALLBACK).toContain('"resume": "trst_resume"');
    expect(INSTRUCTIONS_FALLBACK).not.toContain("embed failed");
    expect(INSTRUCTIONS_FALLBACK).not.toContain("per-workflow");
    expect(INSTRUCTIONS_FALLBACK).not.toContain("`trst_list`");
    expect(INSTRUCTIONS_FALLBACK).toContain("never force list before run");
    expect(INSTRUCTIONS_FALLBACK).toContain("continueAfterAnswer:true");
    expect(INSTRUCTIONS_FALLBACK).toContain("the run settles, needs an answer, new events arrive");
    expect(INSTRUCTIONS_FALLBACK).not.toContain("keep the request alive");
    expect(INSTRUCTIONS_FALLBACK).not.toContain("blocks until the run finishes or needs an answer");
    expect(INSTRUCTIONS_FALLBACK).not.toContain("in-progress snapshot");

    const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
    expect(readme).toContain("trst_list_workflows");
    expect(readme).toContain("trst_describe_workflow");
    expect(readme).toContain("continueAfterAnswer");
    expect(readme).toContain(
      "one call blocks until the run settles, needs an answer, new events arrive, or the budget expires",
    );
    expect(readme).toContain("cancelled run may carry none");
    expect(readme).toContain("the watch will not observe further progress");
    expect(readme).not.toContain("one call covers the whole budget");
    expect(readme).not.toContain("exactly one of `output`");
    expect(readme).not.toContain("because the notifications reset client request timeouts");
    expect(readme).not.toContain("in-progress snapshot");
    expect(readme).not.toContain("mcp.perWorkflowTools");
    expect(readme).not.toContain("Per-workflow tools (the default");
    expect(readme).not.toContain("`trst_list` discovery tool");

    const instructionsPath = path.resolve(".trailstep/mcp/instructions.md");
    if (fs.existsSync(instructionsPath)) {
      const content = fs.readFileSync(instructionsPath, "utf8");
      expect(content).toContain("Embedded generic snippet");
      expect(content).toContain("Embedded static snippet");
      expect(content).toContain('"list": "trst_list_workflows"');
      expect(content).toContain('"describe": "trst_describe_workflow"');
      expect(content).toContain('"watch": "trst_watch"');
      expect(content).toContain('"answer": "trst_answer"');
      expect(content).toContain('"resume": "trst_resume"');
      expect(content).not.toContain("embed failed");
    }
  });
});
