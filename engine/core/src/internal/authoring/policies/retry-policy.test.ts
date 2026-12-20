import { describe, expect, it } from "vitest";

import { step } from "../step/step.js";
import { resolveRetryPolicy } from "./retry-policy.js";

describe("resolveRetryPolicy", () => {
  it("resolves retry policy with step over workflow over global over built-in precedence", () => {
    const global = { maxAttempts: 3 };
    const workflow = { maxAttempts: 4 };
    const step = { maxAttempts: 1 };

    expect(resolveRetryPolicy({ global, workflow, step })).toEqual({
      maxAttempts: 1,
      retryOn: "transient",
    });
    expect(resolveRetryPolicy({ global, workflow })).toEqual({
      maxAttempts: 4,
      retryOn: "transient",
    });
    expect(resolveRetryPolicy({ global })).toEqual({ maxAttempts: 3, retryOn: "transient" });
    expect(resolveRetryPolicy({})).toEqual({ maxAttempts: 2, retryOn: "transient" });
    expect(resolveRetryPolicy({ global, workflow, step: {} })).toEqual({
      maxAttempts: 4,
      retryOn: "transient",
    });
  });

  it("resolves retryOn independently of maxAttempts across tiers", () => {
    expect(resolveRetryPolicy({ step: { retryOn: "always" } })).toEqual({
      maxAttempts: 2,
      retryOn: "always",
    });
    expect(resolveRetryPolicy({ global: { retryOn: "always" }, step: { maxAttempts: 3 } })).toEqual(
      { maxAttempts: 3, retryOn: "always" },
    );
  });

  it("rejects an unknown retryOn mode", () => {
    expect(() => resolveRetryPolicy({ step: { retryOn: "sometimes" } })).toThrow(
      'retry.retryOn must be either "transient" or "always".',
    );
  });

  it("rejects maxAttempts below 1", () => {
    expect(() => resolveRetryPolicy({ step: { maxAttempts: 0 } })).toThrow(
      "retry.maxAttempts must be an integer greater than or equal to 1.",
    );
  });

  it("rejects non-integer maxAttempts", () => {
    expect(() => resolveRetryPolicy({ step: { maxAttempts: 1.5 } })).toThrow(
      "retry.maxAttempts must be an integer greater than or equal to 1.",
    );
  });

  it("rejects zero, negative, fractional, and non-number maxAttempts values", () => {
    for (const value of [0, -1, 1.5, "2", true]) {
      expect(() => resolveRetryPolicy({ step: { maxAttempts: value } })).toThrow(
        "retry.maxAttempts must be an integer greater than or equal to 1.",
      );
    }
  });

  it("rejects retry config embedded in prompt options", () => {
    expect(() =>
      step({ id: "prompted" }).prompt("Do work", { retry: { maxAttempts: 3 } } as never),
    ).toThrow("Retry config belongs on step(...), not .prompt(...) options.");
  });
});
