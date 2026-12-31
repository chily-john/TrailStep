import {
  type ExplainExample,
  evaluatePackageRule,
  isKnownRule,
  knownRuleIds,
  PACKAGE_RULE_FIXTURES,
  packageFixtureFiles,
  RULE_FIXTURES,
  renderExplain,
  runRuleOnFixture,
} from "@mountain/arch";
import { describe, expect, it } from "vitest";
import { manifest } from "./manifest.js";

function g8Example(): ExplainExample {
  const fixture = RULE_FIXTURES.G8;
  return {
    passFiles: Object.keys(fixture.pass.files).sort(),
    failFiles: Object.keys(fixture.fail.files).sort(),
    diagnostics: runRuleOnFixture("G8", fixture.fail),
  };
}

describe("arch:explain", () => {
  it("renders the manifest summary, anchor, fix, legal targets, and fixture example", () => {
    const text = renderExplain(manifest, "G8", g8Example());

    expect(text).toContain("G8 — G8 | Reach-ins");
    expect(text).toContain("Severity: strict");
    expect(text).toContain(`Doc: ${manifest.docUri}#G8 | Reach-ins`);
    expect(text).toContain(`Fix: ${manifest.rules.G8?.fix ?? ""}`);
    expect(text).toContain("Legal targets:");
    expect(text).toContain("Type-only front door: <owner>/<owner>.types.ts");
    expect(text).toContain("Declared type-only families:");
    expect(text).toContain("Good (fixture tree, no G8 diagnostic):");
    expect(text).toContain("Bad (fixture tree, G8 diagnostic):");
    expect(text).toContain("G8  src/authoring/consumer.ts:1");
    expect(text).toContain("Target: src/contracts/owner/private.ts");
  });

  it("shows both G5 folder classes and both failing fixture diagnostics", () => {
    const fixture = RULE_FIXTURES.G5;
    const text = renderExplain(manifest, "G5", {
      passFiles: Object.keys(fixture.pass.files).sort(),
      failFiles: Object.keys(fixture.fail.files).sort(),
      diagnostics: runRuleOnFixture("G5", fixture.fail),
    });

    expect(text).toContain("Owner folder: gate 8 logical children (fixture: 8 passes, 9 fails)");
    expect(text).toContain("Band root: gate 12 logical children (fixture: 12 passes, 13 fails)");
    expect(text).toContain("the band-root gate is 12");
    expect(text).toContain("the owner-folder gate is 8");
  });

  it("renders G9's project layer order and its repo-level fixture example", () => {
    const fixture = PACKAGE_RULE_FIXTURES.G9;
    const text = renderExplain(manifest, "G9", {
      passFiles: packageFixtureFiles(fixture.pass),
      failFiles: packageFixtureFiles(fixture.fail),
      diagnostics: evaluatePackageRule(manifest, fixture.fail),
    });

    expect(text).toContain("G9 — G9 | Package dependencies point down the layer order");
    expect(text).toContain(
      "Layers, low → high (project order): checker-policy, checker, runtime, surfaces, transport, products, trailleap, mountain, policy, legacy",
    );
    expect(text).toContain("Runs once per invocation over every tree package");
    expect(text).toContain("package-layer-upward");
    expect(text).toContain("package-deep-specifier");
    expect(text).toContain("package-undeclared-dependency");
    expect(text).toContain("Good (fixture tree, no G9 diagnostic)");
  });

  it("marks review-only and metric rules as having no checker implementation", () => {
    const text = renderExplain(manifest, "M-2", null);
    expect(text).toContain("Severity: review");
    expect(text).toContain("none — this rule has no checker implementation");
  });

  it("renders the N-3 roster with no unowned concept", () => {
    const text = renderExplain(manifest, "N-3", null);

    // PB13 adds `execution policy resolution` (the policy/ folder's concept),
    // so the core roster was eight concepts; W2-A adds `run-state fold and
    // writer`, bringing it to nine. The declared distinctions it now carries
    // render under each owner.
    expect(text).toContain("Concept roster: 9 concept(s) in this tree (0 unowned, 0 needs-move)");
    expect(text).toContain("workflow routing: aligned — mountain/flows/src/shared/workflows.ts");
  });

  it("renders each tree's actual band roots for G5 instead of only core's", () => {
    const text = renderExplain(manifest, "G5", null);

    expect(text).toContain("core:");
    expect(text).toContain("mountain/arch/src");
    expect(text).toContain("engine/cli/src/internal/command-contract");
    expect(text).toContain("mountain/flows/src/shared");
  });

  it("renders each tree's rank ladder for G2 instead of only core's", () => {
    const text = renderExplain(manifest, "G2", null);

    expect(text).toContain("core:");
    expect(text).toContain(
      "Layer order (first is lowest; imports point toward it): contract, project, packages, workflows, agents, notices, commands, registry",
    );
    expect(text).toContain(
      "Layer order (first is lowest; imports point toward it): shared, story-loop, strategy, bootstrap, systems",
    );
    expect(text).toContain("No ranked groups declared; unranked groups: src (mountain/arch/src");
  });

  it("renders every tree's concept roster for N-3", () => {
    const text = renderExplain(manifest, "N-3", null);

    expect(text).toContain("core:");
    expect(text).toContain("mcp:");
    expect(text).toContain("MCP tool definition: aligned — engine/mcp/src/server.ts");
    expect(text).toContain(
      "architecture charter proposal artifacts: aligned — mountain/flows/src/architecture-charter/shared/schemas.ts",
    );
  });

  it("renders N-4's declared lexicon scope by tree", () => {
    const text = renderExplain(manifest, "N-4", null);

    expect(text).toContain("Lexicon scope: trees declaring a folder lexicon (core)");
    expect(text).toContain("cli:");
    expect(text).toContain("N-4 is inert for this tree (no folder lexicon declared)");
  });

  it("knows exactly the manifest rule IDs and rejects unknown IDs", () => {
    expect(isKnownRule(manifest, "G8")).toBe(true);
    expect(isKnownRule(manifest, "BADID")).toBe(false);
    expect(knownRuleIds(manifest)).toEqual(manifest.ruleOrder);
    expect(knownRuleIds(manifest)).toContain("T-2");
    expect(knownRuleIds(manifest)).not.toContain("G7");
  });
});
