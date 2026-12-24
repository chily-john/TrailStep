import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildFixtureGraph } from "../fixture-harness.js";
import { summarizeGraph } from "../summarize.js";
import { buildGraph } from "./build-graph.js";
import { createAdapterRegistry, DEFAULT_ADAPTER_REGISTRY } from "./component-parser.js";
import type { ArchGraph, ComponentParser, EngineManifest } from "./graph-types.js";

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

const SVELTE_COMPONENT = {
  id: "svelte",
  extension: ".svelte",
  role: "component",
  parser: "script-block",
} as const;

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

  it("parses a component's script imports into component edges, not source edges", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": 'import App from "./ui/App.svelte";\nexport const app = App;\n',
          "src/source/ui/App.svelte": [
            '<script lang="ts">',
            'import { door } from "../../target/door";',
            'import type { Shape } from "../../target/shape";',
            "const shape: Shape = { value: door };",
            "void shape;",
            "</script>",
            "",
            "<main>{door}</main>",
            "",
          ].join("\n"),
          "src/target/door.ts": "export const door = 1;\n",
          "src/target/shape.ts": "export type Shape = { value: number };\n",
        },
        adapters: [SVELTE_COMPONENT],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      const graph = fixture.graph;
      // The component is a node in its own collection; `files` stays TS-only.
      expect(graph.files.map((file) => file.path)).toEqual([
        "src/source/main.ts",
        "src/target/door.ts",
        "src/target/shape.ts",
      ]);
      expect(graph.components).toEqual([
        {
          path: "src/source/ui/App.svelte",
          group: "source",
          rank: 1,
          layerIndex: 1,
          targetGroup: "source",
          adapterId: "svelte",
        },
      ]);
      // One edge in (main -> component) and two out (component -> its imports);
      // kind/line/column are each file's own coordinates.
      expect(graph.componentEdges).toEqual([
        {
          from: "src/source/main.ts",
          to: "src/source/ui/App.svelte",
          specifier: "./ui/App.svelte",
          kind: "value",
          line: 1,
          column: 1,
          fromGroup: "source",
          toGroup: "source",
        },
        {
          from: "src/source/ui/App.svelte",
          to: "src/target/door.ts",
          specifier: "../../target/door",
          kind: "value",
          line: 2,
          column: 1,
          fromGroup: "source",
          toGroup: "target",
        },
        {
          from: "src/source/ui/App.svelte",
          to: "src/target/shape.ts",
          specifier: "../../target/shape",
          kind: "type",
          line: 3,
          column: 1,
          fromGroup: "source",
          toGroup: "target",
        },
      ]);
      // Only the source-declared import is recorded; the SFC's own imports are
      // component edges.
      expect(graph.recordedImports).toEqual([
        {
          from: "src/source/main.ts",
          specifier: "./ui/App.svelte",
          target: "src/source/ui/App.svelte",
          adapterId: "svelte",
          role: "component",
          kind: "value",
          line: 1,
          column: 1,
        },
      ]);
      // Source rules see none of it.
      expect(graph.edges).toEqual([]);
      expect(graph.parseErrors).toEqual([]);
      expect(graph.resolutionErrors).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("resolves a component-to-component import once, into one node", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts":
            'import Shell from "./Shell.svelte";\nexport const shell = Shell;\n',
          "src/source/Shell.svelte":
            '<script lang="ts">\nimport Panel from "./Panel.svelte";\nvoid Panel;\n</script>\n',
          "src/source/Panel.svelte": "<template-only />\n",
        },
        adapters: [SVELTE_COMPONENT],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      const graph = fixture.graph;
      expect(graph.components.map((component) => component.path)).toEqual([
        "src/source/Panel.svelte",
        "src/source/Shell.svelte",
      ]);
      expect(graph.componentEdges).toEqual([
        expect.objectContaining({
          from: "src/source/Shell.svelte",
          to: "src/source/Panel.svelte",
          kind: "value",
          line: 2,
        }),
        expect.objectContaining({
          from: "src/source/main.ts",
          to: "src/source/Shell.svelte",
          kind: "value",
          line: 1,
        }),
      ]);
      // The SFC's own import is not a recorded import: the count stays at the
      // one source-declared component reference.
      expect(graph.recordedImports.map((entry) => entry.from)).toEqual(["src/source/main.ts"]);
      // A template-only component has no outgoing edges and no parse failure.
      expect(graph.parseErrors).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("maps an ungrouped component to the null group without failing", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts":
            'import Root from "../../Root.svelte";\nexport const root = Root;\n',
          "Root.svelte": "<template-only />\n",
        },
        adapters: [SVELTE_COMPONENT],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.components).toEqual([
        {
          path: "Root.svelte",
          group: null,
          rank: null,
          layerIndex: null,
          targetGroup: null,
          adapterId: "svelte",
        },
      ]);
      expect(fixture.graph.componentEdges[0]).toMatchObject({
        from: "src/source/main.ts",
        to: "Root.svelte",
        fromGroup: "source",
        toGroup: null,
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("concatenates multiple script blocks in source order with the SFC's positions", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
          "src/source/App.svelte": [
            "<h1>title</h1>",
            '<script lang="ts">',
            'import { door } from "../target/door";',
            "</script>",
            '<script context="module" lang="js">',
            'import { shape } from "../target/shape";',
            "void shape;",
            "</script>",
            "",
          ].join("\n"),
          "src/target/door.ts": "export const door = 1;\n",
          "src/target/shape.ts": "export const shape = 1;\n",
        },
        adapters: [SVELTE_COMPONENT],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      const outgoing = fixture.graph.componentEdges.filter(
        (edge) => edge.from === "src/source/App.svelte",
      );
      expect(outgoing.map((edge) => [edge.to, edge.line, edge.kind])).toEqual([
        ["src/target/door.ts", 3, "value"],
        ["src/target/shape.ts", 6, "value"],
      ]);
      expect(fixture.graph.parseErrors).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("reports exactly one parse error for an unclosed script block", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
          "src/source/App.svelte": '<script lang="ts">\nimport "./missing";\n',
        },
        adapters: [SVELTE_COMPONENT],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      const graph = fixture.graph;
      expect(graph.components.map((component) => component.path)).toEqual([
        "src/source/App.svelte",
      ]);
      expect(graph.parseErrors).toEqual([
        {
          file: "src/source/App.svelte",
          line: 1,
          column: 1,
          message: "unclosed <script> block; the component's script cannot be parsed",
        },
      ]);
      expect(graph.resolutionErrors).toEqual([]);
      expect(graph.componentEdges).toHaveLength(1);
    } finally {
      fixture.cleanup();
    }
  });

  it("reports a src-attribute script block and TypeScript syntax errors as parse errors", () => {
    const srcAttribute = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
          "src/source/App.svelte": '<script src="./App.ts"></script>\n',
          "src/source/App.ts": "export const app = 1;\n",
        },
        adapters: [SVELTE_COMPONENT],
      },
      TWO_GROUP_MANIFEST,
    );
    const syntaxError = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
          "src/source/App.svelte": '<script lang="ts">\nconst broken = ;\n</script>\n',
        },
        adapters: [SVELTE_COMPONENT],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(srcAttribute.graph.parseErrors).toHaveLength(1);
      expect(srcAttribute.graph.parseErrors[0]?.message).toContain('src="…"');
      expect(srcAttribute.graph.components).toHaveLength(1);

      expect(syntaxError.graph.parseErrors).toHaveLength(1);
      expect(syntaxError.graph.parseErrors[0]).toMatchObject({
        file: "src/source/App.svelte",
        line: 2,
      });
      expect(syntaxError.graph.parseErrors[0]?.message).toContain("Expression expected");
      // A malformed component is never a leaf: the node exists even though no
      // specifier could be collected from the bad statement.
      expect(syntaxError.graph.components).toHaveLength(1);
    } finally {
      srcAttribute.cleanup();
      syntaxError.cleanup();
    }
  });

  it("accepts data-src, srcset and x-src and collects the inline block's imports", () => {
    // Only an attribute named exactly `src` selects an external script; a
    // prefixed/suffixed name is another attribute, so the inline block parses.
    const variants = [
      '<script lang="ts" data-src="./App.ts">',
      '<script srcset="./App.ts">',
      '<script x-src="./App.ts">',
    ];
    for (const openTag of variants) {
      const fixture = buildFixtureGraph(
        {
          files: {
            "src/source/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
            "src/source/App.svelte": `${openTag}\nimport { door } from "../target/door";\nvoid door;\n</script>\n`,
            "src/target/door.ts": "export const door = 1;\n",
          },
          adapters: [SVELTE_COMPONENT],
        },
        TWO_GROUP_MANIFEST,
      );

      try {
        expect(fixture.graph.parseErrors, openTag).toEqual([]);
        expect(
          fixture.graph.componentEdges.filter((edge) => edge.from === "src/source/App.svelte"),
        ).toEqual([
          expect.objectContaining({
            from: "src/source/App.svelte",
            to: "src/target/door.ts",
            kind: "value",
            line: 2,
          }),
        ]);
      } finally {
        fixture.cleanup();
      }
    }
  });

  it("rejects only a real src attribute on the opening script tag", () => {
    const variants = [
      '<script src="./App.ts"></script>\n',
      '<script src = "./App.ts"></script>\n',
      '<script lang="ts" src="./App.ts"></script>\n',
      '<script\n  data-x="1"\n  src="./App.ts"\n></script>\n',
    ];
    for (const source of variants) {
      const fixture = buildFixtureGraph(
        {
          files: {
            "src/source/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
            "src/source/App.svelte": source,
            "src/source/App.ts": "export const app = 1;\n",
          },
          adapters: [SVELTE_COMPONENT],
        },
        TWO_GROUP_MANIFEST,
      );

      try {
        expect(fixture.graph.parseErrors, source).toHaveLength(1);
        expect(fixture.graph.parseErrors[0]).toMatchObject({
          file: "src/source/App.svelte",
          line: 1,
        });
        expect(fixture.graph.parseErrors[0]?.message).toContain('src="…"');
        // The rejected block contributes no specifiers, so the referenced
        // script is not an edge from the component.
        expect(fixture.graph.components).toHaveLength(1);
        expect(
          fixture.graph.componentEdges.filter((edge) => edge.from === "src/source/App.svelte"),
          source,
        ).toEqual([]);
      } finally {
        fixture.cleanup();
      }
    }
  });

  it("records a component's asset import without inventing an edge", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
          "src/source/App.svelte":
            '<script lang="ts">\nimport rules from "../assets/rules.md?raw";\nvoid rules;\n</script>\n',
          "src/assets/rules.md": "# rules\n",
        },
        adapters: [
          SVELTE_COMPONENT,
          { id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" },
        ],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.recordedImports).toEqual([
        {
          from: "src/source/App.svelte",
          specifier: "../assets/rules.md?raw",
          target: "src/assets/rules.md",
          adapterId: "markdown-raw",
          role: "asset",
          kind: "value",
          line: 2,
          column: 1,
        },
        {
          from: "src/source/main.ts",
          specifier: "./App.svelte",
          target: "src/source/App.svelte",
          adapterId: "svelte",
          role: "component",
          kind: "value",
          line: 1,
          column: 1,
        },
      ]);
      expect(
        fixture.graph.componentEdges.filter((edge) => edge.to === "src/assets/rules.md"),
      ).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("still errors on a component import of an undeclared extension", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
          "src/source/App.svelte":
            '<script lang="ts">\nimport widget from "../target/widget.custom";\nvoid widget;\n</script>\n',
          "src/target/widget.custom": "not ts\n",
        },
        adapters: [SVELTE_COMPONENT],
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(fixture.graph.resolutionErrors).toEqual([
        {
          from: "src/source/App.svelte",
          specifier: "../target/widget.custom",
          kind: "value",
          line: 2,
          column: 1,
          reason: expect.stringContaining("did not resolve"),
        },
      ]);
      expect(fixture.graph.componentEdges).toHaveLength(1);
    } finally {
      fixture.cleanup();
    }
  });

  it("resolves a component with and without an ambient .d.ts declaration", () => {
    const baseFiles = {
      "src/source/main.ts": 'import App from "./App.svelte";\nexport const app = App;\n',
      "src/source/App.svelte": "<template-only />\n",
    } as const;
    const withDeclaration = buildFixtureGraph(
      {
        files: {
          ...baseFiles,
          "src/svelte.d.ts":
            'declare module "*.svelte" {\n  const component: unknown;\n  export default component;\n}\n',
        },
        adapters: [SVELTE_COMPONENT],
      },
      TWO_GROUP_MANIFEST,
    );
    const withoutDeclaration = buildFixtureGraph(
      { files: baseFiles, adapters: [SVELTE_COMPONENT] },
      TWO_GROUP_MANIFEST,
    );

    try {
      expect(withDeclaration.graph.components).toHaveLength(1);
      expect(withoutDeclaration.graph.components).toEqual(withDeclaration.graph.components);
      expect(withoutDeclaration.graph.componentEdges).toEqual(withDeclaration.graph.componentEdges);
      expect(withoutDeclaration.graph.resolutionErrors).toEqual([]);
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

  it("inventories path-only adapter files as source with no edges or unresolved diagnostics", () => {
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/lower/lower.ts": "export const lower = 1;\n",
          "src/lower/tool.py": 'import not_a_module\nprint("path only")\n',
          "src/lower/notes.md": "# notes\n",
        },
        adapters: [{ id: "python", extension: ".py", role: "path-only" }],
      },
      MANIFEST,
    );

    try {
      const graph = fixture.graph;
      expect(graph.files.map((file) => [file.path, file.group, file.language])).toEqual([
        ["src/lower/lower.ts", "lower", "typescript"],
        ["src/lower/tool.py", "lower", "path-only"],
      ]);
      expect(graph.stats).toEqual({
        files: 2,
        edges: 0,
        valueEdges: 0,
        typeEdges: 0,
        recordedImports: 0,
        resolutionErrors: 0,
      });
      expect(graph.edges).toEqual([]);
      expect(graph.recordedImports).toEqual([]);
      expect(graph.resolutionErrors).toEqual([]);
      expect(graph.parseErrors).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("parses a consumer-registered component parser kind through the adapter registry", () => {
    const customParser: ComponentParser = {
      parse(_filePath, sourceText) {
        const match = /from\s+"([^"]+)"/u.exec(sourceText);
        return {
          specifiers:
            match === null
              ? []
              : [{ specifier: match[1] ?? "", kind: "value", line: 1, column: 1 }],
          parseErrors: [],
        };
      },
    };
    const adapters = [
      { id: "view", extension: ".view", role: "component", parser: "custom-view" },
    ] as const;
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": 'import View from "./View.view";\nexport const app = View;\n',
          "src/source/View.view": 'import { target } from "../target/target.js";\n',
          "src/target/target.ts": "export const target = 1;\n",
        },
        adapters,
        adapterRegistry: createAdapterRegistry({
          componentParsers: { "custom-view": customParser },
        }),
      },
      TWO_GROUP_MANIFEST,
    );

    try {
      const graph = fixture.graph;
      expect(graph.components.map((component) => component.path)).toEqual(["src/source/View.view"]);
      expect(graph.componentEdges).toEqual([
        expect.objectContaining({
          from: "src/source/View.view",
          to: "src/target/target.ts",
        }),
        expect.objectContaining({
          from: "src/source/main.ts",
          to: "src/source/View.view",
        }),
      ]);
      expect(graph.parseErrors).toEqual([]);
      expect(graph.resolutionErrors).toEqual([]);
    } finally {
      fixture.cleanup();
    }

    const unregistered = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": 'import View from "./View.view";\nexport const app = View;\n',
          "src/source/View.view": "component body\n",
        },
        adapters,
      },
      TWO_GROUP_MANIFEST,
    );
    try {
      expect(unregistered.graph.components).toHaveLength(1);
      expect(unregistered.graph.parseErrors).toEqual([
        expect.objectContaining({
          file: "src/source/View.view",
          message: expect.stringContaining("no registered parser"),
        }),
      ]);
      expect(DEFAULT_ADAPTER_REGISTRY.parserIds()).toEqual(["script-block"]);
      expect(() =>
        createAdapterRegistry({ componentParsers: { "bad-parser": null as never } }),
      ).toThrow(/must declare a parse/);
    } finally {
      unregistered.cleanup();
    }
  });

  it("validates registry options at construction and honors injected readSource in graph and contexts", () => {
    expect(() => createAdapterRegistry({ readSource: null as never })).toThrow(
      /readSource must be a function/,
    );
    expect(() => createAdapterRegistry({ readSource: 42 as never })).toThrow(
      /readSource must be a function/,
    );
    expect(() => createAdapterRegistry({ componentParsers: null as never })).toThrow(
      /componentParsers must be an object/,
    );

    const registry = createAdapterRegistry({
      readSource: (filePath) =>
        filePath.endsWith("main.ts")
          ? 'import { target } from "../target/target.js";\nexport const app = target;\n'
          : filePath.endsWith("target.ts")
            ? "export const target = 1;\n"
            : undefined,
    });
    const fixture = buildFixtureGraph(
      {
        files: {
          "src/source/main.ts": "export const diskOnly = 1;\n",
          "src/target/target.ts": "export const diskTarget = 1;\n",
        },
        adapterRegistry: registry,
      },
      TWO_GROUP_MANIFEST,
    );
    try {
      expect(fixture.graph.edges).toEqual([
        expect.objectContaining({
          from: "src/source/main.ts",
          to: "src/target/target.ts",
          kind: "value",
        }),
      ]);
      expect(fixture.graph.readSource?.("src/source/main.ts")).toContain("target");
      expect(fixture.graph.readSource?.("src/absent.ts")).toBeUndefined();
    } finally {
      fixture.cleanup();
    }
  });
});
