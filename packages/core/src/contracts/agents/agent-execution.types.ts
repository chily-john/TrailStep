/**
 * Opt-in lean execution context for an agent step or workflow agent role.
 *
 * The block is entirely optional: when it is omitted the provider keeps its
 * current behavior (no hygiene flags are rendered). When it is present, any
 * field that is not specified falls back to the lean default owned by the
 * execution policy in `runtime/execution/agent-execution.ts`.
 */
export interface AgentExecutionConfig {
  /** Tools the agent may use. `'*'` (default) means every tool. */
  readonly tools?: "*" | readonly string[];
  /** Skills to load. Default `[]` (no skills). */
  readonly skills?: readonly string[];
  /** Whether MCP servers may connect. Default `false`. */
  readonly mcp?: boolean;
  /** Extensions to enable. Default `[]` (no extensions). */
  readonly extensions?: readonly string[];
  /**
   * Context-file loading: `true` (default) loads the context files,
   * `'project-only'` restricts to the project for providers that offer a
   * dedicated project-only flag, `false` disables loading.
   *
   * Note: provider CLIs without a dedicated project-only flag (including
   * `pi --no-context-files`, which disables AGENTS.md/CLAUDE.md discovery
   * entirely) collapse `'project-only'` to full disable when rendering
   * hygiene args. This is conservative and intentional for lean delegates.
   */
  readonly contextFiles?: boolean | "project-only";
}

/** An {@link AgentExecutionConfig} with every field resolved to its value. */
export interface ResolvedAgentExecutionConfig {
  readonly tools: "*" | readonly string[];
  readonly skills: readonly string[];
  readonly mcp: boolean;
  readonly extensions: readonly string[];
  readonly contextFiles: boolean | "project-only";
}
