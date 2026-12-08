import { describe, expect, it } from "vitest";

import {
  detectProviderRateLimit,
  isProviderRateLimitFailure,
  providerRateLimitFailure,
} from "./provider-rate-limit.js";

const rateLimitMessage =
  '429: {"type":"rate_limit_error","message":"Rate limit exceeded. Please try again later."}';

function piErrorMessageLine(): string {
  return JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: rateLimitMessage,
    },
  });
}

describe("detectProviderRateLimit", () => {
  it("detects a pi JSONL transcript whose final message stopped on a 429", () => {
    const transcript = [
      '{"type":"turn_start"}',
      '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hi"}],"stopReason":"stop"}}',
      piErrorMessageLine(),
    ].join("\n");

    expect(detectProviderRateLimit(transcript)).toBe(rateLimitMessage);
  });

  it("detects a Claude envelope that reports is_error with a rate-limit result", () => {
    const envelope = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: true,
      result: "API Error: 429 rate_limit_error",
    });

    expect(detectProviderRateLimit(envelope)).toBe("API Error: 429 rate_limit_error");
  });

  it("detects a rate limit written to the raw error channel", () => {
    expect(detectProviderRateLimit("Error: 429 Too Many Requests", { rawErrorChannel: true })).toBe(
      "Error: 429 Too Many Requests",
    );
  });

  it("does not treat a legitimate answer that discusses rate limits as a provider error", () => {
    const answer = JSON.stringify({
      questionId: "ARCH-Q-003",
      proposedResolution:
        "Provider adapters surface HTTP 429 rate limits as transient failures and retry with backoff.",
      rationale: "The rate limit path is documented in the provider manifest.",
    });

    expect(detectProviderRateLimit(answer)).toBeUndefined();
  });

  it("does not fire without a rate-limit token even when the provider reports an error", () => {
    const line = JSON.stringify({
      type: "result",
      is_error: true,
      result: "API Error: model refused the request",
    });

    expect(detectProviderRateLimit(line)).toBeUndefined();
  });

  it("returns undefined for empty or missing text", () => {
    expect(detectProviderRateLimit(undefined)).toBeUndefined();
    expect(detectProviderRateLimit("")).toBeUndefined();
  });
});

describe("providerRateLimitFailure", () => {
  it("names the rate limit and marks the failure transient without changing the code", () => {
    const error = providerRateLimitFailure({
      stepId: "research-question",
      target: "pi",
      phase: "format",
      attempts: 2,
      detail: rateLimitMessage,
      model: "mock-model",
      sessionId: "session-1",
    });

    expect(error.failure.code).toBe("agent_provider_failed");
    expect(error.failure.message).toContain("rate limited by the provider");
    expect(error.failure.message).toContain("format phase");
    expect(error.failure.message).not.toContain("output validation");
    expect(error.failure.details).toMatchObject({
      phase: "format",
      rateLimited: true,
      attempts: 2,
      sessionId: "session-1",
    });
    expect(isProviderRateLimitFailure(error.failure)).toBe(true);
  });

  it("is not confused with ordinary provider or validation failures", () => {
    expect(isProviderRateLimitFailure({ code: "agent_provider_failed" })).toBe(false);
    expect(
      isProviderRateLimitFailure({ code: "agent_output_invalid", details: { rateLimited: true } }),
    ).toBe(false);
  });
});
