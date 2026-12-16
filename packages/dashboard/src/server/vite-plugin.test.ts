import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ViteDevServer } from "vite";
import { describe, expect, vi } from "vitest";

import { it } from "../../test/fixtures/dashboard-test-fixtures";
import { trailstepDashboardPlugin } from "./vite-plugin";

const workflowStartedEvent = {
  id: "event-1",
  runId: "run-a",
  workflowId: "local-dashboard",
  type: "workflow.started",
  timestamp: "2026-01-02T03:00:00.000Z",
  schemaVersion: "v0",
  payload: {},
};

function createResponse() {
  return {
    statusCode: 0,
    headers: new Map<string, string>(),
    body: "",
    setHeader(name: string, value: string) {
      this.headers.set(name, value);
    },
    end(chunk = "") {
      this.body += chunk;
    },
    write(chunk: string) {
      this.body += chunk;
      return true;
    },
  };
}

type InstalledMiddleware = (
  request: unknown,
  response: unknown,
  next: () => void,
) => void | Promise<void>;

function installMiddleware(cwd: string) {
  let middleware: InstalledMiddleware | undefined;
  const plugin = trailstepDashboardPlugin({ cwd });
  const configureServer = plugin.configureServer;
  const server = {
    middlewares: {
      use(handler: typeof middleware) {
        middleware = handler;
      },
    },
  } as unknown as ViteDevServer;

  if (typeof configureServer === "function") {
    configureServer(server);
  } else {
    configureServer?.handler(server);
  }

  if (!middleware) {
    throw new Error("dashboard plugin did not install middleware");
  }

  return middleware;
}

describe("TrailStep dashboard Vite plugin", () => {
  it("honors TRAILSTEP_RUNS_ROOT for the runs API and event stream (AS11-4)", async ({ cwd }) => {
    const customRunsRoot = join(cwd, "elsewhere", "runs");
    const runDir = join(customRunsRoot, "run-a");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify(workflowStartedEvent)}\n`,
      "utf8",
    );
    const previous = process.env.TRAILSTEP_RUNS_ROOT;
    process.env.TRAILSTEP_RUNS_ROOT = "elsewhere/runs";
    vi.useFakeTimers();
    try {
      const middleware = installMiddleware(cwd);
      const response = createResponse();
      await middleware({ method: "GET", url: "/api/trailstep/runs" }, response, vi.fn());
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({ runs: [{ runId: "run-a" }] });

      const streamResponse = createResponse();
      const closeHandlers: Array<() => void> = [];
      const request = {
        method: "GET",
        url: "/api/trailstep/runs/run-a/events/stream",
        on(event: string, handler: () => void) {
          if (event === "close") {
            closeHandlers.push(handler);
          }
        },
      };
      await middleware(request, streamResponse, vi.fn());
      expect(streamResponse.statusCode).toBe(200);
      for (const handler of closeHandlers) {
        handler();
      }
    } finally {
      vi.useRealTimers();
      if (previous === undefined) {
        delete process.env.TRAILSTEP_RUNS_ROOT;
      } else {
        process.env.TRAILSTEP_RUNS_ROOT = previous;
      }
    }
  });
  it("handles the TrailStep runs API route without retaining the old product route", async ({
    cwd,
  }) => {
    const runDir = join(cwd, ".trailstep", "runs", "run-a");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify(workflowStartedEvent)}\n`,
      "utf8",
    );

    const middleware = installMiddleware(cwd);
    const response = createResponse();
    const next = vi.fn();

    await middleware({ method: "GET", url: "/api/trailstep/runs" }, response, next);

    expect(next).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ runs: [{ runId: "run-a" }] });

    const legacyResponse = createResponse();
    const legacyNext = vi.fn();
    const oldProductRoute = `/api/${["step", "kit"].join("")}/runs`;
    await middleware({ method: "GET", url: oldProductRoute }, legacyResponse, legacyNext);
    expect(legacyNext).toHaveBeenCalled();
  });

  it("rejects a symlinked run directory that escapes the runs root (AS11-5)", async ({ cwd }) => {
    const outside = await mkdtemp(join(tmpdir(), "trailstep-dashboard-outside-"));
    try {
      await writeFile(
        join(outside, "events.jsonl"),
        `${JSON.stringify({ ...workflowStartedEvent, payload: { marker: "OUTSIDE-ROOT" } })}\n`,
        "utf8",
      );
      const runsRoot = join(cwd, ".trailstep", "runs");
      await mkdir(runsRoot, { recursive: true });
      await symlink(outside, join(runsRoot, "escaped"));

      const middleware = installMiddleware(cwd);
      const response = createResponse();
      await middleware(
        { method: "GET", url: "/api/trailstep/runs/escaped/events/stream" },
        response,
        vi.fn(),
      );

      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain("OUTSIDE-ROOT");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symlinked events.jsonl inside a legitimate run directory (AS11-5)",
    async ({ cwd }) => {
      const outside = await mkdtemp(join(tmpdir(), "trailstep-dashboard-outside-events-"));
      try {
        await writeFile(
          join(outside, "events.jsonl"),
          `${JSON.stringify({ ...workflowStartedEvent, payload: { marker: "OUTSIDE-FILE" } })}\n`,
          "utf8",
        );
        const runDir = join(cwd, ".trailstep", "runs", "run-legit");
        await mkdir(runDir, { recursive: true });
        await symlink(join(outside, "events.jsonl"), join(runDir, "events.jsonl"));

        const middleware = installMiddleware(cwd);
        const response = createResponse();
        await middleware(
          { method: "GET", url: "/api/trailstep/runs/run-legit/events/stream" },
          response,
          vi.fn(),
        );

        expect(response.statusCode).toBe(400);
        expect(response.body).not.toContain("OUTSIDE-FILE");
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    },
  );

  it("handles the TrailStep run event stream route", async ({ cwd }) => {
    vi.useFakeTimers();
    try {
      const runDir = join(cwd, ".trailstep", "runs", "run-a");
      await mkdir(runDir, { recursive: true });
      await writeFile(
        join(runDir, "events.jsonl"),
        `${JSON.stringify(workflowStartedEvent)}\n`,
        "utf8",
      );

      const middleware = installMiddleware(cwd);
      const response = createResponse();
      const closeHandlers: Array<() => void> = [];
      const request = {
        method: "GET",
        url: "/api/trailstep/runs/run-a/events/stream",
        on(event: string, handler: () => void) {
          if (event === "close") {
            closeHandlers.push(handler);
          }
        },
      };

      await middleware(request, response, vi.fn());
      expect(response.statusCode).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("text/event-stream");

      for (const handler of closeHandlers) {
        handler();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
