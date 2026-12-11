import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildFixtureGraph } from "../fixture-harness.js";
import { summarizeGraph } from "../summarize.js";
import { buildGraph } from "./build-graph.js";
import type { ArchGraph, EngineManifest } from "./graph-types.js";

const MANIFEST: EngineManifest = {
  ranks: [
    {
      rank: 0,
      docGroups: ["lower"],
      groups: [{ name: "lower", root: "src/lower", targetGroup: "lower" }],
    },
    {
      rank: 1,
      docGroups: ["upper"],
      groups: [{ name: "upper", root: "src/upper", targetGroup: "upper" }],
    },
  ],
  unrankedGroups: [],
};

const TWO_GROUP_MANIFEST: EngineManifest = {
  ranks: [
    {
      rank: 0,
      docGroups: ["target"],
      groups: [{ name: "target", root: "src/target", targetGroup: "target" }],
    },
    {
      rank: 1,
      docGroups: ["source"],
      groups: [{ name: "source", root: "src/source", targetGroup: "source" }],
    },
  ],
  unrankedGroups: [],
};

describe("graph building", () => {
  it("classifies value and type edges and maps both endpoints to groups", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/lower/lower.ts": "export const lower = 1;\n",
          "src/upper/upper.ts":
            'import { lower } from "../lower/lower.js";\n' +
            "export type Shape = { lower: number };\n",
          "src/upper/shape.ts": 'export type { Shape } from "./upper.js";\n',
          "src/index.ts": 'export * from "./upper/upper.js";\n',
        },
      },
      MANIFEST,
    );

    try {
      const graph = fixture.graph;

      expect(graph.stats).toEqual({
        files: 4,
        edges: 3,
        valueEdges: 2,
        typeEdges: 1,
        recordedImports: 0,
        resolutionErrors: 0,
      });
      expect(graph.files.map((file) => [file.path, file.group])).toEqual([
        ["src/index.ts", null],
        ["src/lower/lower.ts", "lower"],
        ["src/upper/shape.ts", "upper"],
        ["src/upper/upper.ts", "upper"],
      ]);
      expect(
        graph.edges.map((edge) => [edge.from, edge.to, edge.kind, edge.fromGroup, edge.toGroup]),
      ).toEqual([
        ["src/index.ts", "src/upper/upper.ts", "value", null, "upper"],
        ["src/upper/shape.ts", "src/upper/upper.ts", "type", "upper", "upper"],
        ["src/upper/upper.ts", "src/lower/lower.ts", "value", "upper", "lower"],
      ]);
      expect(graph.resolutionErrors).toEqual([]);
      const summary = summarizeGraph(graph);
      expect(summary.ungroupedFiles).toBe(1);
      expect(summary.ungroupedValueEdgesOut).toBe(1);
      expect(summary.ungroupedTypeEdgesOut).toBe(0);
    } finally {
      fixture.cleanup();
    }
  });

  it("red phase: a .js specifier resolves to its sibling .ts file", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts": 'export * from "../target/target.js";\n',
          "src/target/target.ts": "export const target = 1;\n",
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.stats.edges).toBe(1);
      expect(fixture.graph.stats.resolutionErrors).toBe(0);
      expect(fixture.graph.edges[0]).toMatchObject({
        from: "src/source/source.ts",
        to: "src/target/target.ts",
        specifier: "../target/target.js",
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("red phase: removing the target file leaves an unresolved diagnostic", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts": 'export * from "../target/target.js";\n',
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.stats.edges).toBe(0);
      expect(fixture.graph.stats.resolutionErrors).toBe(1);
      expect(fixture.graph.resolutionErrors[0]).toMatchObject({
        from: "src/source/source.ts",
        specifier: "../target/target.js",
        kind: "value",
        line: 1,
        column: 1,
      });
      expect(fixture.graph.resolutionErrors[0]?.reason).toContain("did not resolve");
    } finally {
      fixture.cleanup();
    }
  });

  it("red phase: a dynamic import with attributes resolves to its sibling .ts file", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts":
            'export const loadLazy = () => import("../target/lazy.js", { with: {} });\n',
          "src/target/lazy.ts": "export const lazy = 1;\n",
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.stats.edges).toBe(1);
      expect(fixture.graph.stats.resolutionErrors).toBe(0);
      expect(fixture.graph.edges[0]).toMatchObject({
        from: "src/source/source.ts",
        to: "src/target/lazy.ts",
        specifier: "../target/lazy.js",
        kind: "value",
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("red phase: removing the attributed import target yields an unresolved diagnostic", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts":
            'export const loadLazy = () => import("../target/lazy.js", { with: {} });\n',
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.stats.edges).toBe(0);
      expect(fixture.graph.stats.resolutionErrors).toBe(1);
      expect(fixture.graph.resolutionErrors[0]).toMatchObject({
        from: "src/source/source.ts",
        specifier: "../target/lazy.js",
        kind: "value",
      });
      expect(fixture.graph.resolutionErrors[0]?.reason).toContain("did not resolve");
    } finally {
      fixture.cleanup();
    }
  });

  it("red phase: an import type argument resolves to its sibling .ts file", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts": 'export type LazyShape = typeof import("../target/lazy.js");\n',
          "src/target/lazy.ts": "export const lazy = 1;\n",
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.stats.edges).toBe(1);
      expect(fixture.graph.stats.valueEdges).toBe(0);
      expect(fixture.graph.stats.typeEdges).toBe(1);
      expect(fixture.graph.stats.resolutionErrors).toBe(0);
      expect(fixture.graph.edges[0]).toMatchObject({
        from: "src/source/source.ts",
        to: "src/target/lazy.ts",
        specifier: "../target/lazy.js",
        kind: "type",
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("surfaces an unresolved bare package instead of dropping it", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts":
            'import { missing } from "arch-fixture-missing-dependency";\nexport const value = missing;\n',
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.stats.edges).toBe(0);
      expect(fixture.graph.resolutionErrors).toHaveLength(1);
      expect(fixture.graph.resolutionErrors[0]?.specifier).toBe("arch-fixture-missing-dependency");
    } finally {
      fixture.cleanup();
    }
  });

  it("never treats Node builtins as edges or resolution errors", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts":
            'import { readFileSync } from "node:fs";\n' +
            'import { join } from "node:path";\n' +
            "export const paths = [readFileSync, join];\n",
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.stats.edges).toBe(0);
      expect(fixture.graph.stats.resolutionErrors).toBe(0);
    } finally {
      fixture.cleanup();
    }
  });

  it("excludes test files by default and includes them on request", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts": "export const source = 1;\n",
          "src/source/source.test.ts": 'import { source } from "./source.js";\n',
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.stats.files).toBe(1);
      expect(fixture.graph.stats.edges).toBe(0);

      const withTests = buildGraph({
        projectRoot: fixture.projectRoot,
        tsconfig: join(fixture.projectRoot, "tsconfig.json"),
        manifest: TWO_GROUP_MANIFEST,
        includeTests: true,
      });

      expect(withTests.stats.files).toBe(2);
      expect(withTests.stats.edges).toBe(1);
      expect(withTests.edges[0]?.to).toBe("src/source/source.ts");
    } finally {
      fixture.cleanup();
    }
  });

  it("produces the same graph object for the fixture path and the real-tree entry point", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts": 'export type { Target } from "../target/target.js";\n',
          "src/target/target.ts": "export type Target = { value: number };\n",
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      const rebuilt: ArchGraph = buildGraph({
        projectRoot: fixture.projectRoot,
        tsconfig: join(fixture.projectRoot, "tsconfig.json"),
        manifest: TWO_GROUP_MANIFEST,
      });

      expect(JSON.stringify(summarizeGraph(rebuilt))).toBe(
        JSON.stringify(summarizeGraph(fixture.graph)),
      );
      expect(rebuilt.files).toEqual(fixture.graph.files);
      expect(rebuilt.edges).toEqual(fixture.graph.edges);
    } finally {
      fixture.cleanup();
    }
  });

  it("records a .md?raw import as an asset without an edge or resolution error", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/assets/doc.md": "# doc\n",
          "src/source/source.ts":
            '// header\nimport doc from "../assets/doc.md?raw";\nexport const source = doc;\n',
        },
        adapters: [{ id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" }],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      const graph = fixture.graph;
      expect(graph.recordedImports).toEqual([
        {
          from: "src/source/source.ts",
          specifier: "../assets/doc.md?raw",
          target: "src/assets/doc.md",
          adapterId: "markdown-raw",
          role: "asset",
          kind: "value",
          line: 2,
          column: 1,
        },
      ]);
      expect(graph.stats.recordedImports).toBe(1);
      expect(graph.stats.edges).toBe(0);
      expect(graph.stats.resolutionErrors).toBe(0);
      expect(graph.edges).toEqual([]);
      expect(graph.components).toEqual([]);
      expect(graph.componentEdges).toEqual([]);
      expect(graph.parseErrors).toEqual([]);
      expect(graph.resolutionErrors).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("still errors on a missing adapter target and names the adapter", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/source.ts":
            'import doc from "../assets/missing.md?raw";\nexport const source = doc;\n',
        },
        adapters: [{ id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" }],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.recordedImports).toEqual([]);
      expect(fixture.graph.stats.resolutionErrors).toBe(1);
      expect(fixture.graph.resolutionErrors[0]).toMatchObject({
        from: "src/source/source.ts",
        specifier: "../assets/missing.md?raw",
        kind: "value",
        line: 1,
        column: 1,
      });
      expect(fixture.graph.resolutionErrors[0]?.reason).toContain("markdown-raw");
      expect(fixture.graph.resolutionErrors[0]?.reason).toContain("src/assets/missing.md");
    } finally {
      fixture.cleanup();
    }
  });

  it("never matches a .md import without ?raw or with ?url, and respects an undeclared query", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/assets/doc.md": "# doc\n",
          "src/source/source.ts":
            'import plain from "../assets/doc.md";\n' +
            'import url from "../assets/doc.md?url";\n' +
            "export const source = [plain, url];\n",
        },
        adapters: [{ id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" }],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.recordedImports).toEqual([]);
      expect(fixture.graph.stats.resolutionErrors).toBe(2);
      for (const error of fixture.graph.resolutionErrors) {
        expect(error.reason).not.toContain("markdown-raw");
        expect(error.reason).toContain("did not resolve");
      }
    } finally {
      fixture.cleanup();
    }
  });

  it("leaves an undeclared ?raw import to TypeScript resolution", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/assets/doc.md": "# doc\n",
          "src/source/source.ts":
            'import doc from "../assets/doc.md?raw";\nexport const source = doc;\n',
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.recordedImports).toEqual([]);
      expect(fixture.graph.stats.resolutionErrors).toBe(1);
      expect(fixture.graph.resolutionErrors[0]?.reason).toContain("did not resolve");
      expect(fixture.graph.resolutionErrors[0]?.reason).not.toContain("markdown-raw");
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects a matched target outside the adapter's include globs", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/assets/inside.md": "# inside\n",
          "src/other/outside.md": "# outside\n",
          "src/source/source.ts":
            'import inside from "../assets/inside.md?raw";\n' +
            'import outside from "../other/outside.md?raw";\n' +
            "export const source = [inside, outside];\n",
        },
        adapters: [
          {
            id: "markdown-raw",
            extension: ".md",
            query: "?raw",
            role: "asset",
            include: ["src/assets/**"],
          },
        ],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.recordedImports).toHaveLength(1);
      expect(fixture.graph.recordedImports[0]?.target).toBe("src/assets/inside.md");
      expect(fixture.graph.stats.resolutionErrors).toBe(1);
      expect(fixture.graph.resolutionErrors[0]?.reason).toContain("markdown-raw");
      expect(fixture.graph.resolutionErrors[0]?.reason).toContain("include globs");
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects a matched target outside the tree root", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "docs/doc.md": "# doc\n",
          "src/source/source.ts":
            'import doc from "../../docs/doc.md?raw";\nexport const source = doc;\n',
        },
        adapters: [{ id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" }],
        treeRoot: "src",
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.recordedImports).toEqual([]);
      expect(fixture.graph.stats.resolutionErrors).toBe(1);
      expect(fixture.graph.resolutionErrors[0]?.reason).toContain("outside tree root");
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects a symlink that escapes the tree root", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "outside/leak.md": "# leak\n",
          "src/source/source.ts": 'import doc from "./leak.md?raw";\nexport const source = doc;\n',
        },
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      symlinkSync(
        join(fixture.projectRoot, "outside/leak.md"),
        join(fixture.projectRoot, "src/source/leak.md"),
      );
      const graph = buildGraph({
        projectRoot: fixture.projectRoot,
        tsconfig: join(fixture.projectRoot, "tsconfig.json"),
        manifest: TWO_GROUP_MANIFEST,
        adapters: [{ id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" }],
        treeRoot: "src",
      });

      expect(graph.recordedImports).toEqual([]);
      expect(graph.stats.resolutionErrors).toBe(1);
      expect(graph.resolutionErrors[0]?.reason).toContain("symlink");
    } finally {
      fixture.cleanup();
    }
  });

  it("resolves with and without an ambient .d.ts declaration", () => {
    const baseFiles = {
      "src/assets/doc.md": "# doc\n",
      "src/source/source.ts":
        'import doc from "../assets/doc.md?raw";\nexport const source = doc;\n',
    } as const;
    const adapters = [
      { id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" },
    ] as const;
    const withDeclaration = buildFixtureGraph(
      {
        files: {
          ...baseFiles,
          "src/markdown.d.ts":
            'declare module "*.md?raw" {\n  const content: string;\n  export default content;\n}\n',
        },
        adapters,
      },
      TWO_GROUP_MANIFEST,
    );
    const withoutDeclaration = buildFixtureGraph(
      { files: baseFiles, adapters },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(withDeclaration.graph.recordedImports).toHaveLength(1);
      expect(withoutDeclaration.graph.recordedImports).toHaveLength(1);
      expect(withoutDeclaration.graph.recordedImports).toEqual(
        withDeclaration.graph.recordedImports,
      );
    } finally {
      withDeclaration.cleanup();
      withoutDeclaration.cleanup();
    }
  });

  it("sorts recorded imports deterministically across builds", () => {
    const build = () =>
      buildFixtureGraph(
        {
          files: {
            "src/assets/a.md": "# a\n",
            "src/assets/b.md": "# b\n",
            "src/a/source.ts": 'import a from "../assets/a.md?raw";\nexport const aValue = a;\n',
            "src/b/source.ts": 'import b from "../assets/b.md?raw";\nexport const bValue = b;\n',
          },
          adapters: [{ id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" }],
        },
        TWO_GROUP_MANIFEST,
      );
    const first = build();
    const second = build();

    try {
      expect(second.graph.recordedImports).toEqual(first.graph.recordedImports);
      expect(first.graph.recordedImports.map((entry) => entry.from)).toEqual([
        "src/a/source.ts",
        "src/b/source.ts",
      ]);
      expect(JSON.stringify(second.graph.recordedImports)).toBe(
        JSON.stringify(first.graph.recordedImports),
      );
    } finally {
      first.cleanup();
      second.cleanup();
    }
  });
});
