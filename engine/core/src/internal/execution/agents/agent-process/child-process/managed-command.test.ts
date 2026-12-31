import { getEventListeners } from "node:events";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { tmpDir, withEnv } from "../../../../../../test/fixtures/isolated.test-support.js";
import { authoring } from "../../../../../index.js";
import { liveChildCount } from "./live-children.js";

const runManagedCommand = authoring.runManagedCommand;
const startManagedProcess = authoring.startManagedProcess;

const node = process.execPath;

const SPAWN_GRANDCHILD_SCRIPT = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  stdio: "ignore",
});
writeFileSync(process.argv[1], String(grandchild.pid));
setInterval(() => {}, 1000);
`;

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitForFile(path: string, timeoutMs = 5_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const text = await readFile(path, "utf8");
      if (text.trim().length > 0) {
        return text.trim();
      }
    } catch {
      // Not written yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

async function waitForPidGone(pid: number, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processExists(pid)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return !processExists(pid);
}

function forceKillPid(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

describe("runManagedCommand", () => {
  it("captures stdout and stderr and reports a successful exit", async () => {
    const cwd = tmpDir("trailstep-managed-success-");
    const result = await runManagedCommand({
      argv: [node, "-e", 'process.stdout.write("out\\n"); process.stderr.write("err\\n");'],
      cwd,
    });

    expect(result).toMatchObject({
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      stdout: "out\n",
      stderr: "err\n",
      truncated: false,
    });
    // Combined output arrival order across two pipes is not deterministic.
    expect(result.output).toContain("out\n");
    expect(result.output).toContain("err\n");
    expect(result.output).toHaveLength(8);
    expect(liveChildCount()).toBe(0);
  });

  it("resolves a non-zero exit with its code instead of rejecting", async () => {
    const cwd = tmpDir("trailstep-managed-nonzero-");
    const result = await runManagedCommand({
      argv: [node, "-e", "process.exit(3)"],
      cwd,
    });

    expect(result.exitCode).toBe(3);
    expect(result.signal).toBeNull();
    expect(result.timedOut).toBe(false);
    expect(result.aborted).toBe(false);
    expect(liveChildCount()).toBe(0);
  });

  it("kills the child and grandchild process group on timeout", async () => {
    const cwd = tmpDir("trailstep-managed-timeout-");
    const pidFile = join(cwd, "grandchild.pid");
    let grandchildPid: number | undefined;
    try {
      const result = await runManagedCommand({
        argv: [node, "-e", SPAWN_GRANDCHILD_SCRIPT, pidFile],
        cwd,
        timeoutMs: 1_000,
      });

      expect(result.timedOut).toBe(true);
      expect(result.aborted).toBe(false);
      expect(result.signal).not.toBeNull();
      grandchildPid = Number(await waitForFile(pidFile));
      expect(Number.isInteger(grandchildPid)).toBe(true);
      expect(await waitForPidGone(grandchildPid)).toBe(true);
      expect(liveChildCount()).toBe(0);
    } finally {
      forceKillPid(grandchildPid);
    }
  });

  it("kills the child and grandchild process group on abort", async () => {
    const cwd = tmpDir("trailstep-managed-abort-");
    const pidFile = join(cwd, "grandchild.pid");
    const controller = new AbortController();
    let grandchildPid: number | undefined;
    try {
      const pending = runManagedCommand({
        argv: [node, "-e", SPAWN_GRANDCHILD_SCRIPT, pidFile],
        cwd,
        timeoutMs: 10_000,
        signal: controller.signal,
      });
      grandchildPid = Number(await waitForFile(pidFile));
      controller.abort();
      const result = await pending;

      expect(result.aborted).toBe(true);
      expect(result.timedOut).toBe(false);
      expect(await waitForPidGone(grandchildPid)).toBe(true);
      expect(liveChildCount()).toBe(0);
    } finally {
      forceKillPid(grandchildPid);
    }
  });

  it("returns an aborted result without spawning when the signal is already aborted", async () => {
    const cwd = tmpDir("trailstep-managed-preaborted-");
    const marker = join(cwd, "ran.txt");
    const controller = new AbortController();
    controller.abort();

    const result = await runManagedCommand({
      argv: [node, "-e", "require('node:fs').writeFileSync(process.argv[1], 'ran')", marker],
      cwd,
      signal: controller.signal,
    });

    expect(result.aborted).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(liveChildCount()).toBe(0);
  });

  it("keeps both head and tail when stdout and stderr overflow maxBuffer", async () => {
    const cwd = tmpDir("trailstep-managed-truncate-");
    const script = `
const stdout = "HEAD-" + "x".repeat(2000) + "-TAIL";
const stderr = "ERRHEAD-" + "y".repeat(2000) + "-ERRTAIL";
process.stdout.write(stdout, () => {
  process.stderr.write(stderr, () => process.exit(0));
});
`;
    const result = await runManagedCommand({
      argv: [node, "-e", script],
      cwd,
      maxBuffer: 200,
    });

    expect(result.truncated).toBe(true);
    expect(result.stdout.startsWith("HEAD-")).toBe(true);
    expect(result.stdout.endsWith("-TAIL")).toBe(true);
    expect(result.stdout).toContain("[truncated]");
    expect(result.stdout.length).toBeLessThanOrEqual(200);
    expect(result.stderr.startsWith("ERRHEAD-")).toBe(true);
    expect(result.stderr.endsWith("-ERRTAIL")).toBe(true);
    expect(result.stderr).toContain("[truncated]");
    expect(result.stderr.length).toBeLessThanOrEqual(200);
    expect(result.output).toContain("[truncated]");
    expect(result.output.length).toBeLessThanOrEqual(200);
    expect(liveChildCount()).toBe(0);
  });

  it("accounts for the truncation marker inside maxBuffer at 0, exact and limit+1", async () => {
    const cwd = tmpDir("trailstep-managed-budget-");

    const zero = await runManagedCommand({
      argv: [node, "-e", 'process.stdout.write("abc"); process.stderr.write("de");'],
      cwd,
      maxBuffer: 0,
    });
    expect(zero.truncated).toBe(true);
    expect(zero.stdout).toBe("");
    expect(zero.stderr).toBe("");
    expect(zero.output).toBe("");

    const exactPayload = "E".repeat(32);
    const exact = await runManagedCommand({
      argv: [node, "-e", `process.stdout.write(${JSON.stringify(exactPayload)});`],
      cwd,
      maxBuffer: exactPayload.length,
    });
    expect(exact.truncated).toBe(false);
    expect(exact.stdout).toBe(exactPayload);
    expect(exact.stdout).toHaveLength(exactPayload.length);
    expect(exact.output).toBe(exactPayload);

    const overPayload = `HEAD-${"x".repeat(40)}-TAIL`;
    const limit = overPayload.length - 1;
    const over = await runManagedCommand({
      argv: [node, "-e", `process.stdout.write(${JSON.stringify(overPayload)});`],
      cwd,
      maxBuffer: limit,
    });
    expect(over.truncated).toBe(true);
    expect(over.stdout).toHaveLength(limit);
    expect(over.stdout.startsWith("HEAD-")).toBe(true);
    expect(over.stdout.endsWith("-TAIL")).toBe(true);
    expect(over.stdout).toContain("[truncated]");
    expect(over.output).toHaveLength(limit);

    const small = await runManagedCommand({
      argv: [node, "-e", `process.stdout.write(${JSON.stringify(overPayload)});`],
      cwd,
      maxBuffer: 10,
    });
    expect(small.truncated).toBe(true);
    expect(small.stdout).toHaveLength(10);
    expect(small.stdout).not.toContain("[truncated]");
    expect(liveChildCount()).toBe(0);
  });

  it("runs in the requested cwd and overlays the ambient environment", async () => {
    const cwd = tmpDir("trailstep-managed-env-");
    const script = `process.stdout.write(JSON.stringify({
  cwd: process.cwd(),
  base: process.env.TRAILSTEP_MANAGED_BASE ?? null,
  overlay: process.env.TRAILSTEP_MANAGED_OVERLAY ?? null,
  removed: process.env.TRAILSTEP_MANAGED_REMOVED ?? null,
}));`;

    const result = await withEnv(
      {
        TRAILSTEP_MANAGED_BASE: "base-value",
        TRAILSTEP_MANAGED_REMOVED: "to-remove",
      },
      async () =>
        await runManagedCommand({
          argv: [node, "-e", script],
          cwd,
          env: {
            TRAILSTEP_MANAGED_OVERLAY: "overlay-value",
            TRAILSTEP_MANAGED_REMOVED: undefined,
          },
        }),
    );

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      cwd,
      base: "base-value",
      overlay: "overlay-value",
      removed: null,
    });
    expect(liveChildCount()).toBe(0);
  });

  it("cleans up abort listeners and live-child tracking after success and spawn failure", async () => {
    const cwd = tmpDir("trailstep-managed-cleanup-");
    const controller = new AbortController();

    const success = await runManagedCommand({
      argv: [node, "-e", "process.exit(0);"],
      cwd,
      signal: controller.signal,
      timeoutMs: 60_000,
    });
    expect(success.exitCode).toBe(0);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    expect(liveChildCount()).toBe(0);

    const failure = await runManagedCommand({
      argv: ["/nonexistent/trailstep-managed-command-binary"],
      cwd,
      signal: controller.signal,
      timeoutMs: 60_000,
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "ENOENT" });
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    expect(liveChildCount()).toBe(0);
  });

  it("rejects a spawn failure with the OS error and rejects an empty argv", async () => {
    const cwd = tmpDir("trailstep-managed-spawn-failure-");

    await expect(
      runManagedCommand({
        argv: ["/nonexistent/trailstep-managed-command-binary"],
        cwd,
      }),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(runManagedCommand({ argv: [], cwd })).rejects.toThrow(/non-empty argv/);
    expect(liveChildCount()).toBe(0);
  });

  it("starts a long-lived managed process that exposes bounded output before exit", async () => {
    const cwd = tmpDir("trailstep-managed-start-");
    const GrandchildScript = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  stdio: "ignore",
});
writeFileSync(process.argv[1], String(grandchild.pid));
process.stdout.write("READY");
setInterval(() => {}, 1000);
`;
    const pidFile = join(cwd, "grandchild.pid");
    let grandchildPid: number | undefined;
    const handle = startManagedProcess({
      argv: [node, "-e", GrandchildScript, pidFile],
      cwd,
      timeoutMs: 10_000,
    });
    try {
      const deadline = Date.now() + 5_000;
      while (!handle.readOutput().stdout.includes("READY") && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(handle.readOutput().stdout).toContain("READY");
      expect(handle.exited).toBe(false);
      expect(handle.pid).toBeGreaterThan(0);
      grandchildPid = Number(await waitForFile(pidFile));
      await handle.terminate();
      await handle.waitForExit();
      expect(handle.exited).toBe(true);
      expect(await waitForPidGone(grandchildPid)).toBe(true);
      expect(liveChildCount()).toBe(0);
    } finally {
      await handle.terminate().catch(() => undefined);
      forceKillPid(grandchildPid);
    }
  });

  it("bounds terminate and kills a stdio-inheriting SIGTERM-ignoring descendant after leader exit", async () => {
    const cwd = tmpDir("trailstep-managed-hostile-");
    const pidFile = join(cwd, "grandchild.pid");
    const readyFile = join(cwd, "grandchild.ready");
    const grandchildScript = `
process.on('SIGTERM', () => {});
const fs = require('node:fs');
fs.writeFileSync(process.argv[1], String(process.pid));
fs.writeFileSync(process.argv[2], 'ready');
setInterval(() => {}, 1000);
`;
    const hostileScript = `
const { spawn } = require("node:child_process");
const grandchild = spawn(
  process.execPath,
  ["-e", ${JSON.stringify(grandchildScript)}, ${JSON.stringify(pidFile)}, ${JSON.stringify(readyFile)}],
  { stdio: "inherit" },
);
process.stdout.write("READY");
setInterval(() => {}, 1000);
`;
    let grandchildPid: number | undefined;
    const handle = startManagedProcess({
      argv: [node, "-e", hostileScript],
      cwd,
      timeoutMs: 10_000,
    });
    try {
      const deadline = Date.now() + 5_000;
      while (!handle.readOutput().stdout.includes("READY") && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(handle.readOutput().stdout).toContain("READY");
      await waitForFile(readyFile);
      grandchildPid = Number(await waitForFile(pidFile));
      expect(Number.isInteger(grandchildPid)).toBe(true);

      const bounded = await Promise.race([
        handle.terminate().then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3_000)),
      ]);

      expect(bounded).toBe(true);
      expect(handle.exited).toBe(true);
      expect(await waitForPidGone(grandchildPid)).toBe(true);
      expect(liveChildCount()).toBe(0);
      await expect(handle.waitForExit()).resolves.toMatchObject({
        timedOut: false,
        aborted: false,
      });
    } finally {
      forceKillPid(handle.pid);
      forceKillPid(grandchildPid);
    }
  });

  it("returns an already-settled handle for a pre-aborted start without spawning", async () => {
    const cwd = tmpDir("trailstep-managed-start-preaborted-");
    const marker = join(cwd, "ran.txt");
    const controller = new AbortController();
    controller.abort();
    const handle = startManagedProcess({
      argv: [node, "-e", "require('node:fs').writeFileSync(process.argv[1], 'ran')", marker],
      cwd,
      signal: controller.signal,
    });
    expect(handle.exited).toBe(true);
    expect(handle.pid).toBeUndefined();
    expect(handle.readOutput()).toEqual({ stdout: "", stderr: "", output: "", truncated: false });
    const result = await handle.waitForExit();
    expect(result.aborted).toBe(true);
    expect(existsSync(marker)).toBe(false);
    await handle.terminate();
    expect(liveChildCount()).toBe(0);
  });

  it("rejects waitForExit on spawn failure and releases live tracking", async () => {
    const cwd = tmpDir("trailstep-managed-start-spawn-failure-");
    const handle = startManagedProcess({
      argv: ["/nonexistent/trailstep-managed-start-binary"],
      cwd,
    });
    await expect(handle.waitForExit()).rejects.toMatchObject({ code: "ENOENT" });
    expect(handle.exited).toBe(true);
    expect(liveChildCount()).toBe(0);
  });
});
