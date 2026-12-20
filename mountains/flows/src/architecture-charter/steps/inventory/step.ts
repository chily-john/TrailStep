import { rename } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  type ContinuationResult,
  Document,
  document,
  fail,
  projectDirectory,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";
import type {
  ArchitectureInventory,
  CoverageCell,
  DiscoveryStepInput,
  InventorySource,
  InventoryStepInput,
  ReconStepInput,
} from "../../shared/shared.js";
import {
  ARCHITECTURE_CHARTER_STATE_KEYS,
  buildInitialCoverage,
  renderCoverageMatrix,
} from "../../shared/shared.js";
import { loadInventory } from "./source.js";

export interface InventoryStepOptions extends Record<string, unknown> {
  readonly nextDiscover: (input: DiscoveryStepInput) => ContinuationResult;
  readonly nextRecon: (input: ReconStepInput) => ContinuationResult;
}

interface PersistedInventoryArtifact extends Record<string, unknown> {
  readonly identity: {
    readonly runId: string;
    readonly stepId: "inventory";
    readonly mode: "brownfield";
  };
  readonly inventory: ArchitectureInventory;
  readonly inventoryRef: string;
  readonly inventorySource: InventorySource;
  readonly inventoryDocument: Document;
  readonly coverage: readonly CoverageCell[];
  readonly coverageDocument: Document;
}

/**
 * Deterministic coverage denominator (contract §5.3).
 *
 * Brownfield runs get one unchecked cell per package, manifest group/rank,
 * forbidden peer, rule (including the delegated G7), durable artifact, doc
 * anchor and named source. Greenfield runs have no repository ledger and skip
 * the step. Brownfield runs fail closed with
 * `architecture_charter_inventory_unavailable` when the TrailStep script or
 * cache is missing or unreadable, or when the cached inventory carries an
 * unavailable manifest or empty analyzed roots: there is no generic fallback
 * ledger. Individual unavailable roots the inventory did enumerate still show
 * as `unchecked: source-unavailable`, never `out-of-scope`.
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

      // A resume replays the original step against the live project the run is
      // pointing at, which may have changed while the run was parked. Reuse the
      // durable artifact the live attempt recorded so replay reconstructs the
      // same inventory/coverage ledger and routes identically. A fresh run (or
      // a new attempt with no completed-step replay) still reads the project.
      if (state.isReplayingCompletedStep) {
        const persisted = await state.getPersisted<PersistedInventoryArtifact>(
          ARCHITECTURE_CHARTER_STATE_KEYS.inventoryArtifact,
        );
        if (persisted !== undefined && matchesCurrentAttempt(persisted)) {
          return options.nextRecon({
            mode: "brownfield",
            projectName: input.projectName,
            context: input.context,
            inventory: persisted.inventory,
            inventoryRef: persisted.inventoryRef,
            inventorySource: persisted.inventorySource,
            inventoryDocument: new Document(
              persisted.inventoryDocument.content,
              persisted.inventoryDocument.path,
            ),
            coverage: persisted.coverage,
            coverageDocument: new Document(
              persisted.coverageDocument.content,
              persisted.coverageDocument.path,
            ),
          });
        }
        if (persisted !== undefined) {
          return fail({
            code: "architecture_charter_inventory_unavailable",
            message:
              "The recorded architecture inventory is unavailable, so the resumed run cannot reconstruct the coverage ledger it originally reviewed. This run must be restarted from the beginning; the persisted inventory artifact belongs to another attempt.",
            details: {
              projectDirectory: projectDirectory(),
              diagnostics: [
                "The run's persisted inventory artifact belongs to another attempt; a resumed replay never re-reads the live project.",
                "Start a new run instead of resuming this one.",
              ],
            },
          });
        }
        // Absent artifact means the run was parked before the durable inventory
        // key existed. There is no recorded evidence to protect, so fall through
        // to a live scan once to keep the pre-upgrade run resumable; a present
        // but mismatched artifact still fails closed above.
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

      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.inventoryArtifact, {
        identity: { runId: state.id, stepId: "inventory", mode: "brownfield" },
        inventory,
        inventoryRef: ref,
        inventorySource: source,
        inventoryDocument,
        coverage: initialCells,
        coverageDocument,
      } satisfies PersistedInventoryArtifact);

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

  function matchesCurrentAttempt(persisted: PersistedInventoryArtifact): boolean {
    return (
      persisted.identity?.runId === state.id &&
      persisted.identity?.stepId === "inventory" &&
      persisted.identity?.mode === "brownfield"
    );
  }
}
