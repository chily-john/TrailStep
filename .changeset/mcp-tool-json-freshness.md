---
"@trailstep/core": minor
"@trailstep/cli": patch
---

Generated `.trailstep/mcp/*.json` tool files are refreshed instead of hand-maintained: the MCP server
regenerates stale workflow tool JSONs at startup (stderr only, non-fatal, disable with
`TRAILSTEP_MCP_STARTUP_REFRESH=0`), and `trailstep update --workflows --check` reports missing,
hash-mismatched, orphaned, or unsupported-version tool files and exits non-zero. Refresh now prunes
orphaned `trst_*.json` files that carry the TrailStep ownership marker (`generatedBy: "trailstep"`;
foreign files are left untouched), so the `--check` seeded proof fails before regeneration and passes
after it without manual cleanup. `trailstep mcp` also resolves the project root through the shared
scope resolver before startup refresh, so launching from a nested directory no longer creates or reads
a second `.trailstep/` tree. `schemaVersion` is pinned to the single supported value
(`MCP_TOOL_JSON_SUPPORTED_SCHEMA_VERSION`, exported from core) instead of accepting any string.
