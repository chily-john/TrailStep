import type {
  authoring,
  InteractiveProcessRunner,
  WorkingAgentProcessRunner,
} from "@trailstep/core";

import type {
  PackageCommandRunner,
  SkillsCliProcessRunner,
  SkillsCliResolver,
  TrailStepCliIo,
  TrailStepCliPrompts,
  TrailStepDeprecationEntry,
} from "../internal/command-contract/command-contract.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

// Canonical definition is `command-contract.ts` (rank 0); this module keeps the
// historical export path for `invocation.ts`, `api/invocation.ts` and `index.ts`.
export type { TrailStepCliIo };

/**
 * The ambient process shape this package reads, declared locally so the file
 * typechecks without `@types/node`'s global `process`. Modules that read an
 * ambient value declare `const process` against this one shape.
 */
export type AmbientProcess =
  | {
      argv: string[];
      exitCode?: number;
      cwd: () => string;
      env?: Record<string, string | undefined>;
      stdin?: { readonly isTTY?: boolean };
      stdout?: { readonly isTTY?: boolean } | undefined;
    }
  | undefined;

export interface TrailStepMainOptions {
  argv?: readonly string[];
  cwd?: string;
  homeDir?: string;
  io?: Partial<TrailStepCliIo>;
  eventSink?: (event: Event) => void | Promise<void>;
  env?: Record<string, string | undefined>;
  /** Injectable stdin capability used only to decide whether terminal prompts are available. */
  stdin?: { readonly isTTY?: boolean };
  signal?: AbortSignal;
  processRunner?: InteractiveProcessRunner;
  agentSessionTerminalRunner?: InteractiveProcessRunner;
  workingAgentProcessRunner?: WorkingAgentProcessRunner;
  skillsCliResolver?: SkillsCliResolver;
  skillsCliProcessRunner?: SkillsCliProcessRunner;
  runNameClock?: () => Date;
  runNameRandomSuffix?: () => string;
  prompts?: TrailStepCliPrompts;
  packageCommandRunner?: PackageCommandRunner;
  deprecationManifest?: readonly TrailStepDeprecationEntry[];
}
