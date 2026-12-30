import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { createServer } from "../src/server.js";

const coreDistUrl = pathToFileURL(
  fileURLToPath(new URL("../../core/dist/index.js", import.meta.url)),
).href;

function firstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  if (!("content" in result) || !Array.isArray(result.content)) {
    return "";
  }
  const first: unknown = result.content[0];
  return typeof first === "object" && first !== null && "text" in first ? String(first.text) : "";
}

async function connectedClient(projectDir: string, homeDir: string): Promise<Client> {
  const server = createServer({ projectDir, homeDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "mcp-detached-survival-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

async function waitForEventType(
  eventsPath: string,
  eventType: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(eventsPath)) {
      const text = readFileSync(eventsPath, "utf8");
      if (text.includes(`"type":"${eventType}"`)) {
        return;
      }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  throw new Error(`timed out waiting for ${eventType} in ${eventsPath}`);
}

/**
 * A detached run started through trst_run_workflow outlives the tool call:
 * the MCP wrapper returns once the run directory materializes, while the CLI
 * keeps executing provider turns. Provider stderr is mirrored to the CLI's
 * stderr after that hand-off; the wrapper must not tie the detached CLI's
 * stderr to a pipe it destroys/close on return (EPIPE would crash the run
 * after agent.promptSent and leave it without a terminal event).
 */
/* Detached-run survival spawns the real CLI and polls a multi-turn provider;
 * the explicit 60s test timeout is the justified slow opt-in. */
describe("trst_run_workflow detached run survival", () => {
  it("completes a multi-turn local sub-agent run and watches it to terminal past agent.promptSent", async () => {
    const projectDir = tmpProject("mcp-detached-run-");
    const homeDir = tmpProject("mcp-detached-run-home-");
    mkdirSync(join(projectDir, "workflows"), { recursive: true });
    mkdirSync(join(projectDir, ".trailstep"), { recursive: true });

    const providerPath = join(projectDir, "local-provider.mjs");
    const handoffSentinel = join(projectDir, "handoff-sentinel");
    writeFileSync(
      providerPath,
      `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const [, , promptFile, outputFile] = process.argv;
const prompt = readFileSync(promptFile, "utf8");
// Wait for the test to observe trst_run_workflow's return and write the
// sentinel; the stderr write then happens deterministically after hand-off,
// exactly where provider warnings arrive in real runs.
const sentinel = join(dirname(fileURLToPath(import.meta.url)), "handoff-sentinel");
const deadline = Date.now() + 20000;
while (!existsSync(sentinel)) {
  if (Date.now() >= deadline) {
    throw new Error("handoff sentinel was not written");
  }
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
}
process.stderr.write("local-provider stderr: warning after agent.promptSent\\n");
const summary = prompt.includes("Turn 2") ? "turn-2-output" : "turn-1-output";
writeFileSync(outputFile, JSON.stringify({ summary }), "utf8");
`,
      "utf8",
    );

    writeFileSync(
      join(projectDir, "workflows", "local-delegate.mjs"),
      `import { authoring } from '${coreDistUrl}';
const { done, step } = authoring;

const turnTwo = step({ id: "turn-2" })
  .prompt(({ input }) => "Turn 2 " + input.previous, {
    agent: "delegateAgent",
    output: { summary: "string" },
  })
  .do((output) => done({ summary: output.summary, turns: 2 }));

const turnOne = step({ id: "turn-1" })
  .prompt(({ input }) => "Turn 1 task: " + input.task, {
    agent: "delegateAgent",
    output: { summary: "string" },
  })
  .do((output) => turnTwo({ previous: output.summary }));

export default {
  id: "localDelegate",
  inputShape: { task: "string" },
  outputShape: { summary: "string", turns: "number" },
  agents: { delegateAgent: { size: "small" } },
  start: (input) => turnOne(input),
};
`,
      "utf8",
    );

    writeFileSync(
      join(projectDir, ".trailstep", "config.json"),
      JSON.stringify({
        version: 1,
        customProviders: {
          local: {
            binary: process.execPath,
            args: [providerPath, "{{promptFile}}", "{{outputFile}}"],
          },
        },
        agents: { small: [{ provider: "local" }] },
      }),
      "utf8",
    );

    const client = await connectedClient(projectDir, homeDir);
    try {
      const runCall = await client.callTool({
        name: "trst_run_workflow",
        arguments: {
          workflow: "./workflows/local-delegate.mjs",
          input: { task: "verify detached survival" },
        },
      });
      expect(runCall.isError).not.toBe(true);
      const started = JSON.parse(firstText(runCall)) as {
        runId: string;
        runDir: string;
        status: string;
      };
      expect(started.status).toBe("started");
      // The wrapper has returned; unblock the provider's post-handoff stderr write.
      writeFileSync(handoffSentinel, "handed off\n", "utf8");

      const eventsPath = join(started.runDir, "events.jsonl");
      // The run must reach the promptSent point before we start blocking.
      await waitForEventType(eventsPath, "agent.promptSent", 20_000);

      const watchCall = await client.callTool({
        name: "trst_watch",
        arguments: {
          runId: started.runId,
          waitFor: "terminal",
          verbosity: "brief",
          maxWaitMs: 30_000,
        },
      });
      expect(watchCall.isError).not.toBe(true);
      const watched = JSON.parse(firstText(watchCall)) as {
        state: string;
        lastEventType?: string;
        crash?: { code?: string; reason?: string };
        output?: unknown;
      };
      expect(watched.crash).toBeUndefined();
      expect(watched.state).toBe("terminal");
      expect(watched.lastEventType).toBe("workflow.completed");
      expect(watched.output).toEqual({
        summary: "turn-2-output",
        turns: 2,
      });

      const events = readFileSync(eventsPath, "utf8");
      const promptSents = events.match(/"type":"agent\.promptSent"/g) ?? [];
      expect(promptSents).toHaveLength(2);
      const lastPromptAt = events.lastIndexOf('"type":"agent.promptSent"');
      const completedAt = events.indexOf('"type":"workflow.completed"');
      expect(lastPromptAt).toBeGreaterThanOrEqual(0);
      expect(completedAt).toBeGreaterThan(lastPromptAt);
    } finally {
      await client.close();
    }
  }, 60_000);
});
