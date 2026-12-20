/**
 * Retry policy for transient working-agent spawn failures (process-level
 * deaths such as Windows `STATUS_DLL_INIT_FAILED`, resource-exhausted spawn
 * errors). Backoff delays grow exponentially with jitter so retry bursts do
 * not re-create the spawn storms that trigger the underlying OS failures.
 *
 * The untrusted configuration input shape is a rank-0 contract
 * (`contracts/agents/trailstep-config.types.ts`); the resolved policy and its
 * validation stay here with the provider band.
 */
import type {
  PolicyTierBag,
  SpawnRetryPolicyInput,
} from "../../../contracts/agents/agents.types.js";

export interface SpawnRetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly factor: number;
  readonly maxDelayMs: number;
}

/**
 * The spawn retry policy's three configuration tiers, step winning.
 * `SpawnRetryPolicyInput` is the untrusted payload the bag carries.
 *
 * Retry-layer arithmetic: the inner spawn retry loop runs only on a step's
 * first attempt; later automatic step-retry rounds dispatch each target once.
 * A transient failure is therefore dispatched at most
 * `spawnRetry.maxAttempts + (retry.maxAttempts - 1)` times per target
 * (defaults: 4 + (2 - 1) = 5), not `spawnRetry.maxAttempts *
 * retry.maxAttempts` (8).
 */
export type ResolveSpawnRetryPolicyOptions = PolicyTierBag<SpawnRetryPolicyInput>;

export const BUILT_IN_SPAWN_RETRY_POLICY: SpawnRetryPolicy = {
  maxAttempts: 4,
  baseDelayMs: 2_000,
  factor: 3,
  maxDelayMs: 60_000,
};

export function checkSpawnRetryMaxAttemptsValue(
  value: unknown,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  return checkSpawnRetryField(
    value,
    "maxAttempts",
    (fieldValue) => Number.isInteger(fieldValue) && fieldValue >= 1,
    "must be an integer greater than or equal to 1",
  );
}

export function checkSpawnRetryBaseDelayMsValue(
  value: unknown,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  return checkSpawnRetryField(
    value,
    "baseDelayMs",
    (fieldValue) => Number.isFinite(fieldValue) && fieldValue >= 0,
    "must be a non-negative finite number",
  );
}

export function checkSpawnRetryFactorValue(
  value: unknown,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  return checkSpawnRetryField(
    value,
    "factor",
    (fieldValue) => Number.isFinite(fieldValue) && fieldValue >= 1,
    "must be a finite number greater than or equal to 1",
  );
}

export function checkSpawnRetryMaxDelayMsValue(
  value: unknown,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  return checkSpawnRetryField(
    value,
    "maxDelayMs",
    (fieldValue) => Number.isFinite(fieldValue) && fieldValue >= 0,
    "must be a non-negative finite number",
  );
}

export function resolveSpawnRetryPolicy(
  options: ResolveSpawnRetryPolicyOptions = {},
): SpawnRetryPolicy {
  return validateSpawnRetryPolicy({
    maxAttempts: firstConfiguredField("maxAttempts", options),
    baseDelayMs: firstConfiguredField("baseDelayMs", options),
    factor: firstConfiguredField("factor", options),
    maxDelayMs: firstConfiguredField("maxDelayMs", options),
  });
}

export function validateSpawnRetryPolicy(input: SpawnRetryPolicyInput): SpawnRetryPolicy {
  const maxAttempts = checkSpawnRetryMaxAttemptsValue(
    input.maxAttempts ?? BUILT_IN_SPAWN_RETRY_POLICY.maxAttempts,
  );
  if (!maxAttempts.ok) {
    throw new TypeError(maxAttempts.error);
  }
  const baseDelayMs = checkSpawnRetryBaseDelayMsValue(
    input.baseDelayMs ?? BUILT_IN_SPAWN_RETRY_POLICY.baseDelayMs,
  );
  if (!baseDelayMs.ok) {
    throw new TypeError(baseDelayMs.error);
  }
  const factor = checkSpawnRetryFactorValue(input.factor ?? BUILT_IN_SPAWN_RETRY_POLICY.factor);
  if (!factor.ok) {
    throw new TypeError(factor.error);
  }
  const maxDelayMs = checkSpawnRetryMaxDelayMsValue(
    input.maxDelayMs ?? BUILT_IN_SPAWN_RETRY_POLICY.maxDelayMs,
  );
  if (!maxDelayMs.ok) {
    throw new TypeError(maxDelayMs.error);
  }

  return {
    maxAttempts: maxAttempts.value,
    baseDelayMs: baseDelayMs.value,
    factor: factor.value,
    maxDelayMs: maxDelayMs.value,
  };
}

/**
 * Backoff delay before retry `retryIndex` (1-based): equal jitter over
 * `min(maxDelayMs, baseDelayMs * factor^(retryIndex - 1))`, so every wait is
 * at least half the nominal delay (spacing retries apart) and at most the cap.
 */
export function spawnRetryDelayMs(
  policy: SpawnRetryPolicy,
  retryIndex: number,
  random: () => number = Math.random,
): number {
  const exponent = Math.max(0, retryIndex - 1);
  const nominal = Math.min(policy.maxDelayMs, policy.baseDelayMs * policy.factor ** exponent);
  return Math.round(nominal / 2 + random() * (nominal / 2));
}

export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted === true) {
    return;
  }
  await new Promise<void>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function checkSpawnRetryField(
  value: unknown,
  field: keyof SpawnRetryPolicyInput,
  isValid: (fieldValue: number) => boolean,
  rule: string,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (typeof value !== "number" || !isValid(value)) {
    return { ok: false, error: `spawnRetry.${field} ${rule}.` };
  }

  return { ok: true, value };
}

function firstConfiguredField(
  field: keyof SpawnRetryPolicyInput,
  options: ResolveSpawnRetryPolicyOptions,
): unknown {
  for (const policy of [options.step, options.workflow, options.global]) {
    const value = policy?.[field];
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}
