export const MCP_TOOL_JSON_SUPPORTED_SCHEMA_VERSION = "1.0.0";

export function validateStructural(obj: unknown): boolean {
  if (typeof obj !== "object" || obj === null) return false;
  const o = obj as Record<string, unknown>;
  if (o.schemaVersion !== MCP_TOOL_JSON_SUPPORTED_SCHEMA_VERSION) return false;
  if (typeof o.name !== "string" || !o.name.startsWith("trst_")) return false;
  if (typeof o.workflowRef !== "string") return false;
  if (typeof o.description !== "string") return false;
  if (typeof o.generatedBy !== "string") return false;
  return true;
}
