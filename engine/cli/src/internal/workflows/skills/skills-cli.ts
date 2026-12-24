import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import type {
  SkillsCliProcessOptions,
  SkillsCliProcessRunner,
  SkillsCliResolver,
  SkillsCliRunResult,
} from "../../command-contract/command-contract.js";
import type { TrailStepSkillInstallTarget } from "../../project/scope/scope.js";

export interface DistributeWorkflowSkillInput {
  readonly skillDirectory: string;
  readonly target: TrailStepSkillInstallTarget;
  readonly agentTargets: readonly string[];
  /** Project root the skills CLI runs in so registrations never depend on process cwd. */
  readonly cwd: string;
  readonly resolver?: SkillsCliResolver;
  readonly runner?: SkillsCliProcessRunner;
}

export async function distributeWorkflowSkill(input: DistributeWorkflowSkillInput): Promise<void> {
  if (input.agentTargets.length === 0) {
    throw new Error("distributeWorkflowSkill requires at least one agent target.");
  }
  if (input.agentTargets.some((agentTarget) => agentTarget.trim().length === 0)) {
    throw new Error("distributeWorkflowSkill requires non-empty agent targets.");
  }
  const resolver = input.resolver ?? resolveInstalledSkillsCliPath;
  const runner = input.runner ?? spawnSkillsCliProcess;
  const cliPath = await resolveSkillsCliPath(resolver);
  const args = [
    cliPath,
    "add",
    input.skillDirectory,
    ...input.agentTargets.flatMap((agentTarget) => ["--agent", agentTarget]),
    "-y",
    ...(input.target === "user" ? ["-g"] : []),
  ];

  const result = await runner(process.execPath, args, { cwd: input.cwd });
  if (result.exitCode !== 0) {
    throw new Error(`skills CLI exited with code ${result.exitCode}.`);
  }
}

async function resolveInstalledSkillsCliPath(): Promise<string> {
  const require = createRequire(import.meta.url);
  const packageJsonPath = require.resolve("skills/package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as {
    readonly bin?: string | Record<string, string>;
  };
  const bin = typeof packageJson.bin === "string" ? packageJson.bin : packageJson.bin?.skills;

  if (bin === undefined) {
    throw new Error("skills package does not declare a skills bin.");
  }

  return join(dirname(packageJsonPath), bin);
}

async function resolveSkillsCliPath(resolver: SkillsCliResolver): Promise<string> {
  try {
    return await resolver();
  } catch {
    throw new Error("Could not resolve skills CLI.");
  }
}

async function spawnSkillsCliProcess(
  command: string,
  args: readonly string[],
  options?: SkillsCliProcessOptions,
): Promise<SkillsCliRunResult> {
  if (options === undefined) {
    throw new Error("skills CLI spawn requires an explicit cwd.");
  }
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: "ignore",
      windowsHide: true,
      cwd: options.cwd,
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ exitCode: code ?? 1 }));
  });
}
