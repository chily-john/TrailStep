// Real-surface smoke entry point. Runs the built trailtest surface harness plus
// the package-owned MCP and dashboard smoke tests. Unlike the other scripts/
// entries this one is intentionally NOT a pre-install utility: it requires a
// prior `pnpm build` and installed dependencies. It stays single-file and uses
// node: builtins only (dynamic import is an absolute file URL to built dist),
// so the scripts/ guard still applies without relative runtime imports.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const trailtestDist = join(root, "engine", "trailtest", "dist", "index.js");
const cliEntry = join(root, "engine", "cli", "dist", "index.js");
const coreDist = join(root, "engine", "core", "dist", "index.js");

interface TrailtestSurfaceModule {
  readonly runSurfaceSmoke: (options: { readonly cliEntry: string }) => Promise<{
    readonly checks: readonly string[];
    readonly runId: string;
    readonly waitRunId: string;
  }>;
}

function requireBuild(paths: readonly string[]): void {
  const missing = paths.filter((path) => !existsSync(path));
  if (missing.length > 0) {
    throw new Error(
      `smoke:surface requires a prior \`pnpm build\`; missing:\n${missing.join("\n")}`,
    );
  }
}

function runPackageTest(filter: string, file: string, label: string): void {
  const executable = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const result = spawnSync(executable, ["--filter", filter, "exec", "vitest", "run", file], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error !== undefined) {
    throw new Error(`smoke:surface ${label} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`smoke:surface ${label} failed with status ${String(result.status)}`);
  }
}

requireBuild([trailtestDist, cliEntry, coreDist]);
const trailtest = (await import(pathToFileURL(trailtestDist).href)) as TrailtestSurfaceModule;
const surface = await trailtest.runSurfaceSmoke({ cliEntry });
console.log(`[smoke:surface] trailtest CLI/workflow/core smoke ok (${surface.checks.join(", ")})`);
runPackageTest("@trailstep/mcp", "test/surface-smoke.test.ts", "MCP in-memory smoke");
console.log("[smoke:surface] MCP in-memory six-tool smoke ok");
runPackageTest("@trailstep/dashboard", "src/server/runs.test.ts", "dashboard generated-run smoke");
console.log("[smoke:surface] dashboard runtime-generated-run smoke ok");
console.log("[smoke:surface] all real-surface smokes passed");
