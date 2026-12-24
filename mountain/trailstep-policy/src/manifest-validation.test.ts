import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  buildGraph,
  DEFAULT_RULE_REGISTRY,
  diskRuleContext,
  findRepoRoot,
  treeManifest,
} from "@mountain/arch";
import { assertManifestValid, manifestProblems, treeTsconfigPath } from "@mountain/policy";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ArchRegistry,
  type FolderLexicon,
  type FolderNameDeclaration,
  manifest,
  type RankGroup,
  type RuleId,
  type RuleSpec,
} from "./manifest.js";

const REPO_ROOT = findRepoRoot();
const tempRoots: string[] = [];

/**
 * Materialises only the folders the manifest declares, under a fresh temp root.
 * The validator is root-injected (T-4), so this is the seam the red phase uses:
 * delete one folder and the self-test must fail loudly without touching the repo.
 */
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), "trailstep-arch-manifest-"));
  tempRoots.push(root);

  for (const layer of manifest.ranks) {
    for (const group of layer.groups) {
      mkdirSync(join(root, group.root), { recursive: true });
    }
  }
  for (const group of manifest.unrankedGroups) {
    mkdirSync(join(root, group.root), { recursive: true });
  }
  for (const family of manifest.typeOnlyFamilies) {
    mkdirSync(join(root, family), { recursive: true });
    writeFileSync(join(root, family, `${basename(family)}.types.ts`), "");
  }
  // Pending contract families are folders only: their `.types.ts` door is the
  // W6 target, so the temp tree deliberately does not create it.
  for (const family of manifest.contractFamilyRoots) {
    mkdirSync(join(root, family), { recursive: true });
  }

  // Every tree root must exist with its group roots and tsconfig: a tree
  // without an adapter is a validation error, and this temp tree must represent
  // a valid registry (core's folders above are already materialized).
  for (const tree of manifest.trees) {
    mkdirSync(join(root, tree.root), { recursive: true });
    for (const layer of tree.ranks) {
      for (const group of layer.groups) {
        mkdirSync(join(root, group.root), { recursive: true });
      }
    }
    for (const group of tree.unrankedGroups) {
      mkdirSync(join(root, group.root), { recursive: true });
    }
    // A declared dispatcher must resolve like any other declared folder. The
    // literal tree union does not widen to `ArchTree`, so read it through the
    // shape the validator accepts instead of a member the literals omit.
    const dispatchers = (tree as { readonly dispatchers?: readonly string[] }).dispatchers ?? [];
    for (const dispatcher of dispatchers) {
      mkdirSync(join(root, dispatcher), { recursive: true });
    }
    const tsconfig = treeTsconfigPath(root, tree);
    mkdirSync(join(tsconfig, ".."), { recursive: true });
    writeFileSync(tsconfig, "{}\n");
  }
  // A coverage exemption must name a real folder (it is never a tree).
  for (const exemption of manifest.coverageExemptions) {
    mkdirSync(join(root, exemption.root), { recursive: true });
  }
  // Declared package roots carry their package.json manifest; the validator
  // checks that shape only when a package model is declared.
  for (const packageRoot of manifest.packageModel?.packages ?? []) {
    const tree = manifest.trees.find((candidate) => candidate.root === packageRoot);
    writeFileSync(
      join(root, packageRoot, "package.json"),
      `${JSON.stringify({ name: `fixture/${tree?.id ?? basename(packageRoot)}` })}\n`,
      "utf8",
    );
  }

  return root;
}

function problemCodes(problems: readonly { code: string }[]): string[] {
  return problems.map((problem) => problem.code);
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("manifest validation", () => {
  it("accepts the real manifest against the real tree", () => {
    expect(manifestProblems(manifest, REPO_ROOT)).toEqual([]);
  });

  it("accepts a temp tree that mirrors the declared folders", () => {
    expect(manifestProblems(manifest, tempTree())).toEqual([]);
  });

  it("requires a known rollout slice on every coverage exemption", () => {
    // The real set is empty (S3 retired every deferral), so the validator is
    // exercised with a temporary fixture exemption on a materialised temp tree.
    const root = tempTree();
    mkdirSync(join(root, "packages/deferred"), { recursive: true });
    const withDeferral = (deferredTo: string): ArchRegistry =>
      ({
        ...manifest,
        coverageExemptions: [
          {
            root: "packages/deferred",
            reason: "fixture: proves the deferral-slice validator stays wired",
            deferredTo,
          },
        ],
      }) as unknown as ArchRegistry;

    expect(problemCodes(manifestProblems(withDeferral("S9"), root))).toContain(
      "coverage-exemption-deferred-to-unknown",
    );
    expect(problemCodes(manifestProblems(withDeferral(""), root))).toContain(
      "coverage-exemption-deferred-to-missing",
    );
    expect(problemCodes(manifestProblems(withDeferral("S3"), root))).toEqual([]);
  });

  it("pins the committed sourceOutOfScope entries and rejects a root-eclipsing glob", () => {
    // DRAIN3 D6 (test infra): the root vitest.config.ts became shared
    // vitest.shared.ts and every package gained a vitest.config.ts, so the
    // toolchain exclusions grow 10 -> 17 entries.
    expect(manifest.sourceOutOfScope.map((entry) => entry.path)).toEqual([
      "scripts/**",
      "vitest.shared.ts",
      "engine/core/vitest.config.ts",
      "engine/authoring/vitest.config.ts",
      "engine/cli/vitest.config.ts",
      "mountain/flows/vitest.config.ts",
      "mountain/create-flows/vitest.config.ts",
      "engine/dashboard/vitest.config.ts",
      "engine/mcp/vitest.config.ts",
      "engine/provider-claude/vitest.config.ts",
      "engine/provider-codex/vitest.config.ts",
      "engine/provider-gemini/vitest.config.ts",
      "engine/provider-pi/vitest.config.ts",
      "mountain/sub-agents/vitest.config.ts",
      "engine/trailtest/vitest.config.ts",
      "mountain/arch/vitest.config.ts",
      "mountain/policy/vitest.config.ts",
      "mountain/trailstep-policy/vitest.config.ts",
      "mountain/arch/launch.mjs",
      "mountain/arch/typescript-loader.mjs",
      "mountain/trailstep-policy/launch.mjs",
    ]);
    for (const entry of manifest.sourceOutOfScope) {
      expect(entry.reason.trim(), entry.path).not.toBe("");
    }

    const withScope = (path: string): ArchRegistry =>
      ({
        ...manifest,
        // The S1 review's probe: one broad entry cleared a touched-but-
        // unanalyzed core file and stopped the static guard for the whole tree.
        sourceOutOfScope: [
          ...manifest.sourceOutOfScope,
          { path, reason: "probe: one reason must not clear a whole tree" },
        ],
      }) as unknown as ArchRegistry;

    for (const path of ["engine/core", "engine/core/**", "engine/core/*", "engine/**", "**"]) {
      const problems = manifestProblems(withScope(path), REPO_ROOT);
      expect(problemCodes(problems), path).toContain("source-out-of-scope-vacuous");
      expect(
        problems.find((problem) => problem.code === "source-out-of-scope-vacuous")?.message,
        path,
      ).toContain('tree root "engine/core"');
    }

    // Narrow records stay legal: a specific file, a subtree, and a nested
    // extension glob. The `.svelte` glob is a validator probe, not a committed
    // record: the dashboard declares its component adapter instead.
    for (const path of [
      "engine/core/vitest.config.ts",
      "engine/core/generated/**",
      "engine/dashboard/**/*.svelte",
    ]) {
      expect(problemCodes(manifestProblems(withScope(path), REPO_ROOT)), path).not.toContain(
        "source-out-of-scope-vacuous",
      );
    }
  });

  it("rejects a sourceOutOfScope entry without a path or a reason", () => {
    const withEntry = (entry: { path: string; reason: string }): ArchRegistry =>
      ({ ...manifest, sourceOutOfScope: [entry] }) as unknown as ArchRegistry;

    expect(
      problemCodes(manifestProblems(withEntry({ path: "  ", reason: "probe" }), REPO_ROOT)),
    ).toContain("source-out-of-scope-path-missing");
    expect(
      problemCodes(manifestProblems(withEntry({ path: "scripts/**", reason: "  " }), REPO_ROOT)),
    ).toContain("source-out-of-scope-reason-missing");
  });

  it("rejects a tree exclusion without a reason or with a vacuous glob", () => {
    const withExclude = (entry: { glob: string; reason: string }): ArchRegistry =>
      ({
        ...manifest,
        trees: manifest.trees.map((tree) =>
          tree.id === "arch" ? { ...tree, exclude: [entry] } : tree,
        ),
      }) as unknown as ArchRegistry;

    expect(
      problemCodes(manifestProblems(withExclude({ glob: "test/**", reason: " " }), REPO_ROOT)),
    ).toContain("tree-exclude-reason-missing");
    expect(
      problemCodes(manifestProblems(withExclude({ glob: "**", reason: "all" }), REPO_ROOT)),
    ).toContain("tree-exclude-vacuous");
    expect(
      problemCodes(
        manifestProblems(withExclude({ glob: "../escape/**", reason: "escape" }), REPO_ROOT),
      ),
    ).toContain("tree-glob-invalid");
    expect(
      problemCodes(
        manifestProblems(withExclude({ glob: "generated/**", reason: "build output" }), REPO_ROOT),
      ),
    ).toEqual([]);
  });

  it("fails loudly when a rank folder is deleted from a temp copy", () => {
    const root = tempTree();
    const deleted = join(root, "engine/core/src/internal/run-store");
    rmSync(deleted, { recursive: true });

    const problems = manifestProblems(manifest, root);

    expect(problemCodes(problems)).toContain("rank-root-missing");
    expect(problems.map((problem) => problem.message).join("\n")).toContain(
      'folder root "engine/core/src/internal/run-store" does not exist',
    );
    expect(() => assertManifestValid(manifest, root)).toThrowError(
      /Architecture manifest is invalid[\s\S]*rank-root-missing[\s\S]*engine\/core\/src\/internal\/run-store/,
    );
  });

  it("requires the evidence group's root to resolve like every rank group", () => {
    const evidenceRoot = "engine/core/src/internal/evidence";
    const declared = manifest.ranks
      .flatMap((layer): readonly RankGroup[] => layer.groups)
      .find((group) => group.name === "evidence");
    expect(declared).toMatchObject({ root: evidenceRoot, targetGroup: "evidence" });

    const root = tempTree();
    expect(manifestProblems(manifest, root)).toEqual([]);

    rmSync(join(root, evidenceRoot), { recursive: true });
    const problems = manifestProblems(manifest, root);

    expect(problemCodes(problems)).toContain("rank-root-missing");
    expect(problems.map((problem) => problem.message).join("\n")).toContain(evidenceRoot);
  });

  it("fails loudly when a declared type-only family folder is deleted", () => {
    const root = tempTree();
    rmSync(join(root, "engine/core/src/contracts/run-context"), { recursive: true });

    expect(problemCodes(manifestProblems(manifest, root))).toContain("family-folder-missing");
  });

  it("fails loudly when a declared type-only family has no front-door file", () => {
    const root = tempTree();
    rmSync(join(root, "engine/core/src/contracts/run-context/run-context.types.ts"));

    const problems = manifestProblems(manifest, root);

    expect(problemCodes(problems)).toContain("family-front-door-missing");
    expect(problems.map((problem) => problem.message).join("\n")).toContain(
      'declared type-only family "engine/core/src/contracts/run-context" has no front door "run-context.types.ts"',
    );
  });

  it("fails loudly when a family is declared whose front door does not exist", () => {
    // `contracts/failures` exists, but its front door is the value door
    // `failures.ts`; declaring it type-only must fail because there is no
    // `failures.types.ts` on disk. (Declaring `contracts/evidence` would pass
    // here by accident: it also carries a private `evidence.types.ts`.)
    const broken: ArchRegistry = {
      ...manifest,
      typeOnlyFamilies: [...manifest.typeOnlyFamilies, "engine/core/src/contracts/failures"],
    };

    expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain(
      "family-front-door-missing",
    );
  });

  it("fails loudly for a pending contract family whose folder does not exist", () => {
    const broken: ArchRegistry = {
      ...manifest,
      contractFamilyRoots: ["engine/core/src/contracts/does-not-exist"],
    };

    expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain(
      "contract-family-folder-missing",
    );
  });

  it("fails loudly when a folder is both materialized and pending", () => {
    // The W6 obligation is one declaration per family; the two lists are
    // disjoint so V-6/G8 have a single source for the door name.
    const broken: ArchRegistry = {
      ...manifest,
      contractFamilyRoots: ["engine/core/src/contracts/run-context"],
    };

    expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain(
      "contract-family-declared-twice",
    );
  });

  it("fails loudly for a duplicate pending contract family", () => {
    const broken: ArchRegistry = {
      ...manifest,
      contractFamilyRoots: ["engine/core/src/contracts/agents", "engine/core/src/contracts/agents"],
    };

    expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain(
      "contract-family-duplicate",
    );
  });

  it("fails loudly for a forbidden peer pair outside its rank", () => {
    const broken: ArchRegistry = {
      ...manifest,
      ranks: manifest.ranks.map((layer) =>
        layer.rank === 2
          ? { ...layer, forbiddenPeers: [{ from: "providers" as const, to: "execution" as const }] }
          : layer,
      ),
    };

    const problems = manifestProblems(broken, REPO_ROOT);

    expect(problemCodes(problems)).toContain("rank-forbidden-peer-foreign");
    expect(problems.map((problem) => problem.message).join("\n")).toContain(
      'forbids a peer import involving "execution", which rank 2 does not declare',
    );
  });

  it("fails loudly for a self-pair and a duplicate forbidden peer pair", () => {
    const selfPair: ArchRegistry = {
      ...manifest,
      ranks: manifest.ranks.map((layer) =>
        layer.rank === 2
          ? { ...layer, forbiddenPeers: [{ from: "providers" as const, to: "providers" as const }] }
          : layer,
      ),
    };
    expect(problemCodes(manifestProblems(selfPair, REPO_ROOT))).toContain(
      "rank-forbidden-peer-self",
    );

    const duplicatePair: ArchRegistry = {
      ...manifest,
      ranks: manifest.ranks.map((layer) =>
        layer.rank === 2
          ? {
              ...layer,
              forbiddenPeers: [
                { from: "providers" as const, to: "run-store" as const },
                { from: "run-store" as const, to: "providers" as const },
              ],
            }
          : layer,
      ),
    };
    expect(problemCodes(manifestProblems(duplicatePair, REPO_ROOT))).toContain(
      "rank-forbidden-peer-duplicate",
    );
  });

  it("fails loudly when a group is re-ranked into another rank's docGroups", () => {
    // The reviewer's mutation: `mcp-config` normally targets `providers` (rank 2);
    // pointing it at `execution` (rank 3) must be a problem.
    const reranked: ArchRegistry = {
      ...manifest,
      ranks: manifest.ranks.map((layer) =>
        layer.rank === 2
          ? {
              ...layer,
              groups: layer.groups.map((group) =>
                group.name === "mcp-config"
                  ? { ...group, targetGroup: "execution" as const }
                  : group,
              ),
            }
          : layer,
      ),
    };

    const problems = manifestProblems(reranked, REPO_ROOT);

    expect(problemCodes(problems)).toContain("rank-target-foreign");
    expect(problems.map((problem) => problem.message).join("\n")).toContain(
      'group "mcp-config" targets "execution", which rank 2 does not declare',
    );
  });

  it("rejects a group root nested inside another declared group root", () => {
    // `runtime` is legacy vocabulary used to avoid duplicating a shipped group
    // name; the root is the point: it sits strictly inside the evidence group
    // root, so G5 would classify the inner tree as a looser band root.
    const nestedGroup: RankGroup = {
      name: "runtime",
      root: "engine/core/src/internal/evidence/runtime",
      targetGroup: "evidence",
    };
    const nested: ArchRegistry = {
      ...manifest,
      ranks: manifest.ranks.map((layer) =>
        layer.rank === 3 ? { ...layer, groups: [...layer.groups, nestedGroup] } : layer,
      ),
    };
    const root = tempTree();
    mkdirSync(join(root, nestedGroup.root), { recursive: true });

    const problems = manifestProblems(nested, root);

    expect(problemCodes(problems)).toContain("group-root-nested");
    expect(problems.map((problem) => problem.message).join("\n")).toContain(
      'group root "engine/core/src/internal/evidence/runtime" is nested inside declared group root "engine/core/src/internal/evidence"',
    );
  });

  it("does not report a nested group root for the real manifest", () => {
    expect(problemCodes(manifestProblems(manifest, REPO_ROOT))).not.toContain("group-root-nested");
  });

  it("fails loudly when a docGroup is declared by more than one rank", () => {
    const duplicated: ArchRegistry = {
      ...manifest,
      ranks: manifest.ranks.map((layer) =>
        layer.rank === 1
          ? { ...layer, docGroups: [...layer.docGroups, "contracts" as const] }
          : layer,
      ),
    };

    expect(problemCodes(manifestProblems(duplicated, REPO_ROOT))).toContain(
      "rank-docgroup-duplicate",
    );
  });

  it("fails loudly when a rank owns no groups", () => {
    const emptyRank: ArchRegistry = {
      ...manifest,
      ranks: manifest.ranks.map((layer) => (layer.rank === 1 ? { ...layer, groups: [] } : layer)),
    };

    expect(problemCodes(manifestProblems(emptyRank, REPO_ROOT))).toContain("rank-groups-empty");
  });

  it("fails loudly for an exemption path that does not resolve", () => {
    const broken: ArchRegistry = {
      ...manifest,
      exemptions: [
        {
          rule: "G8",
          path: "engine/dashboard/does-not-exist",
          reason: "fixture: an invented exemption",
        },
      ],
    };

    const problems = manifestProblems(broken, REPO_ROOT);

    expect(problemCodes(problems)).toContain("exemption-path-missing");
    expect(problems.map((problem) => problem.message).join("\n")).toContain(
      '"engine/dashboard/does-not-exist" does not exist',
    );
  });

  it("fails loudly for an exemption without a reason", () => {
    const broken: ArchRegistry = {
      ...manifest,
      exemptions: [{ rule: "G8", path: "engine/dashboard", reason: "   " }],
    };

    expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain("exemption-reason-missing");
  });

  it("fails loudly when a strict rule loses its fix recipe", () => {
    const broken: ArchRegistry = {
      ...manifest,
      rules: {
        ...manifest.rules,
        G1: { ...(manifest.rules.G1 as RuleSpec), fix: "" },
      },
    };

    expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain("rule-fix-missing");
    expect(() => assertManifestValid(broken, REPO_ROOT)).toThrowError(/rule-fix-missing/);
  });

  it("fails loudly when ruleOrder and the rule table disagree", () => {
    const missingFromTable = Object.fromEntries(
      Object.entries(manifest.rules).filter(([ruleId]) => ruleId !== "G1"),
    ) as unknown as Readonly<Record<RuleId, RuleSpec>>;
    const withoutG1: ArchRegistry = { ...manifest, rules: missingFromTable };

    expect(problemCodes(manifestProblems(withoutG1, REPO_ROOT))).toContain("rule-missing");

    const withoutG1Order: ArchRegistry = {
      ...manifest,
      ruleOrder: manifest.ruleOrder.filter((ruleId) => ruleId !== "G1"),
    };

    expect(problemCodes(manifestProblems(withoutG1Order, REPO_ROOT))).toContain("rule-unlisted");
  });

  it("fails loudly for malformed rule conventions", () => {
    const emptyFolder: ArchRegistry = {
      ...manifest,
      conventions: { ...manifest.conventions, internalFolder: "" },
    };
    expect(problemCodes(manifestProblems(emptyFolder, REPO_ROOT))).toContain("convention-empty");

    const duplicateNames: ArchRegistry = {
      ...manifest,
      conventions: {
        ...manifest.conventions,
        bannedFolderNames: ["utils", "utils"],
      },
    };
    expect(problemCodes(manifestProblems(duplicateNames, REPO_ROOT))).toContain(
      "convention-list-duplicate",
    );

    const lowThreshold: ArchRegistry = {
      ...manifest,
      conventions: { ...manifest.conventions, repeatedPrefixThreshold: 1 },
    };
    expect(problemCodes(manifestProblems(lowThreshold, REPO_ROOT))).toContain(
      "convention-threshold-invalid",
    );

    const badSuffix: ArchRegistry = {
      ...manifest,
      conventions: { ...manifest.conventions, testSuffix: "test" },
    };
    expect(problemCodes(manifestProblems(badSuffix, REPO_ROOT))).toContain(
      "convention-suffix-invalid",
    );

    const pathAsName: ArchRegistry = {
      ...manifest,
      conventions: { ...manifest.conventions, reservedFilenames: ["src/index.ts"] },
    };
    expect(problemCodes(manifestProblems(pathAsName, REPO_ROOT))).toContain(
      "convention-not-a-name",
    );

    // A `/` entry can never equal a folder basename, so it silently disables
    // S-5 (banned names) or the fixture exemption (G5/T rules).
    const bannedPath: ArchRegistry = {
      ...manifest,
      conventions: { ...manifest.conventions, bannedFolderNames: ["src/utils"] },
    };
    expect(problemCodes(manifestProblems(bannedPath, REPO_ROOT))).toContain(
      "convention-not-a-name",
    );

    const fixturePath: ArchRegistry = {
      ...manifest,
      conventions: { ...manifest.conventions, fixtureFolderNames: ["src/fixtures"] },
    };
    expect(problemCodes(manifestProblems(fixturePath, REPO_ROOT))).toContain(
      "convention-not-a-name",
    );
  });

  it("fails loudly when the normative doc URI is missing", () => {
    const broken: ArchRegistry = { ...manifest, docUri: "  " };
    expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain("doc-uri-missing");
  });

  it("fails loudly for an unusable two-class folder budget", () => {
    const zeroOwner: ArchRegistry = {
      ...manifest,
      budgets: {
        ...manifest.budgets,
        folderWidth: { ...manifest.budgets.folderWidth, owner: { gate: 0 } },
      },
    };
    const ownerProblems = manifestProblems(zeroOwner, REPO_ROOT);
    expect(problemCodes(ownerProblems)).toContain("budget-invalid");
    expect(ownerProblems.map((problem) => problem.message).join("\n")).toContain(
      "folderWidth.owner.gate must be positive",
    );

    const zeroBandRoot: ArchRegistry = {
      ...manifest,
      budgets: {
        ...manifest.budgets,
        folderWidth: { ...manifest.budgets.folderWidth, bandRoot: { gate: 0 } },
      },
    };
    const bandProblems = manifestProblems(zeroBandRoot, REPO_ROOT);
    expect(problemCodes(bandProblems)).toContain("budget-invalid");
    expect(bandProblems.map((problem) => problem.message).join("\n")).toContain(
      "folderWidth.bandRoot.gate must be positive",
    );

    const inverted: ArchRegistry = {
      ...manifest,
      budgets: {
        ...manifest.budgets,
        folderWidth: { owner: { gate: 12 }, bandRoot: { gate: 8 } },
      },
    };
    expect(problemCodes(manifestProblems(inverted, REPO_ROOT))).toContain("budget-invalid");
  });

  it("fails loudly for a demotion below the noise threshold", () => {
    const broken: ArchRegistry = {
      ...manifest,
      demotions: [
        {
          rule: "G1",
          scope: { include: ["engine/core/**"] },
          from: "strict",
          to: "report",
          noiseCount: 1,
          reason: "fixture: one noisy PR",
          reviewedCommit: "0000000",
          expiresAt: "2027-01-31",
        },
      ],
    };

    expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain(
      "demotion-noise-below-threshold",
    );
  });

  it("accepts a demotion that satisfies the protocol", () => {
    const reviewed: ArchRegistry = {
      ...manifest,
      demotions: [
        {
          rule: "G1",
          scope: { include: ["engine/core/**"] },
          from: "strict",
          to: "report",
          noiseCount: manifest.demotionProtocol.minimumNoiseCount,
          reason: "fixture: measured noise across reviewed changes",
          reviewedCommit: "0000000",
          expiresAt: "2027-01-31",
        },
      ],
    };

    expect(manifestProblems(reviewed, REPO_ROOT)).toEqual([]);
  });

  describe("folder lexicon", () => {
    const lexicon: FolderLexicon = coreLexicon();
    const declaration: FolderNameDeclaration = {
      path: "engine/core/src/internal/execution",
      name: "execution",
      reason: "fixture: a deliberate name",
      finding: null,
      expires: "2027-01-10",
    };

    it("accepts the committed lexicon and an expired declaration", () => {
      // Expiry is the RULE's report (`declaration-expired`), never a validation
      // error: the policy must be able to record an overdue renewal.
      const expired: ArchRegistry = withCoreLexicon({
        ...lexicon,
        declarations: [{ ...declaration, expires: "2026-12-01" }],
      });

      expect(manifestProblems(expired, REPO_ROOT)).toEqual([]);
    });

    it("rejects a term that licenses a mechanism name", () => {
      const broken = withCoreLexicon({
        ...lexicon,
        terms: [{ concept: null, names: ["shared"] }],
      });

      expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain(
        "lexicon-term-name-mechanism",
      );
    });

    it("rejects a concept the roster does not declare", () => {
      const broken = withCoreLexicon({
        ...lexicon,
        terms: [{ concept: "a concept nobody owns", names: ["lexicon"] }],
      });

      expect(problemCodes(manifestProblems(broken, REPO_ROOT))).toContain(
        "lexicon-term-concept-unknown",
      );
    });

    it("rejects a name licensed twice and a malformed term name", () => {
      const duplicate = withCoreLexicon({
        ...lexicon,
        terms: [
          { concept: null, names: ["execution"] },
          { concept: null, names: ["execution"] },
        ],
      });
      const malformed = withCoreLexicon({
        ...lexicon,
        terms: [{ concept: null, names: ["Not_Kebab"] }],
      });

      expect(problemCodes(manifestProblems(duplicate, REPO_ROOT))).toContain(
        "lexicon-term-name-duplicate",
      );
      expect(problemCodes(manifestProblems(malformed, REPO_ROOT))).toContain(
        "lexicon-term-name-invalid",
      );
    });

    it("rejects an empty term list and a malformed review date", () => {
      const empty = withCoreLexicon({ ...lexicon, terms: [] });
      const undated = withCoreLexicon({ ...lexicon, reviewedOn: "12/12/2026" });

      expect(problemCodes(manifestProblems(empty, REPO_ROOT))).toContain("lexicon-terms-empty");
      expect(problemCodes(manifestProblems(undated, REPO_ROOT))).toContain(
        "lexicon-review-date-invalid",
      );
    });

    it("rejects a duplicate mechanism name and one S-5 already bans", () => {
      const broken = withCoreLexicon({
        ...lexicon,
        extraMechanismNames: ["utils", "types", "types"],
      });
      const codes = problemCodes(manifestProblems(broken, REPO_ROOT));

      expect(codes).toContain("lexicon-mechanism-name-repeated");
      expect(codes).toContain("lexicon-mechanism-name-duplicate");
    });

    it("rejects a declaration that cannot be honoured", () => {
      const missing = withCoreLexicon({
        ...lexicon,
        declarations: [{ ...declaration, path: "engine/core/src/internal/nope", name: "nope" }],
      });
      const renamed = withCoreLexicon({
        ...lexicon,
        declarations: [{ ...declaration, name: "exec" }],
      });
      const unexplained = withCoreLexicon({
        ...lexicon,
        declarations: [{ ...declaration, reason: "  " }],
      });
      const badExpiry = withCoreLexicon({
        ...lexicon,
        declarations: [{ ...declaration, expires: "2026-02-30" }],
      });
      const tooFar = withCoreLexicon({
        ...lexicon,
        declarations: [{ ...declaration, expires: "2027-12-31" }],
      });

      expect(problemCodes(manifestProblems(missing, REPO_ROOT))).toContain(
        "lexicon-declaration-folder-missing",
      );
      expect(problemCodes(manifestProblems(renamed, REPO_ROOT))).toContain(
        "lexicon-declaration-name-mismatch",
      );
      expect(problemCodes(manifestProblems(unexplained, REPO_ROOT))).toContain(
        "lexicon-declaration-reason-missing",
      );
      expect(problemCodes(manifestProblems(badExpiry, REPO_ROOT))).toContain(
        "lexicon-declaration-expires-invalid",
      );
      expect(problemCodes(manifestProblems(tooFar, REPO_ROOT))).toContain(
        "lexicon-declaration-expires-too-far",
      );
    });
  });
});

/** The committed core lexicon; the tests above only mutate copies of it. */
function coreLexicon(): FolderLexicon {
  const lexicon = manifest.folderLexicon;
  if (lexicon === undefined) {
    throw new Error("the core tree must declare a folder lexicon");
  }
  return lexicon;
}

function withCoreLexicon(lexicon: FolderLexicon | undefined): ArchRegistry {
  return {
    ...manifest,
    trees: manifest.trees.map((tree) =>
      tree.id === "core" ? { ...tree, folderLexicon: lexicon } : tree,
    ),
  };
}

describe("manifest validation: declared facts and rule homes", () => {
  it("pins TrailStep's declared rule-home vocabulary", () => {
    expect(manifest.ruleHomeVocabulary).toEqual([
      "path-resolution",
      "config-write",
      "terminal-state",
      "attempt-accounting",
      "schema-version",
      "run-identity",
    ]);
  });

  const FACT = {
    name: "events",
    artifact: "events.jsonl",
    writers: ["engine/core/src/internal/run-store/artifacts/event-log.ts"],
    readers: ["engine/core/src/internal/run-store/artifacts/event-log.ts"],
  };

  function withCoreFacts(
    facts: readonly unknown[],
    ruleHomes: readonly unknown[] = [...manifest.ruleHomes],
  ): ArchRegistry {
    return {
      ...manifest,
      facts,
      ruleHomes,
      trees: manifest.trees.map((tree) =>
        tree.id === "core" ? { ...tree, facts, ruleHomes } : tree,
      ),
    } as unknown as ArchRegistry;
  }

  it("rejects a duplicate fact name, a directory artifact, and a writer outside the tree", () => {
    expect(problemCodes(manifestProblems(withCoreFacts([FACT, { ...FACT }]), REPO_ROOT))).toContain(
      "fact-name-duplicate",
    );

    const directory = {
      ...FACT,
      name: "step dir",
      artifact: "steps/<NNNN>/",
    };
    expect(problemCodes(manifestProblems(withCoreFacts([directory]), REPO_ROOT))).toContain(
      "fact-artifact-directory",
    );

    const outside = {
      ...FACT,
      writers: ["engine/cli/src/internal/workflows/registry/registry.ts"],
    };
    expect(problemCodes(manifestProblems(withCoreFacts([outside]), REPO_ROOT))).toContain(
      "fact-writer-outside-tree",
    );

    const readerOutside = {
      ...FACT,
      readers: ["../escape.ts"],
    };
    expect(problemCodes(manifestProblems(withCoreFacts([readerOutside]), REPO_ROOT))).toContain(
      "fact-reader-path-invalid",
    );
  });

  it("rejects an unknown, duplicated, or malformed rule home", () => {
    const unknown = withCoreFacts(
      [FACT],
      [{ rule: "bogus-rule", home: "engine/core/src/internal/run-store/artifacts/paths.ts" }],
    );
    expect(problemCodes(manifestProblems(unknown, REPO_ROOT))).toContain("rule-home-rule-invalid");

    const duplicated = withCoreFacts(
      [FACT],
      [
        {
          rule: "path-resolution",
          home: "engine/core/src/internal/run-store/artifacts/paths.ts",
        },
        { rule: "path-resolution", home: "engine/core/src/internal/run-store/run-store.ts" },
      ],
    );
    expect(problemCodes(manifestProblems(duplicated, REPO_ROOT))).toContain("rule-home-duplicate");

    const malformed = withCoreFacts(
      [FACT],
      [{ rule: "path-resolution", home: "/absolute/path.ts" }],
    );
    expect(problemCodes(manifestProblems(malformed, REPO_ROOT))).toContain(
      "rule-home-path-invalid",
    );
  });
});

describe("TrailStep consumer-declared N-5 rule homes", () => {
  const coreTree = manifest.trees.find((tree) => tree.id === "core");
  if (coreTree === undefined) throw new Error("manifest has no core tree");
  const corePolicy = treeManifest(manifest, coreTree);
  const coreGraph = buildGraph({
    projectRoot: REPO_ROOT,
    tsconfig: join(REPO_ROOT, "engine", "core", "tsconfig.json"),
    manifest: corePolicy,
    includeTests: false,
  });

  function n5Diagnostics(policy: typeof corePolicy) {
    const module = DEFAULT_RULE_REGISTRY.get("N-5");
    if (module === undefined || module.appliesTo !== "per-tree") {
      throw new Error("built-in N-5 per-tree rule is missing");
    }
    return module
      .run(coreGraph, policy, diskRuleContext(coreGraph))
      .filter((d) => d.rule === "N-5");
  }

  function n5Codes(policy: typeof corePolicy): string[] {
    return n5Diagnostics(policy).map((diagnostic) => diagnostic.message.split(":")[0] ?? "");
  }

  it("pins the six TrailStep rule homes, symbol families and config-write exemption", () => {
    expect(coreTree.ruleHomes).toEqual([
      {
        rule: "path-resolution",
        home: "engine/core/src/internal/run-store/artifacts/paths.ts",
        symbols: ["runStatePath", "branchStatePath", "defaultRunsRoot"],
      },
      {
        rule: "config-write",
        home: "engine/cli/src/internal/project/config/transaction.ts",
        symbols: ["mutateConfigScopes", "mutateConfigScope"],
        allowOutsideTree: true,
      },
      {
        rule: "terminal-state",
        home: "engine/core/src/internal/run-store/events/lifecycle-cycle.ts",
        symbols: ["isLifecycleReopenEvent", "selectCurrentLifecycleCycle"],
      },
      {
        rule: "attempt-accounting",
        home: "engine/core/src/internal/run-store/run-state/attempts.ts",
        symbols: ["attemptBudget"],
      },
      {
        rule: "schema-version",
        home: "engine/core/src/contracts/run-state/run-state.types.ts",
        symbols: ["RUN_STATE_SCHEMA_VERSION"],
      },
      {
        rule: "run-identity",
        home: "engine/core/src/internal/run-store/run-identifier.ts",
        symbols: ["validateRunIdentifier"],
      },
    ]);
  });

  it("validates all six TrailStep rule homes against the real core tree", () => {
    expect(n5Codes(corePolicy)).toEqual([]);
  });

  it("fails closed when a rule home loses its symbol family or cross-tree exemption", () => {
    const wrongSymbolHome = {
      ...corePolicy,
      ruleHomes: corePolicy.ruleHomes.map((entry) =>
        entry.rule === "path-resolution"
          ? { ...entry, home: "engine/core/src/internal/run-store/run-store.ts" }
          : entry,
      ),
    };
    expect(n5Codes(wrongSymbolHome)).toContain("rule-home-shape-invalid");

    const missingExemption = {
      ...corePolicy,
      ruleHomes: corePolicy.ruleHomes.map((entry) => {
        if (entry.rule !== "config-write") return entry;
        const { allowOutsideTree: _omitted, ...rest } = entry;
        return rest;
      }),
    };
    expect(n5Codes(missingExemption)).toContain("rule-home-not-in-tree");

    const wrongConfigSymbol = {
      ...corePolicy,
      ruleHomes: corePolicy.ruleHomes.map((entry) =>
        entry.rule === "config-write" ? { ...entry, symbols: ["missingConfigSymbol"] } : entry,
      ),
    };
    expect(n5Codes(wrongConfigSymbol)).toContain("rule-home-shape-invalid");
  });
});
