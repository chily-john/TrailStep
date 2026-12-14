import { resolveRunsRoot as resolveRunsRootCore } from "@trailstep/core";

import type { CliCommandContext } from "../../command-contract/command-contract.js";

export function resolveRunsRoot(context: Pick<CliCommandContext, "cwd" | "env">): string {
  return resolveRunsRootCore({ cwd: context.cwd, env: context.env });
}
