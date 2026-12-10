/**
 * In-memory workspaces for G9. They are plain data, not checked-in TypeScript,
 * so the evaluator is exercised without touching the real repository.
 *
 * The pass case proves the legal downward edge, the ignored dev-only edge, and
 * a package with no workspace dependency. The fail case carries one defect per
 * class: upward, equal-layer, deep specifier, and undeclared import.
 */

import type { RepoLevelRuleId } from "../../../manifest.js";
import type { PackageInfo, PackageInput, PackageSourceFile } from "./package-types.js";

export interface PackageRuleFixture {
  readonly pass: PackageInput;
  readonly fail: PackageInput;
}

interface FixturePackageSpec {
  readonly id: string;
  readonly name: string;
  readonly layer: string;
  readonly dependencies?: readonly string[];
  readonly peerDependencies?: readonly string[];
  readonly devDependencies?: readonly string[];
  readonly files?: readonly PackageSourceFile[];
}

function sourceFile(path: string, imported: readonly string[], isTest = false): PackageSourceFile {
  return {
    path,
    isTest,
    specifiers: imported.map((specifier) => ({
      specifier,
      kind: "value",
      line: 1,
      column: 1,
    })),
  };
}

function fixturePackage(spec: FixturePackageSpec): PackageInfo {
  return {
    id: spec.id,
    root: `packages/${spec.id}`,
    layer: spec.layer,
    name: spec.name,
    dependencies: spec.dependencies ?? [],
    peerDependencies: spec.peerDependencies ?? [],
    devDependencies: spec.devDependencies ?? [],
    files: spec.files ?? [],
  };
}

export const PACKAGE_RULE_FIXTURES: Readonly<Record<RepoLevelRuleId, PackageRuleFixture>> = {
  G9: {
    // Legal downward edges, a dev-only edge ignored in the upward direction,
    // and a package with no workspace dependencies at all.
    pass: {
      treeLayers: ["base", "middle", "top"],
      packages: [
        fixturePackage({
          id: "p-base",
          name: "@fixture/base",
          layer: "base",
          devDependencies: ["@fixture/top"],
          files: [
            sourceFile("packages/p-base/src/index.ts", []),
            // If dev-only source edges constrained layering, base → top would
            // be upward; the test file's import must stay invisible.
            sourceFile("packages/p-base/src/index.test.ts", ["@fixture/top"], true),
          ],
        }),
        fixturePackage({
          id: "p-middle",
          name: "@fixture/middle",
          layer: "middle",
          dependencies: ["@fixture/base"],
          files: [sourceFile("packages/p-middle/src/index.ts", ["@fixture/base"])],
        }),
        fixturePackage({
          id: "p-top",
          name: "@fixture/top",
          layer: "top",
          dependencies: ["@fixture/middle"],
          files: [sourceFile("packages/p-top/src/index.ts", ["@fixture/middle"])],
        }),
        fixturePackage({
          id: "p-isolated",
          name: "@fixture/isolated",
          layer: "middle",
          files: [sourceFile("packages/p-isolated/src/index.ts", [])],
        }),
      ],
    },
    // One defect per class. `surfaces → runtime` is legal and stays silent.
    fail: {
      treeLayers: ["runtime", "surfaces", "products"],
      packages: [
        fixturePackage({
          id: "p-runtime",
          name: "@fixture/runtime",
          layer: "runtime",
        }),
        fixturePackage({
          id: "p-runtime-up",
          name: "@fixture/runtime-up",
          layer: "runtime",
          dependencies: ["@fixture/surfaces"],
        }),
        fixturePackage({
          id: "p-shared",
          name: "@fixture/shared",
          layer: "runtime",
        }),
        fixturePackage({
          id: "p-undeclared",
          name: "@fixture/undeclared",
          layer: "runtime",
        }),
        fixturePackage({
          id: "p-surfaces",
          name: "@fixture/surfaces",
          layer: "surfaces",
          dependencies: ["@fixture/runtime", "@fixture/shared"],
          files: [
            sourceFile("packages/p-surfaces/src/index.ts", [
              "@fixture/runtime",
              "@fixture/shared/deep/entry",
              "@fixture/undeclared",
            ]),
          ],
        }),
        fixturePackage({
          id: "p-same-a",
          name: "@fixture/same-a",
          layer: "surfaces",
          dependencies: ["@fixture/same-b"],
        }),
        fixturePackage({
          id: "p-same-b",
          name: "@fixture/same-b",
          layer: "surfaces",
        }),
      ],
    },
  },
};

/** Every package.json and source path a fixture names, for `arch:explain`. */
export function packageFixtureFiles(input: PackageInput): readonly string[] {
  const files = new Set<string>();
  for (const pkg of input.packages) {
    files.add(`${pkg.root}/package.json`);
    for (const file of pkg.files) {
      files.add(file.path);
    }
  }
  return [...files].sort();
}
