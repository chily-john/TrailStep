import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { manifest } from "../arch/arch.js";
import type { GitResult, GitRunner } from "./changed.js";
import {
  compareRatchet,
  executeRatchet,
  formatRatchetChange,
  type RatchetEntry,
  type RatchetPolicy,
  ratchetJson,
  ratchetScorecardProblems,
  renderRatchet,
  runRatchet,
} from "./ratchet.js";
import type { ArchReport } from "./report.js";

function entry(id: string, strictViolations: number, gate: "block" | "report"): RatchetEntry {
  return { id, strictViolations, gate };
}

const CLEAN_BLOCK: readonly RatchetEntry[] = [
  entry("core", 0, "block"),
  entry("dashboard", 0, "report"),
];

/** A fixture policy: the committed manifest with one owner-width gate override. */
function policyWithOwnerGate(gate: number): RatchetPolicy {
  return {
    trees: [],
    registry: {
      ...manifest,
      budgets: {
        ...manifest.budgets,
        folderWidth: {
          ...manifest.budgets.folderWidth,
          owner: { gate },
        },
      },
    },
  };
}

/** The test policy used by the orchestration stubs (no base module import). */
const SAME_POLICY: RatchetPolicy = { trees: [], registry: manifest };

/**
 * The ratchet reads only `trees[].id` and `scorecard.trees[]`; the rest of a
 * report is not its input, so the stub is deliberately not a full graph build.
 */
function measurement(entries: readonly RatchetEntry[], analyzed?: readonly string[]): ArchReport {
  return {
    trees: (analyzed ?? entries.map((item) => item.id)).map((id) => ({ tree: { id } })),
    packages: { diagnostics: [] },
    scorecard: { trees: entries },
  } as unknown as ArchReport;
}

interface FakeGit {
  readonly git: GitRunner;
  readonly calls: readonly (readonly string[])[];
}

function gitResult(stdout: string, ok = true): GitResult {
  return { ok, stdout, stderr: "" };
}

/** Routes git by its argument vector; records every call for assertions. */
function fakeGit(handler: (args: readonly string[]) => GitResult | undefined): FakeGit {
  const calls: string[][] = [];
  const git: GitRunner = (args) => {
    calls.push([...args]);
    return (
      handler(args) ?? {
        ok: false,
        stdout: "",
        stderr: `unexpected: git ${args.join(" ")}`,
      }
    );
  };
  return { git, calls };
}

const BASE_SHA = "b".repeat(40);
const HEAD_SHA = "h".repeat(40);

/**
 * A git that answers the merge-base question and materialises the worktree, so
 * the cleanup assertion has a real directory to observe.
 */
function ratchetGit(
  options: {
    readonly mergeBaseArgs?: readonly string[];
    readonly addFails?: boolean;
    readonly removeFails?: boolean;
    readonly manifestSource?: string;
  } = {},
): FakeGit {
  return fakeGit((args) => {
    const command = args.join(" ");
    if (command.startsWith("rev-parse --verify --quiet ")) {
      return gitResult(`${BASE_SHA}\n`);
    }
    if (command === `merge-base HEAD ${BASE_SHA}`) {
      return gitResult(
        `${options.mergeBaseArgs === undefined ? BASE_SHA : options.mergeBaseArgs.join(" ")}\n`,
      );
    }
    if (command === "rev-parse HEAD") {
      return gitResult(`${HEAD_SHA}\n`);
    }
    if (args[0] === "worktree" && args[1] === "add") {
      if (options.addFails === true) {
        return { ok: false, stdout: "", stderr: "fatal: worktree add refused" };
      }
      const target = args[4] ?? "";
      mkdirSync(target, { recursive: true });
      writeFileSync(path.join(target, "marker.txt"), "base\n");
      if (options.manifestSource !== undefined) {
        mkdirSync(target, { recursive: true });
        writeFileSync(
          path.join(target, "pnpm-workspace.yaml"),
          'packages:\n  - "factory/*"\n',
          "utf8",
        );
        const packageRoot = path.join(target, "factory", "arch");
        mkdirSync(packageRoot, { recursive: true });
        writeFileSync(
          path.join(packageRoot, "package.json"),
          JSON.stringify({ name: "@trailstep/factory-arch", private: true }),
          "utf8",
        );
        const manifestPath = path.join(packageRoot, "src", "arch", "manifest.ts");
        mkdirSync(path.dirname(manifestPath), { recursive: true });
        writeFileSync(manifestPath, options.manifestSource, "utf8");
      }
      return gitResult("");
    }
    if (args[0] === "worktree" && args[1] === "remove") {
      return options.removeFails === true
        ? { ok: false, stdout: "", stderr: "fatal: worktree remove refused" }
        : gitResult("");
    }
    if (args[0] === "worktree" && args[1] === "prune") {
      return gitResult("");
    }
    return undefined;
  });
}

function worktreeAddPath(calls: readonly (readonly string[])[]): string {
  const add = calls.find((args) => args[0] === "worktree" && args[1] === "add");
  if (add === undefined) {
    throw new Error("the ratchet never added a worktree");
  }
  return add[4] ?? "";
}

describe("architecture ratchet comparator", () => {
  it("passes when every tree is unchanged", () => {
    const comparison = compareRatchet(CLEAN_BLOCK, CLEAN_BLOCK);
    expect(comparison).toEqual({ compared: 2, changes: [], failures: [] });
    expect(renderRatchet(comparison)).toBe("architecture ratchet: clean (2 trees compared)\n");
  });

  it("passes when a strict count falls and prints the fall", () => {
    const comparison = compareRatchet([entry("core", 2, "block")], [entry("core", 0, "block")]);
    expect(comparison.failures).toEqual([]);
    expect(comparison.changes).toEqual([
      { id: "core", strictBase: 2, strictHead: 0, gateBase: "block", gateHead: "block" },
    ]);
    expect(renderRatchet(comparison)).toBe(
      "core: strict 2 -> 0, gate block -> block\narchitecture ratchet: clean (1 trees compared)\n",
    );
  });

  it("fails when a strict count rises and names both counts", () => {
    const comparison = compareRatchet([entry("core", 0, "block")], [entry("core", 1, "block")]);
    expect(comparison.changes).toEqual([
      { id: "core", strictBase: 0, strictHead: 1, gateBase: "block", gateHead: "block" },
    ]);
    expect(comparison.failures).toEqual([
      expect.objectContaining({ code: "strict-rise", treeId: "core" }),
    ]);
    expect(comparison.failures[0]?.message).toContain("core: strict violations rose 0 -> 1");
    expect(renderRatchet(comparison)).toContain("architecture ratchet: 1 failure(s) — blocking");
  });

  it("fails when a block gate is demoted to report", () => {
    const comparison = compareRatchet([entry("core", 0, "block")], [entry("core", 0, "report")]);
    expect(comparison.failures).toEqual([
      expect.objectContaining({ code: "gate-demoted", treeId: "core" }),
    ]);
    expect(comparison.failures[0]?.message).toContain("gate demoted block -> report");
    expect(comparison.changes[0]?.gateHead).toBe("report");
  });

  it("passes when a report gate is promoted to block", () => {
    const comparison = compareRatchet([entry("cli", 0, "report")], [entry("cli", 0, "block")]);
    expect(comparison.failures).toEqual([]);
    expect(comparison.changes).toEqual([
      { id: "cli", strictBase: 0, strictHead: 0, gateBase: "report", gateHead: "block" },
    ]);
  });

  it("passes a new block tree with strict 0 and fails it with strict 1", () => {
    const clean = compareRatchet([], [entry("new", 0, "block")]);
    expect(clean.failures).toEqual([]);
    expect(clean.changes).toEqual([
      { id: "new", strictBase: null, strictHead: 0, gateBase: null, gateHead: "block" },
    ]);

    const dirty = compareRatchet([], [entry("new", 1, "block")]);
    expect(dirty.failures).toEqual([
      expect.objectContaining({ code: "new-blocking-tree", treeId: "new" }),
    ]);
    expect(dirty.failures[0]?.message).toContain("new blocking tree with 1 strict violation");
  });

  it("passes a new report tree that carries debt", () => {
    const comparison = compareRatchet([], [entry("dashboard", 3, "report")]);
    expect(comparison.failures).toEqual([]);
    expect(comparison.changes.map(formatRatchetChange)).toEqual([
      "dashboard: strict - -> 3, gate - -> report",
    ]);
  });

  it("fails a removed tree and marks the missing side", () => {
    const comparison = compareRatchet([entry("old", 2, "report")], []);
    expect(comparison.failures).toEqual([
      expect.objectContaining({ code: "removed-tree", treeId: "old" }),
    ]);
    expect(comparison.failures[0]?.message).toContain("tree removed since the merge base");
    expect(comparison.changes.map(formatRatchetChange)).toEqual([
      "old: strict 2 -> -, gate report -> -",
    ]);
  });

  it("reports every changing tree, sorted, in one comparison", () => {
    const comparison = compareRatchet(
      [entry("core", 0, "block"), entry("mcp", 0, "block"), entry("sub-agents", 1, "block")],
      [entry("core", 2, "block"), entry("mcp", 0, "report"), entry("sub-agents", 0, "block")],
    );
    expect(comparison.failures.map((failure) => failure.code)).toEqual([
      "strict-rise",
      "gate-demoted",
    ]);
    expect(comparison.failures.map((failure) => failure.treeId)).toEqual(["core", "mcp"]);
    expect(comparison.changes.map((change) => change.id)).toEqual(["core", "mcp", "sub-agents"]);
    expect(renderRatchet(comparison)).toContain(
      "core: strict 0 -> 2, gate block -> block\nmcp: strict 0 -> 0, gate block -> report",
    );
  });

  it("counts a tree on both sides as compared even when only the gate moved", () => {
    const comparison = compareRatchet(
      [entry("a", 0, "report"), entry("b", 0, "report")],
      [entry("a", 0, "block")],
    );
    expect(comparison.compared).toBe(2);
    expect(comparison.changes.map((change) => change.id)).toEqual(["a", "b"]);
  });

  it("serializes the verdict for --json", () => {
    const comparison = compareRatchet([entry("core", 0, "block")], [entry("core", 1, "block")]);
    expect(JSON.parse(ratchetJson("merge-base HEAD main (abcdef123456)", comparison))).toEqual({
      base: "merge-base HEAD main (abcdef123456)",
      compared: 1,
      clean: false,
      changes: [{ id: "core", strictBase: 0, strictHead: 1, gateBase: "block", gateHead: "block" }],
      failures: [
        {
          code: "strict-rise",
          treeId: "core",
          message: "core: strict violations rose 0 -> 1",
        },
      ],
    });
  });
});

describe("architecture ratchet execution", () => {
  it("emits the comparison JSON shape when base equals HEAD in json mode", () => {
    const fake = ratchetGit({ mergeBaseArgs: [HEAD_SHA] });
    const seams = {
      repoRoot: "/repo",
      git: fake.git,
      trees: [],
      loadPolicy: () => SAME_POLICY,
      measure: () => measurement([]),
    };

    const json = executeRatchet("HEAD", seams, "json");
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.output)).toEqual({
      base: `merge-base HEAD HEAD (${HEAD_SHA.slice(0, 12)})`,
      compared: 0,
      clean: true,
      changes: [],
      failures: [],
    });

    const human = executeRatchet("HEAD", seams, "human");
    expect(human.exitCode).toBe(0);
    expect(human.output).toBe("no architecture delta (base is HEAD)\n");
  });
});

describe("architecture ratchet scorecard validation", () => {
  it("accepts a complete scorecard", () => {
    expect(ratchetScorecardProblems("HEAD", { trees: CLEAN_BLOCK }, ["core", "dashboard"])).toEqual(
      [],
    );
  });

  it("fails closed on an empty scorecard", () => {
    expect(ratchetScorecardProblems("HEAD", { trees: [] }, [])).toEqual([
      "HEAD scorecard carries no trees",
    ]);
  });

  it("fails closed on a repeated or missing tree id", () => {
    expect(
      ratchetScorecardProblems(
        "base",
        { trees: [entry("core", 0, "block"), entry("core", 1, "block")] },
        ["core"],
      ),
    ).toContain('base scorecard repeats tree "core"');
    expect(
      ratchetScorecardProblems("HEAD", { trees: [entry("core", 0, "block")] }, ["core", "mcp"]),
    ).toContain('HEAD scorecard omits analyzed tree "mcp"');
  });

  it("fails closed on an invalid strict count", () => {
    expect(
      ratchetScorecardProblems("HEAD", { trees: [entry("core", -1, "block")] }, ["core"]),
    ).toContain('HEAD scorecard tree "core" has an invalid strict count "-1"');
  });
});

describe("architecture ratchet orchestration", () => {
  it("measures the base worktree, compares it with HEAD, and removes it", () => {
    const fake = ratchetGit();
    const outcome = runRatchet("origin/main", {
      repoRoot: "/repo",
      git: fake.git,
      trees: [],
      loadPolicy: () => SAME_POLICY,
      measure: (paths) =>
        paths.repoRoot === "/repo"
          ? measurement([entry("core", 1, "block")])
          : measurement([entry("core", 0, "block")]),
    });

    expect(outcome.kind).toBe("compared");
    if (outcome.kind !== "compared") {
      throw new Error("expected a comparison");
    }
    expect(outcome.base).toBe(`merge-base HEAD origin/main (${BASE_SHA.slice(0, 12)})`);
    expect(outcome.comparison.failures).toEqual([
      expect.objectContaining({ code: "strict-rise", treeId: "core" }),
    ]);

    const worktree = worktreeAddPath(fake.calls);
    expect(worktree).toContain("arch-ratchet-");
    expect(fake.calls).toContainEqual([
      "worktree",
      "add",
      "--detach",
      "--quiet",
      worktree,
      BASE_SHA,
    ]);
    expect(fake.calls).toContainEqual(["worktree", "remove", "--force", worktree]);
    expect(existsSync(worktree)).toBe(false);
    expect(existsSync(path.dirname(worktree))).toBe(false);
  });

  it("returns the no-delta answer without creating a worktree when base is HEAD", () => {
    const fake = ratchetGit({ mergeBaseArgs: [HEAD_SHA] });
    const outcome = runRatchet("HEAD", {
      repoRoot: "/repo",
      git: fake.git,
      trees: [],
      loadPolicy: () => SAME_POLICY,
      measure: () => measurement([]),
    });

    expect(outcome).toEqual({
      kind: "no-delta",
      base: `merge-base HEAD HEAD (${HEAD_SHA.slice(0, 12)})`,
    });
    expect(fake.calls.some((args) => args[0] === "worktree")).toBe(false);
  });

  it("fails closed when the base ref does not resolve to a commit", () => {
    const fake = fakeGit(() => gitResult("", false));
    expect(() =>
      runRatchet("nope", {
        repoRoot: "/repo",
        git: fake.git,
        trees: [],
        loadPolicy: () => SAME_POLICY,
        measure: () => measurement([]),
      }),
    ).toThrow(/does not resolve to a commit.*refusing a HEAD-only ratchet/s);
  });

  it("fails closed when there is no merge base", () => {
    const fake = fakeGit((args) =>
      args[0] === "rev-parse" ? gitResult(`${BASE_SHA}\n`) : gitResult("", false),
    );
    expect(() =>
      runRatchet("origin/orphan", {
        repoRoot: "/repo",
        git: fake.git,
        trees: [],
        loadPolicy: () => SAME_POLICY,
        measure: () => measurement([]),
      }),
    ).toThrow(/has no merge base with HEAD.*refusing a HEAD-only ratchet/s);
    expect(fake.calls.some((args) => args[0] === "worktree")).toBe(false);
  });

  it("cleans up when the worktree add itself fails", () => {
    const fake = ratchetGit({ addFails: true });
    expect(() =>
      runRatchet("origin/main", {
        repoRoot: "/repo",
        git: fake.git,
        trees: [],
        loadPolicy: () => SAME_POLICY,
        measure: () => measurement([]),
      }),
    ).toThrow(/git worktree add failed/);
    const worktree = worktreeAddPath(fake.calls);
    expect(existsSync(path.dirname(worktree))).toBe(false);
  });

  it("prunes the admin entry when git refuses to remove the worktree", () => {
    const fake = ratchetGit({ removeFails: true });
    runRatchet("origin/main", {
      repoRoot: "/repo",
      git: fake.git,
      trees: [],
      loadPolicy: () => SAME_POLICY,
      measure: (paths) => measurement([entry("core", paths.repoRoot === "/repo" ? 0 : 0, "block")]),
    });
    const worktree = worktreeAddPath(fake.calls);
    expect(fake.calls).toContainEqual(["worktree", "prune"]);
    expect(existsSync(worktree)).toBe(false);
  });

  it("cleans up and fails closed when a measurement throws", () => {
    const fake = ratchetGit();
    expect(() =>
      runRatchet("origin/main", {
        repoRoot: "/repo",
        git: fake.git,
        trees: [],
        loadPolicy: () => SAME_POLICY,
        measure: () => {
          throw new Error("graph build failed");
        },
      }),
    ).toThrow(/graph build failed/);
    expect(fake.calls).toContainEqual([
      "worktree",
      "remove",
      "--force",
      worktreeAddPath(fake.calls),
    ]);
  });

  it("cleans up and fails closed when a scorecard is malformed", () => {
    const fake = ratchetGit();
    expect(() =>
      runRatchet("origin/main", {
        repoRoot: "/repo",
        git: fake.git,
        trees: [],
        loadPolicy: () => SAME_POLICY,
        measure: (paths) =>
          measurement(
            paths.repoRoot === "/repo"
              ? [entry("core", 0, "block")]
              : [entry("core", 0, "block"), entry("core", 1, "block")],
          ),
      }),
    ).toThrow(/architecture ratchet cannot compare.*repeats tree "core"/s);
    expect(fake.calls).toContainEqual([
      "worktree",
      "remove",
      "--force",
      worktreeAddPath(fake.calls),
    ]);
  });

  it("measures each side under its own policy so a policy-only edit is not mistaken for new code debt", () => {
    const fake = ratchetGit();
    const basePolicy = policyWithOwnerGate(8);
    const headPolicy = policyWithOwnerGate(7);
    const seen: { repoRoot: string; policy: RatchetPolicy }[] = [];
    const outcome = runRatchet("origin/main", {
      repoRoot: "/repo",
      git: fake.git,
      trees: headPolicy.trees,
      registry: headPolicy.registry,
      loadPolicy: () => basePolicy,
      measure: (paths) => {
        const policy = paths.repoRoot === "/repo" ? headPolicy : basePolicy;
        seen.push({ repoRoot: paths.repoRoot, policy });
        // Five children sit below both gates, so tightening 8 -> 7 adds no debt.
        const violations = 5 > policy.registry.budgets.folderWidth.owner.gate ? 1 : 0;
        return measurement([entry("fixture", violations, "block")]);
      },
    });

    expect(seen).toHaveLength(2);
    expect(seen[0]?.repoRoot).not.toBe("/repo");
    expect(seen[0]?.policy).toBe(basePolicy);
    expect(seen[1]?.repoRoot).toBe("/repo");
    expect(seen[1]?.policy).toBe(headPolicy);
    expect(outcome.kind).toBe("compared");
    if (outcome.kind !== "compared") {
      throw new Error("expected a comparison");
    }
    expect(outcome.comparison.failures).toEqual([]);
    expect(outcome.comparison.changes).toEqual([]);
  });

  it("catches a budget tightening that raises HEAD's strict count instead of hiding it under HEAD's policy", () => {
    const fake = ratchetGit();
    const basePolicy = policyWithOwnerGate(8);
    const headPolicy = policyWithOwnerGate(4);
    const outcome = runRatchet("origin/main", {
      repoRoot: "/repo",
      git: fake.git,
      trees: headPolicy.trees,
      registry: headPolicy.registry,
      loadPolicy: () => basePolicy,
      measure: (paths) => {
        const policy = paths.repoRoot === "/repo" ? headPolicy : basePolicy;
        // Five children pass the base gate (8) but violate the tightened gate (4).
        const violations = 5 > policy.registry.budgets.folderWidth.owner.gate ? 1 : 0;
        return measurement([entry("fixture", violations, "block")]);
      },
    });

    expect(outcome.kind).toBe("compared");
    if (outcome.kind !== "compared") {
      throw new Error("expected a comparison");
    }
    expect(outcome.comparison.failures).toEqual([
      expect.objectContaining({ code: "strict-rise", treeId: "fixture" }),
    ]);
    expect(outcome.comparison.changes).toEqual([
      { id: "fixture", strictBase: 0, strictHead: 1, gateBase: "block", gateHead: "block" },
    ]);
  });

  it("still catches a real violation added under an unchanged policy", () => {
    const fake = ratchetGit();
    const policy = policyWithOwnerGate(8);
    const outcome = runRatchet("origin/main", {
      repoRoot: "/repo",
      git: fake.git,
      trees: policy.trees,
      registry: policy.registry,
      loadPolicy: () => policy,
      measure: (paths) => {
        const children = paths.repoRoot === "/repo" ? 9 : 5;
        return measurement([entry("fixture", children > 8 ? 1 : 0, "block")]);
      },
    });

    expect(outcome.kind).toBe("compared");
    if (outcome.kind !== "compared") {
      throw new Error("expected a comparison");
    }
    expect(outcome.comparison.failures).toEqual([
      expect.objectContaining({ code: "strict-rise", treeId: "fixture" }),
    ]);
    expect(outcome.comparison.failures[0]?.message).toContain("strict violations rose 0 -> 1");
  });

  it("loads the base policy from the base worktree's manifest module by default", () => {
    const fake = ratchetGit({
      manifestSource:
        'export const manifest = { trees: [{ id: "fixture", root: "src" }], marker: "base-checkout" };\n',
    });
    const outcome = runRatchet("origin/main", {
      repoRoot: "/repo",
      git: fake.git,
      trees: [],
      measure: (paths) => {
        const marker = (paths.registry as { marker?: string } | undefined)?.marker;
        return measurement([entry("fixture", marker === "base-checkout" ? 0 : 1, "block")]);
      },
    });

    expect(outcome.kind).toBe("compared");
    if (outcome.kind !== "compared") {
      throw new Error("expected a comparison");
    }
    expect(outcome.comparison.failures).toEqual([
      expect.objectContaining({ code: "strict-rise", treeId: "fixture" }),
    ]);
    expect(outcome.comparison.changes).toEqual([
      { id: "fixture", strictBase: 0, strictHead: 1, gateBase: "block", gateHead: "block" },
    ]);
  });

  it("fails closed and cleans up when the base checkout has no manifest module", () => {
    const fake = ratchetGit();
    expect(() =>
      runRatchet("origin/main", {
        repoRoot: "/repo",
        git: fake.git,
        trees: [],
        measure: () => measurement([]),
      }),
    ).toThrow(/has no committed manifest module/);
    expect(fake.calls).toContainEqual([
      "worktree",
      "remove",
      "--force",
      worktreeAddPath(fake.calls),
    ]);
  });
});
