import { describe, expect, it } from "vitest";

import { parseTrailStepConfigInput } from "./trailstep-config-input.js";

describe("parseTrailStepConfigInput", () => {
  it("parses raw config input into runtime-ready agent mappings", () => {
    const config = parseTrailStepConfigInput({
      version: 1,
      customProviders: { local: { binary: "local-agent" } },
      agents: {
        base: [{ provider: "local", model: "fast" }],
        small: [{ ref: "base" }],
      },
    });

    expect(config).toEqual({
      version: 1,
      customProviders: { local: { binary: "local-agent" } },
      agents: {
        base: [{ provider: "local", model: "fast" }],
        small: [{ provider: "local", model: "fast" }],
      },
    });
  });

  it("returns already parsed config without behavioral change", () => {
    const parsed = parseTrailStepConfigInput({
      version: 1,
      customProviders: { local: { binary: "local-agent" } },
      agents: {
        base: [{ provider: "local", model: "fast" }],
        small: [{ ref: "base" }],
      },
    });

    expect(parseTrailStepConfigInput(parsed)).toBe(parsed);
  });

  it("accepts flattened config with providers and array-based agent mappings", () => {
    const flattened = {
      version: 1,
      customProviders: { local: { binary: "local-agent" } },
      agents: { small: [{ provider: "local", model: "fast" }] },
      settings: { timeout: 30_000 },
      workflows: {
        review: {
          agents: { reviewer: [{ provider: "local", model: "careful" }] },
          settings: { timeout: 10_000 },
        },
      },
    } as const;

    expect(parseTrailStepConfigInput(flattened)).toBe(flattened);
  });

  it("rejects flattened config with invalid timeout, stallTimeout, retry, or spawnRetry values", () => {
    const base = {
      version: 1,
      customProviders: { local: { binary: "local-agent" } },
      agents: { small: [{ provider: "local" }] },
    };
    const cases: readonly [
      (settings: Record<string, unknown>) => Record<string, unknown>,
      string,
    ][] = [
      [
        (settings) => ({ ...settings, timeout: 0 }),
        "timeout must be an integer number of milliseconds greater than or equal to 1.",
      ],
      [
        (settings) => ({ ...settings, stallTimeout: -1 }),
        "stallTimeout must be an integer number of milliseconds greater than or equal to 1.",
      ],
      [
        (settings) => ({ ...settings, retry: { maxAttempts: 0 } }),
        "retry.maxAttempts must be an integer greater than or equal to 1.",
      ],
      [
        (settings) => ({ ...settings, spawnRetry: { factor: 0.5 } }),
        "spawnRetry.factor must be a finite number greater than or equal to 1.",
      ],
    ];

    for (const [mutateSettings, suffix] of cases) {
      expectDiagnostics(
        () => parseTrailStepConfigInput({ ...base, settings: mutateSettings({ timeout: 30_000 }) }),
        [`settings.${suffix}`],
      );
      expectDiagnostics(
        () =>
          parseTrailStepConfigInput({
            ...base,
            workflows: { review: { settings: mutateSettings({ timeout: 30_000 }) } },
          }),
        [`workflows.review.settings.${suffix}`],
      );
    }
  });
});

function expectDiagnostics(run: () => unknown, diagnostics: readonly string[]): void {
  try {
    run();
    throw new Error(`Expected config rejection with diagnostics: ${diagnostics.join(", ")}.`);
  } catch (error) {
    const failure = (error as { readonly failure?: { readonly details?: unknown } }).failure;
    const details = failure?.details as { readonly diagnostics?: readonly string[] } | undefined;
    expect(details?.diagnostics).toEqual(diagnostics);
  }
}
