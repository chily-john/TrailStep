import type { WorkingAgentProcessRequest, WorkingAgentProcessRunner } from "@trailstep/core";

import { type FakeOutputRouteInput, fakeOutputFileHandler } from "./fake-output-file-handler.js";

/** Options for a reusable stub-provider TrailStep config. */
export interface StubProviderConfigOptions {
  /** Provider id recorded under `customProviders`; defaults to `stub`. */
  readonly provider?: string;
  /** Agent mapping key; defaults to `default`. */
  readonly agent?: string;
  /** Provider binary; defaults to `trailstep-stub-agent`. */
  readonly binary?: string;
  /** Provider argv templates (for example with `{{outputFile}}`). */
  readonly args?: readonly string[];
  /** Provider environment overrides. */
  readonly env?: Readonly<Record<string, string>>;
}

/** Minimal TrailStep config whose single provider is a test stub. */
export interface StubProviderConfig {
  readonly version: 1;
  readonly customProviders: Readonly<
    Record<
      string,
      {
        readonly binary: string;
        readonly args?: readonly string[];
        readonly env?: Readonly<Record<string, string>>;
      }
    >
  >;
  readonly agents: Readonly<Record<string, readonly { readonly provider: string }[]>>;
}

/**
 * Build a minimal TrailStep config that routes the default agent mapping to
 * one stub provider. Callers may override the binary/argv to point at a local
 * fixture script for spawned CLI tests.
 */
export function stubProviderConfig(options: StubProviderConfigOptions = {}): StubProviderConfig {
  const provider = options.provider ?? "stub";
  const agent = options.agent ?? "default";
  return {
    version: 1,
    customProviders: {
      [provider]: {
        binary: options.binary ?? "trailstep-stub-agent",
        ...(options.args === undefined ? {} : { args: [...options.args] }),
        ...(options.env === undefined ? {} : { env: { ...options.env } }),
      },
    },
    agents: {
      [agent]: [{ provider }],
    },
  };
}

/** Options for {@link createStubAgentRunner}. */
export interface StubAgentRunnerOptions {
  /** Called for every matched request before its canned route is applied. */
  readonly onRequest?: (request: WorkingAgentProcessRequest) => void;
}

/**
 * Build a reusable canned working-agent process runner from routes keyed by
 * `outputFile` substring. This is the shared helper behind
 * `runWorkflowWithStubs`; callers that drive `runWorkflow` directly can pass
 * the returned runner to `workingAgentProcessRunner`.
 */
export function createStubAgentRunner(
  routes: Readonly<Record<string, FakeOutputRouteInput>>,
  options: StubAgentRunnerOptions = {},
): WorkingAgentProcessRunner {
  const handler = fakeOutputFileHandler(routes);
  return async (request) => {
    options.onRequest?.(request);
    return await handler(request);
  };
}
