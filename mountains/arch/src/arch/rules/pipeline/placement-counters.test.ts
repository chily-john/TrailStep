import type { ArchManifest } from "@mountains/policy";
import { describe, expect, it } from "vitest";
import { buildFixtureGraph } from "../../engine/engine.js";
import { FIXTURE_MANIFEST } from "../shared/shared.js";
import { measurePlacement } from "./placement-counters.js";

/**
 * The fixture pins both halves of each counter: which folders count as doors
 * (V-6b's set, so exempt and door-less folders are excluded) and which are
 * single-file folders (shape only, exemptions do not apply). `bare` has one
 * production file and no door; `typed-family` is a declared `.types.ts` family;
 * `empty` has a door that exports nothing. All three must be classified.
 */
const FILES = {
  "src/json/json.ts": "export const json = 1;\n",
  "src/contracts/contracts.ts": "export const contracts = 1;\n",
  "src/contracts/owner/owner.ts":
    'export interface Owner {\n  readonly id: string;\n}\n\nexport function createOwner(): Owner {\n  return { id: "1" };\n}\n',
  "src/contracts/owner/private.ts": "export const privateValue = 1;\n",
  "src/contracts/empty/empty.ts": "// placeholder door\nexport {};\n",
  "src/contracts/typed-family/typed-family.types.ts": "export type Types = { id: string };\n",
  "src/authoring/authoring.ts": "export const authoring = 1;\n",
  "src/authoring/consumer.ts":
    'import { createOwner } from "../contracts/owner/owner.js";\nexport const consumer = createOwner();\n',
  "src/authoring/bare/bare-extra.ts": "export const bare = 1;\n",
} as const;

function measure(manifest: ArchManifest = FIXTURE_MANIFEST) {
  const fixture = buildFixtureGraph({ files: FILES }, FIXTURE_MANIFEST);
  try {
    return measurePlacement(fixture.graph, manifest);
  } finally {
    fixture.cleanup();
  }
}

describe("placement counters", () => {
  it("counts V-6b's doors, direct exports and single-file folders", () => {
    expect(measure()).toEqual({
      // json, contracts, owner and authoring have production front doors;
      // empty's door is a placeholder but still a door V-6b analyzes, while
      // typed-family (declared family) and bare (no door) are not doors.
      doors: 5,
      // json 1, contracts 1, owner 2 + private 1, empty 0, typed-family 1,
      // authoring 1, consumer 1, bare-extra 1.
      exports: 9,
      // json, contracts, empty, typed-family and bare hold one production file
      // each; owner and authoring hold two. Doors and exemptions never remove a
      // folder from this count.
      singleFileFolders: 5,
      concepts: { total: 1, aligned: 1, needsMove: 0, unowned: 0 },
    });
  });

  it("counts every roster status separately", () => {
    const manifest: ArchManifest = {
      ...FIXTURE_MANIFEST,
      concepts: [
        {
          concept: "aligned concept",
          ownerPath: "src/json/json.ts",
          symbols: [],
          status: "aligned",
        },
        {
          concept: "moving concept",
          ownerPath: "src/json/json.ts",
          targetPath: "src/contracts/contracts.ts",
          symbols: [],
          status: "needs-move",
        },
        { concept: "unowned concept", ownerPath: null, symbols: [], status: "unowned" },
      ],
    };

    expect(measure(manifest).concepts).toEqual({
      total: 3,
      aligned: 1,
      needsMove: 1,
      unowned: 1,
    });
  });

  it("reads source through the injected context instead of the disk", () => {
    const fixture = buildFixtureGraph({ files: FILES }, FIXTURE_MANIFEST);
    try {
      // An empty context cannot read any file: the door and folder counts stay
      // (they are index facts), but no export is counted.
      const counters = measurePlacement(fixture.graph, FIXTURE_MANIFEST, {
        readSource: () => undefined,
      });
      expect(counters.doors).toBe(5);
      expect(counters.exports).toBe(0);
    } finally {
      fixture.cleanup();
    }
  });
});
