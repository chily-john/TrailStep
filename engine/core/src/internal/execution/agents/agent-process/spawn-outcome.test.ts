import { describe, expect, it, vi } from "vitest";

import { spawnWorkingAgentProcess } from "./spawn-outcome.js";

const baseRequest = {
  command: process.execPath,
  cwd: process.cwd(),
  shell: false as const,
  promptFile: "unused-prompt.md",
  outputFile: "unused-output.json",
};

describe("spawnWorkingAgentProcess", () => {
  it("captures all of stdout and resolves only after the child closed", async () => {
    const result = await spawnWorkingAgentProcess({
      ...baseRequest,
      // Use write callback so child waits for stdout to drain before exiting.
      // Without this, CI (Linux 64KB pipe buffer) truncates the 200KB write.
      args: ["-e", "process.stdout.write('x'.repeat(200000), () => process.exit(0))"],
      stdio: "pipe",
    });

    expect(result.exitCode).toBe(0);
    // `exit` fires before stdio drains; resolving on it instead of `close` would truncate.
    expect(result.stdout?.length).toBe(200_000);
  });

  it("terminates the child when the signal aborts and resolves after it is gone", async () => {
    const controller = new AbortController();
    const pending = spawnWorkingAgentProcess({
      ...baseRequest,
      args: ["-e", "setInterval(() => {}, 1000)"],
      stdio: "pipe",
      signal: controller.signal,
      // Abort deterministically once the child has actually spawned instead of
      // racing a wall-clock timer against process start-up.
      progress: {
        markSpawned: () => controller.abort(),
        recordOutput: () => undefined,
        markExited: () => undefined,
        snapshot: () => ({
          elapsedMs: 0,
          outputBytes: 0,
          msSinceLastOutput: 0,
          exited: false,
        }),
        isStalled: () => false,
      },
    });

    const result = await pending;

    expect(result.exitCode).not.toBe(0);
  });
});

describe("spawnWorkingAgentProcess stderr mode", () => {
  const writeStderr = "process.stderr.write('provider-warning\\n')";

  it("captures stderr without mirroring to process.stderr in capture mode", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const result = await spawnWorkingAgentProcess({
        ...baseRequest,
        args: ["-e", writeStderr],
        stdio: "pipe",
        stderrMode: "capture",
      });

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("provider-warning\n");
      expect(writeSpy).not.toHaveBeenCalled();
    } finally {
      writeSpy.mockRestore();
    }
  });

  it("mirrors stderr to process.stderr in mirror mode and by default", async () => {
    for (const stderrMode of ["mirror", undefined] as const) {
      const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        const result = await spawnWorkingAgentProcess({
          ...baseRequest,
          args: ["-e", writeStderr],
          stdio: "pipe",
          ...(stderrMode === undefined ? {} : { stderrMode }),
        });

        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("provider-warning\n");
        const mirrored = writeSpy.mock.calls.map((call) => String(call[0])).join("");
        expect(mirrored).toBe("provider-warning\n");
      } finally {
        writeSpy.mockRestore();
      }
    }
  });
});

/**
 * The spawn-failure characterisation (PB5): moving the primitive must not move
 * what a caller can observe. These four cases pin the outcome each failure
 * produces — the primitive reports the OS condition, and the caller classifies
 * it into `agent_provider_spawn_error` / `agent_provider_failed`.
 */
describe("spawnWorkingAgentProcess failure shapes", () => {
  it("rejects a missing command with ENOENT instead of resolving an outcome", async () => {
    await expect(
      spawnWorkingAgentProcess({
        ...baseRequest,
        command: "/nonexistent/trailstep-agent-binary",
        args: [],
        stdio: "pipe",
      }),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects an oversized argv with E2BIG", async () => {
    await expect(
      spawnWorkingAgentProcess({
        ...baseRequest,
        // Linux caps one execve argv at ~128 KiB; 200 KiB always exceeds it.
        args: ["-e", "", "x".repeat(200_000)],
        stdio: "pipe",
      }),
    ).rejects.toMatchObject({ code: "E2BIG" });
  });

  it("resolves a non-zero exit as an outcome with the same member set", async () => {
    const result = await spawnWorkingAgentProcess({
      ...baseRequest,
      args: ["-e", "process.exit(3)"],
      stdio: "pipe",
    });

    expect(result.exitCode).toBe(3);
    expect(Object.keys(result).sort()).toEqual(["exitCode", "stderr", "stdout"]);
  });

  it("omits captured stdout for an inherit-mode spawn but keeps the exit code", async () => {
    const result = await spawnWorkingAgentProcess({
      ...baseRequest,
      args: ["-e", "process.exit(0)"],
      stdio: "inherit",
    });

    expect(result.exitCode).toBe(0);
    expect(Object.keys(result).sort()).toEqual(["exitCode", "stderr"]);
  });
});
