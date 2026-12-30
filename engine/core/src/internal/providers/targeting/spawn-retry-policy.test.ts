import { describe, expect, it, vi } from "vitest";

import {
  BUILT_IN_SPAWN_RETRY_POLICY,
  resolveSpawnRetryPolicy,
  sleep,
  spawnRetryDelayMs,
  validateSpawnRetryPolicy,
} from "./spawn-retry-policy.js";

describe("validateSpawnRetryPolicy", () => {
  it("fills built-in defaults for an empty input", () => {
    expect(validateSpawnRetryPolicy({})).toEqual(BUILT_IN_SPAWN_RETRY_POLICY);
  });

  it("keeps explicitly configured values", () => {
    expect(
      validateSpawnRetryPolicy({ maxAttempts: 6, baseDelayMs: 0, factor: 2, maxDelayMs: 5 }),
    ).toEqual({ maxAttempts: 6, baseDelayMs: 0, factor: 2, maxDelayMs: 5 });
  });

  it("rejects invalid values", () => {
    expect(() => validateSpawnRetryPolicy({ maxAttempts: 0 })).toThrow(TypeError);
    expect(() => validateSpawnRetryPolicy({ maxAttempts: 1.5 })).toThrow(TypeError);
    expect(() => validateSpawnRetryPolicy({ baseDelayMs: -1 })).toThrow(TypeError);
    expect(() => validateSpawnRetryPolicy({ factor: 0.5 })).toThrow(TypeError);
    expect(() => validateSpawnRetryPolicy({ maxDelayMs: Number.NaN })).toThrow(TypeError);
  });

  it("rejects zero, negative, fractional, and non-number values for every field", () => {
    for (const value of [0, -1, 1.5, "2", true]) {
      expect(() => validateSpawnRetryPolicy({ maxAttempts: value })).toThrow(
        "spawnRetry.maxAttempts must be an integer greater than or equal to 1.",
      );
    }
    for (const value of [-1, Number.POSITIVE_INFINITY, "0", true]) {
      expect(() => validateSpawnRetryPolicy({ baseDelayMs: value })).toThrow(
        "spawnRetry.baseDelayMs must be a non-negative finite number.",
      );
      expect(() => validateSpawnRetryPolicy({ maxDelayMs: value })).toThrow(
        "spawnRetry.maxDelayMs must be a non-negative finite number.",
      );
    }
    for (const value of [0.5, Number.POSITIVE_INFINITY, "2", true]) {
      expect(() => validateSpawnRetryPolicy({ factor: value })).toThrow(
        "spawnRetry.factor must be a finite number greater than or equal to 1.",
      );
    }
  });
});

describe("resolveSpawnRetryPolicy", () => {
  it("prefers step over workflow over global", () => {
    const policy = resolveSpawnRetryPolicy({
      global: { maxAttempts: 2 },
      workflow: { maxAttempts: 3 },
      step: { maxAttempts: 5 },
    });
    expect(policy.maxAttempts).toBe(5);

    expect(
      resolveSpawnRetryPolicy({ global: { maxAttempts: 2 }, workflow: { maxAttempts: 3 } }),
    ).toMatchObject({ maxAttempts: 3 });
    expect(resolveSpawnRetryPolicy({ global: { maxAttempts: 2 } })).toMatchObject({
      maxAttempts: 2,
    });
  });

  it("resolves each field independently across tiers", () => {
    expect(
      resolveSpawnRetryPolicy({
        global: { maxAttempts: 1, baseDelayMs: 1000, factor: 2, maxDelayMs: 9000 },
        workflow: { baseDelayMs: 5000, factor: 4 },
        step: { maxAttempts: 3 },
      }),
    ).toEqual({
      maxAttempts: 3,
      baseDelayMs: 5000,
      factor: 4,
      maxDelayMs: 9000,
    });
  });

  it("falls back to built-in defaults", () => {
    expect(resolveSpawnRetryPolicy()).toEqual(BUILT_IN_SPAWN_RETRY_POLICY);
  });
});

describe("spawnRetryDelayMs", () => {
  const policy = { maxAttempts: 4, baseDelayMs: 1000, factor: 3, maxDelayMs: 60_000 };

  it("grows exponentially with equal jitter between half and full nominal", () => {
    expect(spawnRetryDelayMs(policy, 1, () => 0)).toBe(500);
    expect(spawnRetryDelayMs(policy, 1, () => 1)).toBe(1000);
    expect(spawnRetryDelayMs(policy, 2, () => 0)).toBe(1500);
    expect(spawnRetryDelayMs(policy, 2, () => 1)).toBe(3000);
    expect(spawnRetryDelayMs(policy, 3, () => 1)).toBe(9000);
  });

  it("caps the nominal delay", () => {
    expect(spawnRetryDelayMs(policy, 10, () => 1)).toBe(60_000);
    expect(spawnRetryDelayMs(policy, 10, () => 0)).toBe(30_000);
  });
});

describe("sleep", () => {
  it("resolves immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    let settled = false;
    await sleep(10_000, controller.signal).then(() => {
      settled = true;
    });
    expect(settled).toBe(true);
  });

  it("resolves early when the signal aborts during the backoff", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const controller = new AbortController();
      let settled = false;
      const pending = sleep(10_000, controller.signal).then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(10);
      expect(settled).toBe(false);
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });
});
