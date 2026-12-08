import { rename } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  type ContinuationResult,
  Document,
  document,
  fail,
  projectDirectory,
  type StepFactory,
  step,
} from "@trailstep/authoring";

import type { DiscoveryStepInput } from "../discover/step.js";
import type { ReconStepInput } from "../recon/step.js";
import { loadInventory } from "./source.js";
import { buildInitialCoverage, renderCoverageMatrix } from "./types.js";

export interface InventoryStepInput extends Record<string, unknown> {
  readonly mode: "greenfield" | "brownfield";
  readonly projectName?: string;
  readonly context?: string;
}

export interface InventoryStepOptions extends Record<string, unknown> {
  readonly nextDiscover: (input: DiscoveryStepInput) => ContinuationResult;
  readonly nextRecon: (input: ReconStepInput) => ContinuationResult;
}

/**
 * Deterministic coverage denominator (contract §5.3).
 *
 * Brownfield runs get one unchecked cell per package, manifest group/rank,
 * forbidden peer, rule (including the delegated G7), durable artifact, doc
 * anchor and named source. Greenfield runs have no repository ledger and skip
 * the step. A project without the TrailStep script or cache gets a generic
 * fallback ledger: discovered workspace/package/source roots are real cells,
 * while the unavailable manifest and scorecard stay `unchecked:
 * source-unavailable`. The step fails closed only when an inventory artifact
 * exists but cannot be read; a missing optional source is a
 * `source-unavailable` cell, never `out-of-scope`.
 */
export function createInventoryStep(
  options: InventoryStepOptions,
): StepFactory<InventoryStepInput, InventoryStepInput> {
  return step({ id: "inventory" }).do(
    async (input: InventoryStepInput): Promise<ContinuationResult> => {
      if (input.mode === "greenfield") {
        return options.nextDiscover({
          mode: input.mode,
          projectName: input.projectName,
          context: input.context,
          blockingQuestions: [],
          followUpNumber: 0,
        });
      }

      const loaded = await loadInventory(projectDirectory());
      if (!loaded.ok) {
        return fail({
          code: "architecture_charter_inventory_unavailable",
          message:
            "The architecture inventory is unavailable, so the charter cannot build a coverage ledger. A brownfield run fails closed rather than degrading to no coverage.",
          details: {
            projectDirectory: projectDirectory(),
            diagnostics: loaded.diagnostics,
          },
        });
      }

      const { inventory, source, ref } = loaded.loaded;
      const initialCells = buildInitialCoverage(inventory, { inventoryRef: ref });

      // One artifact, not two: capture the JSON through `document(...)` so the
      // step owns the path, then rename it to the stable `inventory.json` name
      // the prompt and coverage matrix cite.
      const inventoryJson = `${JSON.stringify(inventory, null, 2)}\n`;
      const captured = await document(inventoryJson);
      const inventoryJsonPath = join(dirname(captured.path), "inventory.json");
      await rename(captured.path, inventoryJsonPath);
      const inventoryDocument = new Document(inventoryJson, inventoryJsonPath);
      const coverageDocument = await document(
        renderCoverageMatrix(initialCells, { inventoryPath: inventoryJsonPath }),
      );

      return options.nextRecon({
        mode: "brownfield",
        projectName: input.projectName,
        context: input.context,
        inventory,
        inventoryRef: ref,
        inventorySource: source,
        inventoryDocument,
        coverage: initialCells,
        coverageDocument,
      });
    },
  );
}
