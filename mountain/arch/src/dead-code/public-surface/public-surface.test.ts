import { describe, expect, it } from "vitest";
import type { DeadCodeFinding } from "../knip-report.js";
import {
  createNodeNextResolver,
  discoverWorkspacePackages,
  type SurfaceIo,
} from "./discovery/discovery.js";
import {
  buildRequiredByRuleMatcher,
  classifyFindings,
  measureDeclaredPublicSurface,
  measureTestConsumedSurface,
} from "./public-surface.js";
import { DEFAULT_SURFACE_CONSUMERS } from "./supplements.js";

/** The door keeps `siteKey` private; the test pins the same wire format. */
function siteKey(file: string, symbol: string): string {
  return `${file}\u0000${symbol}`;
}

function ioFromFiles(files: Record<string, string>): SurfaceIo {
  const readText = (file: string): string | undefined => files[file];
  return {
    readText,
    listWorkspacePackages: () =>
      [
        ...new Set(
          Object.keys(files)
            .filter((file) => file.endsWith("/package.json"))
            .map((file) => file.slice(0, -"/package.json".length)),
        ),
      ].sort(),
    listFiles: (dir) => {
      const prefix = `${dir}/`;
      return Object.keys(files)
        .filter((file) => file.startsWith(prefix))
        .sort();
    },
  };
}

function packageFiles(
  pkg: string,
  entry: string | null,
  sources: Record<string, string>,
  options: { readonly private?: boolean } = {},
): Record<string, string> {
  const root = pkg === "core" ? "packages/app" : `packages/${pkg}`;
  const files: Record<string, string> = {
    [`${root}/package.json`]: JSON.stringify({
      name: `@fixture/${pkg}`,
      ...(options.private === true ? { private: true } : {}),
    }),
  };
  if (entry !== null) {
    files[`${root}/src/index.ts`] = entry;
  }
  for (const [file, text] of Object.entries(sources)) {
    files[`${root}/src/${file}`] = text;
  }
  return files;
}

function finding(file: string, symbol: string): DeadCodeFinding {
  return { file, symbol, kind: "export" };
}

describe("published-package discovery", () => {
  it("keeps published packages and maps private ones for resolution", () => {
    const io = ioFromFiles({
      ...packageFiles("core", "export const root = 1;\n", {}, {}),
      ...packageFiles("dashboard", null, {}, { private: true }),
    });

    const discovery = discoverWorkspacePackages(io);

    expect(discovery.published.map(({ name }) => name)).toEqual(["@fixture/core"]);
    expect(discovery.workspace.map(({ name, published }) => ({ name, published }))).toEqual([
      { name: "@fixture/core", published: true },
      { name: "@fixture/dashboard", published: false },
    ]);
  });

  it("rejects a published package without an entry", () => {
    const io = ioFromFiles(packageFiles("core", null, {}, {}));

    expect(() => discoverWorkspacePackages(io)).toThrow(
      "is published but packages/app/src/index.ts",
    );
  });

  it("rejects a malformed package.json", () => {
    const io = ioFromFiles({ "packages/app/package.json": "{" });

    expect(() => discoverWorkspacePackages(io)).toThrow("is not valid JSON");
  });
});

describe("declared public surface", () => {
  it("includes a named re-export from the entry and its declaration site", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export { orphan } from "./anchor.js";\n', {
        "anchor.ts": "export const orphan = 1;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.problems).toEqual([]);
    expect(surface.sites.has(siteKey("packages/app/src/index.ts", "orphan"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/anchor.ts", "orphan"))).toBe(true);
  });

  it("follows a transitive barrel to the declaring module", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export { impl } from "./middle.js";\n', {
        "middle.ts": 'export { impl } from "./impl.js";\n',
        "impl.ts": "export const impl = 1;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/app/src/middle.ts", "impl"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/impl.ts", "impl"))).toBe(true);
  });

  it("keeps aliases distinct at each re-export site", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export { original as renamed } from "./impl.js";\n', {
        "impl.ts": "export const original = 1;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/app/src/index.ts", "renamed"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/impl.ts", "original"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/impl.ts", "renamed"))).toBe(false);
  });

  it("includes every name of a star re-export", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export * from "./star.js";\n', {
        "star.ts": "export const one = 1;\nexport type Two = string;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/app/src/star.ts", "one"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/star.ts", "Two"))).toBe(true);
  });

  it("includes a namespace re-export and the names it exposes", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export * as everything from "./star.js";\n', {
        "star.ts": "export const one = 1;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/app/src/index.ts", "everything"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/star.ts", "one"))).toBe(true);
  });

  it("includes type-only re-exports", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export type { Shape } from "./shape.js";\n', {
        "shape.ts": "export type Shape = { value: number };\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/app/src/shape.ts", "Shape"))).toBe(true);
  });

  it("includes every export under the api/ seam even when the entry omits it", () => {
    const io = ioFromFiles(
      packageFiles("core", "export const root = 1;\n", {
        "api/authoring.ts": "export type PublicType = string;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/app/src/api/authoring.ts", "PublicType"))).toBe(
      true,
    );
  });

  it("follows a bare workspace specifier to the other package's entry", () => {
    const io = ioFromFiles({
      ...packageFiles("core", "export const coreValue = 1;\n", {}),
      ...packageFiles("authoring", 'export { coreValue } from "@fixture/core";\n', {}),
    });

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/app/src/index.ts", "coreValue"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/authoring/src/index.ts", "coreValue"))).toBe(true);
  });

  it("never adds an internal export of a re-exported module", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export { used } from "./module.js";\n', {
        "module.ts": "export const used = 1;\nexport const internalOnly = 2;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/app/src/module.ts", "used"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/module.ts", "internalOnly"))).toBe(false);
  });

  it("reports a cycle and a chain beyond the hop cap instead of recursing forever", () => {
    const cycle = ioFromFiles(
      packageFiles("core", 'export { a } from "./a.js";\n', {
        "a.ts": 'export { a } from "./b.js";\n',
        "b.ts": 'export { a } from "./a.js";\n',
      }),
    );
    const cycleSurface = measureDeclaredPublicSurface(cycle);
    expect(cycleSurface.problems.some((problem) => problem.includes("cycles"))).toBe(true);

    const chain: Record<string, string> = {};
    for (let index = 0; index < 20; index += 1) {
      chain[`step-${String(index)}.ts`] =
        index === 19
          ? "export const deep = 1;\n"
          : `export { deep } from "./step-${String(index + 1)}.js";\n`;
    }
    const deep = ioFromFiles(packageFiles("core", 'export { deep } from "./step-0.js";\n', chain));
    const deepSurface = measureDeclaredPublicSurface(deep);
    expect(deepSurface.problems.some((problem) => problem.includes("hops"))).toBe(true);
  });

  it("reports a relative specifier it cannot resolve", () => {
    const io = ioFromFiles(packageFiles("core", 'export { gone } from "./missing.js";\n', {}));

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.problems).toEqual([expect.stringContaining('cannot resolve "./missing.js"')]);
  });
});

describe("classification", () => {
  it("splits findings into public surface and internal dead exports", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export { exported } from "./module.js";\n', {
        "module.ts": "export const exported = 1;\nexport const orphan = 2;\n",
      }),
    );
    const surface = measureDeclaredPublicSurface(io);
    const findings = [
      finding("packages/app/src/index.ts", "exported"),
      finding("packages/app/src/module.ts", "exported"),
      finding("packages/app/src/module.ts", "orphan"),
      finding("scripts/tool.ts", "orphan"),
    ];

    const classified = classifyFindings(findings, surface.sites);

    expect(classified.map(({ surface: value }) => value)).toEqual([
      "public",
      "public",
      "internal",
      "internal",
    ]);
  });

  it("puts a test-consumed symbol in the test class and keeps public surface first", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export { shared } from "./module.js";\n', {
        "module.ts":
          "export const shared = 1;\nexport const testOnly = 2;\nexport const dead = 3;\n",
        "module.test.ts":
          'import { shared, testOnly } from "./module.js";\nvoid shared;\nvoid testOnly;\n',
      }),
    );
    const publicSurface = measureDeclaredPublicSurface(io);
    const testSurface = measureTestConsumedSurface([{ root: "packages/app" }], io);
    const findings = [
      finding("packages/app/src/module.ts", "shared"),
      finding("packages/app/src/module.ts", "testOnly"),
      finding("packages/app/src/module.ts", "dead"),
    ];

    const classified = classifyFindings(findings, publicSurface.sites, testSurface.sites);

    expect(classified.map(({ symbol, surface }) => ({ symbol, surface }))).toEqual([
      { symbol: "shared", surface: "public" },
      { symbol: "testOnly", surface: "test" },
      { symbol: "dead", surface: "internal" },
    ]);
  });
});

describe("test-consumed surface", () => {
  const TREES = [{ root: "packages/app" }] as const;

  it("finds a direct test import and its declaration site", () => {
    const io = ioFromFiles(
      packageFiles("core", "export const root = 1;\n", {
        "fixture.ts": "export const fixture = 1;\n",
        "fixture.test.ts": 'import { fixture } from "./fixture.js";\nvoid fixture;\n',
      }),
    );

    const surface = measureTestConsumedSurface(TREES, io);

    expect(surface.roots).toEqual(["packages/app/src/fixture.test.ts"]);
    expect(surface.problems).toEqual([]);
    expect(surface.sites.has(siteKey("packages/app/src/fixture.ts", "fixture"))).toBe(true);
  });

  it("follows a test-support module's own imports into the consumed set", () => {
    const io = ioFromFiles(
      packageFiles("core", "export const root = 1;\n", {
        "deep.ts": "export const deep = 1;\n",
        "support.ts": 'import { deep } from "./deep.js";\nexport const support = deep;\n',
        "support.test.ts": 'import { support } from "./support.js";\nvoid support;\n',
      }),
    );

    const surface = measureTestConsumedSurface(TREES, io);

    expect(surface.sites.has(siteKey("packages/app/src/support.ts", "support"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/deep.ts", "deep"))).toBe(true);
  });

  it("records every export of a dynamically imported module", () => {
    const io = ioFromFiles(
      packageFiles("core", "export const root = 1;\n", {
        "events.ts": "export const one = 1;\nexport const two = 2;\n",
        "events.test.ts": 'const module = await import("./events.js");\nvoid module;\n',
      }),
    );

    const surface = measureTestConsumedSurface(TREES, io);

    expect(surface.sites.has(siteKey("packages/app/src/events.ts", "one"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/events.ts", "two"))).toBe(true);
  });

  it("follows a side-effect import without consuming the module's exports", () => {
    const io = ioFromFiles(
      packageFiles("core", "export const root = 1;\n", {
        "setup.ts": 'import { deep } from "./deep.js";\nexport const unread = deep;\n',
        "deep.ts": "export const deep = 1;\n",
        "setup.test.ts": 'import "./setup.js";\n',
      }),
    );

    const surface = measureTestConsumedSurface(TREES, io);

    expect(surface.sites.has(siteKey("packages/app/src/deep.ts", "deep"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/app/src/setup.ts", "unread"))).toBe(false);
  });

  it("enumerates only test-suffixed roots under the declared trees", () => {
    const io = ioFromFiles(
      packageFiles("core", "export const root = 1;\n", {
        "support.ts": "export const support = 1;\n",
        "support.test.ts": 'import { support } from "./support.js";\nvoid support;\n',
        "other.spec.ts": "export const spec = 1;\n",
      }),
    );

    const surface = measureTestConsumedSurface(TREES, io);

    expect(surface.roots).toEqual([
      "packages/app/src/other.spec.ts",
      "packages/app/src/support.test.ts",
    ]);
  });

  it("skips a non-source asset import without an unresolved-chain problem", () => {
    const io = ioFromFiles(
      packageFiles("core", "export const root = 1;\n", {
        "prompt.test.ts": 'import prompt from "./prompt.md?raw";\nvoid prompt;\n',
      }),
    );

    const surface = measureTestConsumedSurface(TREES, io);

    expect(surface.problems).toEqual([]);
    expect(surface.sites.size).toBe(0);
  });

  it("reports an unresolvable test import instead of consuming it", () => {
    const io = ioFromFiles(
      packageFiles("core", "export const root = 1;\n", {
        "broken.test.ts": 'import { gone } from "./missing.js";\nvoid gone;\n',
      }),
    );

    const surface = measureTestConsumedSurface(TREES, io);

    expect(surface.problems).toEqual([
      expect.stringContaining('cannot resolve import "./missing.js"'),
    ]);
    expect(surface.sites.size).toBe(0);
  });
});

describe("node-next resolver", () => {
  it("maps a .js specifier to its .ts source and supports index files", () => {
    const resolve = createNodeNextResolver(
      (file) =>
        ({
          "packages/app/src/mod.ts": "export const mod = 1;\n",
          "packages/app/src/folder/index.ts": "export const index = 1;\n",
        })[file],
      new Map([["@fixture/core", "packages/app/src/index.ts"]]),
    );

    expect(resolve("./mod.js", "packages/app/src/index.ts")).toEqual({
      kind: "file",
      file: "packages/app/src/mod.ts",
    });
    expect(resolve("./folder", "packages/app/src/index.ts")).toEqual({
      kind: "file",
      file: "packages/app/src/folder/index.ts",
    });
    expect(resolve("@fixture/core", "packages/authoring/src/index.ts")).toEqual({
      kind: "file",
      file: "packages/app/src/index.ts",
    });
    expect(resolve("node:fs", "packages/app/src/index.ts")).toEqual({ kind: "external" });
    expect(resolve("./gone.js", "packages/app/src/index.ts")).toEqual({ kind: "missing" });
  });
});

describe("test-consumed supplementary classification", () => {
  it("follows a workspace package specifier and the consumed declaration's type dependencies", () => {
    const io = ioFromFiles({
      ...packageFiles(
        "trailtest",
        'export { type FakeOutputRoute, type FakeOutputRouteInput } from "./fake.js";\nexport { runStub, type RunOptions } from "./runner.js";\n',
        {
          "fake.ts":
            "export interface FakeOutputRoute { readonly exitCode?: number }\nexport type FakeOutputRouteInput = string | FakeOutputRoute;\n",
          "runner.ts":
            'import type { FakeOutputRouteInput } from "./fake.js";\nexport interface RunOptions { readonly stubs: Readonly<Record<string, FakeOutputRouteInput>>; }\nexport function runStub(options: RunOptions): void { void options; }\n',
        },
        { private: true },
      ),
      ...packageFiles("sub-agents", "export const root = 1;\n", {
        "consumer.test.ts":
          'import { runStub, type FakeOutputRouteInput } from "@fixture/trailtest";\nvoid runStub;\ntype T = FakeOutputRouteInput;\n',
      }),
    });

    const surface = measureTestConsumedSurface([{ root: "packages/sub-agents" }], io);

    expect(surface.problems).toEqual([]);
    expect(surface.sites.has(siteKey("packages/trailtest/src/index.ts", "RunOptions"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/trailtest/src/runner.ts", "RunOptions"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/trailtest/src/index.ts", "FakeOutputRoute"))).toBe(
      true,
    );
    expect(surface.sites.has(siteKey("packages/trailtest/src/fake.ts", "FakeOutputRoute"))).toBe(
      true,
    );
  });

  it("records a typed pathToFileURL test-consumed file as test support", () => {
    const io = ioFromFiles({
      "scripts/inventory.ts":
        "export const VOCAB = 1;\nexport function discover(): number { return 1; }\n",
    });

    const surface = measureTestConsumedSurface([{ root: "packages/app" }], io, {
      testConsumedFiles: [
        { file: "scripts/inventory.ts", reason: "loaded via pathToFileURL in a test" },
      ],
      devToolingConfigs: [],
    });

    expect(surface.problems).toEqual([]);
    expect(surface.sites.has(siteKey("scripts/inventory.ts", "VOCAB"))).toBe(true);
    expect(surface.sites.has(siteKey("scripts/inventory.ts", "discover"))).toBe(true);
  });

  it("classifies exports consumed by a dev-tooling config as test support", () => {
    const io = ioFromFiles({
      "packages/dashboard/package.json": JSON.stringify({
        name: "@fixture/dashboard",
        private: true,
      }),
      "packages/dashboard/vite.config.ts":
        'import { plugin } from "./src/server/server";\nvoid plugin;\n',
      "packages/dashboard/src/server/server.ts": 'export { plugin } from "./plugin.js";\n',
      "packages/dashboard/src/server/plugin.ts":
        "export function plugin(): void {}\nexport function deadInternal(): void {}\n",
    });

    const surface = measureTestConsumedSurface([{ root: "packages/dashboard" }], io, {
      testConsumedFiles: [],
      devToolingConfigs: [
        { file: "packages/dashboard/vite.config.ts", reason: "fixture dev config" },
      ],
    });

    expect(surface.problems).toEqual([]);
    expect(surface.roots).toContain("packages/dashboard/vite.config.ts");
    expect(surface.sites.has(siteKey("packages/dashboard/src/server/server.ts", "plugin"))).toBe(
      true,
    );
    expect(surface.sites.has(siteKey("packages/dashboard/src/server/plugin.ts", "plugin"))).toBe(
      true,
    );
    expect(
      surface.sites.has(siteKey("packages/dashboard/src/server/plugin.ts", "deadInternal")),
    ).toBe(false);
  });

  it("uses empty default supplements for the generic checker", () => {
    expect(DEFAULT_SURFACE_CONSUMERS.testConsumedFiles).toEqual([]);
    expect(DEFAULT_SURFACE_CONSUMERS.devToolingConfigs).toEqual([]);
  });
});

describe("required-by-rule classification", () => {
  it("classifies roster owner symbols and distinct declaration sites, not re-export doors", () => {
    const io = ioFromFiles({
      "packages/app/src/owner.ts": "export const OwnerSymbol = 1;\n",
      "packages/app/src/types.ts": "export interface DistinctType { readonly value: number }\n",
      "packages/app/src/door.ts": 'export type { DistinctType } from "./types.js";\n',
      "packages/app/src/orphan.ts": "export const orphan = 1;\n",
    });
    const matcher = buildRequiredByRuleMatcher(
      [
        {
          root: "packages/app",
          concepts: [
            {
              ownerPath: "packages/app/src/owner.ts",
              symbols: ["OwnerSymbol"],
              distinctFrom: [{ types: ["DistinctType", "OtherType"] }],
            },
          ],
        },
      ],
      io,
    );
    const findings = [
      finding("packages/app/src/owner.ts", "OwnerSymbol"),
      finding("packages/app/src/types.ts", "DistinctType"),
      finding("packages/app/src/door.ts", "DistinctType"),
      finding("packages/app/src/orphan.ts", "orphan"),
    ];

    const classified = classifyFindings(
      findings,
      new Set(),
      new Set([
        siteKey("packages/app/src/types.ts", "DistinctType"),
        siteKey("packages/app/src/door.ts", "DistinctType"),
      ]),
      matcher,
    );

    expect(classified.map(({ file, surface }) => ({ file, surface }))).toEqual([
      { file: "packages/app/src/owner.ts", surface: "requiredByRule" },
      { file: "packages/app/src/types.ts", surface: "requiredByRule" },
      { file: "packages/app/src/door.ts", surface: "test" },
      { file: "packages/app/src/orphan.ts", surface: "internal" },
    ]);
  });
});
