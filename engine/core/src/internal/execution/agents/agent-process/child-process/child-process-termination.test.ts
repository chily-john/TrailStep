import { describe, expect, it, vi } from "vitest";

import {
  type TerminableChild,
  terminateChildProcessTree,
  withBoundedSettlement,
} from "./child-process-termination.js";

/**
 * A pid no real process group can own, so the *uninjected* POSIX group kill used by
 * `live-children.ts` can never hit a real process if a test forgets to inject the seam.
 */
const PHANTOM_PID = 2_147_483_646;

interface FakeChildOptions {
  readonly pid?: number | undefined;
  readonly exitCode?: number | null;
  readonly signalCode?: NodeJS.Signals | null;
  /** Emit `exit` as soon as a signal is delivered (cooperative child). */
  readonly exitsOnSignal?: boolean;
  /** Make `kill` throw `ESRCH` (the child is already gone). */
  readonly killThrows?: boolean;
}

class FakeChild implements TerminableChild {
  readonly pid: number | undefined;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null = null;
  readonly signals: Array<NodeJS.Signals | number | undefined> = [];
  exitListenerCalls = 0;
  private readonly listeners: Array<() => void> = [];
  private readonly exitsOnSignal: boolean;
  private readonly killThrows: boolean;

  constructor(options: FakeChildOptions = {}) {
    this.pid = "pid" in options ? options.pid : PHANTOM_PID;
    this.exitCode = options.exitCode ?? null;
    this.signalCode = options.signalCode ?? null;
    this.exitsOnSignal = options.exitsOnSignal ?? false;
    this.killThrows = options.killThrows ?? false;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    if (this.killThrows) {
      throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    }
    this.signals.push(signal);
    this.maybeExit();
    return true;
  }

  once(_event: "exit", listener: () => void): this {
    this.exitListenerCalls += 1;
    this.listeners.push(listener);
    return this;
  }

  off(_event: "exit", listener: () => void): this {
    const index = this.listeners.indexOf(listener);
    if (index >= 0) {
      this.listeners.splice(index, 1);
    }
    return this;
  }

  emitExit(): void {
    this.exitCode = 0;
    for (const listener of [...this.listeners]) {
      listener();
    }
  }

  private maybeExit(): void {
    if (this.exitsOnSignal) {
      this.emitExit();
    }
  }
}

describe("terminateChildProcessTree", () => {
  it("returns immediately when the child has no usable pid", async () => {
    for (const pid of [undefined, 0, -1]) {
      const child = new FakeChild({ pid, exitsOnSignal: true });
      await terminateChildProcessTree(child, { platform: "linux", gracefulTimeoutMs: 5 });
      expect(child.signals).toEqual([]);
      expect(child.exitListenerCalls).toBe(0);
    }
  });

  it("does not wait on POSIX for a child that already exited", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const child = new FakeChild({ exitCode: 0 });
      let settled = false;
      const pending = terminateChildProcessTree(child, {
        platform: "linux",
        gracefulTimeoutMs: 5_000,
        signalGroup: () => true,
      }).then(() => {
        settled = true;
      });

      // Only microtasks run here; the 5s graceful timeout is never advanced.
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
      await pending;
      // Already exited: no `exit` listener is attached, so nothing can hang.
      expect(child.exitListenerCalls).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves within gracefulTimeoutMs when the child exits after SIGTERM and sweeps the group", async () => {
    const child = new FakeChild({ exitsOnSignal: true });
    const groupSignals: NodeJS.Signals[] = [];

    await terminateChildProcessTree(child, {
      platform: "linux",
      gracefulTimeoutMs: 1_000,
      signalGroup: (_pid, signal) => {
        groupSignals.push(signal);
        child.emitExit();
        return true;
      },
    });

    expect(groupSignals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(child.signals).toEqual([]);
  });

  it("sweeps the process group with SIGKILL even after the leader already exited", async () => {
    const child = new FakeChild({ exitCode: 0 });
    const groupSignals: NodeJS.Signals[] = [];

    await terminateChildProcessTree(child, {
      platform: "linux",
      gracefulTimeoutMs: 1_000,
      signalGroup: (_pid, signal) => {
        groupSignals.push(signal);
        return true;
      },
    });

    expect(groupSignals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(child.exitListenerCalls).toBe(0);
  });

  it("escalates to SIGKILL when SIGTERM is ignored, then resolves", async () => {
    const child = new FakeChild();
    const groupSignals: NodeJS.Signals[] = [];

    await terminateChildProcessTree(child, {
      platform: "linux",
      gracefulTimeoutMs: 20,
      timeoutMs: 200,
      signalGroup: (_pid, signal) => {
        groupSignals.push(signal);
        if (signal === "SIGKILL") {
          child.emitExit();
        }
        return true;
      },
    });

    expect(groupSignals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("falls back to killing the child directly when the process group is gone", async () => {
    const child = new FakeChild({ exitsOnSignal: true });

    await terminateChildProcessTree(child, {
      platform: "linux",
      gracefulTimeoutMs: 20,
      timeoutMs: 200,
      signalGroup: () => false,
    });

    expect(child.signals).toEqual(["SIGTERM"]);
  });

  it("still sweeps the group with SIGKILL after the child exits when the initial signal failed", async () => {
    const child = new FakeChild({ exitsOnSignal: true });
    const groupSignals: NodeJS.Signals[] = [];

    await terminateChildProcessTree(child, {
      platform: "linux",
      gracefulTimeoutMs: 1_000,
      signalGroup: (_pid, signal) => {
        groupSignals.push(signal);
        return false;
      },
    });

    expect(groupSignals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(child.signals).toEqual(["SIGTERM"]);
  });

  it("resolves on the win32 path even when the child never emits exit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const child = new FakeChild({ pid: PHANTOM_PID });

      // `taskkill` may be missing or may refuse the pid; the bounded wait is what keeps this
      // call from hanging while the child is still alive.
      const pending = terminateChildProcessTree(child, {
        platform: "win32",
        gracefulTimeoutMs: 20,
        timeoutMs: 60,
      });
      await vi.advanceTimersByTimeAsync(60);
      await vi.advanceTimersByTimeAsync(60);
      await expect(pending).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never rejects when the child is already gone", async () => {
    const child = new FakeChild({ killThrows: true });

    await expect(
      terminateChildProcessTree(child, {
        platform: "linux",
        gracefulTimeoutMs: 10,
        timeoutMs: 100,
        signalGroup: () => false,
      }),
    ).resolves.toBeUndefined();
  });
});

describe("withBoundedSettlement", () => {
  it("resolves as soon as the tracked settlement settles", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let settled = false;
      const pending = withBoundedSettlement(Promise.resolve(), 5_000).then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up after a bounded budget when the settlement never arrives", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let settled = false;
      const pending = withBoundedSettlement(new Promise<void>(() => {}), 1).then(() => {
        settled = true;
      });
      // The tiny requested budget clamps up to the 1000ms minimum.
      await vi.advanceTimersByTimeAsync(999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });
});
