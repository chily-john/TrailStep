import { describe, expect, it } from "vitest";
import type { DeadCodeFinding } from "../knip-report.js";
import {
  createNodeNextResolver,
  discoverWorkspacePackages,
  type SurfaceIo,
} from "./discovery/discovery.js";
import { classifyFindings, measureDeclaredPublicSurface } from "./public-surface.js";

/** The door keeps `siteKey` private; the test pins the same wire format. */
function siteKey(file: string, symbol: string): string {
  return `${file}\u0000${symbol}`;
}

function ioFromFiles(files: Record<string, string>): SurfaceIo {
  const readText = (file: string): string | undefined => files[file];
  const directories = (dir: string): readonly string[] => {
    const prefix = `${dir}/`;
    const names = new Set<string>();
    for (const file of Object.keys(files)) {
      if (!file.startsWith(prefix)) {
        continue;
      }
      const remainder = file.slice(prefix.length);
      const [name] = remainder.split("/");
      if (name !== undefined && remainder.includes("/")) {
        names.add(name);
      }
    }
    return [...names].sort();
  };

  return {
    readText,
    listDirectories: directories,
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
  const files: Record<string, string> = {
    [`packages/${pkg}/package.json`]: JSON.stringify({
      name: `@trailstep/${pkg}`,
      ...(options.private === true ? { private: true } : {}),
    }),
  };
  if (entry !== null) {
    files[`packages/${pkg}/src/index.ts`] = entry;
  }
  for (const [file, text] of Object.entries(sources)) {
    files[`packages/${pkg}/src/${file}`] = text;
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

    expect(discovery.published.map(({ name }) => name)).toEqual(["@trailstep/core"]);
    expect(discovery.workspace.map(({ name, published }) => ({ name, published }))).toEqual([
      { name: "@trailstep/core", published: true },
      { name: "@trailstep/dashboard", published: false },
    ]);
  });

  it("rejects a published package without an entry", () => {
    const io = ioFromFiles(packageFiles("core", null, {}, {}));

    expect(() => discoverWorkspacePackages(io)).toThrow(
      "is published but packages/core/src/index.ts",
    );
  });

  it("rejects a malformed package.json", () => {
    const io = ioFromFiles({ "packages/core/package.json": "{" });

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
    expect(surface.sites.has(siteKey("packages/core/src/index.ts", "orphan"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/core/src/anchor.ts", "orphan"))).toBe(true);
  });

  it("follows a transitive barrel to the declaring module", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export { impl } from "./middle.js";\n', {
        "middle.ts": 'export { impl } from "./impl.js";\n',
        "impl.ts": "export const impl = 1;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/core/src/middle.ts", "impl"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/core/src/impl.ts", "impl"))).toBe(true);
  });

  it("keeps aliases distinct at each re-export site", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export { original as renamed } from "./impl.js";\n', {
        "impl.ts": "export const original = 1;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/core/src/index.ts", "renamed"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/core/src/impl.ts", "original"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/core/src/impl.ts", "renamed"))).toBe(false);
  });

  it("includes every name of a star re-export", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export * from "./star.js";\n', {
        "star.ts": "export const one = 1;\nexport type Two = string;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/core/src/star.ts", "one"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/core/src/star.ts", "Two"))).toBe(true);
  });

  it("includes a namespace re-export and the names it exposes", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export * as everything from "./star.js";\n', {
        "star.ts": "export const one = 1;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/core/src/index.ts", "everything"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/core/src/star.ts", "one"))).toBe(true);
  });

  it("includes type-only re-exports", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export type { Shape } from "./shape.js";\n', {
        "shape.ts": "export type Shape = { value: number };\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/core/src/shape.ts", "Shape"))).toBe(true);
  });

  it("includes every export under the api/ seam even when the entry omits it", () => {
    const io = ioFromFiles(
      packageFiles("core", "export const root = 1;\n", {
        "api/authoring.ts": "export type PublicType = string;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/core/src/api/authoring.ts", "PublicType"))).toBe(
      true,
    );
  });

  it("follows a bare workspace specifier to the other package's entry", () => {
    const io = ioFromFiles({
      ...packageFiles("core", "export const coreValue = 1;\n", {}),
      ...packageFiles("authoring", 'export { coreValue } from "@trailstep/core";\n', {}),
    });

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/core/src/index.ts", "coreValue"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/authoring/src/index.ts", "coreValue"))).toBe(true);
  });

  it("never adds an internal export of a re-exported module", () => {
    const io = ioFromFiles(
      packageFiles("core", 'export { used } from "./module.js";\n', {
        "module.ts": "export const used = 1;\nexport const internalOnly = 2;\n",
      }),
    );

    const surface = measureDeclaredPublicSurface(io);

    expect(surface.sites.has(siteKey("packages/core/src/module.ts", "used"))).toBe(true);
    expect(surface.sites.has(siteKey("packages/core/src/module.ts", "internalOnly"))).toBe(false);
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
      finding("packages/core/src/index.ts", "exported"),
      finding("packages/core/src/module.ts", "exported"),
      finding("packages/core/src/module.ts", "orphan"),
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
});

describe("node-next resolver", () => {
  it("maps a .js specifier to its .ts source and supports index files", () => {
    const resolve = createNodeNextResolver(
      (file) =>
        ({
          "packages/core/src/mod.ts": "export const mod = 1;\n",
          "packages/core/src/folder/index.ts": "export const index = 1;\n",
        })[file],
      new Map([["@trailstep/core", "packages/core/src/index.ts"]]),
    );

    expect(resolve("./mod.js", "packages/core/src/index.ts")).toEqual({
      kind: "file",
      file: "packages/core/src/mod.ts",
    });
    expect(resolve("./folder", "packages/core/src/index.ts")).toEqual({
      kind: "file",
      file: "packages/core/src/folder/index.ts",
    });
    expect(resolve("@trailstep/core", "packages/authoring/src/index.ts")).toEqual({
      kind: "file",
      file: "packages/core/src/index.ts",
    });
    expect(resolve("node:fs", "packages/core/src/index.ts")).toEqual({ kind: "external" });
    expect(resolve("./gone.js", "packages/core/src/index.ts")).toEqual({ kind: "missing" });
  });
});
