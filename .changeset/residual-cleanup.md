---
"@trailstep/core": minor
"@trailstep/cli": patch
"@trailstep/mcp": minor
---

Residual cleanup for the CLI/MCP contract and workflow discovery:

- Runtime `Schema` values must carry a plain-object `jsonSchema`: `defineWorkflow` rejects malformed input/inputShape schemas, and CLI/MCP machine consumption (`run`, `workflows list`, `workflows describe`) fails closed with stable `invalid_workflow_schema` instead of emitting `inputSchema: null`; CLI `input-template` fails closed with the same clear invalid-input-schema message (no machine JSON mode). Valid custom schemas that include `jsonSchema` keep working and `inputSchema` is always an object when `hasInputs: true`.
- Catalog discovery tests cover local > project precedence, project namespace shadowing of global namespaces, reserved `project`/`global` layers, and skipping unresolved registered entries; unknown-ref suggestions now exclude entries whose targets fail resolution.
- `@trailstep/mcp` exports its shared CLI-entry resolver (`resolveCliEntry`, `TRAILSTEP_CLI_ENTRY_ENV`), and `@trailstep/cli` uses it for background continue, removing the duplicate detector and the explicit-path normalization divergence; legacy `--resume` (including `--resume=value`) is rejected with no value and selects machine JSON mode regardless of `--json` order.
- Documentation and pending release notes reflect the retired per-workflow MCP tool JSON generation, the watch normal `2`/`3` exit mapping to `structuredContent`, and the sandbox fixture uses the current authoring API.
