import { describe, expect, it } from "vitest";
import { findRepoRoot } from "../../../../repo/repo.js";
import { manifest } from "../../../manifest.js";
import {
  collectPackageInput,
  evaluatePackageRule,
  PACKAGE_RULE_FIXTURES,
  type PackageInfo,
  type PackageInput,
} from "./package.js";

const REPO_ROOT = findRepoRoot();

function withEdge(
  input: PackageInput,
  from: string,
  to: string,
  location: "dependencies" | "devDependencies" = "dependencies",
): PackageInput {
  return {
    ...input,
    packages: input.packages.map((pkg) =>
      pkg.name === from ? { ...pkg, [location]: [...pkg[location], to] } : pkg,
    ),
  };
}

function packageByName(input: PackageInput, name: string): PackageInfo {
  const pkg = input.packages.find((candidate) => candidate.name === name);
  if (pkg === undefined) {
    throw new Error(`fixture package "${name}" is missing`);
  }
  return pkg;
}

function messages(input: PackageInput): readonly string[] {
  return evaluatePackageRule(manifest, input).map((diagnostic) => diagnostic.message);
}

describe("G9 package boundary rule", () => {
  it("passes legal downward edges, a no-workspace-dependency package and dev-only edges", () => {
    const input = PACKAGE_RULE_FIXTURES.G9.pass;

    expect(evaluatePackageRule(manifest, input)).toEqual([]);
    // The no-workspace-dependency case is real, not vacuous.
    expect(packageByName(input, "@fixture/isolated").dependencies).toEqual([]);
    // The ignored edge is the dev-only one: top is above base, so counting it
    // would fail; the test file's import must stay invisible.
    expect(packageByName(input, "@fixture/base").devDependencies).toEqual(["@fixture/top"]);
  });

  it("reports one defect per class on the failing workspace", () => {
    const diagnostics = evaluatePackageRule(manifest, PACKAGE_RULE_FIXTURES.G9.fail);

    expect(diagnostics.map((diagnostic) => diagnostic.message.split(":")[0])).toEqual([
      "package-layer-upward",
      "package-layer-upward",
      "package-deep-specifier",
      "package-undeclared-dependency",
    ]);
    expect(diagnostics[0]?.message).toContain("above");
    expect(diagnostics[1]?.message).toContain("same layer");
  });

  it("fails an equal-layer edge, exactly like an upward edge", () => {
    const input = PACKAGE_RULE_FIXTURES.G9.pass;
    const equal = withEdge(input, "@fixture/isolated", "@fixture/middle");

    const diagnostics = evaluatePackageRule(manifest, equal);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("same layer");
    expect(diagnostics[0]?.file).toBe("packages/p-isolated/package.json");
  });

  it("ignores a dev-only declaration but catches a production source import", () => {
    const input = PACKAGE_RULE_FIXTURES.G9.pass;
    // `base -> top` is upward and production: the rule must see it.
    const production = withEdge(input, "@fixture/base", "@fixture/top", "dependencies");
    expect(messages(production).some((message) => message.startsWith("package-layer-upward"))).toBe(
      true,
    );

    // The same edge as a dev dependency stays invisible.
    const dev = withEdge(input, "@fixture/base", "@fixture/top", "devDependencies");
    expect(evaluatePackageRule(manifest, dev)).toEqual([]);
  });

  it("treats a dev-only import as undeclared only when nothing declares it", () => {
    const input = PACKAGE_RULE_FIXTURES.G9.pass;
    const withUnknownImport: PackageInput = {
      ...input,
      packages: input.packages.map((pkg) =>
        pkg.name === "@fixture/middle"
          ? {
              ...pkg,
              files: [
                ...pkg.files,
                {
                  path: "packages/p-middle/src/extra.test.ts",
                  isTest: true,
                  specifiers: [
                    { specifier: "@fixture/isolated", kind: "value", line: 1, column: 1 },
                  ],
                },
              ],
            }
          : pkg,
      ),
    };
    expect(messages(withUnknownImport)).toEqual([
      expect.stringContaining("package-undeclared-dependency"),
    ]);

    // A dev declaration satisfies the declaration check (the open dev-surface
    // issue is a layering/declaration concern, not this rule's).
    const withDev = withEdge(
      withUnknownImport,
      "@fixture/middle",
      "@fixture/isolated",
      "devDependencies",
    );
    expect(evaluatePackageRule(manifest, withDev)).toEqual([]);
  });

  it("requires a production declaration for a production value import", () => {
    const low: PackageInfo = {
      ...packageByName(PACKAGE_RULE_FIXTURES.G9.pass, "@fixture/base"),
      id: "low",
      name: "@fixture/low",
      layer: "low",
      dependencies: [],
      peerDependencies: [],
      devDependencies: [],
      files: [],
    };
    const high = (kind: "value" | "type"): PackageInfo => ({
      ...packageByName(PACKAGE_RULE_FIXTURES.G9.pass, "@fixture/middle"),
      id: "high",
      name: "@fixture/high",
      layer: "high",
      dependencies: [],
      peerDependencies: [],
      devDependencies: ["@fixture/low"],
      files: [
        {
          path: "packages/high/src/index.ts",
          isTest: false,
          specifiers: [{ specifier: "@fixture/low", kind, line: 1, column: 1 }],
        },
      ],
    });
    const input = (kind: "value" | "type"): PackageInput => ({
      treeLayers: ["low", "high"],
      packages: [low, high(kind)],
    });

    // A dev declaration is not a runtime dependency for production code.
    expect(messages(input("value"))).toEqual([
      expect.stringContaining("package-undeclared-dependency"),
    ]);
    // A type-only import is erased at runtime and is not this check's concern.
    expect(evaluatePackageRule(manifest, input("type"))).toEqual([]);
  });

  it("flips a seeded edge when treeLayers is reordered, with no rule edit", () => {
    const input: PackageInput = {
      treeLayers: ["base", "middle"],
      packages: [
        { ...packageByName(PACKAGE_RULE_FIXTURES.G9.pass, "@fixture/base"), files: [] },
        {
          ...packageByName(PACKAGE_RULE_FIXTURES.G9.pass, "@fixture/middle"),
          dependencies: ["@fixture/base"],
        },
      ],
    };

    expect(evaluatePackageRule(manifest, input)).toEqual([]);
    const reversed = evaluatePackageRule(manifest, {
      ...input,
      treeLayers: [...input.treeLayers].reverse(),
    });
    expect(reversed).toHaveLength(1);
    expect(reversed[0]?.message).toContain("package-layer-upward");
  });

  it("fails closed on an unknown layer and a duplicate package name", () => {
    const input = PACKAGE_RULE_FIXTURES.G9.pass;
    expect(() =>
      evaluatePackageRule(manifest, {
        ...input,
        packages: input.packages.map((pkg) =>
          pkg.name === "@fixture/top" ? { ...pkg, layer: "does-not-exist" } : pkg,
        ),
      }),
    ).toThrowError(/does-not-exist/);

    expect(() =>
      evaluatePackageRule(manifest, {
        ...input,
        packages: [
          ...input.packages,
          { ...packageByName(input, "@fixture/top"), id: "p-top-clone" },
        ],
      }),
    ).toThrowError(/declared by more than one tree/);
  });
});

describe("G9 over the real workspace", () => {
  it("is clean on the committed registry and driven by its treeLayers order", () => {
    const input = collectPackageInput(manifest, REPO_ROOT);
    expect(input.packages.map((pkg) => pkg.name)).toContain("@trailstep/mcp");
    expect(evaluatePackageRule(manifest, input)).toEqual([]);

    // Reordering the project's layer list alone must reclassify real edges.
    const reversed = evaluatePackageRule(manifest, {
      ...input,
      treeLayers: [...input.treeLayers].reverse(),
    });
    expect(reversed.length).toBeGreaterThan(0);
    expect(
      reversed.every((diagnostic) => diagnostic.message.startsWith("package-layer-upward")),
    ).toBe(true);
  }, 30_000);

  it("catches a seeded upward edge and a seeded deep specifier on the real model", () => {
    const input = collectPackageInput(manifest, REPO_ROOT);
    const seeded: PackageInput = {
      ...input,
      packages: input.packages.map((pkg) =>
        pkg.name === "@trailstep/core"
          ? {
              ...pkg,
              dependencies: [...pkg.dependencies, "@trailstep/cli"],
              files: [
                ...pkg.files,
                {
                  path: "packages/core/src/package-import.ts",
                  isTest: false,
                  specifiers: [
                    {
                      specifier: "@trailstep/cli/package.json",
                      kind: "value",
                      line: 1,
                      column: 1,
                    },
                  ],
                },
              ],
            }
          : pkg,
      ),
    };

    const diagnostics = evaluatePackageRule(manifest, seeded);
    expect(diagnostics.map((diagnostic) => diagnostic.message.split(":")[0])).toEqual([
      "package-layer-upward",
      "package-deep-specifier",
    ]);
  }, 30_000);
});
