/** TrailStep's reviewed knip.jsonc exemptions. */
import type { KnipConfigReviewEntry } from "@mountains/arch";

export const COMMITTED_KNIP_REVIEW: readonly KnipConfigReviewEntry[] = [
  {
    workspace: ".",
    scope: "ignore",
    pattern: "**/dist/**",
    category: "generated-output",
    verdict: "keep",
    reason: "Build output is generated from src; a dead export inside dist is not source.",
  },
  {
    workspace: ".",
    scope: "ignore",
    pattern: "**/.turbo/**",
    category: "generated-output",
    verdict: "keep",
    reason: "Turbo cache output, regenerated on every build and never hand-edited.",
  },
  {
    workspace: ".",
    scope: "ignore",
    pattern: "**/.trailstep/**",
    category: "local-runtime",
    verdict: "keep",
    reason: "Local run artifacts and generated MCP tool JSON; they are outputs, not imports.",
  },
  {
    workspace: ".",
    scope: "ignore-dependencies",
    pattern: "add-mcp",
    category: "runtime-resolved",
    verdict: "keep",
    reason:
      "Resolved through createRequire at the CLI's add-mcp spawn; it is an intentional production dependency of @trailstep/mcp, not an unused import.",
  },
  {
    workspace: "engine/dashboard",
    scope: "project-exception",
    pattern: "src/server/events.ts",
    category: "dev-tooling",
    verdict: "keep",
    reason:
      "Vite dev-server event streaming, reachable only from vite.config.ts; not production runtime code and not a test fixture.",
  },
  {
    workspace: "engine/dashboard",
    scope: "project-exception",
    pattern: "src/server/vite-plugin.ts",
    category: "dev-tooling",
    verdict: "keep",
    reason:
      "Vite plugin loaded by vite.config.ts only; the Vite plugin is disabled for knip itself.",
  },
];
