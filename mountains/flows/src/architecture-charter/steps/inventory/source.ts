import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ArchitectureInventory, InventorySource } from "../../shared/shared.js";
import { validateInventory } from "./inventory.js";

const execFileAsync = promisify(execFile);

/** Repo-local script the inventory step prefers when the target project has it. */
const INVENTORY_SCRIPT_PATH = "scripts/arch-inventory.ts";

/** Cached inventory written by `node scripts/arch-inventory.ts > ...`. */
export const INVENTORY_CACHE_PATH = ".trailstep/arch/architecture-inventory.json";

interface LoadedInventory extends Record<string, unknown> {
  readonly inventory: ArchitectureInventory;
  readonly source: InventorySource;
  /** Repo-relative citation for the manifest cell. */
  readonly ref: string;
}

export type InventoryLoadResult =
  | { readonly ok: true; readonly loaded: LoadedInventory }
  | { readonly ok: false; readonly diagnostics: readonly string[] };

/**
 * Loads the deterministic inventory from the target project.
 *
 * The published workflow cannot import `mountains/arch`, so the inventory must
 * arrive through a repo-local script or a cached JSON artifact. A missing
 * artifact, a script that fails, or an unreadable artifact all fail closed:
 * there is no reduced fallback ledger, matching the coverage contract.
 */
export async function loadInventory(projectDirectory: string): Promise<InventoryLoadResult> {
  const scriptPath = join(projectDirectory, INVENTORY_SCRIPT_PATH);
  if (existsSync(scriptPath)) {
    try {
      const { stdout } = await execFileAsync(process.execPath, [scriptPath], {
        cwd: projectDirectory,
        maxBuffer: 10 * 1024 * 1024,
        timeout: 60_000,
      });
      const parsed = parseInventory(stdout, INVENTORY_SCRIPT_PATH);
      if (parsed.ok) {
        return parsed;
      }
      return parsed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        diagnostics: [
          `failed to run ${INVENTORY_SCRIPT_PATH}: ${message}`,
          "The inventory step fails closed rather than degrading to no coverage.",
        ],
      };
    }
  }

  const cachePath = join(projectDirectory, INVENTORY_CACHE_PATH);
  if (existsSync(cachePath)) {
    const content = await readFile(cachePath, "utf8");
    return parseInventory(content, INVENTORY_CACHE_PATH);
  }

  return {
    ok: false,
    diagnostics: [
      `no architecture inventory artifact found: expected ${INVENTORY_SCRIPT_PATH} or ${INVENTORY_CACHE_PATH}`,
      "The inventory step fails closed rather than degrading to no coverage.",
    ],
  };
}

function parseInventory(content: string, ref: string): InventoryLoadResult {
  let value: unknown;
  try {
    value = JSON.parse(content) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, diagnostics: [`${ref} is not valid JSON: ${message}`] };
  }

  const validation = validateInventory(value);
  if (!validation.valid) {
    return {
      ok: false,
      diagnostics: validation.diagnostics.map((diagnostic) => `${ref}: ${diagnostic}`),
    };
  }

  return {
    ok: true,
    loaded: {
      inventory: value as ArchitectureInventory,
      source: ref === INVENTORY_SCRIPT_PATH ? "script" : "cache",
      ref,
    },
  };
}
