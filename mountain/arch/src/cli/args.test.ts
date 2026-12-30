import { describe, expect, it } from "vitest";
import { CliUsageError, helpText, parseCliArgs } from "./args.js";

function parseError(argv: readonly string[]): string {
  try {
    parseCliArgs(argv);
  } catch (error) {
    expect(error).toBeInstanceOf(CliUsageError);
    return error instanceof Error ? error.message : "";
  }
  throw new Error(`expected ${argv.join(" ")} to fail`);
}

describe("architecture CLI argument parsing", () => {
  it("defaults to report mode with the human format", () => {
    expect(parseCliArgs([])).toEqual({
      mode: "report",
      format: "human",
      rule: null,
      out: null,
      base: null,
      root: null,
      configDirectory: null,
      manifestPath: null,
      gate: false,
      failOnUnallowlisted: false,
      help: false,
    });
  });

  it("parses both scopes and both machine formats", () => {
    expect(parseCliArgs(["--changed", "--json"])).toMatchObject({
      mode: "changed",
      format: "json",
    });
    expect(parseCliArgs(["--report", "--sarif"])).toMatchObject({
      mode: "report",
      format: "sarif",
    });
  });

  it("parses the blocking full-tree check mode with --out", () => {
    expect(parseCliArgs(["--check"])).toMatchObject({ mode: "check" });
    expect(parseCliArgs(["--check", "--json", "--out", "/tmp/check.json"])).toMatchObject({
      mode: "check",
      format: "json",
      out: "/tmp/check.json",
    });
  });

  it("parses the explainer rule both inline and as the next argument", () => {
    expect(parseCliArgs(["--explain", "G8"])).toMatchObject({ mode: "explain", rule: "G8" });
    expect(parseCliArgs(["--explain=G8"])).toMatchObject({ mode: "explain", rule: "G8" });
  });

  it("parses --out for report mode", () => {
    expect(parseCliArgs(["--report", "--out", "/tmp/scorecard.json"])).toMatchObject({
      out: "/tmp/scorecard.json",
    });
  });

  it("parses project root, config-dir and manifest overrides", () => {
    expect(
      parseCliArgs([
        "--root",
        "/project",
        "--config-dir=config",
        "--manifest=config/custom.json",
        "--check",
      ]),
    ).toMatchObject({
      mode: "check",
      root: "/project",
      configDirectory: "config",
      manifestPath: "config/custom.json",
    });
    expect(parseCliArgs(["--root=/project", "--report"])).toMatchObject({
      root: "/project",
      configDirectory: null,
      manifestPath: null,
    });
    expect(parseError(["--root"])).toContain("requires a value");
    expect(parseError(["--config-dir"])).toContain("requires a value");
    expect(parseError(["--manifest"])).toContain("requires a value");
    expect(parseError(["--config-dir", "--check"])).toContain("requires a value");
  });

  it("parses --base for changed mode both inline and as the next argument", () => {
    expect(parseCliArgs(["--changed", "--base", "origin/main"])).toMatchObject({
      mode: "changed",
      base: "origin/main",
    });
    expect(parseCliArgs(["--changed", "--base=origin/main"])).toMatchObject({
      mode: "changed",
      base: "origin/main",
    });
    expect(parseCliArgs(["--base", "abc123", "--changed"])).toMatchObject({
      mode: "changed",
      base: "abc123",
    });
  });

  it("rejects conflicting modes and formats", () => {
    expect(parseError(["--report", "--changed"])).toContain("mutually exclusive");
    expect(parseError(["--check", "--report"])).toContain("mutually exclusive");
    expect(parseError(["--check", "--changed"])).toContain("mutually exclusive");
    expect(parseError(["--json", "--sarif"])).toContain("mutually exclusive");
    expect(parseError(["--explain", "G8", "--json"])).toContain("not valid with --explain");
    expect(parseError(["--check", "--explain", "G8"])).toContain("cannot be combined");
    expect(parseError(["--check", "--emit-skill", "x.md"])).toContain("cannot be combined");
    expect(parseError(["--check", "--emit-prompt", "x.md"])).toContain("cannot be combined");
    expect(parseError(["--emit-skill", "x.md", "--emit-prompt", "y.md"])).toContain(
      "cannot be combined",
    );
  });

  it("parses the prompt-snippet emitter as its own mode", () => {
    expect(parseCliArgs(["--emit-prompt", "rules.md"])).toMatchObject({
      mode: "emit-prompt",
      emitPrompt: "rules.md",
    });
    expect(parseCliArgs(["--emit-prompt=rules.md"])).toMatchObject({
      mode: "emit-prompt",
      emitPrompt: "rules.md",
    });
    expect(parseError(["--emit-prompt"])).toContain("requires a value");
    expect(parseError(["--emit-prompt", "rules.md", "--json"])).toContain(
      "not valid with --emit-prompt",
    );
    expect(parseError(["--emit-prompt", "rules.md", "--out", "x.json"])).toContain(
      "only valid in report, check or dead-code mode",
    );
  });

  it("parses the ratchet mode with an explicit base", () => {
    expect(parseCliArgs(["--ratchet", "--base", "origin/main"])).toMatchObject({
      mode: "ratchet",
      base: "origin/main",
      format: "human",
    });
    expect(parseCliArgs(["--ratchet", "--base=85247aa"])).toMatchObject({
      mode: "ratchet",
      base: "85247aa",
    });
    expect(parseCliArgs(["--base", "HEAD", "--ratchet", "--json"])).toMatchObject({
      mode: "ratchet",
      base: "HEAD",
      format: "json",
    });
  });

  it("rejects ratchet misuse: no base, another mode, or a SARIF format", () => {
    expect(parseError(["--ratchet"])).toContain("requires --base");
    expect(parseError(["--ratchet", "--base", "HEAD", "--report"])).toContain("mutually exclusive");
    expect(parseError(["--report", "--ratchet", "--base", "HEAD"])).toContain("mutually exclusive");
    expect(parseError(["--ratchet", "--base", "HEAD", "--explain", "G8"])).toContain(
      "cannot be combined",
    );
    expect(parseError(["--ratchet", "--base", "HEAD", "--emit-skill", "x.md"])).toContain(
      "cannot be combined",
    );
    expect(parseError(["--ratchet", "--base", "HEAD", "--sarif"])).toContain(
      "not valid with --ratchet",
    );
    expect(parseError(["--ratchet=HEAD"])).toContain("takes no value");
  });

  it("rejects missing values, stray arguments, and --out outside report mode", () => {
    expect(parseError(["--explain"])).toContain("requires a value");
    expect(parseError(["--out"])).toContain("requires a value");
    expect(parseError(["--base"])).toContain("requires a value");
    expect(parseError(["--changed", "--out", "/tmp/x.json"])).toContain(
      "only valid in report, check or dead-code mode",
    );
    expect(parseError(["--report", "--base", "origin/main"])).toContain(
      "only valid in changed or ratchet mode",
    );
    expect(parseError(["--explain", "G8", "--base", "origin/main"])).toContain(
      "only valid in changed or ratchet mode",
    );
    expect(parseError(["--wat"])).toContain('unknown flag "--wat"');
    expect(parseError(["G8"])).toContain('unexpected argument "G8"');
  });

  it("returns help without requiring other flags", () => {
    expect(parseCliArgs(["--help"])).toMatchObject({ help: true });
    expect(parseCliArgs(["-h"])).toMatchObject({ help: true });
  });

  it("parses the dead-code lane and its switches", () => {
    expect(parseCliArgs(["--dead-code"])).toMatchObject({
      mode: "dead-code",
      gate: false,
      failOnUnallowlisted: false,
    });
    // `--report` is also the lane's report variant, and composes in either order.
    expect(parseCliArgs(["--dead-code", "--report"])).toMatchObject({
      mode: "dead-code",
      gate: false,
    });
    expect(parseCliArgs(["--report", "--dead-code", "--json"])).toMatchObject({
      mode: "dead-code",
      format: "json",
    });
    expect(
      parseCliArgs([
        "--dead-code",
        "--gate",
        "--fail-on-unallowlisted",
        "--json",
        "--out",
        "/tmp/backlog.json",
      ]),
    ).toMatchObject({
      mode: "dead-code",
      gate: true,
      failOnUnallowlisted: true,
      format: "json",
      out: "/tmp/backlog.json",
    });
  });

  it("rejects dead-code switches outside the lane", () => {
    expect(parseError(["--gate"])).toContain("only valid with --dead-code");
    expect(parseError(["--fail-on-unallowlisted"])).toContain("only valid with --dead-code");
    expect(parseError(["--dead-code", "--fail-on-unallowlisted"])).toContain("requires --gate");
    expect(parseError(["--dead-code", "--report", "--gate"])).toContain("mutually exclusive");
    expect(parseError(["--dead-code", "--gate", "--report"])).toContain("mutually exclusive");
    expect(parseError(["--dead-code", "--sarif"])).toContain("not valid with --dead-code");
    expect(parseError(["--dead-code", "--base", "origin/main"])).toContain(
      "changed or ratchet mode",
    );
  });

  it("documents the dead-code lane, the allowlist and the promotion switch", () => {
    const help = helpText();
    expect(help).toContain("--dead-code");
    expect(help).toContain("--fail-on-unallowlisted");
    expect(help).toContain("dead-code.allowlist.json");
    expect(help).toContain("dead-code-backlog.json");
    expect(help).toContain("90 days");
    expect(help).toContain("test-only fixture");
  });

  it("documents the changed-file base rule and the artifact path", () => {
    const help = helpText();
    expect(help).toContain("HEAD (dirty working tree)");
    expect(help).toContain("merge-base HEAD");
    expect(help).toContain("--base <ref>");
    expect(help).toContain("never a HEAD-only fallback");
    expect(help).toContain("TRAILSTEP_CHANGED_BASE");
    expect(help).toContain("GITHUB_BASE_REF");
    expect(help).toContain("No merge base: operational error");
    expect(help).toContain("dirty working tree");
    expect(help).toContain(".mountain/arch/architecture-scorecard.json");
    expect(help).toContain("this default remains under <project>/.mountain/arch/");
    expect(help).toContain("There are no per-rule flags");
    expect(help).toContain("--check");
    expect(help).toContain("Full-tree blocking gate");
    expect(help).toContain("--emit-prompt <path>");
    expect(help).toContain("Regenerates the mechanical-rule prompt snippet");
  });

  it("documents the structured --json error envelope and .ts module-type rules", () => {
    const help = helpText();
    expect(help).toContain(`{"error":{"code":"manifest-not-found"`);
    expect(help).toContain("details.problems");
    expect(help).toContain("ONE compact JSON line");
    expect(help).toContain("leaves stdout empty");
    expect(help).toContain("changed-coverage-incomplete");
    expect(help).toContain("dead-code-operational-error");
    expect(help).toContain("Node may precede the envelope");
    expect(help).toContain("Rule-module .ts loading");
    expect(help).toContain("nearest package.json");
    expect(help).toContain("MODULE_TYPELESS_PACKAGE_JSON");
    expect(help).toContain("upward-walk discovery carries origin and");
    expect(help).toContain("explicit-root/load");
    expect(help).toContain("Cannot use import statement outside a module");
    expect(help).toContain("Unexpected token 'export'");
    expect(help).toContain('"type": "module"');
    expect(help).toContain(".mts/.mjs");
  });

  it("documents the published CLI invocation and config overrides", () => {
    const help = helpText();
    expect(help).toContain("mountain-arch --check");
    expect(help).toContain("--root <dir>");
    expect(help).toContain("--config-dir <name>");
    expect(help).toContain("--manifest <path>");
    expect(help).toContain("walks up parent");
    expect(help).toContain("pnpm-workspace.yaml, package.json or git repository");
    expect(help).toContain("Only --changed and --ratchet invoke git");
    expect(help).toContain("against --root when given");
    expect(help).toContain("Relocates config discovery only");
    expect(help).not.toContain("pnpm arch:check");
  });

  it("documents that emit modes require consumer-injected artifact writers", () => {
    const help = helpText();
    expect(help).toContain("artifactWriters.renderSkill");
    expect(help).toContain("artifactWriters.renderPrompt");
    expect(help).toContain("no built-in writer");
  });

  it("documents the ratchet rule and its base requirement", () => {
    const help = helpText();
    expect(help).toContain("--ratchet --base <ref-or-commit>");
    expect(help).toContain("Changed and ratchet modes");
    expect(help).toContain("no architecture delta (base is HEAD)");
    expect(help).toContain("strict rise");
    expect(help).toContain("gate demotion");
    expect(help).toContain("removed tree");
    expect(help).toContain("Ratchet rule");
    expect(help).toContain("manifest must live inside the resolved project root");
    expect(help).toContain("explicit manifest outside --root fails closed");
  });
});
