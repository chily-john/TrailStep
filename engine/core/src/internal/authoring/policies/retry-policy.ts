import type { PolicyTierBag, RetryPolicyInput } from "../../../contracts/agents/agents.types.js";

/**
 * Which failures a retry policy may retry. Declared with the policy (not the
 * replay helpers that consume it) so the policy never reads back upward.
 */
export type RetryOnMode = "transient" | "always";

/**
 * Resolved automatic retry policy for one tier of configuration.
 */
export interface RetryPolicy {
  readonly maxAttempts: number;
  /**
   * Which failures may be retried. `transient` (default) retries only the
   * canonical transient failure codes; `always` retries every failure.
   */
  readonly retryOn: RetryOnMode;
}

/**
 * The retry policy's three configuration tiers: one bag per policy, the step
 * tier winning. `RetryPolicyInput` is the untrusted payload the bag carries.
 */
export type ResolveRetryPolicyOptions = PolicyTierBag<RetryPolicyInput>;

/**
 * Built-in default applied when no tier configures `maxAttempts`: a failed
 * step attempt is retried once (two attempts total). Configure
 * `settings.retry.maxAttempts` (global), `Workflow.retry` / per-workflow
 * settings (workflow), or `step({ ..., retry })` (step) to change it; set
 * `maxAttempts: 1` to restore single-attempt behavior.
 *
 * `retryOn` defaults to `transient`: only transient failures (timeouts,
 * provider unavailability/failure/spawn errors) are retried. Deterministic
 * failures (schema violations, invalid continuations, exhausted agent
 * targets, ...) fail on the first attempt. Set `retryOn: "always"` to opt
 * into retrying every failure.
 *
 * Automatic step retry composes with the per-target working-agent spawn
 * retry loop without multiplying it: the inner spawn loop runs only on the
 * step's first attempt, and later step attempts dispatch each target once.
 * A transient target is dispatched at most
 * `spawnRetry.maxAttempts + (retry.maxAttempts - 1)` times per target
 * (defaults: 4 + (2 - 1) = 5).
 */
const BUILT_IN_RETRY_POLICY: RetryPolicy = { maxAttempts: 2, retryOn: "transient" };

/**
 * Resolves the effective retry policy for a step attempt loop.
 *
 * Precedence is step > workflow > global (`settings.retry`), falling back to
 * the built-in default of `maxAttempts: 2` and `retryOn: "transient"`. Each
 * field is resolved independently: the first tier that configures
 * `maxAttempts` wins, and the first tier that configures `retryOn` wins.
 *
 * The runtime uses the resolved policy to drive durable automatic step
 * retries: a failed attempt is retried only when its failure is retryable
 * under the resolved `retryOn` mode AND attempts remain. Retried attempts
 * emit `step.attemptFailed` (attempt number, failure, and resolved
 * `maxAttempts`); the terminal `step.failed` event is emitted exactly once.
 * Prior attempts are recounted from the persisted event trail on
 * resume/retry, so a crash mid-retry never loses (or grants extra) attempts.
 */
export function resolveRetryPolicy(options: ResolveRetryPolicyOptions): RetryPolicy {
  const tiers = [options.step, options.workflow, options.global];
  const configuredMaxAttempts = tiers.find((policy) => policy?.maxAttempts !== undefined);
  const configuredRetryOn = tiers.find((policy) => policy?.retryOn !== undefined);

  return validateRetryPolicy({
    maxAttempts: configuredMaxAttempts?.maxAttempts ?? BUILT_IN_RETRY_POLICY.maxAttempts,
    retryOn: configuredRetryOn?.retryOn ?? BUILT_IN_RETRY_POLICY.retryOn,
  });
}

export function validateRetryPolicy(input: RetryPolicyInput): RetryPolicy {
  const maxAttempts = checkRetryMaxAttemptsValue(
    input.maxAttempts ?? BUILT_IN_RETRY_POLICY.maxAttempts,
  );
  if (!maxAttempts.ok) {
    throw new TypeError(maxAttempts.error);
  }

  const retryOn = checkRetryOnValue(input.retryOn ?? BUILT_IN_RETRY_POLICY.retryOn);
  if (!retryOn.ok) {
    throw new TypeError(retryOn.error);
  }

  return { maxAttempts: maxAttempts.value, retryOn: retryOn.value };
}

export function checkRetryMaxAttemptsValue(
  value: unknown,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return {
      ok: false,
      error: "retry.maxAttempts must be an integer greater than or equal to 1.",
    };
  }

  return { ok: true, value };
}

export function checkRetryOnValue(
  value: unknown,
):
  | { readonly ok: true; readonly value: RetryOnMode }
  | { readonly ok: false; readonly error: string } {
  if (value !== "transient" && value !== "always") {
    return {
      ok: false,
      error: 'retry.retryOn must be either "transient" or "always".',
    };
  }

  return { ok: true, value };
}
