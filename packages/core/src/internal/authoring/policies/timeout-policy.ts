import type { PolicyTierBag, TimeoutPolicyInput } from "../../../contracts/agents/agents.types.js";

export interface TimeoutPolicy {
  readonly timeoutMs?: number;
}

/**
 * The timeout policy's three configuration tiers, step winning. `TimeoutPolicyInput`
 * is the untrusted payload (milliseconds) the bag carries.
 */
export type ResolveTimeoutPolicyOptions = PolicyTierBag<TimeoutPolicyInput>;

const BUILT_IN_TIMEOUT_POLICY: TimeoutPolicy = {};

export function resolveTimeoutPolicy(options: ResolveTimeoutPolicyOptions): TimeoutPolicy {
  const configured = firstConfiguredPolicy(options.step, options.workflow, options.global);
  return configured !== undefined ? validateTimeoutPolicy(configured) : BUILT_IN_TIMEOUT_POLICY;
}

export function checkTimeoutPolicyValue(
  value: unknown,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  return checkMillisecondPolicyValue(value, "timeout");
}

export function checkStallTimeoutPolicyValue(
  value: unknown,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  return checkMillisecondPolicyValue(value, "stallTimeout");
}

export interface StallPolicy {
  readonly stallTimeoutMs?: number;
}

/**
 * Resolves the opt-in stall timeout with step > workflow > global precedence.
 * There is deliberately no built-in default: an unconfigured stall timeout
 * stays absent so stall detection is off unless an operator asks for it.
 */
export function resolveStallPolicy(options: {
  readonly global?: unknown;
  readonly workflow?: unknown;
  readonly step?: unknown;
}): StallPolicy {
  const configured = firstConfiguredPolicy(options.step, options.workflow, options.global);
  if (configured === undefined) {
    return {};
  }

  const check = checkStallTimeoutPolicyValue(configured);
  if (!check.ok) {
    throw new TypeError(check.error);
  }

  return { stallTimeoutMs: check.value };
}

export function validateTimeoutPolicy(input: unknown): TimeoutPolicy {
  const check = checkTimeoutPolicyValue(input);
  if (!check.ok) {
    throw new TypeError(check.error);
  }

  return { timeoutMs: check.value };
}

function checkMillisecondPolicyValue(
  value: unknown,
  name: "timeout" | "stallTimeout",
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return {
      ok: false,
      error: `${name} must be an integer number of milliseconds greater than or equal to 1.`,
    };
  }

  return { ok: true, value };
}

function firstConfiguredPolicy(...policies: readonly unknown[]): unknown | undefined {
  return policies.find((policy) => policy !== undefined);
}
