import { resolve } from "node:path";

import { currentRunContext } from "../../run-store/run-context/run-context.js";

/**
 * Absolute path of the project the current run targets.
 *
 * Resolution matches run initialization (`projectCwd ?? cwd ?? process.cwd()`),
 * so a workflow sees the same root the runtime resolved for the run. Artifacts
 * written through `document`/`state` stay under the run directory; this handle
 * is the only supported way to name the project root, which keeps a workflow
 * from deriving it from an artifact path (that path depends on `runsRoot` and
 * on where the operator put the run, not on the project).
 */
export function projectDirectory(): string {
  const runContext = currentRunContext();
  return resolve(runContext.projectCwd ?? runContext.cwd ?? process.cwd());
}
