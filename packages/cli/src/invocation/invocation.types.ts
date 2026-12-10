import type { Event, InteractiveProcessRunner, WorkingAgentProcessRunner } from "@trailstep/core";

import type {
  PackageCommandRunner,
  SkillsCliProcessRunner,
  SkillsCliResolver,
  TrailStepCliPrompts,
  TrailStepDeprecationEntry,
} from "../internal/command-contract/command-contract.js";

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
    }
  | undefined;

export interface TrailStepCliIo {
  writeLine: (line: string) => void;
  writeError: (line: string) => void;
}

export interface TrailStepMainOptions {
  argv?: readonly string[];
  cwd?: string;
  homeDir?: string;
  io?: Partial<TrailStepCliIo>;
  eventSink?: (event: Event) => void | Promise<void>;
  env?: Record<string, string | undefined>;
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
