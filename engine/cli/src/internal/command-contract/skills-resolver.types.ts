/**
 * Process seams for the `skills` CLI.
 *
 * These live in the command contract (rank 0) because `CliCommandContext`
 * exposes them as injection points; `workflows/skills/skills-cli.ts` imports
 * them from here.
 */
export type SkillsCliResolver = () => Promise<string>;

export interface SkillsCliRunResult {
  readonly exitCode: number;
}

export interface SkillsCliProcessOptions {
  readonly cwd: string;
}

export type SkillsCliProcessRunner = (
  command: string,
  args: readonly string[],
  options?: SkillsCliProcessOptions,
) => Promise<SkillsCliRunResult>;
