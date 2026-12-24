import type { ArchManifest } from "@mountain/policy";
import { describe, expect, it } from "vitest";
import { buildFixtureGraph } from "../../engine/engine.js";
import { FIXTURE_MANIFEST } from "../shared/shared.js";
import { measurePlacement } from "./placement-counters.js";
import { runRules } from "./run-rules.js";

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

  it("keeps path-only TS-looking content out of content/front-door/placement/concept rules while width/naming still apply", () => {
    const TS_LOOKING = [
      "export interface Owner { readonly id: string; readonly name: string; readonly kind: string; }",
      "export function createOwner(): Owner { return { id: '1', name: 'owner', kind: 'x' }; }",
      "const value = process.env.HOME;",
      "export { value };",
      "",
    ].join("\n");
    const files: Record<string, string> = {
      // One non-exporting TS input so the fixture tsconfig has an input; the
      // package root is outside V-6/V-6b's folder loop and adds no export.
      "src/index.ts": "const rootValue = 1;\n",
      "src/contracts/owner/owner.py": TS_LOOKING,
      "src/contracts/other/other.py": TS_LOOKING,
      "src/internal/helper/helper.py": TS_LOOKING,
      "src/naming/part-01.py": "value = 1\n",
      "src/naming/part-02.py": "value = 2\n",
      "src/naming/part-03.py": "value = 3\n",
    };
    for (let index = 1; index <= 9; index += 1) {
      files[`src/wide/f${index}.py`] = "value = 1\n";
    }
    const adapters = [{ id: "python", extension: ".py", role: "path-only" as const }];
    const manifest: ArchManifest = {
      ...FIXTURE_MANIFEST,
      ruleOrder: ["V-6", "V-6b", "M-6", "N-3", "V-4", "G5"],
      concepts: [],
      facts: [],
      ruleHomes: [],
    };
    const fixture = buildFixtureGraph({ files, adapters }, FIXTURE_MANIFEST);
    try {
      expect(fixture.graph.files.find((file) => file.path === "src/index.ts")?.language).toBe(
        "typescript",
      );
      expect(fixture.graph.files.filter((file) => file.language === "path-only")).toHaveLength(15);
      const diagnostics = runRules(fixture.graph, manifest);
      const rules = diagnostics.map((diagnostic) => diagnostic.rule);
      expect(rules).not.toContain("V-6");
      expect(rules).not.toContain("V-6b");
      expect(rules).not.toContain("M-6");
      expect(rules).not.toContain("N-3");
      expect(diagnostics).toContainEqual(
        expect.objectContaining({ rule: "V-4", file: "src/naming" }),
      );
      expect(diagnostics).toContainEqual(expect.objectContaining({ rule: "G5", file: "src/wide" }));

      const counters = measurePlacement(fixture.graph, manifest);
      expect(counters.doors).toBe(0);
      expect(counters.exports).toBe(0);
    } finally {
      fixture.cleanup();
    }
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

  it("honors the graph's injected adapter readSource in the default placement context", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/json/json.ts": "export const diskOnly = 1;\n",
        },
        adapterRegistry: {
          parserIds: () => ["script-block"],
          getComponentParser: () => undefined,
          readSource: (filePath) =>
            filePath.endsWith("json.ts") ? "export const injected = 1;\n" : undefined,
        },
      },
      FIXTURE_MANIFEST,
    );
    try {
      expect(measurePlacement(fixture.graph, FIXTURE_MANIFEST).exports).toBe(1);
      expect(
        measurePlacement(fixture.graph, FIXTURE_MANIFEST, {
          readSource: (filePath) =>
            fixture.graph.readSource?.(filePath)?.replace("injected", "renamed"),
        }).exports,
      ).toBe(1);
      expect(
        measurePlacement(fixture.graph, FIXTURE_MANIFEST, {
          readSource: () => "export const a = 1;\nexport const b = 2;\n",
        }).exports,
      ).toBe(2);
    } finally {
      fixture.cleanup();
    }
  });
});
