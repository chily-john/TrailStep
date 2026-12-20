/**
 * The independent config sections the config owner composes: settings, storage,
 * and MCP. Each parser validates one top-level key and appends to the shared
 * diagnostics array, so the owner keeps a single failure report.
 */
export { parseMcpConfig } from "./mcp-config.js";
export { parseSettings } from "./settings.js";
export { parseStorageConfig } from "./storage-config.js";
