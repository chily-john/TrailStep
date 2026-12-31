# ARCH-005: Extension seams stay above core

> Status: accepted decision record

> Acceptance: accepted at human checkpoint architecture-checkpoint.
> Acceptance notes (provenance only): Accepted after the quality-review revision: provider compatibility is single-homed, the consumer-packages non-goal is restored, guarantee 2 names the review-enforced/outside-analyzed-roots limit, and resolved questions are compact.

- Origin: architect-derived

## Decision

Core has no extension registry. CLI commands register in the CLI command registry and the MCP server exposes seven static `trst_*` tools in its server table as thin wrappers over the CLI machine contract (including `trst_list_runs`, a thin wrapper over `trailstep ps --json`); there are no per-workflow generated tools or JSON artifacts. Workflow packages advertise workflows in their package manifest and register selections in scope config; workflows are discoverable via CLI/MCP discovery; content workflows use the package-local workflow.ts convention. Core's own surface is one package entry with internal capability folders and front doors; adding content or a surface edits the owning package, never core.

## Rationale

The registries are explicit in source, and core has no workspace dependencies while the extension packages depend on core or authoring. The 'without changing core' property follows from dependency direction and registry placement, not from a separate compatibility promise. Command and static MCP tool registration is an internal source registry, not a third-party runtime plugin API.

## Rejected alternatives

### Add a runtime plugin or extension registry to core.

It would pull surface policy into the low-level runtime and make every extension a core compatibility decision.

### Discover CLI commands dynamically from installed packages.

The current surface is a source registry, not a third-party plugin API; dynamic discovery would widen the trust and versioning problem.

### Generate or hand-maintain per-workflow MCP tools in the server.

The delivered contract keeps one CLI-owned machine contract behind seven static MCP tools: workflows are discoverable dynamically via CLI/MCP discovery, and startup only prunes legacy TrailStep-owned tool JSON instead of generating per-workflow tools.

## Implementation consequences

- Adding a CLI command or static MCP tool edits its owning package and registry entry; core stays untouched.
- Adding a workflow edits the package manifest/config; it needs no MCP surface edit because the seven static tools discover workflows dynamically (startup only prunes legacy TrailStep-owned tool JSON).
- Content packages keep workflow.ts as their front door and share only concepts used by a second workflow.

## Migration consequences

- Moving a registry into core would be a deliberate architecture change, not an extension.
- Retiring legacy generated MCP tool JSON leaves no per-workflow dispatch state: `trailstep mcp` startup prunes only TrailStep-owned `trst_*.json` files and leaves foreign files untouched.

## Evidence

- engine/cli/src/internal/command-contract/command-catalog.ts — explicit command registry and flags
- engine/mcp/src/server.ts and engine/mcp/src/tools/tool_definitions.ts — seven static tools table over the CLI machine contract (including `trst_list_runs`, a thin wrapper over `trailstep ps --json`)
- engine/mcp/src/server.ts — thin spawn-and-forward wrapper, no per-workflow dispatch
- mountain/flows/package.json and mountain/flows/src/index.ts — content workflow manifest and exports
- mountain/sub-agents/package.json and mountain/sub-agents/src/index.ts — second content package
- engine/core/package.json — no workspace dependencies
- viking://resources/trailstep/docs/architecture/codebase-architecture.md#§7.2 — open-set registries and extension recipes

## Related guarantees

- Every local surface observes one run through core: the CLI, MCP server and dashboard derive status from the core run-state classifier or its summaries. Routing evidence-level queries through the shared evidence read lane rather than a surface-private reader is the target contract; that routing rule is review-enforced today and outside the analyzed roots (ARCH-006).

## Rule references

- S-5
- S-6
- V-6
