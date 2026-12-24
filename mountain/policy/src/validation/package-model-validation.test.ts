import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type ArchRegistry, loadArchRegistry, manifestProblems } from "../index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project(
  manifest: Record<string, unknown>,
  files: Readonly<Record<string, string>> = {},
): string {
  const root = mkdtempSync(join(tmpdir(), "arch-policy-package-model-"));
  roots.push(root);
  mkdirSync(join(root, ".mountain"), { recursive: true });
  writeFileSync(
    join(root, ".mountain", "arch.manifest.json"),
    JSON.stringify({ schemaVersion: 1, ...manifest }),
    "utf8",
  );
  writeFileSync(join(root, "tsconfig.json"), "{}\n", "utf8");
  for (const [file, source] of Object.entries(files)) {
    const absolute = join(root, file);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, source, "utf8");
  }
  return root;
}

function packageFiles(
  packageRoots: readonly string[],
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const files: Record<string, string> = { ...extra };
  for (const packageRoot of packageRoots) {
    files[`${packageRoot}/package.json`] = JSON.stringify({
      name: `@fixture/${packageRoot.replace(/[^a-z0-9]+/giu, "-")}`,
    });
    files[`${packageRoot}/tsconfig.json`] = "{}\n";
  }
  return files;
}

function problemsFor(
  manifest: Record<string, unknown>,
  files: Readonly<Record<string, string>>,
): readonly { readonly code: string; readonly message: string }[] {
  const root = project(manifest, files);
  const loaded = loadArchRegistry(root) as ArchRegistry;
  return manifestProblems(loaded, root);
}

describe("declared package model validation", () => {
  it("accepts canonical package roots that match declared tree roots", () => {
    const manifest = {
      trees: [
        { id: "a", root: "packages/a" },
        { id: "b", root: "packages/b" },
      ],
      packageModel: { packages: ["packages/a", "packages/b"] },
    };
    expect(problemsFor(manifest, packageFiles(["packages/a", "packages/b"]))).toEqual([]);

    const rootTree = {
      trees: [{ id: "site", root: "." }],
      packageModel: { packages: ["."] },
    };
    expect(
      problemsFor(rootTree, {
        "package.json": JSON.stringify({ name: "@fixture/site" }),
      }),
    ).toEqual([]);
  });

  it("rejects declared package roots with no matching tree, with or without an exemption", () => {
    const files = packageFiles(["packages/a", "."]);
    const base = {
      trees: [{ id: "site", root: "." }],
      packageModel: { packages: ["packages/a"] },
    };
    for (const extra of [
      {},
      {
        coverageDeferralSlices: ["packages"],
        coverageExemptions: [
          { root: "packages/a", reason: "deferred fixture", deferredTo: "packages" },
        ],
      },
    ]) {
      const problems = problemsFor({ ...base, ...extra }, files);
      expect(
        problems.some(
          (problem) =>
            problem.code === "package-model-root-unlisted" &&
            problem.message.includes("packageModel.packages[0]") &&
            problem.message.includes('"packages/a"') &&
            problem.message.includes("tree"),
        ),
        JSON.stringify(problems),
      ).toBe(true);
    }

    const rootPackageProblems = problemsFor(
      {
        trees: [{ id: "app", root: "app" }],
        packageModel: { packages: ["."] },
      },
      { ...packageFiles(["app"]), "package.json": JSON.stringify({ name: "@fixture/root" }) },
    );
    expect(
      rootPackageProblems.some(
        (problem) =>
          problem.code === "package-model-root-unlisted" &&
          problem.message.includes("packageModel.packages[0]") &&
          problem.message.includes('"."'),
      ),
      JSON.stringify(rootPackageProblems),
    ).toBe(true);
  });

  it("rejects non-canonical aliases and detects duplicates after canonicalization", () => {
    const base = {
      trees: [{ id: "a", root: "packages/a" }],
    };
    const files = packageFiles(["packages/a"]);
    for (const alias of ["./packages/a", "packages/a/", "packages//a", "packages/./a"]) {
      const problems = problemsFor({ ...base, packageModel: { packages: [alias] } }, files);
      expect(
        problems.some(
          (problem) =>
            problem.code === "package-model-root-invalid" &&
            problem.message.includes("packageModel.packages[0]") &&
            problem.message.includes(`"${alias}"`) &&
            problem.message.includes('"packages/a"'),
        ),
        `${alias}: ${JSON.stringify(problems)}`,
      ).toBe(true);
    }

    for (const escaping of ["../packages/a", "packages/../a", "packages/a/.."]) {
      expect(
        problemsFor({ ...base, packageModel: { packages: [escaping] } }, files).some(
          (problem) =>
            problem.code === "package-model-root-invalid" &&
            problem.message.includes("packageModel.packages[0]"),
        ),
        escaping,
      ).toBe(true);
    }

    const duplicate = problemsFor(
      { ...base, packageModel: { packages: ["packages/a", "packages/a/"] } },
      files,
    );
    expect(
      duplicate.some(
        (problem) =>
          problem.code === "package-model-root-duplicate" &&
          problem.message.includes("packageModel.packages[1]") &&
          problem.message.includes('"packages/a/"') &&
          problem.message.includes('"packages/a"'),
      ),
      JSON.stringify(duplicate),
    ).toBe(true);

    const canonicalFirst = problemsFor(
      { ...base, packageModel: { packages: ["./packages/a", "packages/a"] } },
      files,
    );
    expect(
      canonicalFirst.some((problem) => problem.code === "package-model-root-duplicate"),
      JSON.stringify(canonicalFirst),
    ).toBe(true);
    expect(
      canonicalFirst.some((problem) => problem.code === "package-model-root-invalid"),
      JSON.stringify(canonicalFirst),
    ).toBe(true);
  });
});
